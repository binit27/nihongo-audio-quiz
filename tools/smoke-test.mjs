// End-to-end UI smoke test in jsdom. Run: node tools/smoke-test.mjs
// Drives the real index.html + app.js with stubbed Audio / speechSynthesis / AudioContext.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const STORE_KEY = "nihongo-audio:v1";

function evalWindowFile(file, name) {
  const win = {};
  new Function("window", readFileSync(join(root, file), "utf8"))(win);
  return win[name];
}

const vocab = evalWindowFile("data/vocab.js", "MINNA_VOCAB");
const audioMap = evalWindowFile("data/audio-map.js", "MINNA_AUDIO");
const lesson1 = vocab.lessons[1].entries.map(function (e) {
  return { reading: e.kana[0], english: e.english };
});

// Inline every <script src> so jsdom runs the real app synchronously.
const html = readFileSync(join(root, "index.html"), "utf8");
const inlined = html.replace(/<script\s+src="([^"]+)"\s*><\/script>/g, function (_m, src) {
  const code = readFileSync(join(root, src.split("?")[0]), "utf8");
  if (code.toLowerCase().includes("</script")) throw new Error("script contains </script>: " + src);
  return "<script>\n" + code + "\n</script>";
});
if (/<script\s+src=/.test(inlined)) throw new Error("failed to inline all scripts from index.html");

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) passed++;
  else {
    failed++;
    console.error("FAIL:", msg);
  }
}

const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

// Shared instrumentation filled by the stubs in beforeParse.
const played = [];
const audios = [];
const spoken = [];

const dom = new JSDOM(inlined, {
  runScripts: "dangerously",
  url: "https://quiz.test/",
  pretendToBeVisual: true,
  beforeParse: function (win) {
    // Shrink the 1100 ms auto-advance so the test runs fast.
    const realSetTimeout = win.setTimeout.bind(win);
    win.setTimeout = function (fn, ms) {
      const rest = Array.prototype.slice.call(arguments, 2);
      const delay = typeof ms === "number" && ms >= 500 ? 25 : ms;
      return realSetTimeout.apply(null, [fn, delay].concat(rest));
    };

    class FakeAudio {
      constructor() {
        this._src = "";
        this.currentTime = 0;
        this.playbackRate = 1;
        this.preload = "";
        this.paused = true;
        this._listeners = {};
        audios.push(this);
      }
      addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
      removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter(function (f) { return f !== fn; }); }
      _emit(type) { (this._listeners[type] || []).slice().forEach(function (fn) { fn.call(this, { type: type }); }, this); }
      get src() { return this._src; }
      set src(v) { this._src = String(v); }
      play() {
        this.paused = false;
        played.push(this._src);
        this._emit("play");
        return Promise.resolve();
      }
      pause() {
        if (this.paused) return;
        this.paused = true;
        this._emit("pause");
      }
    }
    win.Audio = FakeAudio;

    win.speechSynthesis = {
      getVoices: function () { return [{ lang: "ja-JP", name: "Fake Nanami" }]; },
      speak: function (u) { spoken.push(u.text); },
      cancel: function () {}
    };
    win.SpeechSynthesisUtterance = class {
      constructor(text) { this.text = text; this.lang = ""; this.rate = 1; }
    };

    win.AudioContext = class {
      constructor() { this.state = "running"; this.currentTime = 0; this.destination = {}; }
      resume() { return Promise.resolve(); }
      createOscillator() {
        return {
          type: "sine",
          frequency: { value: 0 },
          connect: function (t) { return t; },
          start: function () {},
          stop: function () {}
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime: function () {}, exponentialRampToValueAtTime: function () {} },
          connect: function (t) { return t; }
        };
      }
    };
  }
});

const win = dom.window;
const doc = win.document;
const $ = function (sel) { return doc.querySelector(sel); };
const $$ = function (sel) { return Array.prototype.slice.call(doc.querySelectorAll(sel)); };
function key(k) {
  doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
}
function store() {
  return JSON.parse(win.localStorage.getItem(STORE_KEY) || "null");
}
function optionTexts() {
  return $$(".option .opt-text").map(function (n) { return n.textContent; });
}
// Which option index is the right answer, deduced from the clip that actually played.
function correctIndices() {
  const texts = optionTexts();
  const src = played[played.length - 1];
  const cands = lesson1.filter(function (e) { return audioMap[e.reading] === src; });
  const out = [];
  texts.forEach(function (t, i) {
    if (cands.some(function (e) { return e.english === t; })) out.push(i);
  });
  return { out: out, texts: texts, src: src };
}

