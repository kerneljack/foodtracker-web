// scripts/qa/provenance.mjs asks the npm registry about every locked package. The network part is not tested here; what can silently make
// the check useless is: reading the lockfile (both YAML documents), the signature maths, and the comparison with the reviewed baseline.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without types
import { parseLock } from '../../scripts/qa/audit.mjs';
// @ts-expect-error plain JavaScript module without types
import { compareToBaseline, parseLockIntegrity, readAttestation, signatureOk } from '../../scripts/qa/provenance.mjs';

const root = join(import.meta.dirname, '..', '..');
const lockText = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
const baseline = JSON.parse(readFileSync(join(root, 'scripts/qa/provenance-baseline.json'), 'utf8')) as Record<string, { provenance: boolean; publishers: string[]; repo: string | null }>;

describe('parseLockIntegrity', () => {
  const rows = parseLockIntegrity(lockText) as { name: string; version: string; integrity: string }[];

  it('finds every locked package, in both YAML documents, exactly as audit.mjs counts them', () => {
    expect(rows.length).toBe(parseLock(lockText).count);
    expect(rows.length).toBeGreaterThan(100); // 161 after drizzle-kit went; 15 would mean only the first YAML document was read
    expect(rows.find((r) => r.name === 'pnpm')).toBeDefined(); // from pnpm's own document
    expect(rows.find((r) => r.name === 'hono')).toBeDefined(); // from the project's
    expect(rows.find((r) => r.name === '@hono/node-server')).toBeDefined(); // scoped names
    expect(rows.every((r) => /^sha512-[A-Za-z0-9+/]+=*$/.test(r.integrity))).toBe(true);
  });

  it('is covered by the committed baseline: a lockfile change without a reviewed `--update` fails here, offline', () => {
    const missing = [...new Set(rows.map((r) => r.name))].filter((name) => !(name in baseline));
    expect(missing, `not in scripts/qa/provenance-baseline.json (run pnpm audit:provenance, review, then --update): ${missing.join(', ')}`).toEqual([]);
    const stale = Object.keys(baseline).filter((name) => !rows.some((r) => r.name === name));
    expect(stale, `in the baseline but no longer locked: ${stale.join(', ')}`).toEqual([]);
  });
});

describe('signatureOk (npm signs "name@version:integrity" with ECDSA P-256)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keys = [{ keyid: 'SHA256:test', key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }];
  const sign = (text: string, key = privateKey) => createSign('sha256').update(text).sign(key).toString('base64');
  const integrity = 'sha512-AAAA';

  it('accepts a good signature', () => {
    expect(signatureOk('pkg', '1.0.0', integrity, [{ keyid: 'SHA256:test', sig: sign(`pkg@1.0.0:${integrity}`) }], keys)).toBe(true);
  });
  it('refuses a changed hash, name or version, a signature by another key, an unknown key id, and no signature at all', () => {
    const good = [{ keyid: 'SHA256:test', sig: sign(`pkg@1.0.0:${integrity}`) }];
    expect(signatureOk('pkg', '1.0.0', 'sha512-BBBB', good, keys)).toBe(false);
    expect(signatureOk('pkg2', '1.0.0', integrity, good, keys)).toBe(false);
    expect(signatureOk('pkg', '1.0.1', integrity, good, keys)).toBe(false);
    expect(signatureOk('pkg', '1.0.0', integrity, [{ keyid: 'SHA256:test', sig: sign(`pkg@1.0.0:${integrity}`, other.privateKey) }], keys)).toBe(false);
    expect(signatureOk('pkg', '1.0.0', integrity, [{ keyid: 'SHA256:unknown', sig: good[0]!.sig }], keys)).toBe(false);
    expect(signatureOk('pkg', '1.0.0', integrity, [], keys)).toBe(false);
    expect(signatureOk('pkg', '1.0.0', integrity, undefined, keys)).toBe(false);
  });
});

describe('readAttestation', () => {
  const hex = 'ab'.repeat(64);
  const integrity = `sha512-${Buffer.from(hex, 'hex').toString('base64')}`;
  const doc = (subjectHex: string) => ({
    attestations: [
      {
        predicateType: 'https://slsa.dev/provenance/v1',
        bundle: {
          dsseEnvelope: {
            payloadType: 'application/vnd.in-toto+json',
            payload: Buffer.from(JSON.stringify({ subject: [{ digest: { sha512: subjectHex } }], predicate: { buildDefinition: { externalParameters: { workflow: { repository: 'https://github.com/o/r' } } } } })).toString('base64'),
            signatures: [{ sig: 'AAAA' }],
          },
          verificationMaterial: {},
        },
      },
    ],
  });
  it('returns null when there is no SLSA provenance', () => {
    expect(readAttestation({ attestations: [] }, integrity)).toBeNull();
    expect(readAttestation({ attestations: [{ predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1' }] }, integrity)).toBeNull();
  });
  it('reads the repository and checks that the attested digest is the locked one', () => {
    expect(readAttestation(doc(hex), integrity)).toMatchObject({ digestMatches: true, repo: 'https://github.com/o/r' });
    expect(readAttestation(doc('cd'.repeat(64)), integrity)).toMatchObject({ digestMatches: false });
  });
  it('never reports a valid signature without a certificate to check it against', () => {
    expect(readAttestation(doc(hex), integrity)).toMatchObject({ signatureOk: false });
  });
});

describe('compareToBaseline', () => {
  const was = { a: { provenance: true, publishers: ['GitHub Actions'], repo: 'https://github.com/o/a' }, b: { provenance: false, publishers: ['alice'], repo: null } };
  const same = JSON.parse(JSON.stringify(was)) as typeof was;

  it('is quiet when nothing changed, and when a name gains another publisher it already had', () => {
    expect(compareToBaseline(same, was)).toEqual([]);
    expect(compareToBaseline({ ...same, a: { ...same.a, publishers: [] } }, was)).toEqual([]);
  });
  it('reports lost provenance, a different attested repository, a new publisher account, and a new package', () => {
    expect(compareToBaseline({ ...same, a: { ...same.a, provenance: false, repo: null } }, was).join()).toMatch(/a: LOST its build provenance/);
    expect(compareToBaseline({ ...same, a: { ...same.a, repo: 'https://github.com/evil/a' } }, was).join()).toMatch(/a: provenance now names a different repository/);
    expect(compareToBaseline({ ...same, b: { ...same.b, publishers: ['alice', 'mallory'] } }, was).join()).toMatch(/b: published by an account not seen before \(mallory/);
    expect(compareToBaseline({ ...same, b: { ...same.b, publishers: ['mallory'] } }, was).join()).toMatch(/b: published by an account not seen before/);
    expect(compareToBaseline({ ...same, c: { provenance: false, publishers: ['bob'], repo: null } }, was).join()).toMatch(/c: new since the baseline/);
  });
  it('mentions gained provenance so the baseline gets updated', () => {
    expect(compareToBaseline({ ...same, b: { ...same.b, provenance: true, repo: 'https://github.com/o/b' } }, was).join()).toMatch(/b: gained provenance/);
  });
});
