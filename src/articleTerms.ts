export function formatTerms(values: string[]) {
  return values.map(value =>
    /[,，"]/.test(value) || value !== value.trim() ? '"' + value.replaceAll('"', '""') + '"' : value
  ).join(", ");
}

export function parseTerms(text: string, original: string[]) {
  if (text === formatTerms(original)) return original;
  const terms = new Set<string>();
  // A quote at the beginning of a field opens a CSV-style quoted name.
  const field = /\s*(?:"((?:[^"]|"")*)"\s*|([^",，\s][^,，]*)?)(?:[,，]|$)/y;
  while (field.lastIndex < text.length) {
    const match = field.exec(text);
    if (!match) throw Error("Check the double quotes in categories and tags.");
    const value = match[1]?.replaceAll('""', '"') ?? match[2]?.trim();
    if (value) terms.add(value);
  }
  return [...terms];
}
