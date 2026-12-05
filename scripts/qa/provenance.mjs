#!/usr/bin/env node
// Supply-chain check for every package in pnpm-lock.yaml, complementary to audit.mjs (which looks for KNOWN advisories):
//
//   node scripts/qa/provenance.mjs [path-to-pnpm-lock.yaml]      (also: pnpm audit:provenance)
//   node scripts/qa/provenance.mjs --update                       (rewrite scripts/qa/provenance-baseline.json after you have reviewed the changes)
//
// For each locked name@version it asks the npm registry (metadata only, nothing is downloaded or installed) and fails when:
//   - the registry's hash is not the lockfile's hash (the lock was edited, or the registry serves something else);
//   - the registry signature (ECDSA, npm's published keys) is missing or does not verify;
//   - a package that had a build attestation ("provenance": a signed statement that this exact tarball was built by a named CI workflow
//     from a named repository) in the baseline no longer has one, or its attested repository changed;
//   - the account that published it changed since the baseline (the usual sign of a hijacked package);
//   - a package is new, or a version has no baseline entry: you review it, then run --update.
// A baseline is a list of what was reviewed, not proof of safety: a package with no provenance (126 of the 220 locked versions on 2026-10-25) is trusted only
// as far as its publisher account is, and this check at least notices when that account changes. Limits: the attestation's DSSE signature is
// checked against its own certificate, but the certificate chain to Sigstore's root and the transparency-log proof are NOT verified here.
//
// Needs Node 24 and outbound HTTPS to registry.npmjs.org. Exit code: 0 = nothing to review, 1 = something to review, 2 = could not run.
import { createPublicKey, verify, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const BASELINE_FILE = join(here, 'provenance-baseline.json');

/** Every registry package in the lockfile with its integrity: [{ name, version, integrity }]. Reads both YAML documents (pnpm's own, then the project's). */
export function parseLockIntegrity(text) {
  const sections = [...text.matchAll(/^packages:\n([\s\S]*?)(?=^\S|(?![\s\S]))/gm)].map((m) => m[1]).join('\n');
  const rows = new Map();
  for (const m of sections.matchAll(/^ {2}'?((?:@[^/@\s]+\/)?[^@\s']+)@([^':\s(]+)'?:\n {4}resolution: \{integrity: (sha512-[^,}\s]+)\}/gm)) {
    rows.set(`${m[1]}@${m[2]}`, { name: m[1], version: m[2], integrity: m[3] });
  }
  return [...rows.values()];
}

/** npm signs the string "name@version:integrity" with ECDSA P-256 / SHA-256. `keys` is the list from https://registry.npmjs.org/-/npm/v1/keys. */
export function signatureOk(name, version, integrity, signatures, keys) {
  if (!signatures?.length) return false;
  return signatures.some((s) => {
    const k = keys.find((key) => key.keyid === s.keyid);
    if (!k) return false;
    try {
      const pub = createPublicKey({ key: Buffer.from(k.key, 'base64'), format: 'der', type: 'spki' });
      return verify('sha256', Buffer.from(`${name}@${version}:${integrity}`), pub, Buffer.from(s.sig, 'base64'));
    } catch {
      return false;
    }
  });
}

