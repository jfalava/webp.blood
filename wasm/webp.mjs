/** Statuses the encoder's functions return instead of a length. */
const ENCODE_FAILURES = {
  "-2": "rgba needs four bytes per pixel, and sides of 1 to 16,383 pixels, or 16,384 if lossless",
  "-3": "the file is larger than 2 GiB",
};

/** Statuses the decoder's functions return instead of a length. */
const DECODE_FAILURES = {
  "-1": "the file is damaged, or isn't a WebP file",
  "-2": "the file is damaged, or isn't a WebP file",
  "-3": "the picture or its frames have more than maxPixels pixels",
};

/** An instance of its own for every call, because WebAssembly memory never shrinks. */
function fresh(module) {
  const { exports: wasm } = new WebAssembly.Instance(module, {});
  wasm.__wasm_call_ctors?.();
  const alloc = (size) => {
    const at = wasm.blood_alloc(size, 16) >>> 0;
    if (at === 0) throw new Error("webp: out of memory");
    return at;
  };
  /** Copies bytes into the instance and returns where they are. */
  const put = (bytes) => {
    const at = alloc(Math.max(bytes.length, 1));
    new Uint8Array(wasm.memory.buffer).set(bytes, at);
    return at;
  };
  return { wasm, alloc, put, slot: alloc(8) };
}

const handleIn = ({ wasm, slot }) => new BigUint64Array(wasm.memory.buffer, slot, 1)[0];

/** Returns `status`, or throws what it means if it is below 0. */
function checked(status, failures) {
  if (status < 0) throw new Error(`webp: ${failures[status]}`);
  return status;
}

/** `maxPixels` as the module takes it, in 32 bits. Without this, Infinity would turn into 0, and -1 into no limit. */
function limited(maxPixels) {
  if (!(maxPixels >= 0)) throw new RangeError("webp: maxPixels must be a number from 0 on");
  return Math.min(maxPixels, 2 ** 32 - 1);
}

/** Options as the module takes them. It would silently take NaN and null for 0. */
function encoderOptions({ quality = 75, lossless = false, effort = 1, exact = false, icc = new Uint8Array(0) }) {
  if (typeof quality !== "number" || !(quality >= 0 && quality <= 100)) throw new RangeError("webp: quality must be a number from 0 to 100");
  if (![0, 1, 2].includes(effort)) throw new RangeError("webp: effort must be 0, 1 or 2");
  return { quality, lossless: +Boolean(lossless), effort, exact: +Boolean(exact), icc };
}

/** Takes the finished file out of an instance. */
function takeFile(instance, size) {
  const { wasm, alloc } = instance;
  checked(size, ENCODE_FAILURES);
  const output = alloc(size);
  checked(wasm.webp_take_file(handleIn(instance), output, size), ENCODE_FAILURES);
  return new Uint8Array(wasm.memory.buffer, output, size).slice();
}

/** Rows handed over at a time, a multiple of 16. */
const BAND = 64;

