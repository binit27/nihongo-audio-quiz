# Vocabulary sources

This is a personal, non-commercial study tool. Vocabulary is organised by the
lesson structure of *Minna no Nihongo Shokyū I* (3A Corporation) because that is
the textbook the author studies from. Words and translations are the property of
3A Corporation; this project is **not a substitute for the book** and cannot be
used commercially.

## Lessons 1–14 — hand-transcribed

The owner typed these 542 entries directly from the textbook (originally inside
`script.js`, now frozen at `tools/legacy-vocab-1-14.json`). They are the
authoritative data for those lessons: `data/vocab.js` regenerates them verbatim
from that snapshot.

## Lessons 15-50: imported from a public vocab list

1,334 entries extracted from the Minna no Nihongo vocabulary database published
at <https://gogakueducation.com/minna-no-nihongo-vocabulary/> (single-file HTML
tool, lessons 1-50). Extraction is a one-time step performed by
`tools/build-vocab.mjs`; nothing at runtime contacts that site.

Curation applied on import: entries that are sentences, suffixes/prefixes
(`～さん`, `～について`), fictitious company names, or that lack a reading or an
English meaning were dropped. The discarded entries are listed in
`data/dropped.json` so the filter stays auditable.

A few source readings contain numbers or spaces (`４ぶんの１`, `１１０ばん`,
`しごとに なれます`). Those 8 readings are mapped to the kana a learner types
(`よんぶんのいち`, `ひゃくとうばん`, `なれます` with note `しごとに`) in
`tools/build-vocab.mjs`. Alternate readings for the same word and meaning
(`毎年`: `まいとし` / `まいねん`) are merged into one entry with multiple
accepted kana variants. Same-reading entries with different meanings (for
example lesson 29 `つきます`) are kept as separate entries.

Cross-checked against <https://github.com/vitto4/MinnaNoDS>
(`minna-no-ds.yaml`, 2692 entries, editions 1 and 2) for spelling and for
katakana words. MinnaNoDS carries the same 3A Corporation restriction.

## Japanese text conversion — Wanakana

`vendor/wanakana.min.js` is [Wanakana](https://github.com/WaniKani/Wanakana)
5.3.1 by WaniKani, MIT licensed, vendored so the page has no third-party
requests at load time (sha256 `eBl5MclycT+bEiCc+mq5TqLiDQBwbvMyf3739kt0v2M=`).

## Pronunciation audio

`audio/` holds 1711 MP3 clips, one per unique primary kana reading, generated
offline with [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (`-v ja`) and
encoded with ffmpeg. `tools/build-audio.mjs` produces them and writes
`data/audio-map.js`. The app prefers a browser Japanese speech voice and falls
back to these clips, so pronunciation works even on browsers with no TTS
voices installed. Clips are not precached; they load on first play and the
service worker caches them afterwards.

## Data invariants enforced by `tools/validate-vocab.mjs`

- every lesson 1-50 is present and non-empty
- every `kana` variant is kana only — no kanji, no latin, no digits
- `display` (when present) contains kanji and is never used for matching
- duplicates are reported as warnings, not errors, because the textbook repeats
  words across lessons
