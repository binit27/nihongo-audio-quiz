// Question-generation tests. Run: node tools/test-distractors.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import core from "../core.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "data/vocab.js"), "utf8");
const win = {};
new Function("window", src)(win);
const vocab = win.MINNA_VOCAB;
if (!vocab) throw new Error("data/vocab.js did not define window.MINNA_VOCAB");

let checks = 0;
let failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) {
    failures++;
    if (failures <= 20) console.error("FAIL:", msg);
  }
}

// Deterministic PRNG so failures are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const index = core.buildIndex(vocab);
const allEntries = [];
for (let l = 1; l <= 50; l++) allEntries.push(...index.lessons[l]);

// --- Sanity on the source data -------------------------------------------------
check(Object.keys(index.lessons).length === 50, "expected 50 lessons");
check(allEntries.length === 1876, `expected 1876 entries, got ${allEntries.length}`);
const readings = new Set(allEntries.map((e) => core.normReading(e.reading)));
console.log(`vocab: ${allEntries.length} entries, ${readings.size} unique primary readings, N5=${index.levels.N5.length}, N4=${index.levels.N4.length}`);
for (const e of allEntries) {
  check(Array.isArray(e.kana) && e.kana.length > 0, `entry ${e.id} has kana`);
  check(typeof e.english === "string" && e.english.trim().length > 0, `entry ${e.id} has english`);
}

// --- Every entry can produce a valid question ---------------------------------
const TOTAL_TRIALS = 5;
let questionCount = 0;
for (const entry of allEntries) {
  const pools = core.pickDistractorPools(index, entry.lesson <= 25 ? "N5" : "N4", entry.lesson);
  for (let trial = 0; trial < TOTAL_TRIALS; trial++) {
    const rng = mulberry32(entry.lesson * 1000 + entry.index + trial * 7919);
    const q = core.makeQuestion(entry, pools, rng);
    check(q !== null, `entry ${entry.id} (${entry.kana[0]}) produced no question`);
    if (!q) continue;
    questionCount++;

    check(q.options.length === 4, `entry ${entry.id}: expected 4 options`);
    check(q.correctIndex >= 0 && q.correctIndex < 4, `entry ${entry.id}: bad correctIndex`);
    check(q.options[q.correctIndex].correct === true, `entry ${entry.id}: correctIndex points at wrong option`);
    check(q.options.filter((o) => o.correct).length === 1, `entry ${entry.id}: expected exactly 1 correct option`);
    check(q.options[q.correctIndex].id === entry.id, `entry ${entry.id}: correct option id mismatch`);
    check(q.options[q.correctIndex].text === entry.english, `entry ${entry.id}: correct option text mismatch`);

    const ids = new Set();
    const texts = new Set();
    const promptReadings = new Set(entry.kana.map(core.normReading));
    for (const o of q.options) {
      check(!ids.has(o.id), `entry ${entry.id}: duplicate option id ${o.id}`);
      ids.add(o.id);
      const normText = core.normEnglish(o.text);
      check(!texts.has(normText), `entry ${entry.id}: duplicate option text "${o.text}"`);
      texts.add(normText);
      check(typeof o.text === "string" && o.text.trim().length > 0, `entry ${entry.id}: empty option text`);
      if (!o.correct) {
        check(o.id !== entry.id, `entry ${entry.id}: prompt used as distractor`);
        const other = index.byId.get(o.id);
        check(!!other, `entry ${entry.id}: unknown distractor id ${o.id}`);
        if (other) {
          for (const k of other.kana) {
            check(!promptReadings.has(core.normReading(k)), `HOMOPHONE LEAK: prompt ${entry.id} (${entry.kana[0]}) got distractor ${other.id} (${k})`);
          }
          check(core.normEnglish(other.english) !== core.normEnglish(entry.english), `entry ${entry.id}: distractor has same meaning`);
        }
      }
    }
  }
}
console.log(`distractor rule: ${questionCount} questions checked (${allEntries.length} entries x ${TOTAL_TRIALS} trials)`);

