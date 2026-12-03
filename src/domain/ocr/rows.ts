import type { OcrBox } from './types.ts';

/**
 * The recognised text as lines to read, for the "Show what the scanner read" view: boxes whose vertical centres are close share a
 * line, left to right. This is for DISPLAY only (a tilted packet puts a name and its value on different lines); the amounts are
 * paired by `parseLabelTable`, not by these lines.
 */
export function readingLines(boxes: readonly OcrBox[]): string[] {
  const spots = boxes
    .filter((b) => b.text.trim() !== '')
    .map((b) => ({ box: b, cy: (b.y0 + b.y1) / 2, h: b.y1 - b.y0 }))
    .sort((a, b) => a.cy - b.cy);
  const rows: { cy: number; h: number; items: OcrBox[] }[] = [];
  for (const { box, cy, h } of spots) {
    const row = rows.find((r) => Math.abs(r.cy - cy) < Math.min(r.h, h) * 0.6);
    if (row) {
      row.items.push(box);
      row.cy = (row.cy * (row.items.length - 1) + cy) / row.items.length;
    } else rows.push({ cy, h, items: [box] });
  }
  return rows.map((row) =>
    row.items
      .sort((a, b) => a.x0 - b.x0)
      .map((b) => b.text.trim())
      .join('  '),
  );
}
