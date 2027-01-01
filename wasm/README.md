# @jfalava/webp

A WebP encoder and decoder in one WebAssembly module of 174 KB after gzip, with no dependencies. It runs in browsers, Workers, Node, and Bun, on one thread with no `SharedArrayBuffer`. Written in [Blood](https://blood-lang.org), which is pre-alpha, and so is this.

Compile the module once and pass it to each call. Calls block until they finish, so in a browser run them in a worker. With Vite:

```js
import { decode, encode } from "@jfalava/webp";
import wasmUrl from "@jfalava/webp/webp.wasm?url";

const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
const { width, height } = canvas;
const rows = (y, count) => context.getImageData(0, y, width, count).data;
const file = encode(module, rows, width, height, { quality: 85 });
const { rgba } = decode(module, file);
```

`encode` calls `rows` for up to 64 rows at a time, so the pixels of the whole canvas never have to be in memory at once unless the file is lossless. All pixels in one typed array work too, and produce the same file.

In Node or Bun:

```js
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const module = new WebAssembly.Module(
  readFileSync(fileURLToPath(import.meta.resolve("@jfalava/webp/webp.wasm"))),
);
```

In Cloudflare Workers, import the module directly (Workers cannot compile WebAssembly at runtime):

```js
import module from "@jfalava/webp/webp.wasm";
```

`encode` and `encodeFrames` take 4-byte RGBA pixels (`Uint8Array` or `Uint8ClampedArray`), up to 16,383 pixels per side for lossy files and 16,384 for lossless; the module only takes pixels and does not decode JPEG, PNG, or GIF. Each call runs in a fresh WebAssembly instance and returns copied JavaScript buffers (`Uint8Array` or `Uint8ClampedArray`), so you can keep them without copying and the runtime can reclaim WebAssembly memory after the call returns. Damaged files or exceeding `maxPixels` throw an `Error`, and invalid options throw a `RangeError`.

For files you do not trust, pass `maxPixels` to `decode` or `decodeFrames` (default `67_108_864` pixels), because memory and time grow with it and a small file can claim large dimensions. `probe` reads the width, height, and whether a file is animated from the first 30 bytes without decoding.

## Functions

| Function | What it does |
| --- | --- |
| `encode` | Pixels to WebP, all at once or by rows |
| `encodeFrames` | Frames to an animation |
| `probe` | The size of a picture, from the first bytes of a file |
| `decode` | WebP to pixels |
| `decodeFrames` | All frames of an animation |

## Options

| Option | What it does |
| --- | --- |
| `quality` | 0 to 100, and 75 if you leave it out. The same number looks about as good as in libwebp. |
| `effort` | 0, 1, or 2, and 1 if you leave it out. 2 takes much longer and saves little. |
| `lossless` | Keeps every pixel. |
| `exact` | Keeps the colors of fully transparent pixels in lossless files. |
| `icc` | The color profile of the pixels, which are in sRGB without one. |

## Memory

This is the most WebAssembly memory that a call took for synthetic pictures of 2400×1600, in MiB. The ranges are over pictures with more and less noise and different kinds of transparency:

| Call | `@jsquash/webp` | this |
| --- | ---: | ---: |
| `encode` at quality 75 | 51 | 12 to 15 |
| `encode` at quality 95 | 74 to 88 | 20 to 21 |
| `encode` at quality 75 with transparency | 115 to 166 | 45 to 48 |
| `encode` without loss | 95 to 168 | 22 to 51 |
| `decode` of a lossy file | 16 to 19 | 3 to 6 |
| `decode` of a lossy file with transparency | 28 | 17 to 20 |
| `decode` of a lossless file | 33 to 43 | 16 to 23 |

JavaScript needs memory as well: all pixels of such a picture take 15 MiB. A Cloudflare Worker has 128 MB for everything, so set `maxPixels` there.

## Instead of @jsquash/webp

`@jfalava/webp/jsquash` has the `encode` and `decode` of [`@jsquash/webp`](https://github.com/jamsinclair/jSquash):

```js
import { decode, encode, init } from "@jfalava/webp/jsquash";

await init(module); // Without this, it loads webp.wasm from next to its own file.
const file = await encode(imageData, { quality: 85 });
const picture = await decode(file);
```

`method` picks the effort: up to 2 is 0, 3 and 4 are 1, and 5 and 6 are 2. Options that only tune libwebp do nothing. `target_size`, `target_PSNR`, `near_lossless`, and `alpha_quality` throw, because leaving them out would make a different file than you asked for.

In 0.4.0, lossless `effort` 2 took 37% less CPU time than in 0.3.1 on 66 pictures in Node 26. It now keeps the default's file whenever it is smaller.

These earlier benchmarks compare the encoder before 0.4.0 with `@jsquash/webp` 1.5.0 in Node 26 on one core:

| 12 pictures, 26 megapixels in all | `@jsquash/webp` | this |
| --- | ---: | ---: |
| Encode at quality 75 | 3.3 s | 1.2 s |
| Encode at quality 95 | 4.3 s | 1.7 s |
| Decode a file of quality 75 | 0.58 s | 0.36 s |
| Decode a file of quality 95 | 0.78 s | 0.61 s |
| Encode without loss | 21.3 s | 6.6 s |
| Decode a lossless file | 0.88 s | 0.59 s |
| WebAssembly after gzip, encoder and decoder | 175 KB | 176 KB |

At the same visual quality, lossy files are 15.7% smaller by SSIMULACRA2 and 20.8% smaller by Butteraugli, on average over 40 pictures. Lossless files are 2.7% smaller, and none of the 40 was larger. With `effort` 2 that becomes 3.2%, but it takes 2.8 times as long as `@jsquash/webp`. The [repository's README](https://github.com/jfalava/webp.blood#sizes-and-times) has the details and the exceptions.

The [repository](https://github.com/jfalava/webp.blood) has the source, tests, limits, and build steps.
