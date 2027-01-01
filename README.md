# webp.blood

A WebP encoder and decoder, lossy and lossless, with transparency, color profiles, and animations, written in [Blood](https://blood-lang.org). It ships the [`@jfalava/webp`](wasm/README.md) WebAssembly package, a command-line tool (`bwp`), and Blood packages.

This is an experiment: Blood is pre-alpha, and so is this.

```js
import { decode, encode } from "@jfalava/webp";
import wasmUrl from "@jfalava/webp/webp.wasm?url";

const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
const { rgba, width, height } = decode(module, bytes);
const file = encode(module, rgba, width, height, { quality: 85 });
```

See [the npm package's README](wasm/README.md) for Node, Bun, Cloudflare Workers, `@jsquash/webp` compatibility, and memory limits. The WebAssembly module only takes pixels; reading JPEG, PNG, and GIF files is left to `bwp` and `webp.convert`. For files you do not trust, pass `maxPixels` to `decode` and `decodeFrames`.

## CLI

```sh
out/bwp photo.jpg photo.webp          # quality 75
out/bwp photo.jpg small.webp 85 1920  # quality 85, longest side 1920
out/bwp logo.png logo.webp lossless
out/bwp photo.webp photo.png          # back to PNG
out/bwp moving.gif moving.webp        # animations stay animated
out/bwp photo.webp                    # tells its size, color profile and frames
```

## Use from Blood

`webp` encodes and decodes pixels. It has no dependencies.

```sh
blood pkg add github:jfalava/webp.blood@v0.4.3 --path webp --caps Scheduler
```

It can use several threads, so Blood wants you to grant it the capability `.Scheduler`, even if you only use one. Give functions that need `std.tasks.Tasks` either `std.tasks.Tasks.Deterministic` for one thread or `std.tasks.PoolTasks` for all cores. Files and pixels are the same either way.

```blood
/// Four bytes per pixel: red, green, blue, alpha. The empty bytes mean sRGB, or hold an ICC profile.
fn save(rgba: [u8], width: u32, height: u32) -> Vec<u8> needs { std.tasks.Tasks } fails { webp.Error } {
    let how = webp.Options.usual()
    how.quality = 85.0
    webp.encode(rgba, width, height, how, b"")?
}

/// Refuses files above 50 megapixels.
fn load(file: [u8]) -> webp.Picture needs { std.tasks.Tasks } fails { webp.DecodeError } { webp.decode(file, 50_000_000)? }
```

`webp.RowEncoder` and `webp.RowDecoder` do the same a few rows at a time, on one thread and in less memory. `webp.Animation` encodes frames one by one, and `webp.frames` decodes them. `webp.probe` only reads the size.

`webp.encode`, `webp.Options`, `webp.Error`, `webp.RowEncoder`, `webp.Animation`, `webp.decode`, `webp.Picture`, `webp.RowDecoder`, `webp.frames`, `webp.Frames`, `webp.Shown`, `webp.probe`, `webp.Info` and `webp.DecodeError` are the API. Other public names can change at any time.

`webp.convert` takes an image file instead: `webp.convert.convert(file, max_side, how, max_pixels)`. Add `webp` as above first, because `webp.convert` uses it and Blood wants the grant for both.

```sh
blood pkg add github:jfalava/webp.blood@v0.4.3 --path convert --name webp.convert --caps Scheduler
```

## Packages

| Package | What it does |
| --- | --- |
| `webp` | RGBA pixels to WebP, and back. No dependencies. |
| `webp.convert` (in `convert/`) | Image file to WebP: decode, shrink, turn upright, encode. Also WebP to PNG. |
| `bwp` (in `cli/`) | The command-line tool. |
| `webp.wasm` (in `wasm/`) | The WebAssembly exports and their JavaScript loaders. |

## Limits

- Lossy pictures can have up to 16,383 pixels on a side, and lossless ones 16,384. The format does not allow more.
- The format stores color at half the resolution in lossy files, so thin colored lines lose some of it at any quality.
- There are no counterparts to libwebp's target size, target PSNR, near-lossless mode, and reduced alpha quality.
- Transparency is always exact.
- Pixels have 8 bits per sample, as in the format. `bwp` reads 16-bit files as 8-bit.
- Color profiles stay. Other metadata, such as EXIF, is dropped, and `bwp` turns photos upright first.
- The decoder gives the same pixels as `dwebp`, bit for bit, in every file that `wasm/check.mjs` tests.

## Sizes and times

On average, the default lossy encoder made smaller files than libwebp at the same visual quality in about a third of the CPU time.

**Changes in 0.4.0.** On 66 pictures from the [QOI benchmark](https://qoiformat.org/benchmark/), lossless `effort` 2 took 62.0 seconds of WebAssembly CPU time in Node 26, down from 99.1 in 0.3.1. Files were 0.09% smaller by geometric mean. The default produced identical files. Effort 2 now keeps the default's file whenever it is smaller. Compared with `cwebp -lossless -exact` (libwebp 1.5.0), effort 2 made files 3.0% smaller by geometric mean. Six files were larger, by as much as 20% on an icon.

At the visual quality of `cwebp -q 95`, the default lossy encoder went from 1.1% larger than libwebp to 0.3% smaller by SSIMULACRA2 and 0.4% smaller by Butteraugli on 14 texture crops (512×480). On one photo it got 2% larger by SSIMULACRA2 than in 0.3.1.

**Earlier benchmarks.** These compare the encoder before 0.4.0 with libwebp 1.5.0 at its defaults (`-m 4`). The 40 test pictures are photos, artwork, screenshots, and textures, and none of them was used to tune the encoder.

**Lossy.** This is how much smaller files are at the same score, on average over scores of libwebp's qualities 75 to 95:

| `effort` | by SSIMULACRA2 | by Butteraugli | CPU time |
| --- | ---: | ---: | ---: |
| 0 | 9.4% | 13.0% | 4.4 times less |
| 1, the default | 15.7% | 20.8% | 2.8 times less |
| 2 | 17.1% | 22.2% | 1.4 times less |

- Kodak's photos gain least of the photos, 9% at quality 90 by SSIMULACRA2. Screenshots gain most, 25%.
- Close-ups of textures at quality 95 are the exception. They come out as large as libwebp's.
- Quality 100 scores higher than libwebp's on average, 89.6 against 87.1 by SSIMULACRA2, in files 10% larger. On 1 of the 40 pictures it does not reach libwebp's score by SSIMULACRA2, and on 2 by Butteraugli.
- The same quality number gives about the same SSIMULACRA2 score, in files 13 to 20% smaller from 50 to 98. Single pictures can score up to 6 points lower.
- Next to the edge of transparency, colors were never over 3 dB behind libwebp's in 858 files. bwebp's were in 399.

**Lossless.** Files are 2.7% smaller on average in 2.0 times less CPU time. None of the 40 was larger. With `effort` 2 files are 3.2% smaller, none was larger, and it takes 2.5 times as long as libwebp.

Pictures of noise, which libwebp barely compresses, do well too: a synthetic photo of smooth waves with per-pixel noise comes out 45% smaller than libwebp's at `effort` 1, and a synthetic screenshot 3% smaller.

[The npm package's README](wasm/README.md#instead-of-jsquashwebp) compares the WebAssembly module with `@jsquash/webp`.

## Build

You need Blood 0.0.30, Clang 16 or newer (18 or newer on AArch64, or Apple Clang 17 or newer on macOS arm64), `wasm-ld` (which `BLOOD_WASM_LD` can point to), Node, and libwebp's tools for `wasm/check.mjs`.

```sh
mkdir -p out
blood build bwp.main -o out/bwp
blood build webp.wasm.c_open_encoder --emit cdylib --target wasm32-unknown-unknown --opt s -o out/webp.wasm
blood test
node wasm/check.mjs out/webp.wasm
node wasm/fuzz.mjs out/webp.wasm
```

## License

[MIT](LICENSE) for this repository's code. Third-party notices are separate: [`webp/NOTICE`](webp/NOTICE) carries Needle Tools' MIT license notice for [bwebp](https://github.com/needle-tools/bwebp), which the `webp` package started from.
