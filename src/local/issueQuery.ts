// Request-local source statistics shared by workspace Memory and CLI discovery.
// Only counters for requested terms leave the scanner. Never retain source text.
const filler = new Set(
  (
    'a an and are as at be been being but by can could did do does doing for from had has have how ' +
    'if in into is it its may of on or our so than that the their them then there these they this ' +
    'to up was we were what when where which while why will with would you your ' +
    'bug check code contains containing current example file files find fix implementation ' +
    'include including issue issues locate look looking occur occurs project related relevant ' +
    'repo report repository search source specific using version'
  ).split(' ')
);

function root(word: string) {
  const w = word.toLowerCase();
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /[^siu]s$/.test(w)) return w.slice(0, -1);
  return w;
}

function tokens(s: string, keepLines = false): string[] {
  return (
    s
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(keepLines ? /[a-z][a-z0-9]*|\n/g : /[a-z][a-z0-9]*/g) ?? []
  );
}

export function issueTerms(query: string): string[] {
  const clean = query.replace(/https?:\/\/\S+/gi, ' ');
  const terms = tokens(clean)
    .filter(t => t.length >= 2 && !filler.has(t))
    .map(root);
  return Array.from(new Set(terms)).slice(0, 24);
}

export function isIssueQuery(query: string): boolean {
  return /\b(?:search for|implementation|bug|fails?|failing|issue|fix|exception|crash(?:es)?|regression|traceback)\b/i.test(
    query
  );
}

export interface SourceMatch {
  counts: number[];
  path: boolean[];
  length: number;
  line: number;
}

export function sourceMatch(terms: string[], file: string, text: string): SourceMatch {
  const index = new Map(terms.map((t, i) => [t, i]));
  const counts = terms.map(() => 0);
  const paths = new Set(tokens(file.replace(/\.\w+$/, '')).map(root));
  let line = 1,
    best = 0,
    length = 0;
  const seen = terms.map(() => -1);
  // Normalize once per source. Line breaks cannot participate in either
  // camel-case rewrite, so the original per-line tie break is preserved.
  let current = 1,
    overlap = 0;
  for (const w of tokens(text, true)) {
    if (w === '\n') {
      current++;
      overlap = 0;
      continue;
    }
    length++;
    const id = index.get(root(w));
    if (id === undefined) continue;
    counts[id] = counts[id]! + 1;
    if (seen[id] === current) continue;
    seen[id] = current;
    if (++overlap > best) {
      best = overlap;
      line = current;
    }
  }
  return { counts, path: terms.map(t => paths.has(t)), length, line };
}

// BM25 with a separate boost for a path component. Downweight ubiquitous
// project names and favor files explaining multiple independent clues.
export function sourceRanks(files: Map<string, SourceMatch>) {
  const n = files.size;
  const df: number[] = [];
  let total = 0;
  for (const row of files.values()) {
    total += row.length;
    row.counts.forEach((v, i) => {
      if (v || row.path[i]) df[i] = (df[i] ?? 0) + 1;
    });
  }
  const avg = total / Math.max(n, 1) || 1;
  const scores = new Map<string, number>();
  for (const [file, row] of files) {
    const k = 1.2 * (0.35 + (0.65 * row.length) / avg);
    let score = 0,
      matched = 0;
    row.counts.forEach((v, i) => {
      if (!v && !row.path[i]) return;
      const idf = Math.log((n + 1) / ((df[i] ?? 0) + 0.5));
      score += idf * ((2.2 * v) / (v + k) + (row.path[i] ? 1.6 : 0));
      matched++;
    });
    if (score > 0) scores.set(file, score * (1 + 0.15 * Math.min(5, matched - 1)));
  }
  return scores;
}
