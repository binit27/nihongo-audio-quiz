// Core logic shared by the browser app and the Node tests.
// UMD-style: attached to window.NihongoCore in the browser, module.exports in Node.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NihongoCore = factory();
})(this, function () {
  "use strict";

  const KATA_START = 0x30a1;
  const KATA_END = 0x30f6;
  const SESSION_SIZE = 10;
  const MAX_MISSES_PER_WORD = 3;

  // Convert katakana (0x30A1-0x30F6) to hiragana, leave everything else alone.
  // The long vowel mark (ー) is deliberately preserved.
  function katakanaToHiragana(str) {
    let out = "";
    for (const ch of String(str)) {
      const code = ch.codePointAt(0);
      out += code >= KATA_START && code <= KATA_END ? String.fromCodePoint(code - 0x60) : ch;
    }
    return out;
  }

  // Canonical reading used for homophone detection: NFKC, katakana -> hiragana, no whitespace.
  function normReading(value) {
    const text = String(value == null ? "" : value).normalize("NFKC").trim();
    return katakanaToHiragana(text).replace(/[\s\u3000]/g, "");
  }

  // Canonical English used to spot duplicate option texts.
  function normEnglish(value) {
    return String(value == null ? "" : value)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/[.!?。！？]+$/g, "")
      .trim();
  }

  function isVerb(english) {
    return /^to\s+/i.test(String(english).trim());
  }

  // Turn window.MINNA_VOCAB into flat, id-tagged entries.
  function buildIndex(vocab) {
    const lessons = {};
    const levels = { N5: [], N4: [] };
    const byId = new Map();
    for (let lesson = 1; lesson <= 50; lesson++) {
      const raw = (vocab && vocab.lessons && vocab.lessons[lesson] && vocab.lessons[lesson].entries) || [];
      const list = raw.map(function (e, i) {
        const kana = Array.isArray(e.kana) ? e.kana.slice() : [];
        const entry = {
          id: lesson + ":" + i,
          lesson: lesson,
          index: i,
          kana: kana,
          reading: kana[0],
          display: e.display || "",
          english: e.english,
          note: e.note || ""
        };
        byId.set(entry.id, entry);
        return entry;
      });
      lessons[lesson] = list;
      (lesson <= 25 ? levels.N5 : levels.N4).push(...list);
    }
    return { lessons: lessons, levels: levels, byId: byId };
  }

  function shuffle(list, rng) {
    const a = list.slice();
    const r = rng || Math.random;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  function sample(list, count, rng) {
    return shuffle(list, rng).slice(0, count);
  }

  function pickDistractorPools(index, level, lesson) {
    const other = level === "N5" ? "N4" : "N5";
    const pools = [];
    if (lesson != null && index.lessons[lesson]) pools.push(index.lessons[lesson]);
    pools.push(index.levels[level] || []);
    pools.push((index.levels[level] || []).concat(index.levels[other] || []));
    return pools;
  }

  // Order of option ids, used to remember how a word's options were last laid out.
  function orderSignature(options) {
    return options.map(function (o) { return o.id; }).join("|");
  }

  // Shuffle options until the order differs from prevOrder (when one is given).
  // With 4 distinct options a rotation is guaranteed to differ, so the loop can't fail.
  function arrangeOptions(options, rand, prevOrder) {
    let next = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      next = shuffle(options, rand);
      if (!prevOrder || orderSignature(next) !== prevOrder) return next;
    }
    return next.slice(1).concat(next.slice(0, 1));
  }

  // Build a 4-option meaning question for one entry.
  // Hard rule: a distractor may never share a reading with the prompt (homophones are
  // acoustically identical in the audio) and no two options may share a normalised English text.
  function makeQuestion(entry, pools, rng, prevOrder) {
    const rand = rng || Math.random;
    const blockedReadings = new Set(entry.kana.map(normReading));
    const blockedEnglish = new Set([normEnglish(entry.english)]);
    const usedIds = new Set([entry.id]);
    const chosen = [];
    const wantVerb = isVerb(entry.english);

    function eligible(e, sameShape) {
      if (!e || usedIds.has(e.id)) return false;
      if (sameShape && isVerb(e.english) !== wantVerb) return false;
      if (blockedEnglish.has(normEnglish(e.english))) return false;
      for (const k of e.kana) if (blockedReadings.has(normReading(k))) return false;
      return true;
    }

    // Pass 1: distractors with the same grammatical shape (verb vs non-verb).
    // Pass 2: anything valid.
    const passes = [true, false];
    for (const sameShape of passes) {
      for (const pool of pools) {
        if (chosen.length >= 3) break;
        const candidates = pool.filter(function (e) {
          return eligible(e, sameShape);
        });
        const picks = sample(candidates, 3 - chosen.length, rand);
        for (const e of picks) {
          usedIds.add(e.id);
          blockedEnglish.add(normEnglish(e.english));
          chosen.push(e);
        }
      }
      if (chosen.length >= 3) break;
    }

    if (chosen.length < 3) return null;

    const options = arrangeOptions(
      [{ id: entry.id, text: entry.english, correct: true }].concat(
        chosen.map(function (e) {
          return { id: e.id, text: e.english, correct: false };
        })
      ),
      rand,
      prevOrder
    );

    return {
      entry: entry,
      options: options,
      correctIndex: options.findIndex(function (o) {
        return o.correct;
      })
    };
  }

  // Same question, new option order — never the same layout as the previous showing.
  function reshuffleQuestion(question, rng, prevOrder) {
    const rand = rng || Math.random;
    const before = prevOrder || orderSignature(question.options);
    const options = arrangeOptions(question.options, rand, before);
    return {
      entry: question.entry,
      options: options,
      correctIndex: options.findIndex(function (o) {
        return o.correct;
      })
    };
  }

  // Build a quiz session: { level, mode, lesson, items, queue, misses }.
  // mode: "lesson" | "mixed" | "weak". opts.weakIds is a list of entry ids for weak mode.
  function buildSession(index, opts) {
    const rand = opts.rng || Math.random;
    const level = opts.level === "N4" ? "N4" : "N5";
    const mode = opts.mode;
    // Lesson rounds run through the whole lesson; mixed, weak and My words drills
    // stay 10-word rounds unless the caller passes an explicit size.
    const size = opts.size || (mode === "lesson" ? Infinity : SESSION_SIZE);
    let pool;

    if (mode === "lesson") {
      pool = index.lessons[Number(opts.lesson)] || [];
    } else if (mode === "mixed") {
      pool = index.levels[level] || [];
    } else if (mode === "weak" || mode === "saved") {
      // Both drills draw from an explicit id list (weak words / manually saved words).
      const ids = mode === "saved" ? opts.savedIds : opts.weakIds;
      const isThisLevel = level === "N5" ? function (e) { return e.lesson <= 25; } : function (e) { return e.lesson > 25; };
      pool = (ids || [])
        .map(function (id) { return index.byId.get(id); })
        .filter(function (e) { return e && isThisLevel(e); });
    } else {
      return null;
    }

    const lesson = mode === "lesson" ? Number(opts.lesson) : null;
    const pools = pickDistractorPools(index, level, lesson);
    const picked = sample(pool, Math.min(size, pool.length), rand);
    const items = [];

    const prevOrders = opts.prevOrders || {};
    for (const entry of picked) {
      let question = null;
      const prevOrder = prevOrders[entry.id] || null;
      for (let attempt = 0; attempt < 8 && !question; attempt++) {
        question = makeQuestion(entry, pools, rand, prevOrder);
      }
      if (question) items.push({ entry: entry, question: question, misses: 0, done: false });
    }

    if (!items.length) return null;
    return {
      level: level,
      mode: mode,
      lesson: lesson,
      items: items,
      queue: items.slice(),
      misses: 0
    };
  }

  return {
    SESSION_SIZE: SESSION_SIZE,
    MAX_MISSES_PER_WORD: MAX_MISSES_PER_WORD,
    katakanaToHiragana: katakanaToHiragana,
    normReading: normReading,
    normEnglish: normEnglish,
    isVerb: isVerb,
    buildIndex: buildIndex,
    shuffle: shuffle,
    sample: sample,
    pickDistractorPools: pickDistractorPools,
    orderSignature: orderSignature,
    makeQuestion: makeQuestion,
    reshuffleQuestion: reshuffleQuestion,
    buildSession: buildSession
  };
});
