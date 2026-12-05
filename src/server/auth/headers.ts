import type { MiddlewareHandler } from 'hono';
import type { Config } from '../config.ts';

// The app is a same-origin SPA: scripts, styles, images, fonts, fetches, the manifest and the
// service worker all come from this origin. No inline scripts or styles, nothing framed, no plugins.
// ONE exception: connect-src also names https://world.openfoodfacts.org, because the browser looks a product up by barcode there directly
// (docs/adr/0010). Open Food Facts images, if they are ever shown, need an explicit img-src addition.
// 'wasm-unsafe-eval' (script-src only) lets the browser compile WebAssembly, which the label-scan OCR engine is
// (docs/adr/0008). It does NOT allow eval(), new Function() or inline scripts. Everything the scanner loads
// (the engine, the two models and the character list) is served from this origin under /ocr/.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' https://world.openfoodfacts.org",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

export function securityHeaders(config: Config): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const h = c.res.headers;
    h.set('Content-Security-Policy', CSP);
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'same-origin');
    h.set('X-Frame-Options', 'DENY');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Resource-Policy', 'same-origin');
    // camera: this origin only (label and barcode photos come through the browser's file picker, which may offer the camera); everything else is off.
    h.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
    if (config.production) h.set('Strict-Transport-Security', 'max-age=15552000');
    // Private, per-user data: never cached by the browser history or an intermediary.
    if (c.req.path.startsWith('/api/')) h.set('Cache-Control', 'no-store');
  };
}