// --- Session building ----------------------------------------------------------
for (let level = 1; level <= 50; level++) {
  const lv = level <= 25 ? "N5" : "N4";
  const s = core.buildSession(index, { level: lv, mode: "lesson", lesson: level, rng: mulberry32(level) });
  // Lesson rounds cover every word in the lesson (no 10-word cap).
  const expected = index.lessons[level].length;
  check(s !== null, `lesson ${level}: no session`);
  if (!s) continue;
  check(s.items.length === expected, `lesson ${level}: expected ${expected} items, got ${s.items.length}`);
  check(new Set(s.items.map((it) => it.entry.id)).size === s.items.length, `lesson ${level}: duplicate items in one session`);
  // Every word appears exactly once, and the running order is shuffled (not textbook order).
  check(s.items.length === index.lessons[level].length, `lesson ${level}: not every word included (${s.items.length}/${index.lessons[level].length})`);
  check(
    s.items.map((it) => it.entry.id).join("|") !== index.lessons[level].map((e) => e.id).join("|"),
    `lesson ${level}: items are still in source order`
  );
  for (const it of s.items) {
    check(it.entry.lesson === level, `lesson ${level}: item from lesson ${it.entry.lesson}`);
    check(it.question.options.length === 4, `lesson ${level}: bad option count`);
  }
}
for (const lv of ["N5", "N4"]) {
  const s = core.buildSession(index, { level: lv, mode: "mixed", rng: mulberry32(lv === "N5" ? 11 : 22) });
  check(s !== null && s.items.length === core.SESSION_SIZE, `${lv} mixed: expected ${core.SESSION_SIZE} items`);
  for (const it of s.items || []) {
    check(lv === "N5" ? it.entry.lesson <= 25 : it.entry.lesson > 25, `${lv} mixed: item outside level`);
  }

  // Weak mode: hand-pick some ids from the level, some from the other level (filtered out).
  const thisLevel = index.levels[lv].slice(0, 15).map((e) => e.id);
  const otherLevel = index.levels[lv === "N5" ? "N4" : "N5"].slice(0, 5).map((e) => e.id);
  const w = core.buildSession(index, { level: lv, mode: "weak", weakIds: [...otherLevel, ...thisLevel], rng: mulberry32(33) });
  check(w !== null, `${lv} weak: no session`);
  if (w) {
    check(w.items.length === Math.min(core.SESSION_SIZE, thisLevel.length), `${lv} weak: expected ${Math.min(core.SESSION_SIZE, thisLevel.length)} items, got ${w.items.length}`);
    for (const it of w.items) {
      check(thisLevel.includes(it.entry.id), `${lv} weak: invalid weak item ${it.entry.id}`);
    }
  }

  // "My words" (saved) mode: manual ids, level-filtered, shuffled, 10-word cap.
  const savedThis = index.levels[lv].slice(0, 25).map((e) => e.id);
  const savedSmall = index.levels[lv].slice(40, 44).map((e) => e.id);
  const sv = core.buildSession(index, { level: lv, mode: "saved", savedIds: [...otherLevel, ...savedThis], rng: mulberry32(44) });
  check(sv !== null, `${lv} saved: no session`);
  if (sv) {
    check(sv.mode === "saved" && sv.lesson === null, `${lv} saved: session mode metadata`);
    check(sv.items.length === Math.min(core.SESSION_SIZE, savedThis.length), `${lv} saved: expected ${Math.min(core.SESSION_SIZE, savedThis.length)} items, got ${sv.items.length}`);
    check(new Set(sv.items.map((it) => it.entry.id)).size === sv.items.length, `${lv} saved: duplicate items`);
    for (const it of sv.items) {
      check(savedThis.includes(it.entry.id), `${lv} saved: item outside saved list ${it.entry.id}`);
      check(it.question.options.length === 4, `${lv} saved: bad option count`);
    }
    check(
      sv.items.map((it) => it.entry.id).join("|") !== savedThis.slice(0, sv.items.length).join("|"),
      `${lv} saved: items came out in saved order (should be shuffled)`
    );
  }
  const svFew = core.buildSession(index, { level: lv, mode: "saved", savedIds: savedSmall, rng: mulberry32(45) });
  check(svFew !== null && svFew.items.length === savedSmall.length, `${lv} saved small: all saved words included`);
  if (svFew) {
    check(svFew.items.map((it) => it.entry.id).sort().join(",") === savedSmall.slice().sort().join(","), `${lv} saved small: set mismatch`);
    check(svFew.items.map((it) => it.entry.id).join("|") !== savedSmall.join("|"), `${lv} saved small: order not shuffled`);
  }
  check(
    core.buildSession(index, { level: lv, mode: "saved", savedIds: otherLevel, rng: mulberry32(46) }) === null,
    `${lv} saved: other-level ids must be filtered out`
  );
}
// --- Option order is reshuffled every time a word appears again ----------------
let orderChecks = 0;
for (const entry of allEntries) {
  const lv = entry.lesson <= 25 ? "N5" : "N4";
  const pools = core.pickDistractorPools(index, lv, entry.lesson);
  const first = core.makeQuestion(entry, pools, mulberry32(entry.lesson * 5003 + entry.index * 37 + 1));
  check(first !== null, `order: entry ${entry.id} produced no question`);
  if (!first) continue;
  const sig1 = core.orderSignature(first.options);

  // A fresh question for the same word must avoid the previous layout.
  const second = core.makeQuestion(entry, pools, mulberry32(entry.index + 99), sig1);
  check(second !== null, `order: entry ${entry.id} produced no second question`);
  if (!second) continue;
  const sig2 = core.orderSignature(second.options);
  check(sig2 !== sig1, `order: entry ${entry.id} repeated its option order on a new question`);
  check(second.options.length === 4 && new Set(second.options.map((o) => o.id)).size === 4, `order: entry ${entry.id} bad option set on new question`);
  check(second.options[second.correctIndex] && second.options[second.correctIndex].correct === true, `order: entry ${entry.id} bad correctIndex after shuffle`);

  // In-session retry helper: same option set as the question it came from, new order, correct option identifiable.
  const idSet = second.options.map((o) => o.id).sort().join("|");
  const retry = core.reshuffleQuestion(second, mulberry32(entry.index + 7), sig2);
  const sig3 = core.orderSignature(retry.options);
  check(sig3 !== sig2, `order: entry ${entry.id} retry kept the same layout`);
  check(retry.correctIndex >= 0 && retry.options[retry.correctIndex].correct === true, `order: entry ${entry.id} retry lost its correct option`);
  check(retry.options.map((o) => o.id).sort().join("|") === idSet, `order: entry ${entry.id} retry changed the option set`);
  check(entry.kana && retry.entry.id === entry.id, `order: entry ${entry.id} retry changed the entry`);

  // Worst case: an RNG that would reproduce the previous order every time must still be overridden.
  const fixed = core.makeQuestion(entry, pools, function () { return 0; });
  const forced = core.makeQuestion(entry, pools, function () { return 0; }, core.orderSignature(fixed.options));
  check(core.orderSignature(forced.options) !== core.orderSignature(fixed.options), `order: entry ${entry.id} repeated layout when the RNG collided`);
  orderChecks++;
}
console.log(`option order: ${orderChecks} entries checked for new questions, retries, and forced collisions`);

// buildSession honours stored previous layouts.
{
  const e = index.lessons[1][0];
  const lv = "N5";
  const prev = core.orderSignature(core.makeQuestion(e, core.pickDistractorPools(index, lv, 1), mulberry32(123)).options);
  const s = core.buildSession(index, { level: lv, mode: "weak", weakIds: [e.id], prevOrders: { [e.id]: prev }, rng: mulberry32(124) });
  check(s !== null && s.items.length === 1, "buildSession prevOrders: expected one item");
  check(s && core.orderSignature(s.items[0].question.options) !== prev, "buildSession prevOrders: previous layout was reused");
}
console.log(`sessions: 50 lesson + 2 mixed + 2 weak + 2 saved (full + small + level filter) checked`);
console.log(`\n${checks} checks, ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