/**
 * Encodes pixels as WebP, such as those of a canvas's `getImageData`. They are red, green, blue and alpha.
 *
 * To save memory, `rgba` can be a function that returns only the `rows` rows from row `y` on:
 * `(y, rows) => context.getImageData(0, y, width, rows).data`. It is called once for each part of the picture, from the top down.
 *
 * @param {WebAssembly.Module} module
 * @param {Uint8Array | Uint8ClampedArray | ((y: number, rows: number) => Uint8Array | Uint8ClampedArray)} rgba
 * @param {number} width
 * @param {number} height
 * @param {{ quality?: number, lossless?: boolean, effort?: 0 | 1 | 2, exact?: boolean, icc?: Uint8Array }} [options]
 *   `quality` goes from 0 to 100, and is 75 if you leave it out. `lossless` keeps every pixel, whatever the quality is.
 *   `effort` is 1 if you leave it out, and 2 takes longest. `exact` keeps the colors of fully transparent pixels in lossless files.
 *   `icc` is the color profile of the pixels, which are in sRGB without one.
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function encode(module, rgba, width, height, options = {}) {
  const { quality, lossless, effort, exact, icc } = encoderOptions(options);
  // The module makes the same of sides that aren't whole numbers.
  width >>>= 0;
  height >>>= 0;
  const stride = width * 4;
  if (typeof rgba !== "function" && rgba.length !== height * stride) checked(-2, ENCODE_FAILURES);
  const instance = fresh(module);
  const { wasm, alloc, put, slot } = instance;
  checked(wasm.webp_open_encoder(width, height, quality, lossless, effort, exact, put(icc), icc.length, slot, 1), ENCODE_FAILURES);
  const band = alloc(Math.min(BAND, height) * stride);
  for (let y = 0; y < height; y += BAND) {
    const rows = Math.min(BAND, height - y);
    const part = typeof rgba === "function" ? rgba(y, rows) : rgba.subarray(y * stride, (y + rows) * stride);
    if (part.length !== rows * stride) checked(-2, ENCODE_FAILURES);
    new Uint8Array(wasm.memory.buffer).set(part, band);
    checked(wasm.webp_encoder_rows(handleIn(instance), band, part.length, slot, 1), ENCODE_FAILURES);
  }
  return takeFile(instance, wasm.webp_finish_encoder(handleIn(instance), slot, 1));
}

/**
 * Encodes an animation. All frames need the same size, such as those that `decodeFrames` returns.
 *
 * A frame like the one before it makes that one stay longer, so files can have fewer frames.
 *
 * @param {WebAssembly.Module} module
 * @param {Iterable<{ rgba: Uint8Array | Uint8ClampedArray, milliseconds: number }>} frames Taken one at a time, so a generator
 *   that makes them on the way saves memory.
 * @param {number} width
 * @param {number} height
 * @param {{ loops?: number, quality?: number, lossless?: boolean, effort?: 0 | 1 | 2, exact?: boolean, icc?: Uint8Array }} [options]
 *   `loops` is how many times to play them, or 0 for no end. The rest is as for `encode`.
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function encodeFrames(module, frames, width, height, { loops = 0, ...options } = {}) {
  const { quality, lossless, effort, exact, icc } = encoderOptions(options);
  if (!Number.isInteger(loops) || loops < 0 || loops > 65535) throw new RangeError("webp: loops must be a whole number from 0 to 65,535");
  const instance = fresh(module);
  const { wasm, alloc, put, slot } = instance;
  checked(wasm.webp_open_animation(width, height, quality, lossless, effort, exact, loops, put(icc), icc.length, slot, 1), ENCODE_FAILURES);
  const size = width * height * 4;
  const input = alloc(size);
  for (const { rgba, milliseconds } of frames) {
    if (rgba.length !== size) checked(-2, ENCODE_FAILURES);
    if (!(milliseconds >= 0)) throw new RangeError("webp: milliseconds must be a number from 0 on");
    new Uint8Array(wasm.memory.buffer).set(rgba, input);
    // The most the format can hold is four and a half hours.
    checked(wasm.webp_animation_add(handleIn(instance), input, size, Math.min(Math.round(milliseconds), 0xffffff), slot, 1), ENCODE_FAILURES);
  }
  return takeFile(instance, wasm.webp_finish_animation(handleIn(instance), slot, 1));
}

/** What the start of a file says. */
function measure({ wasm, alloc }, input, length) {
  const info = alloc(16);
  checked(wasm.webp_probe(input, length, info, 4), DECODE_FAILURES);
  const [width, height, iccSize, animated] = new Uint32Array(wasm.memory.buffer, info, 4);
  return { width, height, iccSize, animated: animated === 1 };
}

/**
 * Reads the size of a WebP picture without decoding it, to make room for it or to refuse it early. The first 30 bytes of a
 * file are enough. Throws if there are fewer.
 *
 * @param {WebAssembly.Module} module
 * @param {Uint8Array} file
 * @returns {{ width: number, height: number, animated: boolean }}
 */
