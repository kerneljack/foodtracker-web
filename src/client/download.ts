// Downloading the label reader's files (about 30 MB the first time; the browser keeps them afterwards) with progress, and with a clear
// failure instead of an endless wait when the connection stalls (found 2026-12-02: on a 24 KB/s link the scan buttons sat on
// "Loading the reader..." with no explanation).

/** A download failure with a message that is safe to show. */
export class DownloadError extends Error {}

export interface DownloadProgress {
  /** bytes received so far, over all files */
  loaded: number;
  /** total bytes over all files, or null when the server did not say (e.g. a compressed response) */
  total: number | null;
}

export interface DownloadOptions {
  /** give up when no data has arrived for this long */
  stallMs?: number;
  fetchImpl?: typeof fetch;
}

const MB = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/**
 * Fetches every url completely and returns their bytes, in order. Progress is reported as data arrives. Fails with a DownloadError
 * when a file answers with an error, the network fails, or no data arrives for `stallMs` (default 30 s); a slow but moving download
 * is never cut off.
 */
export async function downloadAll(urls: readonly string[], onProgress?: (progress: DownloadProgress) => void, options: DownloadOptions = {}): Promise<Uint8Array[]> {
  const stallMs = options.stallMs ?? 30_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, stallMs);
  };

  const loadedPer = urls.map(() => 0);
  const totalPer: (number | null)[] = urls.map(() => null);
  let known = 0;
  const report = () => {
    const loaded = loadedPer.reduce((a, b) => a + b, 0);
    const total = known === urls.length && totalPer.every((t) => t !== null) ? (totalPer as number[]).reduce((a, b) => a + b, 0) : null;
    onProgress?.({ loaded, total });
  };

  const one = async (url: string, i: number): Promise<Uint8Array> => {
    let response: Response;
    try {
      response = await fetchImpl(url, { signal: controller.signal });
    } catch {
      throw new DownloadError(stalled ? 'stalled' : 'network');
    }
    if (!response.ok) throw new DownloadError(`HTTP ${response.status}`);
    alive();
    // A compressed response's Content-Length counts compressed bytes, but the stream yields decompressed ones: then the size is unknown.
    const length = Number(response.headers.get('content-length'));
    totalPer[i] = response.headers.get('content-encoding') || !Number.isFinite(length) || length <= 0 ? null : length;
    known++;
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      loadedPer[i] = bytes.length;
      report();
      return bytes;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loadedPer[i] = (loadedPer[i] ?? 0) + value.length;
        alive();
        report();
      }
    } catch {
      throw new DownloadError(stalled ? 'stalled' : 'network');
    }
    const bytes = new Uint8Array(loadedPer[i] ?? 0);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return bytes;
  };

  alive();
  try {
    return await Promise.all(urls.map(one));
  } catch (error) {
    controller.abort(); // the other files stop too
    const loaded = loadedPer.reduce((a, b) => a + b, 0);
    const reason = error instanceof DownloadError ? error.message : 'network';
    throw new DownloadError(
      reason === 'stalled'
        ? `The reader's files stopped downloading (${MB(loaded)} MB received, then nothing for ${Math.round(stallMs / 1000)} seconds). The first scan downloads about 30 MB once; on a slow connection, do it once on a fast one (at home, for example). After that it works anywhere.`
        : reason.startsWith('HTTP')
          ? `The reader's files could not be downloaded (${reason}). Try again later.`
          : `The reader's files could not be downloaded (${MB(loaded)} MB received before the connection failed). Check your connection and try again; the first scan needs about 30 MB once.`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** "Downloading the reader… 8.2 of 29.9 MB" (or without the total when it is not known). */
export function downloadLabel(progress: DownloadProgress): string {
  return progress.total ? `Downloading the reader… ${MB(progress.loaded)} of ${MB(progress.total)} MB` : `Downloading the reader… ${MB(progress.loaded)} MB`;
}
