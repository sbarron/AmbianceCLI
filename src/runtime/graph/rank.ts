import type Database from 'better-sqlite3';
import { SymbolRow, terms } from './model';

export function prefer(a: SymbolRow, b: SymbolRow) {
  const rank = (n: SymbolRow) =>
    (n.role === 'implementation' ? 0 : n.role === 'test' ? 3 : 5) +
    (n.kind === 'declaration' ? 3 : 0) +
    (n.kind === 'variable' || n.kind === 'type' ? 1 : 0);
  return rank(a) - rank(b);
}
export function exact(
  db: Database.Database,
  q: string,
  allowed: (file: string) => boolean = () => true
) {
  const key = q.includes('.') ? 'qualified' : 'name';
  const rows: SymbolRow[] = [];
  const matches = db.prepare(
    'SELECT * FROM symbols WHERE ' + key + "=? AND kind<>'module' ORDER BY file,start"
  );
  for (const n of matches.iterate(q) as Iterable<SymbolRow>) {
    if (allowed(n.file)) rows.push(n);
    if (rows.length >= 501) break;
  }
  return rows.sort(prefer);
}

// A small bounded induced graph. PageRank is an experimental ablation, not a
// global popularity prior. The default adds support from direct neighbors.
function connectivity(
  db: Database.Database,
  rows: SymbolRow[],
  seeds: number[],
  rank: string,
  allowed: (file: string) => boolean
) {
  const ids = new Map(rows.map((n, i) => [n.id, i]));
  const args = [...ids.keys()];
  const slots = args.map(() => '?').join(',');
  const pairs = db
    .prepare(
      `SELECT DISTINCT source,target,via FROM edges WHERE source IN (` +
        slots +
        `) AND target IN (` +
        slots +
        `) AND kind IN ('calls','references','extends','implements') ORDER BY source,target LIMIT 500`
    )
    .all(...args, ...args) as { source: string; target: string; via: string }[];
  const adj = rows.map(() => new Set<number>());
  for (const e of pairs) {
    if (!JSON.parse(e.via).every(allowed)) continue;
    const a = ids.get(e.source)!,
      b = ids.get(e.target)!;
    if (a !== b) {
      adj[a].add(b);
      adj[b].add(a);
    }
  }
  let mass = seeds.slice();
  for (let i = 0; i < (rank === 'pagerank' ? 12 : 1); i++) {
    const next = seeds.map(n => n * 0.3);
    for (const [v, neighbors] of adj.entries()) {
      if (!neighbors.size) next[v] += mass[v] * 0.7;
      else for (const to of neighbors) next[to] += (mass[v] * 0.7) / neighbors.size;
    }
    mass = next;
  }
  return mass;
}

export function lexical(
  db: Database.Database,
  q: string,
  allowed: (file: string) => boolean,
  rank: string
) {
  const words = terms(q).slice(0, 24);
  if (!words.length) return [];
  const slots = words.map(() => '?').join(',');
  const scored = db
    .prepare(
      `SELECT s.*, sum(t.weight)+count(*)*count(*)*3 AS score FROM terms t JOIN symbols s ON s.id=t.id WHERE t.term IN (` +
        slots +
        `) GROUP BY t.id ORDER BY score DESC,s.file,s.start LIMIT 120`
    )
    .all(...words) as (SymbolRow & { score: number })[];
  const pool = scored.filter(n => allowed(n.file)).slice(0, 48);
  if (!pool.length) return [];
  const scores = pool.map(
    n =>
      n.score *
      (n.role === 'implementation' ? 1 : n.role === 'test' ? 0.6 : 0.35) *
      (['function', 'method'].includes(n.kind) ? 1 : n.kind === 'class' ? 0.85 : 0.42)
  );
  if (rank !== 'terms') {
    // Expand from the best lexical candidates, including symbols with no
    // matching text. Keep the candidate and edge budgets independent.
    const top = pool
      .map((n, i) => ({ id: n.id, weight: scores[i] }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 8);
    const known = new Set(pool.map(n => n.id));
    const neighbors = db.prepare(
      "SELECT target AS id,via FROM edges WHERE source=? AND kind IN ('calls','references') UNION ALL SELECT source AS id,via FROM edges WHERE target=? AND kind IN ('calls','references') LIMIT 32"
    );
    const lookup = db.prepare("SELECT * FROM symbols WHERE id=? AND kind<>'module'");
    for (const seed of top) {
      for (const row of neighbors.all(seed.id, seed.id) as { id: string; via: string }[]) {
        if (pool.length >= 72 || known.has(row.id) || !JSON.parse(row.via).every(allowed)) continue;
        const n = lookup.get(row.id) as SymbolRow | undefined;
        if (n && allowed(n.file)) {
          pool.push({ ...n, score: 0 });
          scores.push(0);
          known.add(n.id);
        }
      }
    }
    const boosted = connectivity(db, pool, scores, rank, allowed);
    for (let i = 0; i < pool.length; i++) scores[i] += 0.22 * boosted[i];
  }
  return pool
    .map((n, i) => ({ n, score: scores[i] }))
    .sort((a, b) => b.score - a.score || prefer(a.n, b.n))
    .map(({ n }) => n);
}
