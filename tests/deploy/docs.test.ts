// The documentation points at real things: every relative Markdown link (and its #anchor) resolves, and every repository path
// written in backticks exists. Reviews kept finding references to files that had been removed or renamed.
//
// The documents are not copied into the image build, where the tests also run, so this file runs only in a git checkout.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

const inCheckout = existsSync('.git');
const tracked = inCheckout ? spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).stdout.split('\0').filter(Boolean) : [];
const documents = tracked.filter((f) => f.endsWith('.md') && !f.startsWith('tests/fixtures/'));
const read = (path: string) => readFileSync(path, 'utf8');

/** The records written for the earlier native apps, which mention their Swift/Kotlin files, CLAUDE.md sections and ADRs 0005/0006. */
const NATIVE_ADRS = ['0001', '0002', '0003', '0004', '0007', '0008'].map((n) => tracked.find((f) => f.startsWith(`docs/adr/${n}-`))!);

/** GitHub's anchor for a heading: lowercase, punctuation dropped, spaces to hyphens. */
const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[`*_]/g, '')
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /g, '-');

const anchorsOf = (path: string) => {
  const text = read(path).replace(/```[\s\S]*?```/g, '');
  return new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]!)));
};

/** Text outside fenced code blocks (examples there may name files the reader creates, such as .env). */
const prose = (path: string) => read(path).replace(/```[\s\S]*?```/g, '');

describe.skipIf(!inCheckout)('documentation references', () => {
  it('finds the documents', () => {
    expect(documents).toContain('README.md');
    expect(documents.length).toBeGreaterThan(10);
    expect(NATIVE_ADRS.every(Boolean)).toBe(true);
  });

  it('every relative Markdown link points at a file in the repository, and every #anchor at a heading', () => {
    const broken: string[] = [];
    for (const doc of documents) {
      for (const m of prose(doc).matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!;
        if (/^(https?:|mailto:)/.test(target)) continue;
        const [path, anchor] = target.split('#') as [string, string | undefined];
        const file = path === '' ? doc : normalize(join(dirname(doc), path));
        if (!existsSync(file)) broken.push(`${doc}: ${target} (no such file)`);
        else if (anchor && file.endsWith('.md') && !anchorsOf(file).has(anchor)) broken.push(`${doc}: ${target} (no such heading)`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('every repository path written in backticks exists (or names a file the reader creates)', () => {
    const created = new Set(['.env', 'data', 'dist', 'dist/client']); // made by following the instructions, never committed
    const missing: string[] = [];
    for (const doc of documents) {
      if (NATIVE_ADRS.includes(doc)) continue; // their native-app paths are explained by the note at the top (tested below)
      for (const m of prose(doc).matchAll(/`((?:src|tests|scripts|deploy|docs|drizzle|ocr-models)\/[^`\s<>*]*|[\w.-]+\.(?:md|ts|tsx|sh|mjs|json|yml|yaml))`/g)) {
        const path = m[1]!.replace(/[/:,.]+$/, '').replace(/\/\.\.\.$/, '');
        if (path.includes('...') || created.has(path)) continue;
        const brace = /\{([^}]+)\}/.exec(path); // deploy/foodtracker-backup.{service,timer}
        const paths = brace ? brace[1]!.split(',').map((alt) => path.replace(brace[0], alt)) : [path];
        for (const one of paths) if (!existsSync(one) && !tracked.some((f) => f.endsWith(`/${one}`))) missing.push(`${doc}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the records written for the native apps say so at the top', () => {
    for (const adr of NATIVE_ADRS) {
      const top = read(adr).split('\n').slice(0, 4).join('\n');
      expect(top, adr).toContain('> **Written for the earlier native iOS and Android apps**');
    }
  });

  it('ADR 0007 lists every optional key the web app added to the export format', () => {
    const dto = read('src/domain/transfer/dto.ts');
    const adr = read(NATIVE_ADRS[4]!);
    const additions = adr.slice(adr.indexOf('## Web app additions'));
    expect(additions.length).toBeGreaterThan(100);
    // every optional key in dto.ts that the original contract table does not already have
    const contract = adr.slice(0, adr.indexOf('## Web app additions'));
    const optional = [...dto.matchAll(/^\s+(\w+)\?:/gm)].map((m) => m[1]!).filter((key) => !contract.includes(`\`${key}?\``));
    expect(optional.length).toBeGreaterThan(0);
    for (const key of optional) expect(additions, key).toContain(`\`${key}\``);
  });
});
