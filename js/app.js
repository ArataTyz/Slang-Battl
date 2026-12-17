/* ==========================================================
   IT-сленг → нормальна українська — логіка гри
   Чистий JavaScript, без залежностей і збірки.
   Слова беруться з window.IT_SLANG_WORDS (файл js/words.js).
   ========================================================== */
(function () {
  "use strict";

  // ---------- Налаштування ----------
  const ROUND_SIZE = 10;            // запитань / карток у раунді
  const POINTS_CORRECT = 10;        // бали за правильну відповідь
  const POINTS_WITH_HINT = 5;       // бали, якщо була підказка
  const STREAK_BONUS_FROM = 3;      // з якої серії діє бонус
  const STREAK_BONUS = 5;           // бонус за серію
  const DELAY_RIGHT = 1300;         // автоперехід після правильної відповіді, мс
  const DELAY_WRONG = 2600;         // ...після помилки (щоб встигнути прочитати)
  const CONFETTI_FROM = 80;         // конфетті від такого відсотка
  const STORAGE_KEY = "itSlangGame.best.v1";

  const CATEGORY_LABEL = { all: "Усі слова", "іменник": "Іменники", "дієслово": "Дієслова" };
  const MODE_LABEL = { quiz: "Вікторина", cards: "Флеш-картки" };
  const RING_LEN = 2 * Math.PI * 52;

  // ---------- Утиліти ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const icon = (id) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "ic");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#" + id);
    svg.append(use);
    return svg;
  };
  const restartAnim = (node, cls) => {
    node.classList.remove(cls);
    void node.offsetWidth; // перезапуск CSS-анімації
    node.classList.add(cls);
  };

  // ---------- Стан ----------
  let WORDS = [];
  const settings = { category: "all", mode: "quiz" };
  let game = null;
  let autoTimer = null;

  // ---------- Словник ----------
  function normalize(list) {
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
      .filter((w) => w && w.word && w.translation && (w.category === "іменник" || w.category === "дієслово"))
      .map((w) => ({
        word: String(w.word).trim(),
        english: w.english ? String(w.english).trim() : "",
        translation: String(w.translation).trim(),
        category: w.category,
      }))
      .filter((w) => {
        const key = w.word.toLowerCase() + "|" + w.category;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }
  const poolFor = (cat) => (cat === "all" ? WORDS : WORDS.filter((w) => w.category === cat));

  // ---------- Рекорди (localStorage) ----------
  function readBest() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch (e) { return {}; }
  }
  function writeBest(data) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { /* приватний режим */ }
  }
  const bestKey = (mode, cat) => mode + "|" + cat;

  function renderRecord() {
    const best = readBest();
    const q = best[bestKey("quiz", settings.category)];
    const c = best[bestKey("cards", settings.category)];
    $("#recordSub").textContent = CATEGORY_LABEL[settings.category];
    const rq = $("#recordQuiz");
    const rc = $("#recordCards");
    rq.textContent = q ? `${q.score} б. · ${q.percent}%` : "ще немає";
    rc.textContent = c ? `${c.percent}%` : "ще немає";
    rq.classList.toggle("has-value", !!q);
    rc.classList.toggle("has-value", !!c);
  }

  function updateWordCount() {
    const nouns = WORDS.filter((w) => w.category === "іменник").length;
    $("#wordCount").textContent =
      `У словнику ${WORDS.length} слів: ${nouns} іменників і ${WORDS.length - nouns} дієслів.`;
  }

  // ---------- Екрани ----------
  function showScreen(name) {
    $$(".screen").forEach((s) => s.classList.remove("is-active"));
    $("#screen-" + name).classList.add("is-active");
    window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
  }
  function clearAuto() {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
  function goHome() {
    clearAuto();
    game = null;
    renderRecord();
    showScreen("start");
  }
  function setChip(node, category) {
    node.textContent = category;
    node.classList.toggle("chip--verb", category === "дієслово");
  }
  function setProgress(barSel, wrapSel, ratio) {
    const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    $(barSel).style.width = pct + "%";
    $(wrapSel).setAttribute("aria-valuenow", String(pct));
  }
  function bump(node) { restartAnim(node, "bump"); }

  // ==========================================================
  //   ВІКТОРИНА
  // ==========================================================
  function startQuiz() {
    const pool = poolFor(settings.category);
    game = {
      mode: "quiz",
      category: settings.category,
      questions: shuffle(pool).slice(0, Math.min(ROUND_SIZE, pool.length)),
      index: 0,
      score: 0,
      correct: 0,
      streak: 0,
      bestStreak: 0,
      mistakes: [],
      answered: false,
      hintUsed: false,
    };
    $("#qScore").textContent = "0";
    renderStreak();
    showScreen("quiz");
    renderQuestion();
  }

  // 1 правильний + 3 випадкові переклади з тієї ж категорії
  function buildOptions(target) {
    const used = new Set([target.translation.toLowerCase()]);
    const wrong = [];
    const take = (list) => {
      for (const w of shuffle(list)) {
        if (wrong.length === 3) return;
        const key = w.translation.toLowerCase();
        if (used.has(key)) continue;
        used.add(key);
        wrong.push(w.translation);
      }
    };
    take(WORDS.filter((w) => w.category === target.category && w !== target));
    if (wrong.length < 3) take(WORDS); // запасний варіант, якщо в категорії замало слів
    return shuffle([target.translation, ...wrong]);
  }

  function renderQuestion() {
    clearAuto();
    const q = game.questions[game.index];
    game.answered = false;
    game.hintUsed = false;

    $("#qCounter").textContent = `${game.index + 1}/${game.questions.length}`;
    setProgress("#qProgressBar", "#qProgress", game.index / game.questions.length);
    setChip($("#qCategory"), q.category);
    $("#qWord").textContent = q.word;

    const hint = $("#hintText");
    hint.hidden = true;
    hint.textContent = q.english;
    const hintBtn = $("#hintBtn");
    hintBtn.hidden = !q.english;
    hintBtn.disabled = false;

    const fb = $("#feedback");
    fb.className = "feedback";
    fb.textContent = "";
    $("#nextBtn").hidden = true;
    $("#nextTimer").classList.remove("run");

    const card = $("#questionCard");
    card.classList.remove("is-right", "is-wrong");
    restartAnim(card, "swap");

    const box = $("#options");
    box.innerHTML = "";
    buildOptions(q).forEach((text, i) => {
      const btn = el("button", "option");
      btn.type = "button";
      btn.dataset.value = text;
      const mark = el("span", "option__mark");
      btn.append(el("span", "option__key", String(i + 1)), el("span", "option__text", text), mark);
      btn.addEventListener("click", () => answer(btn));
      box.append(btn);
    });
  }

  function useHint() {
    if (!game || game.mode !== "quiz" || game.answered) return;
    const q = game.questions[game.index];
    if (!q.english) return;
    game.hintUsed = true;
    $("#hintText").hidden = false;
    $("#hintBtn").disabled = true;
  }

  function answer(btn) {
    if (!game || game.mode !== "quiz" || game.answered) return;
    game.answered = true;
    const q = game.questions[game.index];
    const chosen = btn.dataset.value;
    const isRight = chosen === q.translation;
    const card = $("#questionCard");
    const fb = $("#feedback");

    $$("#options .option").forEach((b) => {
      b.disabled = true;
      const mark = b.querySelector(".option__mark");
      if (b.dataset.value === q.translation) { b.classList.add("is-correct"); mark.append(icon("i-check")); }
      else if (b === btn) { b.classList.add("is-wrong"); mark.append(icon("i-x")); }
      else b.classList.add("is-dim");
    });
    $("#hintBtn").disabled = true;
    if (q.english) $("#hintText").hidden = false; // після відповіді показуємо оригінал

    fb.innerHTML = "";
    if (isRight) {
      game.correct++;
      game.streak++;
      game.bestStreak = Math.max(game.bestStreak, game.streak);
      const bonus = game.streak >= STREAK_BONUS_FROM ? STREAK_BONUS : 0;
      const gained = (game.hintUsed ? POINTS_WITH_HINT : POINTS_CORRECT) + bonus;
      game.score += gained;
      card.classList.add("is-right");
      fb.className = "feedback is-correct";
      fb.append(icon("i-check"),
        document.createTextNode(bonus ? `Правильно! Серія ${game.streak}` : "Правильно!"),
        el("span", "plus", `+${gained}`));
      bump($("#qScore"));
    } else {
      game.streak = 0;
      game.mistakes.push({ ...q, chosen });
      restartAnim(card, "is-wrong");
      fb.className = "feedback is-wrong";
      fb.append(icon("i-x"), document.createTextNode(`Правильно: «${q.translation}»`));
    }
    $("#qScore").textContent = String(game.score);
    renderStreak();
    setProgress("#qProgressBar", "#qProgress", (game.index + 1) / game.questions.length);

    // кнопка «Далі» з таймером автопереходу
    const last = game.index + 1 >= game.questions.length;
    const delay = isRight ? DELAY_RIGHT : DELAY_WRONG;
    $("#nextLabel").textContent = last ? "Результати" : "Далі";
    const next = $("#nextBtn");
    next.hidden = false;
    const timer = $("#nextTimer");
    timer.style.setProperty("--t", delay + "ms");
    restartAnim(timer, "run");
    next.focus({ preventScroll: true });
    autoTimer = setTimeout(nextQuestion, delay);
  }

  function renderStreak() {
    const s = game ? game.streak : 0;
    const node = $("#qStreak");
    node.textContent = String(s);
    $("#qStreakWrap").classList.toggle("is-hot", s >= STREAK_BONUS_FROM);
    if (s > 0) bump(node);
  }

  function nextQuestion() {
    if (!game || game.mode !== "quiz" || !game.answered) return;
    clearAuto();
    if (game.index + 1 < game.questions.length) {
      game.index++;
      renderQuestion();
    } else {
      finish();
    }
  }

  // ==========================================================
  //   ФЛЕШ-КАРТКИ
  // ==========================================================
  function startCards() {
    const pool = poolFor(settings.category);
    const deck = shuffle(pool).slice(0, Math.min(ROUND_SIZE, pool.length));
    game = {
      mode: "cards",
      category: settings.category,
      total: deck.length,
      queue: deck.slice(),
      known: [],
      repeated: new Set(),
      repeats: 0,
      busy: false,
    };
    showScreen("cards");
    renderCard();
  }

  function renderCard() {
    const card = game.queue[0];
    const flip = $("#flipCard");
    flip.classList.remove("is-flipped", "leave-left", "leave-right");
    restartAnim(flip, "enter");
    setChip($("#cCategory"), card.category);
    $("#cWord").textContent = card.word;
    $("#cTranslation").textContent = card.translation;
    $("#cOrigin").textContent = card.english ? `en: ${card.english}` : "";
    $("#cKnown").textContent = `${game.known.length}/${game.total}`;
    $("#cLeft").textContent = String(game.queue.length);
    $("#cRepeats").textContent = String(game.repeats);
    setProgress("#cProgressBar", "#cProgress", game.known.length / game.total);
  }

  function flipCard() {
    if (!game || game.mode !== "cards" || game.busy) return;
    $("#flipCard").classList.toggle("is-flipped");
  }

  function cardAction(kind) {
    if (!game || game.mode !== "cards" || game.busy || !game.queue.length) return;
    const card = game.queue.shift();
    if (kind === "know") {
      game.known.push(card);
      bump($("#cKnown"));
    } else {
      // «Повторити»: картка повернеться в колоду через 2–3 позиції
      game.repeated.add(card);
      game.repeats++;
      const pos = Math.min(game.queue.length, 2 + Math.floor(Math.random() * 2));
      game.queue.splice(pos, 0, card);
    }
    game.busy = true;
    $("#flipCard").classList.add(kind === "know" ? "leave-right" : "leave-left");
    setTimeout(() => {
      if (!game || game.mode !== "cards") return;
      game.busy = false;
      if (!game.queue.length) finish();
      else renderCard();
    }, 300);
  }

  // ==========================================================
  //   РЕЗУЛЬТАТИ
  // ==========================================================
  function finish() {
    clearAuto();
    let score, correct, total, mistakes;
    if (game.mode === "quiz") {
      total = game.questions.length;
      correct = game.correct;
      score = game.score;
      mistakes = game.mistakes;
    } else {
      total = game.total;
      correct = game.known.filter((c) => !game.repeated.has(c)).length; // знав з першого разу
      score = correct * POINTS_CORRECT;
      mistakes = Array.from(game.repeated).concat(game.queue.filter((c) => !game.repeated.has(c)));
    }
    const percent = total ? Math.round((correct / total) * 100) : 0;

    // рекорд
    const all = readBest();
    const key = bestKey(game.mode, game.category);
    const prev = all[key];
    const isRecord = !prev || score > prev.score || (score === prev.score && percent > prev.percent);
    if (isRecord) {
      all[key] = { score, percent, date: new Date().toISOString() };
      writeBest(all);
    }
    const best = all[key];

    let title, verdict;
    if (percent === 100) { title = "Ідеально! Рівень senior"; verdict = "Жодної помилки — ти перекладаєш айтівську краще за тімліда."; }
    else if (percent >= 80) { title = "Чудовий результат!"; verdict = "Майже без багів. Ще трохи — і буде 100%."; }
    else if (percent >= 50) { title = "Непогано!"; verdict = "Половина слів уже в кишені. Переглянь розбір нижче й спробуй ще."; }
    else { title = "Треба ще трохи подебажити"; verdict = "Не страшно: переглянь слова нижче — наступний раунд піде краще."; }

    $("#rSubtitle").textContent = `${MODE_LABEL[game.mode]} · ${CATEGORY_LABEL[game.category]}` +
      (game.mode === "quiz" && game.bestStreak > 1 ? ` · найкраща серія ${game.bestStreak}` : "");
    $("#resultTitle").textContent = title;
    $("#rVerdict").textContent = verdict;
    $("#rScore").textContent = String(score);
    $("#rCorrect").textContent = `${correct}/${total}`;
    $("#rBest").textContent = game.mode === "quiz" ? String(best.score) : best.percent + "%";
    $("#rRecord").hidden = !(isRecord && prev);

    // кільце
    const bar = $("#rRingBar");
    bar.style.strokeDasharray = String(RING_LEN);
    bar.style.strokeDashoffset = String(RING_LEN);
    animate(0, percent, 1100, (v) => {
      bar.style.strokeDashoffset = String(RING_LEN * (1 - v / 100));
      $("#rPercent").textContent = Math.round(v) + "%";
    });

    // розбір помилок
    const list = $("#rMistakes");
    list.innerHTML = "";
    $("#rMistakesTitle").textContent = mistakes.length ? `Розбір помилок (${mistakes.length})` : "Розбір помилок";
    if (!mistakes.length) {
      const li = el("li", "review__empty");
      li.append(icon("i-check"), document.createTextNode("Помилок немає — так тримати!"));
      list.append(li);
    } else {
      mistakes.forEach((m, i) => {
        const li = el("li", "miss");
        li.style.animationDelay = (i * 0.05) + "s";
        li.append(el("span", "miss__word", m.word));
        li.append(el("span", "miss__tr", m.translation));
        li.append(el("span", "miss__en", m.english || "—"));
        if (m.chosen) li.append(el("span", "miss__yours", m.chosen));
        list.append(li);
      });
    }

    showScreen("results");
    if (percent >= CONFETTI_FROM) setTimeout(confetti, 350);
  }

  function animate(from, to, duration, cb) {
    if (reducedMotion()) { cb(to); return; }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      cb(from + (to - from) * (1 - Math.pow(1 - t, 3)));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---------- Конфетті (canvas, без бібліотек) ----------
  function confetti() {
    if (reducedMotion()) return;
    const canvas = $("#confetti");
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = (canvas.width = innerWidth * dpr);
    const H = (canvas.height = innerHeight * dpr);
    const colors = ["#22d3ee", "#818cf8", "#e879f9", "#34d399", "#fbbf24", "#ffffff"];
    const parts = Array.from({ length: 170 }, (_, i) => {
      const fromLeft = i % 2 === 0;
      return {
        x: fromLeft ? 0 : W,
        y: H * 0.75,
        vx: (fromLeft ? 1 : -1) * (6 + Math.random() * 10) * dpr,
        vy: -(12 + Math.random() * 12) * dpr,
        w: (6 + Math.random() * 6) * dpr,
        h: (8 + Math.random() * 8) * dpr,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.3,
        c: colors[i % colors.length],
      };
    });
    const t0 = performance.now();
    const tick = (now) => {
      const elapsed = now - t0;
      ctx.clearRect(0, 0, W, H);
      parts.forEach((p) => {
        p.vy += 0.42 * dpr;
        p.vx *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - elapsed / 3200);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
        ctx.restore();
      });
      if (elapsed < 3200) requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, W, H);
    };
    requestAnimationFrame(tick);
  }

  // ---------- Живий приклад у «редакторі» ----------
  const DEMO = [
    ["пофіксити баг", "виправити помилку"],
    ["задеплоїти фічу", "розгорнути нову функцію"],
    ["апрувнути реквест", "схвалити запит"],
    ["скинути фідбек", "надіслати відгук"],
    ["засетапити тул", "налаштувати інструмент"],
  ];
  function startDemo() {
    if (reducedMotion()) return;
    const box = $(".code");
    let i = 0;
    setInterval(() => {
      if (!$("#screen-start").classList.contains("is-active") || document.hidden) return;
      box.classList.add("is-swapping");
      setTimeout(() => {
        i = (i + 1) % DEMO.length;
        $("#demoSlang").textContent = `"${DEMO[i][0]}"`;
        $("#demoNormal").textContent = `"${DEMO[i][1]}"`;
        box.classList.remove("is-swapping");
      }, 320);
    }, 3000);
  }

  function startGame() {
    if (WORDS.length < 4) return;
    if (settings.mode === "quiz") startQuiz();
    else startCards();
  }

  // ==========================================================
  //   ПОДІЇ
  // ==========================================================
  function bindEvents() {
    $("#setupForm").addEventListener("change", (e) => {
      if (e.target.name === "category") settings.category = e.target.value;
      if (e.target.name === "mode") settings.mode = e.target.value;
      renderRecord();
    });
    $("#setupForm").addEventListener("submit", (e) => { e.preventDefault(); startGame(); });
    $$('[data-action="home"]').forEach((b) => b.addEventListener("click", goHome));

    $("#hintBtn").addEventListener("click", useHint);
    $("#nextBtn").addEventListener("click", nextQuestion);

    $("#flipCard").addEventListener("click", flipCard);
    $("#knowBtn").addEventListener("click", () => cardAction("know"));
    $("#repeatBtn").addEventListener("click", () => cardAction("repeat"));
    $("#finishCardsBtn").addEventListener("click", () => { if (game && !game.busy) finish(); });
    $("#againBtn").addEventListener("click", startGame);

    const active = () => (document.querySelector(".screen.is-active") || {}).id;

    document.addEventListener("keydown", (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || !game) return;
      const screen = active();
      const onButton = !!e.target.closest("button, a, input");

      if (screen === "screen-quiz") {
        if (/^[1-4]$/.test(e.key) && !game.answered) {
          const btn = $$("#options .option")[Number(e.key) - 1];
          if (btn) { e.preventDefault(); answer(btn); }
        } else if (e.key === "Enter" && game.answered && !onButton) {
          e.preventDefault();
          nextQuestion();
        } else if ((e.key === "h" || e.key === "H" || e.key === "р" || e.key === "Р") && !game.answered) {
          useHint();
        }
      }

      if (screen === "screen-cards") {
        if (e.key === " ") {
          // пробіл завжди перевертає картку (навіть якщо фокус на іншій кнопці)
          e.preventDefault();
          if (!e.repeat) flipCard();
        } else if (e.key === "ArrowRight") { e.preventDefault(); cardAction("know"); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); cardAction("repeat"); }
      }
    });
    // не даємо пробілу «натиснути» сфокусовану кнопку на екрані карток
    document.addEventListener("keyup", (e) => {
      if (e.key === " " && active() === "screen-cards") e.preventDefault();
    });
  }

  // ---------- Старт ----------
  function init() {
    bindEvents();
    WORDS = normalize(window.IT_SLANG_WORDS);
    if (WORDS.length < 4) {
      const n = $("#wordCount");
      n.textContent = "Не вдалося завантажити словник: перевір файл js/words.js.";
      n.classList.add("is-error");
      return;
    }
    updateWordCount();
    renderRecord();
    startDemo();
    $("#startBtn").disabled = false;
  }

  init();
})();
