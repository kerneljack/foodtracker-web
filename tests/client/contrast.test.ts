// The palette in src/client/styles.css against WCAG AA: 4.5:1 for text, 3:1 for graphics. Reads the
// colour variables straight from the stylesheet (light block and dark block), so changing a colour
// there is checked here - a nice-looking palette must not become an unreadable one.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/client/styles.css', 'utf8');

function variables(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1]!, m[2]!]));
}
const light = variables(/^:root \{([\s\S]*?)^\}/m.exec(css)![1]!);
const dark = variables(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n  \}/.exec(css)![1]!);

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

// [text colour, background, minimum ratio, where it is used]
const PAIRS: [string, string, number, string][] = [
  ['text', 'bg', 4.5, 'body text on the page'],
  ['text', 'surface', 4.5, 'body text on cards and rows'],
  ['text', 'soft', 4.5, 'text on soft buttons and sheet panels'],
  ['text', 'danger-soft', 4.5, 'error banner text'],
  ['text', 'ok-bg', 4.5, 'success banner text'],
  ['text', 'accent-soft', 4.5, 'text on the highlighted sidebar item'],
  ['muted', 'bg', 4.5, 'secondary text on the page'],
  ['muted', 'surface', 4.5, 'secondary text in cards and the tab bar'],
  ['muted', 'soft', 4.5, 'secondary text inside sheet panels'],
  ['accent-strong', 'surface', 4.5, 'links, the active tab, the page title'],
  ['accent-strong', 'bg', 4.5, 'links on the page'],
  ['accent-strong', 'accent-soft', 4.5, 'the active sidebar item'],
  ['on-accent', 'accent-strong', 4.5, 'text on a primary button'],
  ['danger', 'surface', 4.5, 'delete and archive actions'],
  ['danger', 'soft', 4.5, 'destructive actions inside sheet panels'],
  ['macro-carbs', 'surface', 4.5, 'macro letters'],
  ['macro-fat', 'surface', 4.5, 'macro letters'],
  ['macro-protein', 'surface', 4.5, 'macro letters'],
  ['macro-fiber', 'surface', 4.5, 'macro letters'],
  ['on-accent', 'accent', 3, 'the plus icon on the round add button (a graphic)'],
];

describe.each([['light', light], ['dark', dark]] as const)('%s palette', (_name, palette) => {
  it('defines every colour the pairs below use', () => {
    for (const [fg, bg] of PAIRS) {
      expect(palette[fg] ?? light[fg], `--${fg}`).toBeDefined();
      expect(palette[bg] ?? light[bg], `--${bg}`).toBeDefined();
    }
  });

  it.each(PAIRS)('%s on %s reaches %s:1 (%s)', (fg, bg, minimum) => {
    const ratio = contrast(palette[fg] ?? light[fg]!, palette[bg] ?? light[bg]!);
    expect(ratio, `${fg} on ${bg}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(minimum);
  });
});

describe('the accent is not confusable with the danger colour', () => {
  it('keeps orange and red visibly apart (hue) in both palettes', () => {
    const hue = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      if (d === 0) return 0;
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    for (const palette of [light, dark]) {
      expect(Math.abs(hue(palette['accent-strong']!) - hue(palette['danger']!)), 'accent vs danger hue').toBeGreaterThanOrEqual(10);
    }
  });
});
