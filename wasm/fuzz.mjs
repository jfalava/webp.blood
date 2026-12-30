// Checks how much memory calls take, and then damages small files in thousands of ways: the module has to refuse or read each
// without a crash, soon and in little memory. The same seed always makes the same files.
// Usage: node wasm/fuzz.mjs out/webp.wasm [RUNS, default 6000] [SEED, default 1], with cwebp installed
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode, decodeFrames, encode, encodeFrames, probe } from "./webp.mjs";

const [, , wasm, runs = "6000", seed = "1"] = process.argv;
/** The most that one file can take. Undamaged ones take a hundredth of the time, so slow machines are fine. */
const MOST_SECONDS = 5;
const MOST_MEGABYTES = 64;
const small = { maxPixels: 1 << 20 };

let state = Number(seed) * 2654435761 >>> 0 || 1;
/** A whole number below `n`. */
function random(n) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) % n;
}
const pick = (list) => list[random(list.length)];

const module = new WebAssembly.Module(readFileSync(wasm));
/** The last instance, whose memory shows how much a call took. */
let last;
WebAssembly.Instance = class extends WebAssembly.Instance {
  constructor(...args) {
    super(...args);
    last = this;
  }
};
const megabytes = () => last.exports.memory.buffer.byteLength / 2 ** 20;

/** Waves with some noise. With `clear`, alpha changes everywhere. */
function waves(width, height, clear) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const noise = Math.imul(x * 7919 + y * 104729, 2654435761) >>> 27;
      rgba[i] = 128 + 90 * Math.sin(x / 37) + noise;
      rgba[i + 1] = 128 + 90 * Math.sin(y / 41) + noise;
      rgba[i + 2] = (x + y) / 8 + noise;
      rgba[i + 3] = clear ? 255 - ((x + y) >> 5) : 255;
    }
  }
  return rgba;
}

// Room for a canvas, the result and JavaScript has to be left in the 128 MiB of a Worker. Limits are in MiB.
for (const [what, clear, options, limit, decodeLimit] of [
  ["a photo", false, {}, 23, 4],
  ["a photo at quality 98", false, { quality: 98 }, 61, 7],
  ["a photo with transparency", true, {}, 100, 35],
  ["a photo with transparency, quickly", true, { effort: 0 }, 35, 35],
  ["a lossless photo", false, { lossless: true, effort: 0 }, 63, 20],
]) {
  const [width, height] = [2400, 1600];
  const rgba = waves(width, height, clear);
  const file = encode(module, (y, rows) => rgba.subarray(y * width * 4, (y + rows) * width * 4), width, height, options);
  const taken = megabytes();
  decode(module, file);
  console.log(`${what} of ${width}x${height}: ${taken.toFixed(1)} MiB to encode, ${megabytes().toFixed(1)} MiB to decode`);
  if (taken > limit || megabytes() > decodeLimit) throw new Error(`expected at most ${limit} and ${decodeLimit} MiB`);
}

const dir = mkdtempSync(join(tmpdir(), "fuzz-"));
/** What cwebp makes of one of our files. */
function cwebp(source, ...options) {
  writeFileSync(join(dir, "a.webp"), source);
  const run = spawnSync("cwebp", ["-quiet", ...options, join(dir, "a.webp"), "-o", join(dir, "b.webp")], { encoding: "utf8" });
  if (run.status !== 0) throw run.error ?? new Error(run.stderr);
  return readFileSync(join(dir, "b.webp"));
}

