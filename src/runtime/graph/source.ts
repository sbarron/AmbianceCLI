import type Database from 'better-sqlite3';
import { check, role, SymbolRow } from './model';
import { issueTerms, sourceMatch, SourceMatch, sourceRanks } from './issueQuery';
import { prepareSymbolQuery } from './symbolQuery';
import { exact, lexical, prefer } from './rank';
import type { GraphRequest } from './query';
import { indexEnabled } from './encoder';
import { Stale } from './freshness';

interface Posting {
  file: string;
  term: string;
  frequency: number;
  inPath: number;
  words: number;
}
interface FileStats {
  files: number;
  words: number;
}

// Reproduce Memory's file BM25 without a live scan. Global corpus totals still
// include zero-match documents. Restricted queries recompute them in scope.
function sourceScores(
  db: Database.Database,
  words: string[],
  allowed: (file: string) => boolean,
  scoped: boolean
) {
  const evidence = new Map<string, SourceMatch>();
  if (!words.length) return { scores: new Map<string, number>(), coverage: 0 };
  let corpus: FileStats;
  if (scoped) {
    corpus = { files: 0, words: 0 };
    for (const row of db.prepare('SELECT file,words FROM source_sizes').iterate() as Iterable<{
      file: string;
      words: number;
    }>)
      if (allowed(row.file)) {
        corpus.files++;
        corpus.words += row.words;
      }
  } else
    corpus = db
      .prepare('SELECT count(*) AS files,coalesce(sum(words),0) AS words FROM source_sizes')
      .get() as FileStats;
  const slots = words.map(() => '?').join(',');
  const sql =
    'SELECT file,term,frequency,inPath,words FROM source_terms JOIN source_sizes USING(file) WHERE term IN (' +
    slots +
    ')';
  for (const r of db.prepare(sql).iterate(...words) as Iterable<Posting>) {
    if (!allowed(r.file)) continue;
    let row = evidence.get(r.file);
    if (!row) {
      row = { counts: words.map(() => 0), path: words.map(() => false), length: r.words, line: 1 };
      evidence.set(r.file, row);
    }
    const i = words.indexOf(r.term);
    row.counts[i] = r.frequency;
    row.path[i] = !!r.inPath;
  }
  let coverage = 0;
  for (const row of evidence.values()) {
    const count = row.counts.filter((v, i) => v > 0 || row.path[i]).length;
    coverage = Math.max(coverage, count / words.length);
  }
  return { scores: sourceRanks(evidence, corpus), coverage };
}

// Interleave ties across explicitly requested names. No fallback to similar
// identifiers when a declaration is absent.
function definitions(db: Database.Database, names: string[], allowed: (file: string) => boolean) {
  const groups = names.map(name => exact(db, name, allowed));
  const result: SymbolRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; groups.some(group => group.length > i); i++) {
    for (const group of groups) {
      const node = group[i];
      if (!node || seen.has(node.id)) continue;
      seen.add(node.id);
      result.push(node);
    }
  }
  return {
    nodes: result,
    ambiguous: groups.some(g => g.length > 1 && !prefer(g[0], g[1])),
    missing: groups.filter(g => !g.length).length,
  };
}

export function declarationNames(request: GraphRequest) {
  const q = request.query!.trim();
  if (request.queryMode === 'issue') return [];
  if (request.queryMode === 'symbol' || /^[\w$.]+$/.test(q)) return [q];
  return prepareSymbolQuery(q, request.queryMode === 'verbatim' ? 'verbatim' : 'auto').symbols;
}

