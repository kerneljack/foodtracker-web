// The browser's request to Open Food Facts, with a fake fetch (no test ever reaches the real service).
import { describe, expect, it } from 'vitest';
import { LookupError, fetchProduct } from '../../src/client/offLookup.ts';

const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('fetchProduct', () => {
  it('keeps the barcode that was asked for, never the answer\'s own `code` text', async () => {
    const fake = answer({ status: 1, product: { code: '<b>1</b>', product_name: 'Lentils', nutriments: { proteins_100g: 9 } } });
    const product = await fetchProduct('5017689065690', undefined, fake);
    expect(product.barcode).toBe('5017689065690');
    expect(product.name).toBe('Lentils');
  });

  it('sends only the barcode and the field list: no cookies, no referrer', async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    const fake = (async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ status: 0 }), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(fetchProduct('5017689065690', undefined, fake)).rejects.toMatchObject({ kind: 'not-found' });
    expect(seen!.url).toMatch(/^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/5017689065690\?fields=[a-z_,-]+$/);
    expect(seen!.init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
  });

  it('says what went wrong: not found, busy, an error status, unreachable, unreadable', async () => {
    await expect(fetchProduct('5017689065690', undefined, answer({}, 404))).rejects.toMatchObject({ kind: 'not-found' });
    await expect(fetchProduct('5017689065690', undefined, answer({}, 429))).rejects.toMatchObject({ kind: 'busy' });
    await expect(fetchProduct('5017689065690', undefined, answer({}, 503))).rejects.toMatchObject({ kind: 'busy' });
    await expect(fetchProduct('5017689065690', undefined, answer({}, 500))).rejects.toMatchObject({ kind: 'error' });
    const offline = (async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
    await expect(fetchProduct('5017689065690', undefined, offline)).rejects.toBeInstanceOf(LookupError);
    await expect(fetchProduct('5017689065690', undefined, offline)).rejects.toMatchObject({ kind: 'unreachable' });
    const garbage = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    await expect(fetchProduct('5017689065690', undefined, garbage)).rejects.toMatchObject({ kind: 'error' });
  });
});
