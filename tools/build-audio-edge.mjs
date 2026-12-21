// Regenerate the per-word audio clips with Microsoft's neural Japanese voice
// (Edge Read Aloud API, voice ja-JP-NanamiNeural) and write data/audio-map.js.
//
//   node tools/build-audio-edge.mjs [--force] [--limit N]
//
// Pipeline per unique primary reading:
//   1. Edge TTS -> .cache/tts/<hash>/audio.mp3 + metadata.json (word boundaries)
//   2. trim to the word's boundaries (+80 ms head, +140 ms tail)
//   3. loudness-normalise to -16 LUFS
//   4. mono, 24 kHz, 48 kbps MP3 -> audio/<sha1(reading)[:10]>.mp3
//
// Requires ffmpeg (tools/bin/ffmpeg.exe, or FFMPEG env var / PATH) and `msedge-tts`.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

const execFileAsync = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const AUDIO_DIR = join(ROOT, "audio");
const CACHE_DIR = join(ROOT, ".cache", "tts");
const MAP_PATH = join(ROOT, "data", "audio-map.js");

const VOICE = "ja-JP-NanamiNeural";
const RATE = "-12%";
const CONCURRENCY = 3;
const HEAD_PAD = 0.08;
const TAIL_PAD = 0.14;
const TTS_TRIES = 4;