// Excluded alternatives should not contribute positive lexical evidence.
// Limit this to explicit contrasts. "does not work" is still a useful issue.
function focus(query: string) {
  const head = query.split(
    /\s+(?:instead of|rather than|as opposed to)\s+|,\s*(?:not|excluding)\s+/i
  )[0];
  return head.trim() || query;
}
export async function lookup(
  db: Database.Database,
  root: string,
  generation: number,
  request: GraphRequest,
  allowed: (file: string) => boolean,
  source: (file: string) => { text: string; digest: string },
  signal?: AbortSignal
) {
  const raw = request.query!.trim();
  const q = request.queryMode === 'verbatim' ? raw : focus(raw);
  const names = declarationNames(request);
  const backend = request.graphBackend || 'none';
  if (names.length) {
    const { nodes, ambiguous, missing } = definitions(db, names, allowed);
    return {
      nodes,
      meta: {
        exact: true,
        route: 'declaration',
        requestedNames: names.length,
        missing,
        ambiguous,
        backend,
        dense: false,
        match: !nodes.length ? 'none' : missing ? 'partial' : 'definition',
      },
    };
  }
  const words = issueTerms(q);
  const rank = process.env.AMBIANCE_GRAPH_RANK || 'edges';
  const graph = lexical(db, q, allowed, rank);
  const { scores, coverage } = sourceScores(
    db,
    words,
    allowed,
    !!request.scope || request.evidenceScope === 'implementation'
  );
  check(signal);
  const weak = !graph.length || coverage < 0.6;
  const useIndex = backend === 'index' || (!request.mode && weak && indexEnabled(request));
  const dense = useIndex
    ? await (await import('./dense')).searchDense(db, root, generation, request, allowed, signal)
    : undefined;
  check(signal);
  const peak = Math.max(1e-6, ...scores.values());
  const candidates = new Map<string, { node?: SymbolRow; score: number }>();
  const contribute = (file: string, score: number, node?: SymbolRow) => {
    const prior = candidates.get(file);
    if (prior) {
      prior.score += score;
      prior.node ??= node;
    } else candidates.set(file, { score, node });
  };
  for (const [file, s] of scores) contribute(file, (3 * s) / peak);
  const graphFiles = new Set<string>();
  for (const n of graph) {
    if (graphFiles.has(n.file)) continue;
    graphFiles.add(n.file);
    contribute(n.file, 2 / Math.sqrt(graphFiles.size), n);
  }
  // A file may contain a stronger declaration than its highest-scoring
  // mention. Examine the whole bounded symbol pool, once per distinct clue.
  // Prefer the declaration only when the entire local name is explained by
  // the request and we have an independent second clue (name or path).
  const clues = new Set(words);
  const declarations = new Map<string, { node: SymbolRow; strength: number }>();
  const paths = new Map<string, number>();
  for (const node of graph) {
    const file = node.file;
    if (!paths.has(file))
      paths.set(file, issueTerms(file.replace(/\.\w+$/, '')).filter(t => clues.has(t)).length);
    if (!['function', 'method', 'class'].includes(node.kind)) continue;
    const parts = issueTerms(node.name);
    if (!parts.length || !parts.every(t => clues.has(t))) continue;
    const strength = parts.length + Math.min(2, paths.get(file)!);
    if (strength >= 2 && strength > (declarations.get(file)?.strength ?? 0))
      declarations.set(file, { node, strength });
  }
  for (const [file, count] of paths) {
    const candidate = candidates.get(file)!;
    const best = declarations.get(file);
    if (best) {
      candidate.node = best.node;
      candidate.score += Math.min(3, best.strength);
    }
    const name = issueTerms(candidate.node!.name).filter(t => clues.has(t));
    candidate.score += Math.min(3, name.length) * 0.65 + Math.min(3, count) * 0.25;
  }
  // Require stronger semantic support before introducing a new file.
  for (const [file, cosine] of dense?.scores || []) {
    if (allowed(file) && cosine >= (candidates.has(file) ? 0.2 : 0.38)) contribute(file, cosine);
  }
  const pathWeight = (file: string) =>
    role(file) === 'implementation' ? 1 : role(file) === 'test' ? 0.6 : 0.35;
  const ranked = [...candidates].sort(
    ([a, x], [b, y]) => y.score * pathWeight(b) - x.score * pathWeight(a) || a.localeCompare(b)
  );
  const nearest = db.prepare(
    "SELECT * FROM symbols WHERE file=? AND kind<>'module' ORDER BY CASE WHEN start<=? AND end>=? THEN 0 ELSE 1 END, CASE WHEN kind IN ('function','method','class') THEN 0 ELSE 1 END,abs(start-?),start LIMIT 1"
  );
  const nodes: SymbolRow[] = [];
  const seen = new Set<string>();
  const add = (node: SymbolRow) => {
    if (!seen.has(node.id)) {
      nodes.push(node);
      seen.add(node.id);
    }
  };
  const limit = request.maxTargets ?? (request.action === 'inspect' ? 3 : 12);
  // Read only selected files for body-only matches. Keep competing symbols
  // from the same file available to inspect even when discovery prefers breadth.
  for (const [file, c] of ranked.slice(0, Math.min(64, limit + 4))) {
    if (nodes.length >= limit) break;
    let node = c.node;
    const indexedHash = dense?.hashes.get(file);
    if (indexedHash && source(file).digest !== indexedHash) throw new Stale();
    if (!node) {
      const { line } = sourceMatch(words, file, source(file).text);
      const at = line === 1 ? (dense?.lines.get(file) ?? line) : line;
      node = nearest.get(file, at, at, at) as SymbolRow | undefined;
    }
    if (node) add(node);
  }
  if (request.action === 'inspect') {
    const choices = nodes.splice(0);
    seen.clear();
    if (choices.length) add(choices[0]);
    // The source winner can already be one of the graph's top symbols.
    // Fill the requested excerpt count with distinct symbols before falling
    // back to weaker file matches. Discovery keeps its file diversity.
    for (const n of graph.slice(0, limit)) add(n);
    for (const n of choices) add(n);
  }
  for (const n of graph) add(n);
  return {
    nodes,
    meta: {
      exact: false,
      match: nodes.length ? 'ranked' : 'none',
      ranking: rank,
      route: 'source',
      backend: useIndex ? 'index' : backend,
      dense: dense?.status === 'ready' && dense.scores.size > 0,
      ...(dense
        ? {
            indexStatus: dense.status,
            denseHits: dense.scores.size,
            ...(dense.reason ? { indexReason: dense.reason } : {}),
          }
        : {}),
      ...(ranked.length > limit ? { truncated: 'targets' } : {}),
    },
  };
}
