// Looking a product up by barcode at Open Food Facts, from the browser (docs/adr/0010): their product answer allows any website to read it
// (Access-Control-Allow-Origin: *), so nothing passes through this server and no firewall rule is needed. The one origin is named in the
// Content-Security-Policy (src/server/auth/headers.ts). Nothing but the barcode is sent, no cookies, no custom headers (which would force a
// preflight request); the person's own internet address is what Open Food Facts sees, and its rate limit is per address.
import { parseOffProduct, type LookupProduct } from '../domain/index.ts';

export const OFF_ORIGIN = 'https://world.openfoodfacts.org';
const FIELDS = 'code,product_name,brands,countries_tags,nutrition_data_per,nutriments,completeness,quantity,product_quantity_unit,serving_quantity_unit';
const TIMEOUT_MS = 15_000;

export type LookupErrorKind = 'not-found' | 'busy' | 'unreachable' | 'error';

export class LookupError extends Error {
  readonly kind: LookupErrorKind;
  constructor(kind: LookupErrorKind, message: string) {
    super(message);
    this.name = 'LookupError';
    this.kind = kind;
  }
}

/** The product for a barcode; throws a LookupError (with a message safe to show) when there is none or it could not be read. */
export async function fetchProduct(barcode: string, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<LookupProduct> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  const onAbort = () => timeout.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    let response: Response;
    try {
      response = await fetchImpl(`${OFF_ORIGIN}/api/v2/product/${encodeURIComponent(barcode)}?fields=${FIELDS}`, {
        signal: timeout.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new LookupError('unreachable', "Couldn't reach Open Food Facts. Check your connection and try again.");
    }
    if (response.status === 404) throw new LookupError('not-found', "Open Food Facts doesn't have this barcode. Use the label scan, or type the values.");
    if (response.status === 429 || response.status === 503) throw new LookupError('busy', 'Open Food Facts is busy right now. Wait a minute and try again.');
    if (!response.ok) throw new LookupError('error', `Open Food Facts answered with an error (${response.status}). Try again later.`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new LookupError('error', 'Open Food Facts sent an answer this app could not read.');
    }
    const product = parseOffProduct(body);
    if (!product) throw new LookupError('not-found', "Open Food Facts doesn't have this barcode. Use the label scan, or type the values.");
    // always the number that was asked for: the answer's own `code` is community-controlled text and must not become the stored barcode
    return { ...product, barcode };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
