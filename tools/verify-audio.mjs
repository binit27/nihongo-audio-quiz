// Audio coverage / sanity check. Run: node tools/verify-audio.mjs
// Verifies every vocabulary reading resolves to a real, plausible mp3 clip.

import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function evalWindow(file, name) {
  const src = readFileSync(join(root, file), "utf8");
  const win = {};
  new Function("window", src)(win);
  return win[name];
}

let failures = 0;
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) {
    failures++;
    if (failures <= 30) console.error("FAIL:", msg);
  }
}
function warn(msg) {
  console.warn("WARN:", msg);
}

const vocab = evalWindow("data/vocab.js", "MINNA_VOCAB");
const audioMap = evalWindow("data/audio-map.js", "MINNA_AUDIO");
check(!!vocab, "data/vocab.js defines window.MINNA_VOCAB");
check(audioMap && typeof audioMap === "object", "data/audio-map.js defines window.MINNA_AUDIO");
if (!vocab || !audioMap) process.exit(1);

function sha1(str) {
  return createHash("sha1").update(str, "utf8").digest("hex");
}

// Expected unique primary readings
const readings = new Set();
let entryCount = 0;
for (let l = 1; l <= 50; l++) {
  const entries = (vocab.lessons && vocab.lessons[l] && vocab.lessons[l].entries) || [];
  for (const e of entries) {
    entryCount++;
    const r = e && e.kana && e.kana[0];
    check(typeof r === "string" && r.length > 0, `lesson ${l}: entry missing primary reading`);
    if (r) readings.add(r);
  }
}

const mapKeys = Object.keys(audioMap);
check(mapKeys.length === readings.size, `audio-map has ${mapKeys.length} keys, expected ${readings.size}`);

const audioDir = join(root, "audio");
check(existsSync(audioDir), "audio/ directory exists");
const filesOnDisk = existsSync(audioDir) ? readdirSync(audioDir).filter((f) => f.toLowerCase().endsWith(".mp3")) : [];
check(filesOnDisk.length === readings.size, `audio/ has ${filesOnDisk.length} mp3 files, expected ${readings.size}`);

const expectedFiles = new Set();
const sizes = [];
let totalBytes = 0;
let tooShort = 0;
let tooLong = 0;
let badMagic = 0;

for (const reading of readings) {
  const expectedUrl = "audio/" + sha1(reading).slice(0, 10) + ".mp3";
  const url = audioMap[reading];
  check(url === expectedUrl, `map mismatch for ${reading}: got ${url}, expected ${expectedUrl}`);
  const file = join(audioDir, expectedUrl.slice("audio/".length));
  expectedFiles.add(expectedUrl.slice("audio/".length));
  const exists = existsSync(file);
  check(exists, `missing clip for ${reading} (${expectedUrl})`);
  if (!exists) continue;

  const size = statSync(file).size;
  sizes.push(size);
  totalBytes += size;
  // CBR 48 kbps -> size*8/48000 seconds (ignores a small frame/tag overhead)
  const estSeconds = (size * 8) / 48000;
  if (size < 1200 || estSeconds < 0.25) {
    tooShort++;
    if (tooShort <= 5) warn(`very short clip (${(estSeconds).toFixed(2)}s, ${size} B): ${reading} ${expectedUrl}`);
  }
  if (size > 30000 || estSeconds > 4.0) {
    tooLong++;
    if (tooLong <= 5) warn(`very long clip (${(estSeconds).toFixed(2)}s, ${size} B): ${reading} ${expectedUrl}`);
  }

  // MP3 header: either ID3 tag or an MPEG frame sync (0xFF Ex/Fx)
  const fd = openSync(file, "r");
  const head = Buffer.alloc(3);
  readSync(fd, head, 0, 3, 0);
  closeSync(fd);
  const isId3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
  const isFrame = head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
  if (!isId3 && !isFrame) {
    badMagic++;
    check(false, `not a valid mp3 header (${head.toString("hex")}): ${expectedUrl}`);
  }
}

// Unexpected stray files in audio/
for (const f of filesOnDisk) {
  if (!expectedFiles.has(f)) check(false, `unexpected file in audio/: ${f}`);
}

// Every map value must point at an existing file
for (const key of mapKeys) {
  const url = audioMap[key];
  check(typeof url === "string" && url.startsWith("audio/"), `bad audio url for ${key}: ${url}`);
  if (typeof url === "string") {
    check(existsSync(join(root, url)), `map points to missing file for ${key}: ${url}`);
  }
}

// Stats
sizes.sort((a, b) => a - b);
if (sizes.length) {
  const med = sizes[Math.floor(sizes.length / 2)];
  const min = sizes[0];
  const max = sizes[sizes.length - 1];
  const dur = (b) => ((b * 8) / 48000).toFixed(2);
  console.log(
    `entries: ${entryCount}, unique readings: ${readings.size}, files: ${filesOnDisk.length}, map keys: ${mapKeys.length}`
  );
  console.log(
    `size: min ${min} B (~${dur(min)}s), median ${med} B (~${dur(med)}s), max ${max} B (~${dur(max)}s), total ${(totalBytes / 1048576).toFixed(2)} MB`
  );
  console.log(`durations flagged: ${tooShort} short, ${tooLong} long; bad mp3 headers: ${badMagic}`);
  // Hard limits on how many outliers we accept before failing the build.
  check(tooShort <= 3, `${tooShort} clips are implausibly short (< 0.25 s est.)`);
  check(tooLong <= 3, `${tooLong} clips are implausibly long (> 4 s est.)`);
}

console.log(`\n${checks} checks, ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
