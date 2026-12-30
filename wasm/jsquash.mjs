// The functions of @jsquash/webp, for projects that already call those.
import { decode as read, encode as write } from "./webp.mjs";

/** @type {Promise<WebAssembly.Module> | undefined} */
let ready;

/** The module that `init` got, or the one next to this file. */
function loaded() {
  ready ??= WebAssembly.compileStreaming(fetch(new URL("./webp.wasm", import.meta.url)));
  return ready;
}

/**
 * Sets the module to use. Without this, the first call loads `webp.wasm` from where this file is, which Node.js and Workers can't.
 *
 * @param {WebAssembly.Module | Promise<WebAssembly.Module>} module
 * @returns {Promise<void>}
 */
export async function init(module) {
  ready = Promise.resolve(module);
  await ready;
}

/** Options of jSquash that change what a file has to be like. Leaving them out without a word would be worse than failing. */
const UNSUPPORTED = { target_size: 0, target_PSNR: 0, near_lossless: 100, alpha_quality: 100 };

/**
 * Encodes pixels as WebP.
 *
 * @param {{ data: Uint8Array | Uint8ClampedArray, width: number, height: number }} image Such as an `ImageData`.
 * @param {{ quality?: number, method?: number, lossless?: number | boolean, exact?: number | boolean, [option: string]: unknown }} [options]
 *   As in jSquash. `method` goes from 0 to 6: up to 2 is this encoder's effort 0, 3 and 4 are 1, and 5 and 6 are 2. Options that
 *   only tune libwebp do nothing here, and `target_size`, `target_PSNR`, `near_lossless` and `alpha_quality` throw.
 * @returns {Promise<ArrayBuffer>}
 */
export async function encode({ data, width, height }, options = {}) {
  for (const [name, usual] of Object.entries(UNSUPPORTED)) {
    if ((options[name] ?? usual) !== usual) throw new TypeError(`webp: ${name} isn't supported`);
  }
  const { quality = 75, method = 4, lossless = 0, exact = 0 } = options;
  const effort = method <= 2 ? 0 : method <= 4 ? 1 : 2;
  return write(await loaded(), data, width, height, { quality, lossless: Boolean(lossless), effort, exact: Boolean(exact) }).buffer;
}

/**
 * Decodes a WebP file. Of an animation, this is the first picture.
 *
 * @param {ArrayBuffer | Uint8Array} file
 * @param {{ maxPixels?: number }} [options] As for `decode` in `webp.mjs`, and new here.
 * @returns {Promise<ImageData>} Where there is no `ImageData`, such as in Node.js, an object with the same `data`, `width` and `height`.
 */
export async function decode(file, options) {
  const { rgba, width, height } = read(await loaded(), file instanceof Uint8Array ? file : new Uint8Array(file), options);
  if (typeof ImageData !== "undefined") return new ImageData(rgba, width, height);
  return /** @type {ImageData} */ ({ data: rgba, width, height, colorSpace: "srgb" });
}
