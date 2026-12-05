// Serves the built client (dist/client) from the same app, same origin as the API. No dependency:
// a small handler over node:fs. It only ever answers GET/HEAD for paths OUTSIDE /api, and never
// leaves its root directory.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { MiddlewareHandler } from 'hono';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', // the OCR runtime's loader module: a wrong type makes the browser refuse to run it
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream', // the OCR models
};

/** Vite's hashed bundles: the name changes whenever the content does, so they may be cached forever. */
const HASHED = /^\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/;
/** The label-scan OCR files live under /ocr/<runtime version>-<models id>/ (vite-ocr-plugin.ts): a new runtime or model is a new path, so these never change either. */
const OCR_VERSIONED = /^\/ocr\/\d+\.\d+\.\d+-[0-9a-f]{8}\//;

interface Found {
  path: string;
  size: number;
  type: string;
}

export function staticHandler(rootDir: string): MiddlewareHandler {
  const root = resolve(rootDir);
  // The root's real location, resolved once (independent audit 2026-12-01): a file is served only if its REAL path (symlinks
  // followed) is inside it, so a symlink in the build output cannot expose a file elsewhere on the machine.
  let realRoot: string | null = null;

  async function readFileUnder(urlPath: string): Promise<Found | null> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    // Reject anything that could step outside the root or name a hidden file.
    if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').some((part) => part === '..' || part.startsWith('.'))) return null;
    const file = resolve(join(root, decoded));
    if (file !== root && !file.startsWith(root + sep)) return null;
    try {
      realRoot ??= await realpath(root);
      const real = await realpath(file);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) return null;
      const info = await stat(real);
      if (!info.isFile()) return null;
      const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
      return { path: real, size: info.size, type };
    } catch {
      return null;
    }
  }

  return async (c, next) => {
    const path = c.req.path;
    // The API is never answered from here, so an unknown /api path stays a JSON 404 (or 401).
    if (path === '/api' || path.startsWith('/api/') || (c.req.method !== 'GET' && c.req.method !== 'HEAD')) return next();

    let file = await readFileUnder(path === '/' ? '/index.html' : path);
    let route = false;
    // Not under /ocr/: a made-up engine or model path must be a plain 404, never the app shell served as an immutable file.
    if (!file && extname(path) === '' && !path.startsWith('/ocr/')) {
      // A client-side route such as /settings: the SPA decides what to show.
      file = await readFileUnder('/index.html');
      route = true;
    }
    if (!file) return next();

    const isShell = route || path === '/' || path === '/index.html';
    const cache = HASHED.test(path) || OCR_VERSIONED.test(path)
      ? 'public, max-age=31536000, immutable'
      : isShell || path === '/sw.js' || path === '/manifest.webmanifest'
        ? 'no-cache' // always revalidate: a new deploy must reach the browser (and the service worker) promptly
        : 'public, max-age=3600';
    const headers = {
      'Content-Type': file.type,
      'Content-Length': String(file.size),
      'Cache-Control': cache,
      ...(path === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
    };
    if (c.req.method === 'HEAD') return c.body(null, 200, headers);
    // Always streamed, whatever the size: a file read whole into memory per request stays there for as long as a client refuses to read
    // it, so a few thousand stalled connections for a 331 KB bundle took the server past its 1 GB limit (found in the 2026-10-22 review).
    return c.body(Readable.toWeb(createReadStream(file.path)) as unknown as ReadableStream, 200, headers);
  };
}
