// The dev-server middleware of vite-ocr-plugin.ts looks files up by name from the request path: a name such as "constructor" or
// "__proto__" must be an ordinary miss (next()), never an error (found in the 2026-10-22 review: a plain-object lookup returned
// Object.prototype members and the next line threw).
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ocrAssets } from '../../vite-ocr-plugin.ts';

type Middleware = (req: { url?: string }, res: { setHeader: (k: string, v: unknown) => void; end: () => void }, next: () => void) => void;

function devMiddleware(): { base: string; run: Middleware } {
  const plugin = ocrAssets() as unknown as {
    config: (c: { root: string }) => { define: Record<string, string> };
    configureServer: (s: { middlewares: { use: (m: Middleware) => void } }) => void;
  };
  const defined = plugin.config({ root: join(process.cwd(), 'src', 'client') }); // the plugin looks two folders up from the Vite root
  const base = JSON.parse(defined.define.__OCR_BASE__ as string) as string;
  let run: Middleware | undefined;
  plugin.configureServer({ middlewares: { use: (m) => (run = m) } });
  if (!run) throw new Error('no middleware registered');
  return { base, run };
}

describe('vite-ocr-plugin dev middleware', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'missing.onnx'])('passes /%s on to the next handler without throwing', (name) => {
    const { base, run } = devMiddleware();
    let passed = false;
    expect(() => run({ url: `${base}/${name}` }, { setHeader: () => {}, end: () => {} }, () => (passed = true))).not.toThrow();
    expect(passed).toBe(true);
  });

  it('still answers a real file', () => {
    const { base, run } = devMiddleware();
    const headers: Record<string, unknown> = {};
    let passed = false;
    const res = { setHeader: (k: string, v: unknown) => (headers[k] = v), end: () => {}, on: () => res, once: () => res, emit: () => true, write: () => true };
    // a real file is piped to the response; here we only check it was recognised (headers set, next not called)
    try {
      run({ url: `${base}/rec_dict.txt` }, res as never, () => (passed = true));
    } catch {
      /* the fake response cannot be piped into; recognition is what counts */
    }
    expect(passed).toBe(false);
    expect(headers['Content-Type']).toBe('text/plain; charset=utf-8');
  });
});
