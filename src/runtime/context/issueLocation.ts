import { issueTerms } from '../../local/issueQuery';
import type { Symbol } from '../../core/compactor/astParser';

// File rank is already fixed. Score the evidence available in a small passage
// around each match, once per distinct clue, with extra weight on the anchor.
// Never widen the caller's preview or use other files as training data.
export function issueLocation(
  query: string,
  terms: string[],
  lines: string[],
  symbols: Symbol[],
  docs: Set<number>,
  fallback: number,
  maxLines: number,
  exclude?: { start: number; end: number }
): number {
  const wanted = new Set(terms);
  const names = new Set(
    (query.replace(/https?:\/\/\S+/gi, ' ').match(/[a-zA-Z_]\w*/g) ?? [])
      .filter(w => w.length > 2)
      .map(w => w.toLowerCase())
  );
  const frequencies = new Map<string, number>();
  const hits = lines.map((line, i) => {
    if (docs.has(i + 1) || /^\s*(?:#|from\s|import\s|__all__\s*=)/.test(line)) return [];
    const matches = issueTerms(line).filter(w => wanted.has(w));
    for (const w of matches) frequencies.set(w, (frequencies.get(w) ?? 0) + 1);
    return matches;
  });
  // A parameter's documented constraint may be the only precise match.
  // Keep that evidence if no statement covers as many distinct clues.
  if (docs.has(fallback)) {
    const matched = issueTerms(lines[fallback - 1]).filter(w => wanted.has(w));
    if (matched.length >= 3 && hits.every(words => words.length < matched.length)) return fallback;
  }
  const weights = new Map<string, number>();
  for (const [word, n] of frequencies)
    weights.set(word, 1 + Math.log((lines.length + 1) / (n + 1)));

  // A named class or function scopes the search. Let additional clues
  // inside it compete with its signature and with uses in other functions.
  const context = new Float64Array(lines.length);
  for (const s of symbols) {
    if (!names.has(s.name.toLowerCase())) continue;
    const score = issueTerms(s.name).reduce((sum, w) => sum + (weights.get(w) ?? 0), 0);
    for (let i = s.startLine - 1; i < s.endLine; i++) context[i] = Math.max(context[i], score);
  }
  let best = 0,
    anchor = fallback;
  const radius = Math.min(4, Math.floor((maxLines - 1) / 2));
  hits.forEach((words, i) => {
    if (exclude && exclude.start <= i + 1 && i + 1 <= exclude.end) return;
    if (!words.length) return;
    const line = lines[i].trim();
    const neighbors = new Set<string>();
    for (let j = Math.max(i - radius, 0); j <= Math.min(i + radius, lines.length - 1); j++)
      for (const word of hits[j]) neighbors.add(word);
    let score = context[i] * 0.8;
    for (const word of neighbors) score += weights.get(word)! * (words.includes(word) ? 1 : 0.5);
    if (/^(?:if|elif|raise|except|return|yield|assert)\b/.test(line)) score *= 1.5;
    else if (/[^=!<>]=[^=]/.test(line)) score *= 1.12;
    if (/^['"]/.test(line)) score *= 0.65;
    if (/^(?:class|(?:async\s+)?def)\s/.test(line)) score *= 0.7;
    if (score > best) {
      best = score;
      anchor = i + 1;
    }
  });
  return anchor;
}
