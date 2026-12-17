#!/usr/bin/env python3
"""
Парсер статті LSE «Сленг айтівців» → js/words.js

Використання (запускати з кореня проєкту):

    # 1) завантажити сторінку і розпарсити її
    python3 tools/parse_article.py --url https://lse.ua/article/sleng-ajtivtsiv-anglijski-slova-yaki-povinen-znati-kozhen/

    # 2) або розпарсити вже збережений файл (Ctrl+S у браузері)
    python3 tools/parse_article.py --html page.html

Потрібен тільки Python 3 (без сторонніх бібліотек).
Скрипт шукає заголовки з «іменник» та «дієслов», збирає рядки під ними
(пункти списку, абзаци або рядки таблиці) й розбирає формати на кшталт:
    «Апдейт (update) — оновлення»
    «Апдейт – від англ. update – оновлення»
    | Апдейт | update | оновлення |
"""
import argparse
import json
import re
import sys
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS_PATH = ROOT / "js" / "words.js"

HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
BLOCKS = {"li", "p", "tr"}
CELLS = {"td", "th"}
DASH = r"\s*[—–\-−:]\s*"


class Collector(HTMLParser):
    """Збирає послідовність (тип, текст) для заголовків, блоків і рядків таблиць."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.items = []
        self.stack = []      # відкриті теги, текст яких ми збираємо
        self.buf = []
        self.cells = None
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript"):
            self.skip += 1
        elif tag in HEADINGS or tag in BLOCKS:
            self._flush()
            self.stack.append(tag)
            if tag == "tr":
                self.cells = []
        elif tag in CELLS and self.cells is not None:
            self.buf = []
        elif tag == "br":
            self.buf.append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript"):
            self.skip = max(0, self.skip - 1)
        elif tag in CELLS and self.cells is not None:
            self.cells.append(clean("".join(self.buf)))
            self.buf = []
        elif tag in HEADINGS or tag in BLOCKS:
            if tag == "tr" and self.cells is not None:
                self.items.append(("row", self.cells))
                self.cells = None
                self.buf = []
            else:
                self._flush(tag)
            if self.stack and self.stack[-1] == tag:
                self.stack.pop()

    def handle_data(self, data):
        if not self.skip:
            self.buf.append(data)

    def _flush(self, tag=None):
        text = clean("".join(self.buf))
        self.buf = []
        if not text or self.cells is not None:
            return
        tag = tag or (self.stack[-1] if self.stack else None)
        if tag in HEADINGS:
            self.items.append(("h", text))
        elif tag in BLOCKS:
            self.items.append(("text", text))


def clean(s):
    return re.sub(r"\s+", " ", s.replace("\xa0", " ")).strip(" \t;.,")


def section_of(heading):
    h = heading.lower()
    if "іменник" in h:
        return "іменник"
    if "дієслов" in h:
        return "дієслово"
    return None


def parse_line(text):
    """Повертає (word, english, translation) або None."""
    text = re.sub(r"^\s*(\d+[.)]|[•·*●▪-])\s*", "", text)
    # «Слово (english) — переклад»
    m = re.match(r"^(?P<w>[^()—–:]+?)\s*\((?P<e>[^)]+)\)" + DASH + r"(?P<t>.+)$", text)
    if m:
        e = re.sub(r"^(від\s+)?англ\.?\s*", "", m["e"], flags=re.I)
        return m["w"], e, m["t"]
    # «Слово — від англ. english — переклад»  /  «Слово — english — переклад»
    parts = re.split(r"\s+[—–]\s+|\s+-\s+|\s*:\s+", text, maxsplit=2)
    if len(parts) == 3 and re.search(r"[A-Za-z]", parts[1]):
        e = re.sub(r"^(від\s+)?англ\.?\s*", "", parts[1], flags=re.I)
        return parts[0], e, parts[2]
    if len(parts) >= 2:
        w, rest = parts[0], " — ".join(parts[1:])
        m = re.match(r"^(?:від\s+)?англ\.?\s*([A-Za-z][A-Za-z \-']*?)[,;.]\s*(.+)$", rest, flags=re.I)
        if m:
            return w, m[1], m[2]
        return w, "", rest
    return None


def extract(html):
    c = Collector()
    c.feed(html)
    c.close()
    words, current = [], None
    for kind, val in c.items:
        if kind == "h":
            current = section_of(val)
            continue
        if not current:
            continue
        if kind == "row":
            cells = [x for x in val if x]
            if len(cells) >= 3:
                w, e, t = cells[0], cells[1], cells[-1]
            elif len(cells) == 2:
                w, e, t = cells[0], "", cells[1]
            else:
                continue
            if w.lower() in ("слово", "сленг", "термін"):
                continue  # заголовок таблиці
            parsed = (w, e, t)
        else:
            parsed = parse_line(val)
        if not parsed:
            continue
        w, e, t = (clean(x) for x in parsed)
        if not w or not t or len(w) > 40:
            continue
        words.append({
            "word": w,
            "english": e,
            "translation": t,
            "category": current,
        })
    return words


def build_js(words):
    body = json.dumps(words, ensure_ascii=False, indent=2)
    JS_PATH.write_text(
        "/* База слів гри «IT-сленг → нормальна українська».\n"
        "   Згенеровано скриптом tools/parse_article.py; можна редагувати вручну. */\n"
        f"window.IT_SLANG_WORDS = {body};\n",
        encoding="utf-8",
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--url", help="адреса статті")
    g.add_argument("--html", help="шлях до збереженої HTML-сторінки")
    args = ap.parse_args()

    if args.url:
        req = urllib.request.Request(args.url, headers={"User-Agent": "Mozilla/5.0 (slang-game parser)"})
        html = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
    else:
        html = Path(args.html).read_text(encoding="utf-8", errors="replace")

    words = extract(html)
    nouns = sum(w["category"] == "іменник" for w in words)
    verbs = len(words) - nouns
    if nouns < 2 or verbs < 2:
        sys.exit(f"Знайдено замало слів (іменників: {nouns}, дієслів: {verbs}). "
                 "Можливо, змінилася верстка сторінки — перевір заголовки розділів.")
    build_js(words)
    print(f"Готово: {len(words)} слів ({nouns} іменників, {verbs} дієслів) → js/words.js")


if __name__ == "__main__":
    main()
