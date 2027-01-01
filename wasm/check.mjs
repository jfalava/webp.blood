// Encodes generated pictures with the built module and decodes them with libwebp's `dwebp`, and the other way round. Both
// decoders have to give the same pixels, bit for bit.
// Usage: node wasm/check.mjs out/webp.wasm, with cwebp, dwebp, gif2webp and webpmux installed
import { deepStrictEqual, ok, rejects, strictEqual, throws } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import * as jsquash from "./jsquash.mjs";
import { decode, decodeFrames, encode, encodeFrames, probe } from "./webp.mjs";

const wasm = process.argv[2];
const module = new WebAssembly.Module(readFileSync(wasm));
const dir = mkdtempSync(join(tmpdir(), "check-"));
const at = (name) => join(dir, name);

/** Runs a program and returns what it wrote to its file `out`. */
function run(name, args, out) {
  const { status, stderr, error } = spawnSync(name, args, { encoding: "utf8" });
  if (status !== 0) throw error ?? new Error(`${name} ${args.join(" ")}: ${stderr}`);
  return out && readFileSync(at(out));
}

// Around the edges of a block (4), of a macroblock (16) and of the squares of lossless files.
const SIZES = [[1, 1], [1, 9], [9, 1], [2, 2], [15, 17], [16, 16], [17, 15], [33, 64], [130, 70], [16383, 1], [1, 16383], [500, 333]];
const QUALITIES = [100, 90, 75, 30, 0];
/** How far below `cwebp` at the same quality a picture's PSNR can be, in dB. */
const BEHIND = 2;

/**
 * Smooth waves of color with a hard-edged disc. `texture` adds fine detail everywhere. `clear` makes the outside of the disc
 * transparent, with a soft rim or, if it's "hard", none.
 */
function picture(width, height, { texture = 0, clear = "" } = {}) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rim = Math.min(width, height) / 3 - Math.hypot(x - width / 2, y - height / 2);
      const detail = texture * Math.sin(x * 1.1) * Math.sin(y * 0.9);
      const alpha = clear === "hard" ? (rim > 0 ? 255 : 0) : clear ? rim * 40 : 255;
      rgba.set([128 + 90 * Math.sin(x / 23) + detail, 128 + 90 * Math.sin(y / 31) + detail, (rim > 0 ? 200 : 90) + detail, alpha], (y * width + x) * 4);
    }
  }
  return { rgba, width, height };
}

/** A few colors in hard-edged shapes, which lossless files keep in a palette. */
function drawing(width, height, colors) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = ((x >> 3) * 7 + (y >> 2) * 3 + ((x * y) >> 6)) % colors;
      rgba.set([(c * 37) & 255, (c * 91) & 255, (c * 151) & 255, 255], (y * width + x) * 4);
    }
  }
  return { rgba, width, height };
}

