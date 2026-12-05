#!/usr/bin/env node
// Checks every package in pnpm-lock.yaml (direct and transitive) against TWO public advisory databases: npm's own and OSV.dev
// (which carries the GitHub Advisory Database and npm's malicious-package reports).
//
//   node scripts/qa/audit.mjs [path-to-pnpm-lock.yaml]        (also: pnpm audit:deps)
//
// Needs Node 24 and outbound HTTPS to registry.npmjs.org and api.osv.dev. It installs nothing and sends only package names and versions.
// If OSV cannot be reached it says so and still reports npm's answer (the check is then single-source).
// Exit code: 0 = nothing new, 1 = an advisory that is not in ACCEPTED below, 2 = the check itself could not run.
// It does NOT cover Node itself, the Docker base images or the operating system: scan the built image for those
// (scripts/trivy.sh, which deploy.sh runs after each build).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Advisories reviewed and accepted, by GHSA id, each with the reason. Add one only after reading the advisory. (None at the moment: the one
 *  accepted so far, an esbuild dev-server issue, went away on 2026-10-25 with drizzle-kit, the only package that pulled in that esbuild.) */
export const ACCEPTED = {};

/**
 * pnpm-lock.yaml can hold TWO YAML documents (pnpm's own packageManager lock first, then the project's), so every
 * `packages:` section is read. Returns { versions: {name: [version, ...]}, count }.
 */
export function parseLock(text) {
  const sections = [...text.matchAll(/^packages:\n([\s\S]*?)(?=^\S|(?![\s\S]))/gm)].map((m) => m[1]).join('\n');
  const versions = {};
  let count = 0;
  for (const m of sections.matchAll(/^ {2}'?((?:@[^/@\s]+\/)?[^@\s']+)@([^':\s(]+)(?:\([^)]*\))*'?:/gm)) {
    const list = (versions[m[1]] ??= []);
    if (!list.includes(m[2])) {
      list.push(m[2]);
      count++;
    }
  }
  return { versions, count };
}

/** Asks npm's bulk advisory endpoint; returns { name: [advisory, ...] } for the vulnerable ones only. */
export async function fetchAdvisories(versions, fetchImpl = fetch) {
  const response = await fetchImpl('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(versions),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`the advisory endpoint answered ${response.status}`);
  return response.json();
}

/** OSV.dev: ids of known vulnerabilities (and malicious-package reports) per name@version. Returns a Map of "name@version" -> ids. */
export async function fetchOsv(versions, fetchImpl = fetch) {
  const queries = [];
  for (const [name, list] of Object.entries(versions)) for (const version of list) queries.push({ package: { name, ecosystem: 'npm' }, version });
  const found = new Map();
  for (let i = 0; i < queries.length; i += 500) {
    const chunk = queries.slice(i, i + 500);
    const response = await fetchImpl('https://api.osv.dev/v1/querybatch', { method: 'POST', body: JSON.stringify({ queries: chunk }), signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`OSV answered ${response.status}`);
    const { results } = await response.json();
    results.forEach((result, k) => {
      const ids = (result.vulns ?? []).map((v) => v.id);
      if (ids.length) found.set(`${chunk[k].package.name}@${chunk[k].version}`, ids);
    });
  }
  return found;
}

/** OSV findings that npm's service did not already report (same GHSA id) and that are not accepted. */
export function osvOnly(osv, npmAdvisories, accepted = ACCEPTED) {
  const seen = new Set(Object.values(npmAdvisories).flat().map((a) => /GHSA-[a-z0-9-]+/i.exec(a.url ?? '')?.[0]));
  const rows = [];
  for (const [key, ids] of osv) for (const id of ids) if (!seen.has(id) && !accepted[id]) rows.push({ key, id });
  return rows;
}

/** Splits advisories into new ones and accepted ones. The GHSA id is the last part of the advisory URL. */
export function classify(advisories, accepted = ACCEPTED) {
  const fresh = [];
  const acceptedRows = [];
  for (const [name, list] of Object.entries(advisories)) {
    for (const a of list) {
      const id = /GHSA-[a-z0-9-]+/i.exec(a.url ?? '')?.[0];
      const row = { name, severity: a.severity, range: a.vulnerable_versions, title: a.title, url: a.url, id };
      (id && accepted[id] ? acceptedRows : fresh).push(row);
    }
  }
  return { fresh, accepted: acceptedRows };
}

async function main() {
  const lockPath = process.argv[2] ?? 'pnpm-lock.yaml';
  const { versions, count } = parseLock(readFileSync(lockPath, 'utf8'));
  if (count < 20) {
    console.error(`Only ${count} packages found in ${lockPath}: the lockfile was not read correctly, so nothing was checked.`);
    return 2;
  }
  let advisories;
  try {
    advisories = await fetchAdvisories(versions);
  } catch (e) {
    console.error(`Could not reach npm's advisory service (${e.message}). Nothing was checked.`);
    return 2;
  }
  let osv = null;
  try {
    osv = await fetchOsv(versions);
  } catch (e) {
    console.log(`Note: OSV could not be reached (${e.message}); only npm's advisory service was checked.`);
  }
  console.log(`Checked ${count} locked package versions (${Object.keys(versions).length} names) in ${lockPath}${osv ? ' against npm and OSV' : ' against npm only'}.`);
  const { fresh, accepted } = classify(advisories);
  if (osv) for (const { key, id } of osvOnly(osv, advisories)) fresh.push({ name: key, severity: 'unknown', range: '', title: `reported by OSV only: https://osv.dev/${id}`, url: `https://osv.dev/${id}`, id });
  for (const a of accepted) console.log(`  accepted  ${a.severity.toUpperCase()}  ${a.name} (${a.range})  ${a.id}\n            ${ACCEPTED[a.id]}`);
  for (const a of fresh) console.log(`  NEW       ${a.severity.toUpperCase()}  ${a.name} (${a.range})  ${a.title}\n            ${a.url}`);
  if (fresh.length === 0) {
    console.log('No new advisories.');
    return 0;
  }
  console.log(`${fresh.length} advisory(ies) to review: read each one, then update the package or add it to ACCEPTED with the reason.`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
