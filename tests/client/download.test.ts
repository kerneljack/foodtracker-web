// Downloading the label reader's files: progress, the bytes themselves, and a clear failure instead of an endless wait.
import { describe, expect, it } from 'vitest';
import { DownloadError, downloadAll, downloadLabel, type DownloadProgress } from '../../src/client/download.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fake server: each url answers with these chunks, waiting `gapMs` before each; `hangAfter` chunks then never sends more. */
function fakeFetch(files: Record<string, { chunks: number[]; gapMs?: number; hangAfter?: number; status?: number; encoding?: string }>): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const file = files[url];
    if (!file) throw new TypeError('network');
    const size = file.chunks.reduce((a, b) => a + b, 0);
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (file.hangAfter !== undefined && index >= file.hangAfter) {
          await new Promise<void>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
        }
        if (index >= file.chunks.length) return controller.close();
        await sleep(file.gapMs ?? 0);
        controller.enqueue(new Uint8Array(file.chunks[index++]!).fill(index));
      },
    });
    const headers: Record<string, string> = { 'content-length': String(size) };
    if (file.encoding) headers['content-encoding'] = file.encoding;
    return new Response(body, { status: file.status ?? 200, headers });
  }) as unknown as typeof fetch;
}

describe('downloadAll', () => {
  it('returns every file whole and in order, and reports progress up to the total', async () => {
    const seen: DownloadProgress[] = [];
    const [a, b] = await downloadAll(['/a', '/b'], (p) => seen.push(p), { fetchImpl: fakeFetch({ '/a': { chunks: [3, 4] }, '/b': { chunks: [5] } }) });
    expect(a).toHaveLength(7);
    expect(Array.from(a!)).toEqual([1, 1, 1, 2, 2, 2, 2]);
    expect(b).toHaveLength(5);
    expect(seen.at(-1)).toEqual({ loaded: 12, total: 12 });
    expect(seen.every((p, i) => i === 0 || p.loaded >= seen[i - 1]!.loaded)).toBe(true);
  });

  it('does not claim a total for a compressed response (its length counts compressed bytes)', async () => {
    const seen: DownloadProgress[] = [];
    await downloadAll(['/a'], (p) => seen.push(p), { fetchImpl: fakeFetch({ '/a': { chunks: [10], encoding: 'gzip' } }) });
    expect(seen.at(-1)).toEqual({ loaded: 10, total: null });
  });

  it('gives up with a clear message when nothing arrives for the stall time, saying how much came', async () => {
    const started = Date.now();
    const error = await downloadAll(['/a', '/b'], undefined, { stallMs: 80, fetchImpl: fakeFetch({ '/a': { chunks: [500_000, 500_000], hangAfter: 1 }, '/b': { chunks: [10] } }) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DownloadError);
    expect((error as Error).message).toMatch(/stopped downloading \(0\.5 MB received/);
    expect((error as Error).message).toMatch(/fast one/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('never cuts off a download that is slow but still moving', async () => {
    const [a] = await downloadAll(['/a'], undefined, { stallMs: 80, fetchImpl: fakeFetch({ '/a': { chunks: [1, 1, 1, 1, 1, 1], gapMs: 40 } }) });
    expect(a).toHaveLength(6); // 240 ms in total, longer than the stall time, but never 80 ms without data
  });

  it('explains an HTTP error and a network failure', async () => {
    const http = await downloadAll(['/a'], undefined, { fetchImpl: fakeFetch({ '/a': { chunks: [1], status: 404 } }) }).catch((e: unknown) => e);
    expect((http as Error).message).toMatch(/could not be downloaded \(HTTP 404\)/);
    const network = await downloadAll(['/missing'], undefined, { fetchImpl: fakeFetch({}) }).catch((e: unknown) => e);
    expect(network).toBeInstanceOf(DownloadError);
    expect((network as Error).message).toMatch(/connection failed/);
  });
});

describe('downloadLabel', () => {
  it('says how much has arrived, with the total when known', () => {
    expect(downloadLabel({ loaded: 8_200_000, total: 29_900_000 })).toBe('Downloading the reader… 8.2 of 29.9 MB');
    expect(downloadLabel({ loaded: 1_500_000, total: null })).toBe('Downloading the reader… 1.5 MB');
  });
});
