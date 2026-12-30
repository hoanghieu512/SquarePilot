const IRREGULAR_NOUNS: Record<string, string> = { people: 'person', series: 'series', movies: 'movie' };

export function oneOf(noun: string): string {
  const irregular = IRREGULAR_NOUNS[noun.toLowerCase()];
  if (irregular) return irregular;
  return noun
    .replace(/ies$/i, 'y')
    .replace(/(ss|sh|ch|x|z)es$/i, '$1')
    .replace(/(?<!s)s$/i, '');
}
