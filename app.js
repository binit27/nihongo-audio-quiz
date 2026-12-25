// Nihongo Audio Quiz — listen to a Japanese word, pick its English meaning.
// Vanilla JS, no framework, no build step. Data from data/vocab.js + data/audio-map.js.
(function () {
  "use strict";

  const C = window.NihongoCore;
  const VOCAB = window.MINNA_VOCAB;
  const AUDIO_MAP = window.MINNA_AUDIO || {};
  const WK = window.wanakana || null;

  const app = document.getElementById("app");
  const levelBar = document.getElementById("levelbar");

  if (!C || !VOCAB) {
    if (app) {
      app.textContent = "Could not load quiz data. Make sure data/vocab.js, data/audio-map.js, core.js and app.js are all present.";
    }
    return;
  }

  const index = C.buildIndex(VOCAB);

  // ---------------------------------------------------------------- storage ---
  const STORE_KEY = "nihongo-audio:v1";
  const AUTO_ADVANCE_MS = 1100;

  function freshStore() {
    return {
      version: 1,
      level: "N5",
      settings: { fx: true, slow: false },
      best: {},
      weak: { N5: {}, N4: {} },
      saved: { N5: {}, N4: {} },
      last: {},
      optOrder: {}
    };
  }

  function loadStore() {
    const base = freshStore();
    try {
      const raw = window.localStorage.getItem(STORE_KEY);
      if (!raw) return base;
      const p = JSON.parse(raw);
      if (!p || p.version !== 1) return base;
      if (p.level === "N4" || p.level === "N5") base.level = p.level;
      if (p.settings) {
        base.settings.fx = p.settings.fx !== false;
        base.settings.slow = !!p.settings.slow;
      }
      if (p.best && typeof p.best === "object") base.best = p.best;
      if (p.weak && typeof p.weak === "object") {
        base.weak.N5 = p.weak.N5 && typeof p.weak.N5 === "object" ? p.weak.N5 : {};
        base.weak.N4 = p.weak.N4 && typeof p.weak.N4 === "object" ? p.weak.N4 : {};
      }
      if (p.saved && typeof p.saved === "object") {
        base.saved.N5 = p.saved.N5 && typeof p.saved.N5 === "object" ? p.saved.N5 : {};
        base.saved.N4 = p.saved.N4 && typeof p.saved.N4 === "object" ? p.saved.N4 : {};
      }
      if (p.last && typeof p.last === "object") base.last = p.last;
      if (p.optOrder && typeof p.optOrder === "object") base.optOrder = p.optOrder;
    } catch (e) {
      /* corrupt or blocked storage: start fresh */
    }
    return base;
  }

  function save() {
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch (e) {
      /* storage unavailable (private mode / quota) — quiz still works */
    }
  }

  const store = loadStore();

  // ------------------------------------------------------------- dom helpers ---
  const SVG_NS = "http://www.w3.org/2000/svg";

  function append(node, children) {
    for (const c of children) {
      if (c == null || c === false) continue;
      if (Array.isArray(c)) append(node, c);
      else if (c.nodeType) node.appendChild(c);
      else node.appendChild(document.createTextNode(String(c)));
    }
  }

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value == null || value === false) continue;
        if (key === "class") node.className = value;
        else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
        else if (value === true) node.setAttribute(key, "");
        else node.setAttribute(key, String(value));
      }
    }
    append(node, children);
    return node;
  }

  function svgIcon(name) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "icon");

    function path(d, extra) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      if (extra) for (const k of Object.keys(extra)) p.setAttribute(k, extra[k]);
      svg.appendChild(p);
    }

    if (name === "speaker" || name === "speaker-sm") {
      path("M11 5 6 9H3v6h3l5 4V5Z", { fill: "currentColor", stroke: "none" });
      path("M15.5 8.5a5 5 0 0 1 0 7");
      path("M18.5 5.5a9 9 0 0 1 0 13");
    } else if (name === "back") {
      path("M15 18l-6-6 6-6");
    } else if (name === "bookmark") {
      path("M6.5 3.5h11a1 1 0 0 1 1 1V21l-6.5-4.3L5.5 21V4.5a1 1 0 0 1 1-1Z");
    }
    return svg;
  }

  // Four-bar "voice line" that animates while its entry's audio is playing.
  function voiceLineIcon(entryId) {
    return h("span", { class: "voice-line", "data-entry": entryId, "aria-hidden": "true" },
      h("i", null), h("i", null), h("i", null), h("i", null)
    );
  }

  function range(a, b) {
    const out = [];
    for (let i = a; i <= b; i++) out.push(i);
    return out;
  }

  // ------------------------------------------------------------------ audio ---
  const player = new Audio();
  player.preload = "auto";
  let preloadAudio = null;
  let playSeq = 0;
  let activeEntryId = null;
  let playingId = null;

  // Toggle the animated state on every voice-line icon matching the entry that is sounding.
  function syncVoiceLines() {
    const nodes = document.querySelectorAll(".voice-line");
    for (const n of nodes) {
      n.classList.toggle("is-playing", !!playingId && n.dataset.entry === playingId);
    }
  }

  function setPlaying(id) {
    playingId = id || null;
    syncVoiceLines();
  }

  player.addEventListener("play", function () { setPlaying(activeEntryId); });
  player.addEventListener("ended", function () { setPlaying(null); });
  player.addEventListener("error", function () { setPlaying(null); });
  player.addEventListener("pause", function () { if (player.paused) setPlaying(null); });

  function audioUrl(entry) {
    return AUDIO_MAP[entry.reading] || null;
  }

  function stopSpeech() {
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch (e) {}
  }

  function speakFallback(entry) {
    try {
      if (!("speechSynthesis" in window)) return;
      const u = new SpeechSynthesisUtterance(entry.reading);
      u.lang = "ja-JP";
      u.rate = store.settings.slow ? 0.75 : 0.9;
      const voices = window.speechSynthesis.getVoices() || [];
      const ja = voices.find(function (v) { return /^ja([-_]|$)/i.test(v.lang || ""); });
      if (ja) u.voice = ja;
      u.onstart = function () { setPlaying(entry.id); };
      u.onend = function () { if (activeEntryId === entry.id) setPlaying(null); };
      u.onerror = u.onend;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function playEntry(entry) {
    if (!entry) return;
    const seq = ++playSeq;
    activeEntryId = entry.id;
    stopSpeech();
    const url = audioUrl(entry);
    if (!url) {
      speakFallback(entry);
      return;
    }
    try {
      player.pause();
      player.src = url;
      player.playbackRate = store.settings.slow ? 0.8 : 1;
      player.currentTime = 0;
      const p = player.play();
      if (p && typeof p.catch === "function") {
        p.catch(function (err) {
          if (err && err.name === "AbortError") return; // interrupted by a newer play
          if (seq !== playSeq) return;
          playSeq++;
          speakFallback(entry);
        });
      }
    } catch (e) {
      speakFallback(entry);
    }
  }

  function preloadEntry(entry) {
    if (!entry) return;
    const url = audioUrl(entry);
    if (!url) return;
    try {
      preloadAudio = new Audio();
      preloadAudio.preload = "auto";
      preloadAudio.src = url;
    } catch (e) {}
  }

  function stopAudio() {
    playSeq++;
    activeEntryId = null;
    setPlaying(null);
    try {
      player.pause();
    } catch (e) {}
    stopSpeech();
  }

  // Tiny WebAudio chimes for correct / wrong feedback.
  let actx = null;
  function tone(kind) {
    if (!store.settings.fx) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      actx = actx || new AC();
      if (actx.state === "suspended") actx.resume();
      const now = actx.currentTime;
      const notes = kind === "correct" ? [660, 880] : [233, 175];
      notes.forEach(function (f, i) {
        const osc = actx.createOscillator();
        const gain = actx.createGain();
        osc.type = kind === "correct" ? "sine" : "triangle";
        osc.frequency.value = f;
        const t = now + i * 0.09;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(kind === "correct" ? 0.11 : 0.09, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        osc.connect(gain).connect(actx.destination);
        osc.start(t);
        osc.stop(t + 0.2);
      });
    } catch (e) {}
  }

  function toRomaji(kana) {
    if (!WK || !kana) return "";
    try {
      return WK.toRomaji(kana, { convertLongVowelMark: false }) || "";
    } catch (e) {
      return "";
    }
  }

  // ---------------------------------------------------------------- session ---
  let view = "home"; // "home" | "quiz" | "results"
  let session = null;
  let lastResult = null;
  let selectedLesson = null; // lesson tile opened on the home screen (preview panel)

  function clearTimer() {
    if (session && session.autoTimer) {
      clearTimeout(session.autoTimer);
      session.autoTimer = null;
    }
  }

  function idsForLevel(map) {
    const lo = store.level === "N5" ? 1 : 26;
    const hi = store.level === "N5" ? 25 : 50;
    return Object.keys(map || {}).filter(function (id) {
      const e = index.byId.get(id);
      return e && e.lesson >= lo && e.lesson <= hi;
    });
  }

  function weakIdsForLevel() {
    return idsForLevel(store.weak[store.level]);
  }

  function savedIdsForLevel() {
    return idsForLevel(store.saved[store.level]);
  }

  function isSaved(id) {
    return !!(store.saved[store.level] && store.saved[store.level][id]);
  }

  function toggleSaved(entry) {
    const map = store.saved[store.level];
    if (map[entry.id]) delete map[entry.id];
    else map[entry.id] = true;
    save();
    return !!map[entry.id];
  }

  function startSession(opts) {
    clearTimer();
    stopAudio();
    const weakIds = opts.mode === "weak" ? weakIdsForLevel() : [];
    const savedIds = opts.mode === "saved" ? savedIdsForLevel() : [];
    const s = C.buildSession(index, {
      level: store.level,
      mode: opts.mode,
      lesson: opts.lesson,
      weakIds: weakIds,
      savedIds: savedIds,
      prevOrders: store.optOrder
    });
    if (!s) {
      view = "home";
      render();
      return;
    }
    session = s;
    session.current = null;
    session.autoTimer = null;
    session.answered = false;
    session.chosen = -1;
    session.canContinue = false;
    view = "quiz";
    nextQuestion();
  }

  function nextQuestion() {
    if (!session) return;
    clearTimer();
    if (!session.queue.length) {
      finishSession();
      return;
    }
    session.current = session.queue.shift();
    if (session.current.needsReshuffle) {
      // Retry of a missed word: fresh option order so the layout gives no clue.
      session.current.question = C.reshuffleQuestion(
        session.current.question,
        Math.random,
        store.optOrder[session.current.entry.id]
      );
      session.current.needsReshuffle = false;
    }
    session.answered = false;
    session.chosen = -1;
    session.canContinue = false;
    // Remember the layout this word is shown with, so its next appearance is shuffled.
    store.optOrder[session.current.entry.id] = C.orderSignature(session.current.question.options);
    save();
    renderQuiz();
    playEntry(session.current.entry);
    preloadEntry(session.queue[0] && session.queue[0].entry);
  }

  function answer(optIndex) {
    if (view !== "quiz" || !session || !session.current || session.answered) return;
    const item = session.current;
    const q = item.question;
    if (!q.options[optIndex]) return;

    session.answered = true;
    session.chosen = optIndex;
    const correct = optIndex === q.correctIndex;

    if (correct) {
      tone("correct");
      item.done = true;
      renderQuiz();
      session.autoTimer = setTimeout(function () {
        if (session) session.autoTimer = null;
        nextQuestion();
      }, AUTO_ADVANCE_MS);
    } else {
      tone("wrong");
      session.misses++;
      item.misses++;
      if (item.misses >= C.MAX_MISSES_PER_WORD) item.done = true;
      else {
        // Comes back at the end of the round; reshuffled when it is shown again
        // (the reveal on screen keeps the layout the learner just answered).
        item.needsReshuffle = true;
        session.queue.push(item);
      }
      session.canContinue = true;
      renderQuiz();
    }
  }

  function continueQuiz() {
    if (view !== "quiz" || !session || !session.answered) return;
    clearTimer();
    nextQuestion();
  }

  function scopeKey(s) {
    return s.level + ":" + (s.mode === "lesson" ? "lesson" + s.lesson : s.mode);
  }

  function finishSession() {
    if (!session) return;
    clearTimer();
    stopAudio();
    const s = session;
    const total = s.items.length;
    const misses = s.misses;
    const accuracy = Math.round((100 * total) / (total + misses));
    const firstTry = s.items.filter(function (i) { return i.misses === 0; }).length;
    const missed = s.items.filter(function (i) { return i.misses > 0; });

    const key = scopeKey(s);
    const prev = store.best[key];
    if (!prev) store.best[key] = { pct: accuracy, plays: 1 };
    else {
      prev.plays = (prev.plays || 0) + 1;
      if (accuracy > prev.pct) prev.pct = accuracy;
    }
    store.last[s.level] = s.mode === "lesson" ? String(s.lesson) : s.mode;

    const weak = store.weak[s.level];
    for (const it of s.items) {
      if (it.misses === 0) delete weak[it.entry.id];
      else weak[it.entry.id] = Math.min((weak[it.entry.id] || 0) + 1, 99);
    }

    lastResult = {
      level: s.level,
      mode: s.mode,
      lesson: s.lesson,
      total: total,
      misses: misses,
      accuracy: accuracy,
      firstTry: firstTry,
      missed: missed
    };
    session = null;
    save();
    view = "results";
    renderResults();
  }

  // ----------------------------------------------------------------- render ---
  function renderLevelBar() {
    levelBar.replaceChildren(
      h("div", { class: "levels", role: "group", "aria-label": "JLPT level" },
        ["N5", "N4"].map(function (lv) {
          return h("button", {
            type: "button",
            class: "level-btn" + (store.level === lv ? " active" : ""),
            "aria-pressed": store.level === lv ? "true" : "false",
            onclick: function () { setLevel(lv); }
          }, lv, h("small", null, lv === "N5" ? "1–25" : "26–50"));
        })
      )
    );
  }

  function setLevel(lv) {
    if (store.level === lv && view === "home") return;
    clearTimer();
    stopAudio();
    session = null;
    store.level = lv;
    selectedLesson = null;
    save();
    view = "home";
    render();
  }

  function badgeFor(key) {
    const prev = store.best[key];
    return prev ? h("span", { class: "badge" }, prev.pct + "%") : null;
  }

  function actionCard(opts) {
    return h("button", {
      type: "button",
      class: "action-card " + opts.kind,
      disabled: opts.disabled || null,
      onclick: opts.onclick
    },
      h("span", { class: "action-title" }, opts.title),
      h("span", { class: "action-sub" }, opts.sub),
      opts.badge
    );
  }

  // Bookmark toggle for "My words": compact icon in the quiz top bar / results rows,
  // labeled button on the reveal card. All copies for one entry stay in sync.
  function paintBookmark(btn, entry, on) {
    const compact = btn.dataset.compact === "1";
    btn.className = (compact ? "icon-btn bookmark" : "save-btn") + (on ? " saved" : "");
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", (on ? "Remove " : "Save ") + entry.reading + (on ? " from My words" : " to My words"));
    if (compact) btn.replaceChildren(svgIcon("bookmark"));
    else btn.replaceChildren(svgIcon("bookmark"), h("span", { class: "save-label" }, on ? "Saved to My words" : "Save to My words"));
  }

  function bookmarkButton(entry, opts) {
    const btn = h("button", {
      type: "button",
      "data-bookmark": entry.id,
      "data-compact": opts && opts.compact ? "1" : "0",
      onclick: function () {
        const on = toggleSaved(entry);
        const all = document.querySelectorAll("[data-bookmark]");
        for (const b of all) if (b.dataset.bookmark === entry.id) paintBookmark(b, entry, on);
      }
    });
    paintBookmark(btn, entry, isSaved(entry.id));
    return btn;
  }

  // Keep the My words practice card in step with ticks made in the lesson preview.
  function updateSavedCard() {
    const card = document.querySelector(".action-card.saved");
    if (!card) return;
    const ids = savedIdsForLevel();
    const sub = card.querySelector(".action-sub");
    if (sub) sub.textContent = ids.length ? ids.length + " saved word" + (ids.length === 1 ? "" : "s") : "Bookmark words as you drill";
    card.disabled = ids.length === 0;
  }

  // Preview of one lesson's words, shown under the lesson grid once a tile is clicked.
  // Ticking a word keeps it in My words; the quiz round always uses every word in the lesson.
  function lessonPreview(n) {
    const entries = index.lessons[n];
    const rows = entries.map(function (entry) {
      const saved = isSaved(entry.id);
      return h("label", { class: "word-row" + (saved ? " saved" : "") },
        h("input", {
          type: "checkbox",
          class: "word-check",
          "data-word": entry.id,
          checked: saved ? true : null,
          onchange: function (e) {
            const on = toggleSaved(entry);
            const row = e.target.closest ? e.target.closest(".word-row") : null;
            if (row) row.classList.toggle("saved", on);
            updateSavedCard();
          }
        }),
        h("span", { class: "word-kana", lang: "ja" }, entry.reading),
        entry.display ? h("span", { class: "word-kanji", lang: "ja" }, entry.display) : null,
        h("span", { class: "word-en" }, entry.english)
      );
    });

    return h("section", { class: "lesson-preview", id: "lesson-preview", "aria-label": "Lesson " + n + " words" },
      h("div", { class: "lp-head" },
        h("div", { class: "lp-titles" },
          h("h3", { class: "lp-title" }, "Lesson " + n),
          h("span", { class: "muted lp-count" }, entries.length + " words · all included")
        ),
        h("button", {
          type: "button", class: "icon-btn lp-close", "aria-label": "Close lesson preview",
          onclick: function () { selectedLesson = null; render(); }
        }, "×")
      ),
      h("div", { class: "word-list" }, rows),
      h("div", { class: "lp-foot" },
        h("p", { class: "lp-hint" }, "Tick a word to keep it in My words."),
        h("button", {
          type: "button", class: "btn primary lp-start",
          onclick: function () { startSession({ mode: "lesson", lesson: n }); }
        }, "Start quiz")
      )
    );
  }

  function renderHome() {
    clearTimer();
    session = null;
    const level = store.level;
    const lessons = level === "N5" ? range(1, 25) : range(26, 50);
    const mixedCount = index.levels[level].length;
    const weakIds = weakIdsForLevel();
    const savedIds = savedIdsForLevel();

    const totalWords = index.levels[level].length;

    const actions = h("div", { class: "actions" },
      actionCard({
        kind: "mixed",
        title: "Mixed",
        sub: "All " + level + " words · " + mixedCount,
        badge: badgeFor(level + ":mixed"),
        onclick: function () { startSession({ mode: "mixed" }); }
      }),
      actionCard({
        kind: "weak",
        title: "Weak words",
        sub: weakIds.length ? weakIds.length + " word" + (weakIds.length === 1 ? "" : "s") + " to review" : "Nothing to review yet",
        badge: badgeFor(level + ":weak"),
        disabled: weakIds.length === 0,
        onclick: function () { startSession({ mode: "weak" }); }
      }),
      actionCard({
        kind: "saved",
        title: "My words",
        sub: savedIds.length ? savedIds.length + " saved word" + (savedIds.length === 1 ? "" : "s") : "Bookmark words as you drill",
        badge: badgeFor(level + ":saved"),
        disabled: savedIds.length === 0,
        onclick: function () { startSession({ mode: "saved" }); }
      })
    );

    const grid = h("div", { class: "lesson-grid" }, lessons.map(function (n) {
      const count = index.lessons[n].length;
      const prev = store.best[level + ":lesson" + n];
      const isLast = store.last[level] === String(n);
      const isSelected = selectedLesson === n;
      return h("button", {
        type: "button",
        class: "lesson-card" + (isLast ? " last" : "") + (isSelected ? " selected" : ""),
        "aria-expanded": isSelected ? "true" : "false",
        "aria-controls": "lesson-preview",
        "aria-label": "Lesson " + n + ", " + count + " words" + (prev ? ", best " + prev.pct + "%" : ""),
        onclick: function () { selectedLesson = selectedLesson === n ? null : n; render(); }
      },
        h("span", { class: "lesson-num" }, String(n)),
        prev ? h("span", { class: "badge" }, prev.pct + "%") : null
      );
    }));

    const settings = h("div", { class: "settings" },
      h("label", { class: "toggle" },
        h("input", {
          type: "checkbox",
          checked: store.settings.fx ? true : null,
          onchange: function (e) { store.settings.fx = e.target.checked; save(); }
        }),
        h("span", null, "Sound effects")
      ),
      h("label", { class: "toggle" },
        h("input", {
          type: "checkbox",
          checked: store.settings.slow ? true : null,
          onchange: function (e) { store.settings.slow = e.target.checked; save(); }
        }),
        h("span", null, "Slower audio (0.8×)")
      )
    );

    app.replaceChildren(
      h("section", { class: "intro" },
        h("h2", null, "Hear it. Pick the meaning."),
        h("p", null, "Listen to a " + level + " word and pick its meaning. Missed words come back before the round ends.")
      ),
      h("div", { class: "section-head" }, h("h3", null, "Practice")),
      actions,
      h("div", { class: "section-head" },
        h("h3", null, "Lessons"),
        h("span", { class: "muted" }, lessons[0] + "–" + lessons[lessons.length - 1] + " · " + totalWords + " words")
      ),
      grid,
      selectedLesson != null && index.lessons[selectedLesson] && lessons.indexOf(selectedLesson) !== -1
        ? lessonPreview(selectedLesson)
        : null,
      settings,
      h("footer", { class: "foot" }, "Minna no Nihongo I & II · personal study")
    );

    const preview = document.getElementById("lesson-preview");
    if (preview && typeof preview.scrollIntoView === "function") {
      try { preview.scrollIntoView({ block: "nearest" }); } catch (e) {}
    }
  }

  function modeLabel(s) {
    return s.mode === "lesson" ? "Lesson " + s.lesson
      : s.mode === "mixed" ? "Mixed"
      : s.mode === "saved" ? "My words"
      : "Weak words";
  }

  function renderQuiz() {
    if (!session || !session.current) return;
    const item = session.current;
    const q = item.question;
    const entry = item.entry;
    const answered = session.answered;
    const resolved = session.items.filter(function (i) { return i.done; }).length;
    const totalItems = session.items.length;
    const good = answered && session.chosen === q.correctIndex;

    const top = h("div", { class: "quiz-top" },
      h("button", {
        type: "button",
        class: "btn ghost icon-only",
        "aria-label": "Back to lessons",
        onclick: function () { clearTimer(); stopAudio(); session = null; view = "home"; render(); }
      }, svgIcon("back")),
      h("div", { class: "progress-wrap" },
        h("div", { class: "progress-label" },
          h("span", null, "Word " + Math.min(resolved + 1, totalItems) + " of " + totalItems),
          h("span", { class: "muted" }, session.level + " · " + modeLabel(session))
        ),
        h("div", {
          class: "bar", role: "progressbar",
          "aria-valuemin": "0", "aria-valuemax": String(totalItems), "aria-valuenow": String(resolved),
          "aria-label": "Words finished"
        }, h("span", { style: "width:" + Math.round((resolved / totalItems) * 100) + "%" }))
      ),
      bookmarkButton(entry, { compact: true })
    );

    const options = q.options.map(function (opt, i) {
      let cls = "option";
      if (answered) {
        if (i === q.correctIndex) cls += " correct";
        else if (i === session.chosen) cls += " wrong";
        else cls += " dim";
      }
      return h("button", {
        type: "button",
        class: cls,
        disabled: answered ? true : null,
        onclick: function () { answer(i); }
      },
        h("span", { class: "key", "aria-hidden": "true" }, String(i + 1)),
        h("span", { class: "opt-text" }, opt.text)
      );
    });

    // On a correct answer the reading moves up into the prompt section, right under
    // the replay button. On a miss it stays hidden until the reveal below.
    // The "R replay" key hint is desktop-only (hidden on touch devices via CSS).
    const kbdHint = h("span", { class: "kbd-hint" }, h("kbd", null, "R"), " replay");
    const promptInfo = good
      ? h("div", { class: "prompt-word", role: "status" },
          h("div", { class: "prompt-kana", lang: "ja" }, entry.reading),
          kbdHint
        )
      : h("p", { class: "replay-hint" }, "Hear the word — pick its meaning", kbdHint);

    let reveal = null;
    let cont = null;
    if (answered) {
      const romaji = toRomaji(entry.reading);
      const headBits = [];
      if (!good) headBits.push(h("div", { class: "reveal-kana", lang: "ja" }, entry.reading));
      const subBits = [];
      if (entry.display) subBits.push(h("span", { class: "reveal-kanji", lang: "ja" }, entry.display));
      if (romaji) subBits.push(h("span", { class: "romaji" }, romaji));
      if (subBits.length) headBits.push(h("div", { class: "reveal-sub" }, subBits));

      reveal = h("div", { class: "reveal", role: "status" },
        h("div", { class: "reveal-head" },
          h("div", { class: "reveal-main" }, headBits),
          h("button", {
            type: "button", class: "icon-btn", "aria-label": "Play audio again",
            onclick: function () { playEntry(entry); }
          }, voiceLineIcon(entry.id))
        ),
        h("div", { class: "reveal-en" }, entry.english),
        entry.note ? h("div", { class: "reveal-note" }, entry.note) : null,
        !good
          ? h("div", { class: "wrong-note" },
              item.done
                ? "Not quite — let's move on and review it at the end."
                : "Not quite — this word will come back before the round ends.")
          : null,
        bookmarkButton(entry)
      );
      if (!good) {
        cont = h("button", {
          type: "button", class: "btn primary wide continue", onclick: continueQuiz
        }, "Continue", h("kbd", null, "↵"));
      }
    }

    const card = h("section", { class: "qcard", "aria-label": "Question" },
      h("div", { class: "prompt" },
        h("button", {
          type: "button", class: "replay", "aria-label": "Replay audio",
          onclick: function () { playEntry(entry); }
        }, voiceLineIcon(entry.id)),
        promptInfo
      ),
      h("div", { class: "options" }, options),
      reveal
    );

    app.replaceChildren(h("div", { class: "quiz" }, top, card, cont));
    syncVoiceLines();
    if (cont) {
      try { cont.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function renderResults() {
    const r = lastResult;
    if (!r) {
      view = "home";
      renderHome();
      return;
    }
    const pct = r.accuracy;
    const scopeName = r.mode === "lesson" ? "Lesson " + r.lesson
      : r.mode === "mixed" ? "Mixed " + r.level
      : r.mode === "saved" ? "My words · " + r.level
      : "Weak words · " + r.level;
    const headline = pct === 100 ? "Perfect round" : pct >= 80 ? "Nice work" : pct >= 60 ? "Getting there" : "Keep drilling";

    const missed = h("div", { class: "missed" }, r.missed.map(function (it) {
      return h("div", { class: "miss-row" },
        h("div", { class: "miss-main" },
          h("span", { class: "miss-kana", lang: "ja" }, it.entry.reading),
          it.entry.display ? h("span", { class: "miss-kanji", lang: "ja" }, it.entry.display) : null,
          h("span", { class: "miss-en" }, it.entry.english)
        ),
        h("div", { class: "miss-actions" },
          bookmarkButton(it.entry, { compact: true }),
          h("button", {
            type: "button", class: "icon-btn",
            "aria-label": "Replay " + it.entry.reading,
            onclick: function () { playEntry(it.entry); }
          }, voiceLineIcon(it.entry.id))
        )
      );
    }));

    app.replaceChildren(
      h("section", { class: "results" },
        h("div", { class: "res-head" },
          h("div", { class: "res-score", "aria-label": "Accuracy " + pct + " percent" }, String(pct), h("small", null, "%")),
          h("div", null,
            h("h2", null, headline),
            h("p", { class: "muted" },
              scopeName + " · " + r.firstTry + "/" + r.total + " first try" +
              (r.misses ? " · " + r.misses + " miss" + (r.misses === 1 ? "" : "es") : "")
            )
          )
        ),
        r.missed.length
          ? h("div", { class: "res-block" }, h("h3", null, "Words to review"), missed)
          : h("p", { class: "res-perfect" }, "Nothing missed — every word landed on the first try."),
        h("div", { class: "res-actions" },
          h("button", {
            type: "button", class: "btn primary",
            onclick: function () { startSession({ mode: r.mode, lesson: r.lesson }); }
          }, "Try again"),
          h("button", {
            type: "button", class: "btn secondary",
            onclick: function () { view = "home"; session = null; render(); }
          }, "All lessons")
        )
      )
    );
    syncVoiceLines();
  }

  function render() {
    renderLevelBar();
    if (view === "quiz") renderQuiz();
    else if (view === "results") renderResults();
    else renderHome();
  }

  // --------------------------------------------------------------- keyboard ---
  document.addEventListener("keydown", function (e) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (view !== "quiz" || !session || !session.current) return;

    if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      playEntry(session.current.entry);
      return;
    }
    if (!session.answered) {
      const n = Number(e.key);
      if (n >= 1 && n <= 4) {
        e.preventDefault();
        answer(n - 1);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimer();
      nextQuestion();
    }
  });

  // ------------------------------------------------------------------- boot ---
  render();

  if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(function () {});
    });
  }
})();
