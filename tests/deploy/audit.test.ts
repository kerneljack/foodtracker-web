// scripts/qa/audit.mjs asks npm about every locked package. The network call is not tested here, but the parts that
// can silently make the audit useless are: reading the lockfile (it once read only the first of two YAML documents,
// 15 packages instead of 204, and reported "no advisories") and the accepted-advisory list.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without types
import { ACCEPTED, classify, fetchAdvisories, fetchOsv, osvOnly, parseLock } from '../../scripts/qa/audit.mjs';

// The real ACCEPTED list is empty now, so the accept path is exercised with a sample list passed in.
const SAMPLE_ACCEPTED = { 'GHSA-67mh-4wv8-2f99': 'a sample accepted advisory, with the reason written out in full' };

describe('audit.mjs', () => {
  it('reads every package of the real lockfile, not just the first YAML document', () => {
    const { versions, count } = parseLock(readFileSync('pnpm-lock.yaml', 'utf8'));
    expect(count).toBeGreaterThan(100);
    for (const name of ['hono', 'better-sqlite3', 'drizzle-orm', 'react', 'vite', '@hono/node-server']) expect(versions[name], name).toBeDefined();
    expect(versions['@pnpm/exe.linux-x64'] ?? versions['@pnpm/exe.android-arm64']).toBeDefined(); // the first document too
  });

  it('reads scoped names, quoted keys and peer suffixes', () => {
    const lock = "packages:\n\n  '@scope/pkg@1.2.3':\n    resolution: {}\n\n  plain@4.5.6:\n    resolution: {}\n\n  'with-peer@7.0.0(react@19.0.0)':\n    resolution: {}\n\nsnapshots:\n\n  x@1:\n";
    expect(parseLock(lock).versions).toEqual({ '@scope/pkg': ['1.2.3'], plain: ['4.5.6'], 'with-peer': ['7.0.0'] });
  });

  it('separates new advisories from accepted ones', () => {
    const id = Object.keys(SAMPLE_ACCEPTED)[0]!;
    const { fresh, accepted } = classify(
      {
        esbuild: [{ severity: 'moderate', vulnerable_versions: '<=0.24.2', title: 't', url: `https://github.com/advisories/${id}` }],
        lodash: [{ severity: 'high', vulnerable_versions: '<4.17.21', title: 'Command Injection', url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm' }],
      },
      SAMPLE_ACCEPTED,
    );
    expect(accepted.map((a: { name: string }) => a.name)).toEqual(['esbuild']);
    expect(fresh.map((a: { name: string }) => a.name)).toEqual(['lodash']);
  });

  it('every accepted advisory has a written reason', () => {
    for (const [id, reason] of Object.entries({ ...ACCEPTED, ...SAMPLE_ACCEPTED })) expect((reason as string).length, id).toBeGreaterThan(30);
    expect(classify({ lodash: [{ severity: 'high', vulnerable_versions: '<1', title: 't', url: 'https://github.com/advisories/GHSA-67mh-4wv8-2f99' }] }).fresh).toHaveLength(1); // nothing is accepted unless it is in the list
  });

  it('sends only names and versions, and fails loudly when the service answers with an error', async () => {
    let sent = '';
    const ok = await fetchAdvisories({ hono: ['4.0.0'] }, async (_url: string, init: { body: string }) => {
      sent = init.body;
      return { ok: true, json: async () => ({}) };
    });
    expect(ok).toEqual({});
    expect(JSON.parse(sent)).toEqual({ hono: ['4.0.0'] });
    await expect(fetchAdvisories({}, async () => ({ ok: false, status: 503 }))).rejects.toThrow('503');
  });

  it('asks OSV in batches and maps the answers back to name@version', async () => {
    const calls: unknown[] = [];
    const found = await fetchOsv({ a: ['1.0.0', '2.0.0'], b: ['3.0.0'] }, async (_url: string, init: { body: string }) => {
      const { queries } = JSON.parse(init.body) as { queries: { package: { name: string }; version: string }[] };
      calls.push(queries);
      return { ok: true, json: async () => ({ results: queries.map((q) => (q.package.name === 'b' ? { vulns: [{ id: 'GHSA-aaaa-bbbb-cccc' }] } : {})) }) };
    });
    expect(found.get('b@3.0.0')).toEqual(['GHSA-aaaa-bbbb-cccc']);
    expect(found.has('a@1.0.0')).toBe(false);
    expect(calls).toHaveLength(1);
    const many = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`p${i}`, ['1.0.0']]));
    let batches = 0;
    await fetchOsv(many, async (_url: string, init: { body: string }) => {
      batches++;
      return { ok: true, json: async () => ({ results: JSON.parse(init.body).queries.map(() => ({})) }) };
    });
    expect(batches).toBe(3); // 500 per request
    await expect(fetchOsv({ a: ['1.0.0'] }, async () => ({ ok: false, status: 429 }))).rejects.toThrow('429');
  });

  it('reports only what OSV adds: not what npm already said, and not accepted advisories', () => {
    const accepted = Object.keys(SAMPLE_ACCEPTED)[0]!;
    const npm = { lodash: [{ severity: 'high', vulnerable_versions: '<4.17.21', title: 't', url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm' }] };
    const osv = new Map([['lodash@4.17.20', ['GHSA-35jh-r3h4-6jhm']], ['esbuild@0.18.20', [accepted]], ['evil@1.0.0', ['MAL-2025-1234']]]);
    expect(osvOnly(osv, npm, SAMPLE_ACCEPTED)).toEqual([{ key: 'evil@1.0.0', id: 'MAL-2025-1234' }]);
    expect(osvOnly(osv, npm).map((r: { id: string }) => r.id)).toContain(accepted); // not accepted unless listed
  });
});
