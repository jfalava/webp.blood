# @jfalava/webp

A WebP encoder and decoder in one WebAssembly module of 167 KB after gzip, without dependencies. It runs in browsers,
workers, Node and Bun, and needs no `SharedArrayBuffer`, because each call runs on one thread. It is written in
[Blood](https://blood-lang.org), which is pre-alpha, and so is this.

You compile the module once and pass it to each call. Calls block until they are done, so in a browser make them in
a worker. With Vite:

```js
import { decode, encode } from "@jfalava/webp";
import wasmUrl from "@jfalava/webp/webp.wasm?url";

const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
const { width, height } = canvas;
const rows = (y, count) => context.getImageData(0, y, width, count).data;
const file = encode(module, rows, width, height, { quality: 85 });
const { rgba } = decode(module, file);
```

`encode` calls `rows` for up to 64 rows at a time, so the pixels of the whole canvas never have to be in memory at once
unless the file is to be lossless. All pixels in one array work too, and make the same file.

In Node or Bun:

```js
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const module = new WebAssembly.Module(readFileSync(fileURLToPath(import.meta.resolve("@jfalava/webp/webp.wasm"))));
```

In Cloudflare Workers, import the module. That gives a compiled one, and Workers can't compile it at run time:

```js
import module from "@jfalava/webp/webp.wasm";
```

## Options

| Option | What it does |
| --- | --- |
| `quality` | 0 to 100, and 75 if you leave it out. The same number looks about as good as in libwebp. |
| `effort` | 0, 1 or 2, and 1 if you leave it out. 2 takes much longer and saves little. |
| `lossless` | Keeps every pixel. |
| `exact` | Keeps the colors of fully transparent pixels in lossless files. |
| `icc` | The color profile of the pixels, which are in sRGB without one. |

For files you don't trust, pass `maxPixels` to `decode` or `decodeFrames`, because memory and time grow with it. `probe`
tells the size of a picture from the first 30 bytes of its file.

## Instead of @jsquash/webp

`@jfalava/webp/jsquash` has the `encode` and `decode` of [`@jsquash/webp`](https://github.com/jamsinclair/jSquash):

```js
import { decode, encode, init } from "@jfalava/webp/jsquash";

await init(module); // Without this, it loads webp.wasm from next to its own file.
const file = await encode(imageData, { quality: 85 });
const picture = await decode(file);
```

`method` picks the effort: up to 2 is 0, 3 and 4 are 1, and 5 and 6 are 2. Options that only tune libwebp do nothing.
`target_size`, `target_PSNR`, `near_lossless` and `alpha_quality` throw, because leaving them out would make a different
file than you asked for.

Compared with version 1.5.0 of `@jsquash/webp` in Node 26, which has Chromium's engine, on one core of a cloud server:

| 12 pictures, 26 megapixels in all | `@jsquash/webp` | this |
| --- | ---: | ---: |
| Encode at quality 75 | 3.2 s | 1.4 s |
| Encode at quality 95 | 4.1 s | 2.0 s |
| Decode a file of quality 75 | 0.58 s | 0.56 s |
| Decode a file of quality 95 | 0.76 s | 0.74 s |
| Encode without loss, 11 of the pictures | 13.4 s | 5.1 s |
| Decode those | 0.56 s | 0.41 s |
| WebAssembly after gzip, encoder and decoder | 175 KB | 167 KB |

At the same visual quality, lossy files are 12.6% smaller by SSIMULACRA2 and 17.3% smaller by Butteraugli, on average over
40 pictures. Lossless files are 1.2% smaller. With `effort` 2 that becomes 1.9%, but it takes twice as long as
`@jsquash/webp`. The [repository's README](https://github.com/jfalava/webp.blood#sizes-and-times) has the details and the
exceptions.

## Memory

This is the most WebAssembly memory that a call took for a synthetic, noisy picture of 2400x1600, in MiB:

| Call | `@jsquash/webp` | this |
| --- | ---: | ---: |
| `encode` at quality 75 | 51 | 21 |
| `encode` at quality 95 | 74 | 50 |
| `encode` at quality 75 with transparency | 115 to 166 | 91 to 93 |
| `encode` without loss | 153 | 64 |
| `decode` of a lossy file | 19 | 3 to 5 |
| `decode` of a lossless file | 33 | 18 |

JavaScript needs memory as well: all pixels of such a picture take 15 MiB. A Cloudflare Worker has 128 MB for everything,
so set `maxPixels` there.

## Functions

| Function | What it does |
| --- | --- |
| `encode` | Pixels to WebP, all at once or by rows |
| `encodeFrames` | Frames to an animation |
| `probe` | The size of a picture, from the first bytes of a file |
| `decode` | WebP to pixels |
| `decodeFrames` | All frames of an animation |

The [repository](https://github.com/jfalava/webp.blood) describes the limits, sizes and speed.