const pae = (type, body) => Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${body.length} `), body]);

/** Reads a registry attestation document; returns { digestMatches, signatureOk, repo } for its SLSA provenance, or null when it has none. */
export function readAttestation(doc, integrity) {
  for (const att of doc?.attestations ?? []) {
    if (!String(att.predicateType).includes('slsa.dev/provenance')) continue;
    const env = att.bundle?.dsseEnvelope;
    if (!env) return { digestMatches: false, signatureOk: false, repo: null };
    const body = Buffer.from(env.payload, 'base64');
    const statement = JSON.parse(body.toString());
    const material = att.bundle.verificationMaterial ?? {};
    const certB64 = material.certificate?.rawBytes ?? material.x509CertificateChain?.certificates?.[0]?.rawBytes;
    let ok = false;
    if (certB64) {
      try {
        const cert = new X509Certificate(Buffer.from(certB64, 'base64'));
        const sig = Buffer.from(env.signatures?.[0]?.sig ?? '', 'base64');
        ok = verify(null, pae(env.payloadType, body), cert.publicKey, sig) || verify('sha256', pae(env.payloadType, body), cert.publicKey, sig);
      } catch {
        ok = false;
      }
    }
    const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow ?? statement.predicate?.invocation?.configSource;
    const wanted = Buffer.from(integrity.slice('sha512-'.length), 'base64').toString('hex');
    return { digestMatches: statement.subject?.some((s) => s.digest?.sha512 === wanted) ?? false, signatureOk: ok, repo: workflow?.repository ?? workflow?.uri ?? null };
  }
  return null;
}

/**
 * Compares what the registry says now with the reviewed baseline ({ "name": { provenance, publishers: [...], repo } }).
 * `current` has the same shape. `publishers` is every account that published a locked version of the name (a name can legitimately have
 * several, e.g. esbuild: its maintainer and its CI). Returns the list of problems (empty = nothing to review).
 */
export function compareToBaseline(current, baseline) {
  const problems = [];
  for (const [name, now] of Object.entries(current)) {
    const was = baseline[name];
    if (!was) {
      problems.push(`${name}: new since the baseline (published by ${now.publishers.join(', ')}, ${now.provenance ? `provenance from ${now.repo}` : 'NO provenance'}); review it, then --update`);
      continue;
    }
    if (was.provenance && !now.provenance) problems.push(`${name}: LOST its build provenance (it had it from ${was.repo})`);
    if (was.provenance && now.provenance && was.repo !== now.repo) problems.push(`${name}: provenance now names a different repository (${was.repo} -> ${now.repo})`);
    const added = now.publishers.filter((p) => !was.publishers.includes(p));
    if (added.length) problems.push(`${name}: published by an account not seen before (${added.join(', ')}; before: ${was.publishers.join(', ')})`);
    if (!was.provenance && now.provenance) problems.push(`${name}: gained provenance (good news; run --update to record it)`);
  }
  return problems;
}

async function getJson(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

async function inPool(items, size, work) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i]);
      }
    }),
  );
  return results;
}

async function main() {
  const update = process.argv.includes('--update');
  const lockPath = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'pnpm-lock.yaml';
  const rows = parseLockIntegrity(readFileSync(lockPath, 'utf8'));
  if (rows.length < 20) {
    console.error(`Only ${rows.length} packages found in ${lockPath}: the lockfile was not read correctly, so nothing was checked.`);
    return 2;
  }
  let keys;
  try {
    keys = (await getJson('https://registry.npmjs.org/-/npm/v1/keys')).keys;
  } catch (e) {
    console.error(`Could not fetch npm's signing keys (${e.message}). Nothing was checked.`);
    return 2;
  }
  const failures = [];
  const seen = {};
  try {
    await inPool(rows, 8, async (row) => {
      const doc = await getJson(`https://registry.npmjs.org/${row.name.replace('/', '%2f')}/${row.version}`);
      const label = `${row.name}@${row.version}`;
      if (doc.dist?.integrity !== row.integrity) failures.push(`${label}: the registry's hash is not the lockfile's hash`);
      if (!signatureOk(row.name, row.version, row.integrity, doc.dist?.signatures, keys)) failures.push(`${label}: the registry signature is missing or does not verify`);
      let attestation = null;
      if (doc.dist?.attestations?.url) attestation = readAttestation(await getJson(doc.dist.attestations.url), row.integrity);
      if (attestation && !(attestation.digestMatches && attestation.signatureOk)) failures.push(`${label}: its build attestation does not match this tarball or its signature fails`);
      (seen[row.name] ??= []).push({ provenance: Boolean(attestation?.digestMatches && attestation.signatureOk), publisher: doc._npmUser?.name ?? 'unknown', repo: attestation?.repo ?? null });
    });
  } catch (e) {
    console.error(`Could not finish asking the registry (${e.message}). Nothing was concluded.`);
    return 2;
  }
  failures.sort();
  // One entry per name, independent of the order the answers arrived in. If the versions of a name differ, the weakest counts: it has
  // provenance only if every locked version has, so a downgrade cannot hide behind another version.
  const current = {};
  for (const [name, list] of Object.entries(seen)) {
    const repos = [...new Set(list.map((v) => v.repo).filter(Boolean))].sort();
    current[name] = { provenance: list.every((v) => v.provenance), publishers: [...new Set(list.map((v) => v.publisher))].sort(), repo: repos[0] ?? null };
  }
  const withProvenance = Object.values(current).filter((c) => c.provenance).length;
  console.log(`Checked ${rows.length} locked versions (${Object.keys(current).length} names): hashes and registry signatures verified; ${withProvenance} names have a build attestation, ${Object.keys(current).length - withProvenance} do not.`);
  if (update) {
    const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => (a < b ? -1 : 1)));
    let old = {};
    try {
      old = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'));
    } catch {
      /* first run */
    }
    for (const line of compareToBaseline(current, old)) console.log(`  recorded: ${line}`);
    if (failures.length) {
      for (const f of failures) console.log(`  FAILED    ${f}`);
      console.log('Not updating the baseline while a hash, signature or attestation check fails.');
      return 1;
    }
    writeFileSync(BASELINE_FILE, `${JSON.stringify(sorted, null, 1)}\n`);
    console.log(`Baseline written: ${BASELINE_FILE} (commit it after reading the lines above).`);
    return 0;
  }
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'));
  } catch {
    console.error('No baseline yet: review the output of --update, then commit scripts/qa/provenance-baseline.json.');
    return 2;
  }
  const problems = [...failures.map((f) => `FAILED  ${f}`), ...compareToBaseline(current, baseline).map((p) => `REVIEW  ${p}`)];
  for (const p of problems) console.log(`  ${p}`);
  if (problems.length === 0) {
    console.log('Nothing to review: every package matches the baseline.');
    return 0;
  }
  console.log(`${problems.length} item(s) to review. Do not deploy until each is explained.`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