const [width, height] = [40, 30];
const still = [false, true].map((clear) => waves(width, height, clear));
/** Few colors, which get a palette. */
const flat = still[0].map((v, i) => (i % 4 === 3 ? 255 : v & 0xc0));
const exact = [encode(module, still[0], width, height, { lossless: true }), encode(module, still[1], width, height, { lossless: true })];
const frames = Array.from({ length: 4 }, (_, k) => ({ rgba: still[k & 1].map((v, i) => (i % 97 < 40 * k ? 255 - v : v)), milliseconds: 40 }));
const files = [
  ...exact,
  encode(module, flat, width, height, { lossless: true }),
  encode(module, waves(200, 160, false), 200, 160, { quality: 95, icc: new Uint8Array(50) }),
  ...still.flatMap((rgba) => [30, 90].map((quality) => encode(module, rgba, width, height, { quality }))),
  ...[{ lossless: true }, { quality: 80 }].map((options) => encodeFrames(module, frames, width, height, options)),
  cwebp(exact[0], "-q", "60", "-segments", "3"),
  cwebp(exact[0], "-q", "20", "-nostrong", "-f", "90", "-sharpness", "4"),
  cwebp(exact[1], "-q", "80", "-alpha_method", "0", "-alpha_filter", "best"),
  cwebp(exact[1], "-lossless", "-z", "9"),
].map((file) => Buffer.from(file));
rmSync(dir, { recursive: true });

/** Where the chunks of a file start, and those in its frames. */
function parts(file) {
  const out = [];
  const walk = (at, end) => {
    while (at + 8 <= end) {
      out.push(at);
      const size = file.readUInt32LE(at + 4);
      if (file.toString("latin1", at, at + 4) === "ANMF") walk(at + 24, Math.min(end, at + 8 + size));
      at += 8 + size + (size & 1);
    }
  };
  walk(12, file.length);
  return out;
}

function damaged(file) {
  let out = Buffer.from(file);
  const starts = parts(out);
  if (random(5) === 0) {
    // Some chunks many times, which takes the longest.
    const from = pick(starts);
    const to = Math.min(out.length, from + 8 + out.readUInt32LE(from + 4));
    out = Buffer.concat([out.subarray(0, to), ...Array(pick([1, 10, 1000, 20_000])).fill(out.subarray(from, to)), out.subarray(to)]).subarray(0, 1 << 20);
    if (random(2)) return out;
  }
  if (random(6) === 0) out = out.subarray(0, 1 + random(out.length));
  // Mostly in the headers, of the file or of a chunk.
  const start = random(2) ? 0 : Math.min(pick(starts), out.length - 1);
  const reach = Math.min(pick([16, 64, out.length]), out.length - start);
  for (let n = 1 + random(4); n > 0; n--) {
    const at = start + random(reach);
    out[at] = pick([out[at] ^ (1 << random(8)), random(256), 0, 255]);
  }
  return out;
}

const readers = [(b) => decode(module, b, small), (b) => decodeFrames(module, b, small), (b) => probe(module, b)];
const counts = { read: 0, refused: 0, failed: 0 };
let [slowest, largest] = [0, 0];
for (let n = 0; n < Number(runs); n++) {
  const file = damaged(pick(files));
  const read = readers[Math.min(random(5) >> 1, 2)];
  const began = performance.now();
  let problem;
  try {
    read(file);
    counts.read++;
  } catch (error) {
    if (error.message.startsWith("webp:")) counts.refused++;
    else problem = `${error}`;
  }
  const seconds = (performance.now() - began) / 1000;
  slowest = Math.max(slowest, seconds);
  largest = Math.max(largest, megabytes());
  if (seconds > MOST_SECONDS) problem ??= `took ${seconds.toFixed(1)} s`;
  if (megabytes() > MOST_MEGABYTES) problem ??= `took ${megabytes().toFixed(0)} MiB`;
  if (problem) {
    counts.failed++;
    const name = join(tmpdir(), `fuzz-${seed}-${n}.webp`);
    writeFileSync(name, file);
    console.log(`FAILED ${problem}: ${read.toString().slice(7)} of ${name}, ${file.length} bytes`);
    if (counts.failed === 5) break;
  }
}
console.log(`${counts.read} read, ${counts.refused} refused, ${counts.failed} failed. The slowest took ${slowest.toFixed(1)} s, and the largest ${largest.toFixed(0)} MiB.`);
process.exitCode = counts.failed ? 1 : 0;