function png({ rgba, width, height }) {
  const chunk = (name, data) => {
    const out = Buffer.concat([Buffer.alloc(4), Buffer.from(name), data, Buffer.alloc(4)]);
    out.writeUInt32BE(data.length);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** The pixels that `dwebp` makes of a file. */
function reference(file) {
  writeFileSync(at("a.webp"), file);
  const pam = run("dwebp", ["-quiet", "-pam", at("a.webp"), "-o", at("a.pam")], "a.pam");
  const end = pam.indexOf("ENDHDR\n") + 7;
  const [, width, height] = /WIDTH (\d+)\nHEIGHT (\d+)\n/.exec(pam.subarray(0, end).toString("latin1"));
  return { width: +width, height: +height, rgba: new Uint8ClampedArray(pam.subarray(end)) };
}

/** Fails at the first pixel that differs, which says more than two long arrays. */
function same(got, wanted, what) {
  strictEqual(got.length, wanted.length, `${what}: length`);
  if (Buffer.compare(Buffer.from(got.buffer, got.byteOffset, got.length), Buffer.from(wanted.buffer, wanted.byteOffset, wanted.length)) === 0) return;
  const i = got.findIndex((v, k) => v !== wanted[k]) & ~3;
  throw new Error(`${what}: pixel ${i / 4} is ${got.subarray(i, i + 4)} instead of ${wanted.subarray(i, i + 4)}`);
}

/** How close the visible colors are, in dB. Errors count as much as alpha lets them show. */
function psnr(got, wanted) {
  let [sum, count] = [0, 1e-9];
  for (let i = 0; i < got.length; i += 4) {
    const share = wanted[i + 3] / 255;
    count += 3 * share;
    for (let c = 0; c < 3; c++) sum += share * (got[i + c] - wanted[i + c]) ** 2;
  }
  return sum === 0 ? Infinity : 10 * Math.log10(255 ** 2 / (sum / count));
}

/** Decodes a file here and with `dwebp`, compares and returns the pixels. */
function decoded(file, what) {
  const wanted = reference(file);
  const got = decode(module, file);
  deepStrictEqual([got.width, got.height], [wanted.width, wanted.height], what);
  same(got.rgba, wanted.rgba, what);
  return got;
}

let count = 0;
function checked(name) {
  console.log(`ok: ${name}`);
  count++;
}

try {
  const ahead = [];
  for (const [width, height] of SIZES) {
    for (const kind of [{}, { texture: 60 }, { clear: "soft" }, { clear: "hard" }]) {
      const source = picture(width, height, kind);
      const what = `${width}x${height} ${JSON.stringify(kind)}`;
      writeFileSync(at("a.png"), png(source));
      for (const quality of QUALITIES) {
        const other = psnr(reference(run("cwebp", ["-quiet", "-q", `${quality}`, at("a.png"), "-o", at("b.webp")], "b.webp")).rgba, source.rgba);
        for (const effort of [0, 1, 2]) {
          const file = encode(module, source.rgba, width, height, { quality, effort });
          const { rgba } = decoded(file, `${what} at quality ${quality}, effort ${effort}`);
          for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== source.rgba[i]) throw new Error(`${what}: alpha changed`);
          const score = psnr(rgba, source.rgba);
          // A few pixels say little, and at quality 0 files are smaller on purpose.
          const compared = quality > 0 && width > 9 && height > 9;
          if (compared) ahead.push(score - other);
          if (compared && score < other - BEHIND) throw new Error(`${what} at quality ${quality}, effort ${effort}: ${score.toFixed(1)} dB, and cwebp ${other.toFixed(1)}`);
        }
      }
    }
  }
  checked(`lossy files, ${(ahead.reduce((a, b) => a + b) / ahead.length).toFixed(1)} dB ahead of cwebp on average and ${(-Math.min(...ahead)).toFixed(1)} behind at worst`);

  for (const [width, height] of SIZES) {
    const pictures = [picture(width, height), picture(width, height, { texture: 60, clear: "soft" }), ...[1, 2, 3, 4, 5, 16, 17, 200].map((n) => drawing(width, height, n))];
    for (const [i, { rgba }] of pictures.entries()) {
      let usual;
      for (const effort of [0, 1, 2]) {
        const file = encode(module, rgba, width, height, { lossless: true, exact: true, effort });
        if (effort === 1) usual = file.length;
        if (effort === 2) ok(file.length <= usual, `lossless ${i}, ${width}x${height}: effort 2 took ${file.length} bytes, effort 1 took ${usual}`);
        same(decoded(file, `lossless ${i}, ${width}x${height}`).rgba, rgba, `lossless ${i}, ${width}x${height}, effort ${effort}`);
      }
    }
  }
  checked("lossless files are exact");

  {
    // Colors of pixels that nobody sees can go, but the others have to stay.
    const { rgba, width, height } = picture(130, 70, { texture: 60, clear: "hard" });
    const file = encode(module, rgba, width, height, { lossless: true });
    ok(file.length < encode(module, rgba, width, height, { lossless: true, exact: true }).length, "hidden colors cost bytes");
    strictEqual(psnr(decoded(file, "without hidden colors").rgba, rgba), Infinity);
    checked("hidden colors only stay if asked");
  }

  {
    // Wide enough for four partitions, and with too many numbers for one buffer.
    const { rgba, width, height } = picture(1500, 1100, { texture: 60, clear: "soft" });
    for (const options of [{ quality: 90 }, { quality: 100, effort: 0 }, { lossless: true, effort: 0 }]) {
      const file = encode(module, rgba, width, height, options);
      decoded(file, JSON.stringify(options));
      let next = 0;
      const rows = (y, n) => {
        strictEqual(y, next);
        next += n;
        return rgba.slice(y * width * 4, (y + n) * width * 4);
      };
      deepStrictEqual(encode(module, rows, width, height, options), file, "rows and a whole picture make different files");
    }
    checked("rows make the same file");
  }

  {
    // Noise in every fourth macroblock row makes the first token partition too big for its 24-bit length.
    const side = 7808;
    let seed = 123456;
    const rows = (y, n) => {
      const rgba = new Uint8Array(side * n * 4);
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
      for (let row = 0; row < n; row++) {
        if ((y + row) % 64 >= 16) continue;
        for (let i = row * side * 4; i < (row + 1) * side * 4; i++) {
          if (i % 4 === 3) continue;
          seed ^= seed << 13;
          seed ^= seed >>> 17;
          seed ^= seed << 5;
          rgba[i] = seed;
        }
      }
      return rgba;
    };
    writeFileSync(at("a.webp"), encode(module, rows, side, side, { quality: 100 }));
    run("dwebp", ["-quiet", at("a.webp")]);
    checked("a token partition too large for its size field");
  }

  {
    const icc = Buffer.from(Array.from({ length: 333 }, (_, i) => (i * 31) & 255));
    const { rgba, width, height } = picture(40, 30, { clear: "soft" });
    for (const lossless of [false, true]) {
      const file = encode(module, rgba, width, height, { lossless, icc });
      writeFileSync(at("a.webp"), file);
      deepStrictEqual(run("webpmux", ["-get", "icc", at("a.webp"), "-o", at("a.icc")], "a.icc"), icc);
      deepStrictEqual(Buffer.from(decode(module, file).icc), icc);
      deepStrictEqual(probe(module, file.subarray(0, 30)), { width, height, animated: false });
    }
    checked("color profiles stay");
  }

  // What cwebp can make of a picture that ours never does.
  const OPTIONS = [
    "-m 0", "-m 6 -q 95", "-q 5", "-q 100", "-segments 1", "-sns 100 -segments 4", "-f 0", "-f 100", "-f 100 -nostrong", "-f 60 -sharpness 7", "-f 100 -nostrong -sharpness 3",
    "-partition_limit 100", "-low_memory", "-mt", "-pass 10 -size 4000", "-sharp_yuv", "-alpha_method 0", "-alpha_filter none", "-alpha_filter best", "-alpha_q 40", "-alpha_q 0", "-noalpha",
    "-pre 2 -q 40", "-jpeg_like", "-lossless -z 0", "-lossless -z 3", "-lossless -z 6", "-lossless -z 9", "-near_lossless 40", "-lossless -exact -m 6", "-lossless -hint graph",
  ];
  for (const [width, height] of [[1, 1], [17, 15], [130, 70], [500, 333]]) {
    const pictures = [picture(width, height), picture(width, height, { texture: 60 }), picture(width, height, { clear: "soft" }), picture(width, height, { clear: "hard", texture: 20 }), drawing(width, height, 2), drawing(width, height, 14), drawing(width, height, 200)];
    for (const source of pictures) {
      writeFileSync(at("a.png"), png(source));
      for (const options of OPTIONS) decoded(run("cwebp", ["-quiet", ...options.split(" "), at("a.png"), "-o", at("b.webp")], "b.webp"), `cwebp ${options}, ${width}x${height}`);
    }
  }
  checked("files from cwebp");
  {
    const icc = Buffer.from(Array.from({ length: 200 }, (_, i) => i));
    writeFileSync(at("a.icc"), icc);
    writeFileSync(at("a.png"), png(picture(50, 40)));
    run("cwebp", ["-quiet", at("a.png"), "-o", at("b.webp")]);
    const { icc: got } = decode(module, run("webpmux", ["-set", "icc", at("a.icc"), at("b.webp"), "-o", at("c.webp")], "c.webp"));
    deepStrictEqual(Buffer.from(got), icc);
    checked("color profiles from webpmux");
  }

  // Animations: a box that moves over a still picture, once with holes.
  for (const clear of ["", "hard"]) {
    const [width, height] = [90, 61];
    const pictures = Array.from({ length: 9 }, (_, k) => {
      const { rgba } = picture(width, height, { clear });
      for (let y = 20; y < 33; y++) for (let x = 0; x < 11; x++) rgba.set([250, 20 * k, 30, k % 3 === 2 && clear ? 0 : 255], (y * width + x + 7 * k) * 4);
      return { rgba, milliseconds: 30 + k };
    });
    // One that repeats the last makes that one stay.
    const given = [...pictures, { rgba: pictures[8].rgba, milliseconds: 100 }];
    for (const options of [{ lossless: true, exact: true }, { lossless: true, exact: true, effort: 0 }, { quality: 85 }, { quality: 40, effort: 2 }]) {
      const what = `animation ${clear} ${JSON.stringify(options)}`;
      const file = encodeFrames(module, given, width, height, { ...options, loops: 3 });
      const all = decodeFrames(module, file);
      deepStrictEqual([all.width, all.height, all.loops], [width, height, 3], what);
      deepStrictEqual(all.frames.map(({ milliseconds }) => milliseconds), [...pictures.slice(0, 8).map(({ milliseconds }) => milliseconds), 138], what);
      for (const [k, { rgba }] of all.frames.entries()) {
        if (options.lossless) same(rgba, pictures[k].rgba, `${what}, frame ${k}`);
        else ok(psnr(rgba, pictures[k].rgba) > 24, `${what}, frame ${k}: ${psnr(rgba, pictures[k].rgba)}`);
      }
      same(decode(module, file).rgba, all.frames[0].rgba, `${what}, first frame`);
      deepStrictEqual(probe(module, file), { width, height, animated: true });
      // libwebp has to read every frame. The first one is the whole picture.
      writeFileSync(at("film.webp"), file);
      for (let k = 1; k <= 9; k++) {
        const { rgba } = decoded(run("webpmux", ["-get", "frame", `${k}`, at("film.webp"), "-o", at("f.webp")], "f.webp"), `${what}, chunk ${k}`);
        if (k === 1) same(rgba, all.frames[0].rgba, `${what}, chunk 1`);
      }
    }
  }
  checked("animations");

  {
    // A red picture of 3x1 pixels where a blue one blinks.
    writeFileSync(at("a.gif"), Buffer.from("R0lGODlhAwABAIAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwECAAAsAAAAAAMAAQAAAgKECwAh+QQIBQAAACwBAAAAAQABAAACAkwBACH5BAQGAAAALAIAAAABAAEAAAICTAEAOw==", "base64"));
    const { frames, loops } = decodeFrames(module, run("gif2webp", ["-quiet", at("a.gif"), "-o", at("b.webp")], "b.webp"));
    const [red, blue] = [[255, 0, 0, 255], [0, 0, 255, 255]];
    deepStrictEqual(frames.map(({ rgba }) => [...rgba]), [[red, red, red], [red, blue, red], [red, [0, 0, 0, 0], blue]].map((f) => f.flat()));
    // GIF files count repeats, and WebP files how often to play it all.
    strictEqual(loops, 3);
    checked("an animation from gif2webp");
  }

  {
    const { rgba, width, height } = picture(100, 50);
    const file = encode(module, rgba, width, height);
    decode(module, file, { maxPixels: 5000 });
    throws(() => decode(module, file, { maxPixels: 4999 }), /maxPixels/);
    throws(() => decode(module, file.subarray(0, file.length - 40)), /damaged/);
    throws(() => decode(module, new Uint8Array(0)), /damaged/);
    throws(() => decode(module, file, { maxPixels: NaN }), RangeError);
    const film = encodeFrames(module, [0, 1, 2].map((k) => ({ rgba: picture(100, 50, { texture: 20 * k }).rgba, milliseconds: 10 })), width, height);
    strictEqual(decodeFrames(module, film, { maxPixels: 15000 }).frames.length, 3);
    throws(() => decodeFrames(module, film, { maxPixels: 14999 }), /maxPixels/);
    decode(module, film, { maxPixels: 5000 });
    for (const quality of [NaN, null, -1, 101, "90"]) throws(() => encode(module, rgba, width, height, { quality }), RangeError);
    throws(() => encode(module, rgba, width, height, { effort: 3 }), RangeError);
    throws(() => encode(module, rgba, width, height + 1), /four bytes per pixel/);
    throws(() => encode(module, new Uint8Array(0), 0, 0), /sides/);
    throws(() => encode(module, new Uint8Array(16384 * 4), 16384, 1), /16,383/);
    encode(module, new Uint8Array(16384 * 4), 16384, 1, { lossless: true });
    throws(() => encodeFrames(module, [], width, height), /sides/);
    checked("limits");
  }

  {
    const { rgba, width, height } = picture(60, 50, { clear: "soft" });
    await jsquash.init(module);
    const file = await jsquash.encode({ data: rgba, width, height }, { quality: 80, method: 6 });
    ok(file instanceof ArrayBuffer);
    deepStrictEqual(new Uint8Array(file), encode(module, rgba, width, height, { quality: 80, effort: 2 }));
    const back = await jsquash.decode(file);
    deepStrictEqual([back.width, back.height], [width, height]);
    same(back.data, decode(module, new Uint8Array(file)).rgba, "jSquash's decode");
    same((await jsquash.decode(await jsquash.encode({ data: rgba, width, height }, { lossless: 1, exact: 1 }))).data, rgba, "jSquash's lossless");
    await rejects(jsquash.encode({ data: rgba, width, height }, { target_size: 1000 }), /target_size/);
    checked("the functions of jSquash");
  }
} finally {
  rmSync(dir, { recursive: true });
}
console.log(`${count} checks passed`);