export function probe(module, file) {
  const instance = fresh(module);
  const { width, height, animated } = measure(instance, instance.put(file.subarray(0, 64)), Math.min(file.length, 64));
  return { width, height, animated };
}

/**
 * Decodes a WebP file. Of an animation, this is the first picture.
 *
 * `rgba` fits `new ImageData(rgba, width, height)`. It holds colors as the profile in `icc` means them, or sRGB if that is
 * empty. A canvas ignores the profile.
 *
 * @param {WebAssembly.Module} module
 * @param {Uint8Array} file
 * @param {{ maxPixels?: number }} [options] The most pixels the picture can have. Lower it for files you don't trust, as
 *   memory and time grow with it: a small file can claim to be large.
 * @returns {{ width: number, height: number, rgba: Uint8ClampedArray<ArrayBuffer>, icc: Uint8Array<ArrayBuffer>, animated: boolean }}
 */
export function decode(module, file, { maxPixels = 64 * 1024 * 1024 } = {}) {
  const limit = limited(maxPixels);
  const instance = fresh(module);
  const { wasm, alloc, put, slot } = instance;
  const input = put(file);
  const { width, height, iccSize, animated } = measure(instance, input, file.length);
  const profile = alloc(Math.max(iccSize, 1));
  const kept = checked(wasm.webp_open_picture(input, file.length, limit, slot, 1, profile, iccSize), DECODE_FAILURES);
  const icc = new Uint8Array(wasm.memory.buffer, profile, kept).slice();
  // The module decodes most pictures while it hands their rows over, so they never have to be in its memory whole.
  const stride = width * 4;
  const rgba = new Uint8ClampedArray(stride * height);
  const room = Math.min(40, height) * stride;
  const window = alloc(room);
  for (let at = 0; at < rgba.length; ) {
    const size = checked(wasm.webp_next_rows(handleIn(instance), window, room, slot, 1), DECODE_FAILURES) * stride;
    rgba.set(new Uint8Array(wasm.memory.buffer, window, size), at);
    at += size;
  }
  return { width, height, rgba, icc, animated };
}

/**
 * Decodes all pictures of an animation. A still picture has one, to show for 0 milliseconds.
 *
 * Play them `loops` times, or forever if that is 0. The rest is as for `decode`.
 *
 * @param {WebAssembly.Module} module
 * @param {Uint8Array} file
 * @param {{ maxPixels?: number }} [options] The most pixels of all pictures together. Each takes 4 bytes in the result.
 * @returns {{ width: number, height: number, icc: Uint8Array<ArrayBuffer>, loops: number, frames: { rgba: Uint8ClampedArray<ArrayBuffer>, milliseconds: number }[] }}
 */
export function decodeFrames(module, file, { maxPixels = 64 * 1024 * 1024 } = {}) {
  const limit = limited(maxPixels);
  const instance = fresh(module);
  const { wasm, alloc, put, slot } = instance;
  const input = put(file);
  const { width, height, iccSize } = measure(instance, input, file.length);
  const profile = alloc(Math.max(iccSize, 1));
  const info = alloc(8);
  const kept = checked(wasm.webp_open_frames(input, file.length, limit, slot, 1, profile, iccSize, info, 2), DECODE_FAILURES);
  const icc = new Uint8Array(wasm.memory.buffer, profile, kept).slice();
  const [loops, count] = new Uint32Array(wasm.memory.buffer, info, 2);
  const size = width * height * 4;
  const output = alloc(size);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const milliseconds = checked(wasm.webp_next_frame(handleIn(instance), output, size, slot, 1), DECODE_FAILURES);
    frames.push({ rgba: new Uint8ClampedArray(wasm.memory.buffer, output, size).slice(), milliseconds });
  }
  return { width, height, icc, loops, frames };
}
