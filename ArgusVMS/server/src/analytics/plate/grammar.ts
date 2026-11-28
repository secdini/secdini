/**
 * Plate format grammars.
 *
 * OCR confuses characters that look alike, and it does so predictably: O for 0,
 * I for 1, B for 8. Knowing the shape of a plate resolves most of those, because
 * position four of a three-letter-four-digit plate cannot be a letter. Without a
 * grammar the reader has to guess; with one it can correct.
 */
export interface PlateGrammar {
  id: string;
  label: string;
  /** One class per character: A letters, D digits, X either. */
  positions: string;
}

export const GRAMMARS: PlateGrammar[] = [
  { id: 'free', label: 'Any 4–8 characters', positions: '' },
  { id: 'us-3l4d', label: 'US · ABC1234', positions: 'AAADDDD' },
  { id: 'us-1d3l3d', label: 'US · 1ABC234', positions: 'DAAADDD' },
  { id: 'us-3d3l', label: 'US · 123ABC', positions: 'DDDAAA' },
  { id: 'eu-2l2d3l', label: 'EU · AB12CDE', positions: 'AADDAAA' },
  { id: 'uk-2l2d3l', label: 'UK · AB12CDE', positions: 'AADDAAA' },
  { id: 'de-3l4d', label: 'DE · ABC1234', positions: 'AAADDDD' },
];

/** Pairs OCR mixes up, keyed by what it reported. */
const TO_DIGIT: Record<string, string> = {
  O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6', A: '4', T: '7',
};
const TO_LETTER: Record<string, string> = {
  '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '8': 'B', '6': 'G', '4': 'A', '7': 'T',
};

export function grammarById(id: string | undefined): PlateGrammar {
  return GRAMMARS.find((entry) => entry.id === id) ?? GRAMMARS[0]!;
}

export interface GrammarResult {
  text: string;
  /** How well the raw reading fitted the grammar, 0..1. */
  fit: number;
  corrections: number;
}

/**
 * Coerce a reading into the grammar, correcting only characters that are a
 * known confusion for the class the position requires. A character that is
 * simply wrong for the position — and not a known look-alike — counts against
 * the fit rather than being silently rewritten.
 */
export function applyGrammar(raw: string, grammar: PlateGrammar): GrammarResult {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!grammar.positions) {
    return { text: cleaned, fit: cleaned.length >= 4 && cleaned.length <= 8 ? 1 : 0.4, corrections: 0 };
  }
  if (cleaned.length !== grammar.positions.length) {
    return { text: cleaned, fit: 0, corrections: 0 };
  }

  let text = '';
  let corrections = 0;
  let mismatches = 0;

  for (let i = 0; i < cleaned.length; i += 1) {
    const character = cleaned[i]!;
    const expected = grammar.positions[i]!;
    const isDigit = character >= '0' && character <= '9';

    if (expected === 'X' || (expected === 'D' && isDigit) || (expected === 'A' && !isDigit)) {
      text += character;
      continue;
    }
    const swapped = expected === 'D' ? TO_DIGIT[character] : TO_LETTER[character];
    if (swapped) {
      text += swapped;
      corrections += 1;
    } else {
      text += character;
      mismatches += 1;
    }
  }

  const fit = Math.max(0, 1 - (mismatches * 0.5 + corrections * 0.08));
  return { text, fit, corrections };
}

/**
 * Pick the grammar that best explains a reading, for cameras with none set.
 *
 * The free grammar accepts anything of a plausible length, so it would tie with
 * — and on ties beat — every specific format, and no correction would ever be
 * applied. Specific formats are therefore tried on their own merits first, and
 * the free grammar is only the answer when none of them convincingly fits.
 */
export function bestGrammarFit(raw: string): { grammar: PlateGrammar; result: GrammarResult } {
  let best: { grammar: PlateGrammar; result: GrammarResult } | null = null;
  for (const grammar of GRAMMARS.slice(1)) {
    const result = applyGrammar(raw, grammar);
    if (!best || result.fit > best.result.fit) best = { grammar, result };
  }
  if (best && best.result.fit >= 0.8) return best;
  return { grammar: GRAMMARS[0]!, result: applyGrammar(raw, GRAMMARS[0]!) };
}
