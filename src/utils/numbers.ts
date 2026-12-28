/** A count as an English reader writes it: 283050 → "283,050". */
export function groupDigits(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

const UNIT_LETTER: Record<string, string> = { thousand: 'K', million: 'M', billion: 'B', trillion: 'T' };

export function compactFigure(raw: string): string {
  return raw
    .replace(/\s+(thousand|million|billion|trillion)\b/i, (_m, word: string) => UNIT_LETTER[word.toLowerCase()]!)
    .replace(/(\d)k$/, '$1K');
}
