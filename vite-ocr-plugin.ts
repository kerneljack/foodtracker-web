// Label scanning reads a photographed nutrition label in the BROWSER (PaddleOCR models on onnxruntime-web). Nothing is
// loaded from a CDN: this plugin copies the files the reader needs from node_modules and ocr-models/ into the build under
// /ocr/<runtime version>-<models id>/ (and serves the same paths in `pnpm dev`), so the photo is read on the phone and the strict
// Content-Security-Policy (connect-src/script-src 'self') still holds.
//   ort-wasm-simd-threaded.mjs    the engine's loader (24 KB), from onnxruntime-web
//   ort-wasm-simd-threaded.wasm   the ONNX runtime engine (WebAssembly, 14 MB), from onnxruntime-web
//   det.onnx                      text detection model     (ocr-models/ch_PP-OCRv4_det_infer.onnx)
//   rec.onnx                      text recognition model   (ocr-models/ch_PP-OCRv4_rec_infer.onnx)
//   rec_dict.txt                  the recogniser's characters (ocr-models/ch_PP-OCRv4_rec_dict.txt)
// The path carries the runtime version and the first 8 hex digits of the hash of ocr-models/SHA256SUMS, so the server can cache
// these files forever: a new runtime or a new model is a new path.
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Plugin } from 'vite';

const require = createRequire(import.meta.url);

export interface OcrAssets {
  /** the folder name under /ocr/, e.g. "1.30.0-1a2b3c4d" */
  id: string;
  /** path under /ocr/<id>/  ->  file on disk */
  files: Record<string, string>;
}

export function locateOcrAssets(root = process.cwd()): OcrAssets {
  // onnxruntime-web does not export its package.json, so find the package folder from its main file (<package>/dist/<entry>)
  const runtime = dirname(dirname(require.resolve('onnxruntime-web')));
  const version = (JSON.parse(readFileSync(join(runtime, 'package.json'), 'utf8')) as { version: string }).version;
  const models = join(root, 'ocr-models');
  const id = `${version}-${createHash('sha256').update(readFileSync(join(models, 'SHA256SUMS'))).digest('hex').slice(0, 8)}`;
  const files: Record<string, string> = {
    'ort-wasm-simd-threaded.mjs': join(runtime, 'dist', 'ort-wasm-simd-threaded.mjs'),
    'ort-wasm-simd-threaded.wasm': join(runtime, 'dist', 'ort-wasm-simd-threaded.wasm'),
    'det.onnx': join(models, 'ch_PP-OCRv4_det_infer.onnx'),
    'rec.onnx': join(models, 'ch_PP-OCRv4_rec_infer.onnx'),
    'rec_dict.txt': join(models, 'ch_PP-OCRv4_rec_dict.txt'),
  };
  for (const [name, file] of Object.entries(files)) {
    if (!existsSync(file)) throw new Error(`OCR asset ${name} not found at ${file}: did onnxruntime-web or ocr-models change?`);
  }
  return { id, files };
}

const TYPES: Record<string, string> = { '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8' };
const typeOf = (name: string) => TYPES[name.slice(name.lastIndexOf('.'))] ?? 'application/octet-stream';

export function ocrAssets(): Plugin {
  let assets: OcrAssets;
  let outDir = '';
  let repoRoot = '';
  return {
    name: 'foodtracker-ocr-assets',
    // The client reads this to know where the files are (src/client/ocr-globals.d.ts declares it).
    config(config) {
      repoRoot = resolve(config.root ?? '.', '../..');
      assets = locateOcrAssets(repoRoot);
      return { define: { __OCR_BASE__: JSON.stringify(`/ocr/${assets.id}`) } };
    },
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      const base = `/ocr/${assets.id}/`;
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0] ?? '';
        const name = path.startsWith(base) ? path.slice(base.length) : '';
        const file = Object.hasOwn(assets.files, name) ? assets.files[name] : undefined; // not `assets.files[name]`: 'constructor' or '__proto__' would be found
        if (!file) return next();
        res.setHeader('Content-Type', typeOf(name));
        res.setHeader('Content-Length', statSync(file).size);
        createReadStream(file).pipe(res);
      });
    },
    // onnxruntime-web's code names its engine file with `new URL('...wasm', import.meta.url)`, which makes Vite emit a hashed 14 MB copy
    // into assets/. The reader always passes its own path (wasmPaths, src/client/ocr.ts), so that copy is never fetched: drop it.
    generateBundle(_options, bundle) {
      for (const name of Object.keys(bundle)) if (/^assets\/ort-wasm[^/]*\.wasm$/.test(name)) delete bundle[name];
    },
    writeBundle() {
      for (const [name, file] of Object.entries(assets.files)) {
        const target = join(outDir, 'ocr', assets.id, name);
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(file, target);
      }
      // the licences go with what is served: the models' Apache-2.0 licence and notice next to them, and the notices of the
      // third-party code (React, React Router, ONNX Runtime) at the root
      copyFileSync(join(repoRoot, 'ocr-models', 'LICENSE'), join(outDir, 'ocr', assets.id, 'LICENSE.txt'));
      copyFileSync(join(repoRoot, 'ocr-models', 'NOTICE'), join(outDir, 'ocr', assets.id, 'NOTICE.txt'));
      copyFileSync(join(repoRoot, 'THIRD-PARTY-NOTICES.md'), join(outDir, 'third-party-notices.txt'));
    },
  };
}