function findFfmpeg() {
  if (process.env.FFMPEG && existsSync(process.env.FFMPEG)) return process.env.FFMPEG;
  const local = join(ROOT, "tools", "bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  if (existsSync(local)) return local;
  return "ffmpeg"; // rely on PATH
}

const FFMPEG = findFfmpeg();
const args = process.argv.slice(2);
const FORCE = args.includes("--force");
const limitIdx = args.indexOf("--limit");
const LIMIT = limitIdx >= 0 ? Number(args[limitIdx + 1]) || 0 : 0;

function loadVocab() {
  const src = readFileSync(join(ROOT, "data", "vocab.js"), "utf8");
  const win = {};
  new Function("window", src)(win);
  if (!win.MINNA_VOCAB) throw new Error("data/vocab.js did not define window.MINNA_VOCAB");
  return win.MINNA_VOCAB;
}

function hashOf(reading) {
  return createHash("sha1").update(reading, "utf8").digest("hex").slice(0, 10);
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function readBounds(metaPath) {
  try {
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    const items = (meta.Metadata || []).filter(function (m) {
      return m.Type === "WordBoundary" && m.Data && typeof m.Data.Offset === "number";
    });
    if (!items.length) return null;
    let start = Infinity;
    let end = 0;
    for (const it of items) {
      const s = it.Data.Offset / 1e7; // 100 ns ticks -> seconds
      const e = (it.Data.Offset + it.Data.Duration) / 1e7;
      if (s < start) start = s;
      if (e > end) end = e;
    }
    if (!(end > start)) return null;
    return { start: Math.max(0, start - HEAD_PAD), end: end + TAIL_PAD };
  } catch (e) {
    return null;
  }
}

async function synthesize(reading, hash, dir) {
  const audioPath = join(dir, "audio.mp3");
  const metaPath = join(dir, "metadata.json");

  if (!FORCE && existsSync(audioPath) && existsSync(metaPath) && statSync(audioPath).size > 500) {
    return { audioPath: audioPath, metaPath: metaPath };
  }

  mkdirSync(dir, { recursive: true });
  let lastError = null;

  for (let attempt = 1; attempt <= TTS_TRIES; attempt++) {
    const tts = new MsEdgeTTS({ connectionTimeoutMs: 20000, synthesisTimeoutMs: 45000 });
    try {
      await tts.setMetadata(VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
        wordBoundaryEnabled: true,
        sentenceBoundaryEnabled: false
      });
      const res = await tts.toFile(dir, reading, { rate: RATE });
      try { tts.close(); } catch (e) {}
      const gotAudio = (res && res.audioFilePath) || audioPath;
      const gotMeta = (res && res.metadataFilePath) || metaPath;
      if (!existsSync(gotAudio) || statSync(gotAudio).size < 500) throw new Error("empty audio file");
      if (!existsSync(gotMeta)) throw new Error("missing metadata file");
      return { audioPath: gotAudio, metaPath: gotMeta };
    } catch (err) {
      lastError = err;
      try { tts.close(); } catch (e) {}
      if (attempt < TTS_TRIES) await sleep(500 * attempt + Math.floor(Math.random() * 400));
    }
  }
  throw new Error("TTS failed after " + TTS_TRIES + " tries: " + (lastError && lastError.message ? lastError.message : lastError));
}

const NORMALISE = "loudnorm=I=-16:TP=-1.5:LRA=11";
const SILENCE_TRIM =
  "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05:" +
  "stop_periods=1:stop_duration=0.4:stop_threshold=-45dB";

async function encode(rawAudio, bounds, outPath) {
  const ffArgs = ["-hide_banner", "-loglevel", "error", "-y", "-i", rawAudio];
  if (bounds) {
    const dur = Math.max(0.2, bounds.end - bounds.start);
    ffArgs.push("-ss", bounds.start.toFixed(3), "-t", dur.toFixed(3));
    ffArgs.push("-af", NORMALISE);
  } else {
    ffArgs.push("-af", SILENCE_TRIM + "," + NORMALISE);
  }
  ffArgs.push(
    "-ac", "1", "-ar", "24000",
    "-c:a", "libmp3lame", "-b:a", "48k",
    "-map_metadata", "-1", "-id3v2_version", "0",
    outPath
  );
  await execFileAsync(FFMPEG, ffArgs, { maxBuffer: 1 << 20 });
  if (!existsSync(outPath) || statSync(outPath).size < 500) {
    throw new Error("ffmpeg produced no usable output");
  }
}

async function main() {
  try {
    await execFileAsync(FFMPEG, ["-version"], { maxBuffer: 1 << 20 });
  } catch (e) {
    throw new Error("ffmpeg not runnable (" + FFMPEG + "). Put a static build in tools/bin or set FFMPEG.");
  }

  const vocab = loadVocab();
  const readings = new Map(); // reading -> hash, insertion order = study order
  for (let lesson = 1; lesson <= 50; lesson++) {
    const entries = (vocab.lessons && vocab.lessons[lesson] && vocab.lessons[lesson].entries) || [];
    for (const e of entries) {
      const reading = e && e.kana && e.kana[0];
      if (!reading || readings.has(reading)) continue;
      readings.set(reading, hashOf(reading));
    }
  }
  console.log("vocab: " + readings.size + " unique primary readings");

  mkdirSync(AUDIO_DIR, { recursive: true });
  mkdirSync(CACHE_DIR, { recursive: true });

  let jobs = Array.from(readings.entries()).map(function (pair) {
    return { reading: pair[0], hash: pair[1] };
  });
  if (LIMIT > 0) jobs = jobs.slice(0, LIMIT);
  console.log("building " + jobs.length + " clip(s) with " + VOICE + " at rate " + RATE + ", concurrency " + CONCURRENCY);

  const started = Date.now();
  let next = 0;
  let done = 0;
  let cached = 0;
  const failed = [];

  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= jobs.length) return;
      const job = jobs[i];
      try {
        const dir = join(CACHE_DIR, job.hash);
        const hadRaw = existsSync(join(dir, "audio.mp3")) && existsSync(join(dir, "metadata.json"));
        const raw = await synthesize(job.reading, job.hash, dir);
        if (hadRaw && !FORCE) cached++;
        const bounds = readBounds(raw.metaPath);
        const outPath = join(AUDIO_DIR, job.hash + ".mp3");
        await encode(raw.audioPath, bounds, outPath);
        done++;
        if (done % 20 === 0 || done === jobs.length) {
          const elapsed = (Date.now() - started) / 1000;
          const rate = done / Math.max(elapsed, 0.001);
          const eta = Math.round((jobs.length - done) / Math.max(rate, 0.001));
          console.log(
            "[" + done + "/" + jobs.length + "] " + job.reading + " (" + job.hash + ")" +
            (bounds ? "" : " [no boundaries: silence trim]") +
            " | " + rate.toFixed(2) + "/s, eta " + Math.floor(eta / 60) + "m" + (eta % 60) + "s"
          );
        }
      } catch (err) {
        failed.push({ reading: job.reading, hash: job.hash, error: String(err && err.message ? err.message : err) });
        console.error("FAILED " + job.reading + " (" + job.hash + "): " + (err && err.message ? err.message : err));
      }
    }
  }

  const workers = [];
  for (let w = 0; w < CONCURRENCY; w++) workers.push(worker());
  await Promise.all(workers);

  // Only advertise clips that actually exist on disk.
  const map = {};
  let missing = 0;
  for (const pair of readings.entries()) {
    const reading = pair[0];
    const hash = pair[1];
    if (existsSync(join(AUDIO_DIR, hash + ".mp3"))) map[reading] = "audio/" + hash + ".mp3";
    else missing++;
  }

  const lines = Object.keys(map).map(function (k) {
    return "  " + JSON.stringify(k) + ": " + JSON.stringify(map[k]);
  });
  const out = [
    "// Generated by tools/build-audio-edge.mjs -- do not edit by hand.",
    "// " + Object.keys(map).length + " clips, keyed by primary reading; audio/<sha1(reading)[:10]>.mp3",
    "window.MINNA_AUDIO = {",
    lines.join(",\n"),
    "};",
    ""
  ].join("\n");
  writeFileSync(MAP_PATH, out, "utf8");

  console.log(
    "done: " + done + " encoded, " + cached + " reused raw cache, " +
    Object.keys(map).length + " mapped, " + missing + " missing, " + failed.length + " failed in " +
    ((Date.now() - started) / 1000).toFixed(1) + "s"
  );
  if (missing || failed.length) {
    if (failed.length) console.error("failed readings:\n" + failed.map(function (f) { return "  " + f.reading + ": " + f.error; }).join("\n"));
    console.error("Re-run the same command to retry the missing clips (cached ones are skipped).");
    process.exit(1);
  }
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