async function main() {
  // ---------------------------------------------------------------- boot ---
  ok(!!$(".lesson-grid"), "home renders the lesson grid");
  ok($$(".lesson-card").length === 25, "N5 shows 25 lesson cards");
  ok($(".lesson-card .lesson-num").textContent === "1", "first lesson card is lesson 1");
  ok($(".action-card.weak").disabled === true, "weak words disabled on fresh store");
  ok($(".action-card.mixed .action-sub").textContent.includes("858"), "mixed card shows 858 N5 words");
  ok(!!$(".action-card.saved"), "home has a My words section");
  ok($(".action-card.saved").disabled === true, "My words disabled on fresh store");
  ok($(".action-card.saved .action-sub").textContent.includes("Bookmark"), "My words explains how to add words");

  // ------------------------------- lesson tile opens the word preview ----
  $$(".lesson-card")[0].click();
  ok(!!$(".lesson-preview"), "clicking a lesson tile opens the word preview");
  ok(!$(".qcard"), "opening the preview does not start the quiz yet");
  ok($$(".lesson-preview .word-row").length === lesson1.length, "preview lists every word of lesson 1");
  ok($$(".lesson-preview .word-check").length === lesson1.length, "preview has a tick box per word");
  ok($$(".lesson-preview .word-check:checked").length === 0, "no words ticked on a fresh store");
  ok($$(".lesson-card")[0].classList.contains("selected"), "selected lesson tile is highlighted");
  ok($$(".lesson-card")[0].getAttribute("aria-expanded") === "true", "tile reports expanded state");
  ok(!!$(".lesson-preview .lp-hint") && $(".lesson-preview .lp-hint").textContent.includes("My words"), "preview explains the ticks");
  ok(!!$(".lesson-preview .lp-start"), "preview has a Start quiz button");

  // Tick = keep in My words (live-updates the My words card); untick removes it.
  $$(".lesson-preview .word-check")[0].click();
  ok(Object.keys(store().saved.N5).length === 1, "ticking a preview row keeps that word in My words");
  ok($(".action-card.saved").disabled === false, "My words card enables live when a word is ticked");
  ok($(".action-card.saved .action-sub").textContent.includes("1 saved word"), "My words card count updates live");
  ok($$(".lesson-preview .word-row")[0].classList.contains("saved"), "ticked row is marked saved");
  $$(".lesson-preview .word-check")[0].click();
  ok(Object.keys(store().saved.N5).length === 0, "unticking removes the word from My words");
  ok($(".action-card.saved").disabled === true, "My words card disables again");
  ok($$(".lesson-preview .word-check:checked").length === 0, "unticked box is unchecked");

  $(".lp-close").click();
  ok(!$(".lesson-preview"), "preview closes with its close button");
  $$(".lesson-card")[0].click();
  ok(!!$(".lesson-preview"), "preview reopens");
  $$(".lesson-card")[0].click();
  ok(!$(".lesson-preview"), "clicking the selected tile again closes the preview");
  $$(".lesson-card")[0].click();
  $(".lp-start").click();

  // ------------------------------------------- lesson 1: miss one, then ace ---
  ok(!!$(".qcard"), "lesson starts a quiz from the preview Start button");
  ok($$(".option").length === 4, "question has 4 options");
  ok(played.length === 1, "audio plays when the question appears");
  ok(/^audio\/[0-9a-f]{10}\.mp3$/.test(played[0] || ""), "played clip is a hashed audio url: " + played[0]);
  ok($(".progress-label").textContent.includes("Word 1 of " + lesson1.length), "lesson round has " + lesson1.length + " questions (whole lesson)");
  ok(!!$(".replay .voice-line"), "replay button shows the voice-line icon instead of a speaker");
  ok($$(".replay .voice-line i").length === 4, "voice line has 4 bars");
  ok($(".replay").querySelector("svg") === null, "no speaker svg left in the replay button");
  ok($(".replay .voice-line").classList.contains("is-playing"), "voice line animates while the clip plays");
  ok(!!$(".quiz-top .bookmark"), "quiz top bar has a compact bookmark toggle");
  audios[0]._emit("ended");
  ok(!$(".replay .voice-line").classList.contains("is-playing"), "voice line stops when the clip ends");

  let clicks = 0;
  let missedSrc = null;
  let missedKana = null;
  let missedEn = null;
  let firstOrder = null;
  let retryOrderChecked = false;
  let guard = 0;

  const total = lesson1.length;
  const expectedPct = Math.round((100 * total) / (total + 1));
  while (!$(".results") && guard++ < 150) {
    ok($$(".option").length === 4, "step " + clicks + ": 4 options rendered");
    ok(!$(".reveal"), "step " + clicks + ": question starts unanswered");

    const info = correctIndices();
    ok(info.out.length === 1, "step " + clicks + ": exactly one option matches the played clip (got " + info.out.length + ")");
    if (info.out.length !== 1) break;
    const correct = info.out[0];
    ok(new Set(info.texts.map(function (t) { return t.trim().toLowerCase(); })).size === 4, "step " + clicks + ": option texts are unique");
    if (clicks === 0) firstOrder = info.texts.slice();
    if (clicks > 1 && info.src === missedSrc && !retryOrderChecked) {
      retryOrderChecked = true;
      ok(info.texts.slice().sort().join("|") === firstOrder.slice().sort().join("|"), "the missed word comes back with the same 4 options");
      ok(info.texts.join("|") !== firstOrder.join("|"), "the missed word comes back with its options reshuffled");
    }

    const choose = clicks === 0 ? (correct + 1) % 4 : correct;
    const buttons = $$(".option");
    buttons[choose].click();
    clicks++;

    if (choose === correct) {
      ok($$(".option")[choose].classList.contains("correct"), "correct choice is marked green");
      ok(!!$(".reveal"), "reveal appears after a correct answer");
      const picked = lesson1.filter(function (e) { return audioMap[e.reading] === info.src && e.english === info.texts[correct]; });
      ok(picked.length >= 1, "step " + clicks + ": can identify the answered entry");
      ok(!!$(".prompt-kana") && picked.length >= 1 && $(".prompt-kana").textContent === picked[0].reading, "correct answer shows its reading in the prompt area");
      ok(!$(".reveal-kana"), "reading is not repeated in the reveal below on a correct answer");
      ok(!!$(".reveal .icon-btn .voice-line"), "reveal replay uses the voice-line icon");
      await sleep(75); // let the (shortened) auto-advance fire
    } else {
      missedSrc = info.src;
      missedKana = $(".reveal-kana").textContent;
      missedEn = info.texts[correct];
      ok(!!$(".reveal"), "reveal appears after a wrong answer");
      ok($$(".option")[correct].classList.contains("correct"), "correct option is highlighted after a miss");
      ok($$(".option")[choose].classList.contains("wrong"), "chosen option is marked wrong");
      ok(!!$(".wrong-note"), "wrong note is shown");
      ok($(".reveal-en").textContent.includes(missedEn), "reveal shows the correct English meaning");
      ok(!$(".prompt-kana"), "no reading is shown in the prompt after a miss");
      ok(!!$(".reveal .icon-btn .voice-line"), "reveal replay uses the voice-line icon");
      ok(!!$(".reveal .save-btn"), "reveal card has a Save to My words button");
      ok($(".reveal .save-btn").textContent.includes("Save to My words"), "save button is labeled");
      $(".reveal .save-btn").click();
      ok(Object.keys(store().saved.N5).length === 1, "bookmark saves the current word");
      ok($(".reveal .save-btn").classList.contains("saved"), "save button shows the saved state");
      ok($(".reveal .save-btn").textContent.includes("Saved to My words"), "save label changes when saved");
      ok($(".quiz-top .bookmark").classList.contains("saved"), "top-bar bookmark stays in sync with the reveal button");
      $(".reveal .save-btn").click();
      ok(Object.keys(store().saved.N5).length === 0, "bookmark toggles off");
      ok(!$(".quiz-top .bookmark").classList.contains("saved"), "top-bar bookmark unsyncs too");
      const cont = $(".continue");
      ok(!!cont, "Continue button is shown on a miss");
      ok(doc.activeElement === cont, "Continue button receives focus");
      await sleep(90);
      ok(!!$(".continue"), "wrong answers wait for Continue (no auto-advance)");
      key("1");
      await sleep(10);
      ok(!!$(".continue"), "number keys do not answer while waiting for Continue");
      key("Enter");
      await sleep(10);
    }
  }

  ok(!!$(".results"), "lesson round finishes on the results screen");
  ok(clicks === total + 1, total + " words + 1 retry = " + (total + 1) + " answers (got " + clicks + ")");
  ok(retryOrderChecked, "the missed word returned once and its reshuffled order was checked");
  ok($(".res-score").textContent.trim() === expectedPct + "%", "accuracy is " + expectedPct + "% (got " + $(".res-score").textContent.trim() + ")");
  ok($$(".miss-row").length === 1, "one missed word listed");
  ok($(".miss-row .miss-kana").textContent === missedKana, "missed word kana matches the miss");
  ok(played.filter(function (s) { return s === missedSrc; }).length === 2, "the missed clip was played twice (retry)");
  ok(spoken.length === 0, "no speechSynthesis fallback used while clips exist");
  ok(!!$(".miss-row .icon-btn .voice-line"), "results replay buttons use the voice-line icon");
  ok(!!$(".miss-row .bookmark"), "missed row has a compact bookmark toggle");
  $(".miss-row .bookmark").click();
  ok(Object.keys(store().saved.N5).length === 1, "bookmarking from the results screen saves the missed word");
  ok($(".miss-row .bookmark").classList.contains("saved"), "missed-row bookmark shows the saved state");

  const s1 = store();
  ok(s1 && Object.keys(s1.weak.N5).length === 1, "one weak word stored");
  ok(s1.best["N5:lesson1"] && s1.best["N5:lesson1"].pct === expectedPct, "best score for lesson 1 stored (" + expectedPct + "%)");
  ok(s1.last.N5 === "1", "last lesson stored");

  // -------------------------------------------------------- back on the home ---
  $(".res-actions .btn.secondary").click();
  ok(!!$(".lesson-grid"), "All lessons returns home");
  ok($(".action-card.weak").disabled === false, "weak words card is enabled");
  ok($(".action-card.weak .action-sub").textContent.includes("1 word to review"), "weak card shows 1 word to review");
  ok($$(".lesson-card")[0].classList.contains("last"), "lesson 1 is marked as last played");
  ok(($$(".lesson-card")[0].querySelector(".badge") || {}).textContent === expectedPct + "%", "lesson 1 shows best " + expectedPct + "%");
  ok(!!$(".lesson-preview"), "the lesson preview is still open after the round");
  ok($$(".lesson-preview .word-check:checked").length === 1, "the preview tick reflects the word bookmarked in the quiz");
  ok($(".action-card.saved").disabled === false, "My words card is enabled once a word is bookmarked");
  ok($(".action-card.saved .action-sub").textContent.includes("1 saved word"), "My words card shows 1 saved word");

  // ------------------------------------------------------------- weak words ---
  $(".action-card.weak").click();
  ok(!!$(".qcard"), "weak mode starts a quiz");
  ok($$(".option").length === 4, "weak question has 4 options");
  ok($(".progress-label").textContent.includes("Word 1 of 1"), "weak round has 1 question");
  {
    const info = correctIndices();
    ok(info.out.length === 1, "weak question has a unique correct option");
    ok(info.src === missedSrc, "weak question is the missed word's clip");
    $$(".option")[info.out[0]].click();
  }
  await sleep(75);
  ok(!!$(".results"), "weak round finishes");
  ok($(".res-score").textContent.trim() === "100%", "weak round scores 100%");
  ok(Object.keys(store().weak.N5).length === 0, "weak word cleared after a clean answer");
  $(".res-actions .btn.secondary").click();
  ok($(".action-card.weak").disabled === true, "weak card disabled again with no weak words");
  ok($(".action-card.saved").disabled === false, "My words card is untouched by weak-list cleanup");

  // -------------------------------------------------------------- My words ---
  ok($(".action-card.saved .action-sub").textContent.includes("1 saved word"), "saved word count survives the weak round");
  $(".action-card.saved").click();
  ok(!!$(".qcard"), "My words mode starts a quiz");
  ok($(".progress-label").textContent.includes("Word 1 of 1"), "My words round has 1 question for 1 saved word");
  ok($(".progress-label").textContent.includes("My words"), "quiz header labels the My words mode");
  const myOrder1 = optionTexts();
  {
    const info = correctIndices();
    ok(info.out.length === 1, "My words question has a unique correct option");
    ok(info.src === missedSrc, "My words question plays the saved word's clip");
    $$(".option")[info.out[0]].click();
  }
  await sleep(75);
  ok(!!$(".results"), "My words round finishes");
  ok($(".res-score").textContent.trim() === "100%", "My words round scores 100%");
  ok($(".res-head .muted").textContent.includes("My words"), "results label says My words");
  ok(store().best["N5:saved"] && store().best["N5:saved"].pct === 100, "My words best score stored under N5:saved");
  ok(Object.keys(store().saved.N5).length === 1, "My words are kept after a clean My words round");
  $(".res-actions .btn.secondary").click();
  ok($(".action-card.saved").disabled === false, "My words card stays enabled afterwards");
  ok($(".action-card.saved .action-sub").textContent.includes("1 saved word"), "My words card still shows 1 saved word");
  ok($(".action-card.weak").disabled === true, "weak card stays empty after the saved round");
  ok(($(".action-card.saved .badge") || {}).textContent === "100%", "My words card shows its best score");

  // Same correctly-answered word seen again: its options come back in a new order.
  ok(Object.keys(store().optOrder).length >= 1, "option order history is stored");
  $(".action-card.saved").click();
  ok(!!$(".qcard") && $(".progress-label").textContent.includes("Word 1 of 1"), "My words round can be replayed for the same word");
  ok(optionTexts().length === 4 && new Set(optionTexts()).size === 4, "replayed word still has 4 distinct options");
  ok(optionTexts().join("|") !== myOrder1.join("|"), "replayed correctly-answered word gets a reshuffled option order");
  {
    const info = correctIndices();
    ok(info.out.length === 1, "replayed word still has one correct option");
    $$(".option")[info.out[0]].click();
  }
  await sleep(75);
  ok(!!$(".results"), "second My words round finishes");
  $(".res-actions .btn.secondary").click();
  ok(!!$(".lesson-grid"), "home after the replayed My words round");

  // ------------------------------------------------- mixed mode + keyboard ---
  $(".action-card.mixed").click();
  ok(!!$(".qcard"), "mixed mode starts");
  ok($(".progress-label").textContent.includes("of 10"), "mixed round has 10 questions");
  ok($(".progress-label").textContent.includes("N5"), "mixed round shows level");
  const playsBefore = played.length;
  key("r");
  ok(played.length === playsBefore + 1, "R replays the clip");
  ok(!$(".reveal"), "replay does not answer the question");
  key("1");
  ok(!!$(".reveal"), "number key selects an option");
  await sleep(15);
  key("Enter");
  await sleep(20);
  ok(!!$(".qcard") && !$(".reveal"), "Enter moves on to the next question");
  $(".btn.ghost").click();
  ok(!!$(".lesson-grid"), "Lessons button exits the quiz");

  // ------------------------------------------------------------ slow audio ---
  const boxes = $$(".settings input[type=checkbox]");
  ok(boxes.length === 2, "two settings toggles on home");
  boxes[1].click();
  ok(store().settings.slow === true, "slow audio setting is saved");
  $(".action-card.mixed").click();
  ok(!!$(".qcard"), "mixed mode restarts");
  ok(audios[0].playbackRate === 0.8, "slow audio sets playbackRate 0.8 (got " + audios[0].playbackRate + ")");
  $(".btn.ghost").click();
  $$(".settings input[type=checkbox]")[1].click();
  ok(store().settings.slow === false, "slow audio can be turned back off");

  // --------------------------------------------------------------- N4 tab ---
  $$(".level-btn").filter(function (b) { return b.textContent.indexOf("N4") === 0; })[0].click();
  ok($$(".lesson-card").length === 25, "N4 shows 25 lesson cards");
  ok($$(".lesson-card")[0].querySelector(".lesson-num").textContent === "26", "N4 starts at lesson 26");
  ok($(".action-card.mixed .action-sub").textContent.includes("1018"), "N4 mixed shows 1018 words");
  ok(store().level === "N4", "level N4 is persisted");
  ok(!$(".lesson-preview"), "switching level closes the lesson preview");
  ok($(".action-card.weak").disabled === true, "N4 has no weak words yet");
  ok($(".action-card.saved").disabled === true, "N4 has no saved words yet");
  $$(".level-btn").filter(function (b) { return b.textContent.indexOf("N5") === 0; })[0].click();
  ok($$(".lesson-card")[0].querySelector(".lesson-num").textContent === "1", "back on N5, lesson 1 first");

  console.log("smoke test: " + passed + " passed, " + failed + " failed");
  win.close();
  process.exit(failed ? 1 : 0);
}

main().catch(function (err) {
  console.error("smoke test crashed:", err && err.stack ? err.stack : err);
  try { dom.window.close(); } catch (e) {}
  process.exit(1);
});
