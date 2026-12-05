import { MacroFormatter, type NutrientValues } from '../../domain/index.ts';

const MACRO_LETTERS = /\b(Fi|F|C|P): /g;
const CLASS_OF: Record<string, string> = { C: 'carbs', F: 'fat', P: 'protein', Fi: 'fiber' };

/**
 * The one-line macro summary (`C: 60.0g  F: 7.0g  P: 17.0g  Fi: 10.0g  •  371kcal`) with each macro's
 * letter in its own colour. The text is exactly what `MacroFormatter.summary` writes - the string is
 * split, not rebuilt - so what a screen reader reads, and what a test sees, is unchanged. The colour
 * (and its small dot) comes from CSS only.
 */
export function MacroSummary({ values }: { values: NutrientValues }) {
  const text = MacroFormatter.summary(values);
  const parts: (string | { letter: string; key: number })[] = [];
  let last = 0;
  for (const match of text.matchAll(MACRO_LETTERS)) {
    parts.push(text.slice(last, match.index), { letter: match[1]!, key: match.index });
    last = match.index + match[1]!.length;
  }
  parts.push(text.slice(last));
  return (
    <span className="macro-summary">
      {parts.map((part) =>
        typeof part === 'string' ? part : (
          <span key={part.key} className={`macro macro-${CLASS_OF[part.letter]}`}>
            {part.letter}
          </span>
        ),
      )}
    </span>
  );
}
