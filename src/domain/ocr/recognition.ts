// Label scanning (v3): turning the text RECOGNISER's output into a string. For one cropped piece of text the network gives, at
// each horizontal step, a probability for every character it knows (class 0 is "nothing here"). The text is the best class at
// each step with repeats merged and blanks dropped ("CTC" decoding).

/** The character list as the network indexes it: class k (k >= 1) is entry k-1; the last class is the space. */
export function loadDictionary(text: string): string[] {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop(); // a trailing newline is not a character
  return [...lines, ' '];
}

export interface Decoded {
  text: string;
  /** mean probability of the characters kept (0 when nothing was read) */
  confidence: number;
}

/** `scores` is row-major `steps` x `classes`. */
export function decodeCtc(scores: ArrayLike<number>, steps: number, classes: number, dictionary: readonly string[]): Decoded {
  if (scores.length < steps * classes) throw new RangeError(`scores has ${scores.length} values, expected ${steps * classes}`);
  let text = '';
  let previous = -1;
  let confidence = 0;
  let kept = 0;
  for (let step = 0; step < steps; step++) {
    let best = 0;
    let bestScore = -Infinity;
    const row = step * classes;
    for (let k = 0; k < classes; k++) {
      const score = scores[row + k] as number;
      if (score > bestScore) {
        bestScore = score;
        best = k;
      }
    }
    if (best !== 0 && best !== previous) {
      text += dictionary[best - 1] ?? '';
      confidence += bestScore;
      kept++;
    }
    previous = best;
  }
  return { text, confidence: kept > 0 ? confidence / kept : 0 };
}
