// Guards against the µ (U+00B5 MICRO SIGN) vs μ (U+03BC GREEK SMALL LETTER MU) trap. They render
// identically, and a mix-up makes µg values 1,000,000x wrong without any compile error. So in
// CODE they must always be written as \u00B5 / \u03BC escapes, never as the literal characters
// (comments may use the literal for readability). A file generated through a tool that
// "helpfully" expands escapes — which happened while writing this very module — fails here.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MICRO = String.fromCharCode(0x00b5);
const GREEK_MU = String.fromCharCode(0x03bc);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** The code part of a line: whole-line comments are dropped, and a trailing ` // ...` is cut off. */
function codeOf(line: string): string {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return '';
  return line.split(' // ')[0]!;
}

describe('source hygiene', () => {
  const files = [...sourceFiles('src'), ...sourceFiles('tests')];

  it('finds the source files it is meant to scan', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('spells it "Fiber" in every message the app shows (the barcode warnings once said "Fibre" while the form said "Fiber")', () => {
    // The label reader still RECOGNISES "Fibre" on packets: that is a lowercase match (labelTable.ts), not text shown to anyone.
    const offenders = sourceFiles('src').flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (/\bFibre\b|fibre (of|add|exceed)|and fibre\b/.test(codeOf(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(offenders).toEqual([]);
  });

  it('never uses a literal micro sign or Greek mu in code (use the \\u escapes)', () => {
    const offenders = files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          codeOf(line).includes(MICRO) || codeOf(line).includes(GREEK_MU) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
        ),
    );
    expect(offenders, `literal micro sign / Greek mu in code, use unicode escapes instead:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the detector itself works: it flags a literal micro sign and ignores comments', () => {
    expect(codeOf(`const u = '${MICRO}g';`)).toContain(MICRO);
    expect(codeOf(`// the ${MICRO}g unit`)).toBe('');
    expect(codeOf(`const u = 'g'; // ${MICRO}g in a trailing comment`)).not.toContain(MICRO);
  });
});
