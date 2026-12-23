import type Database from 'better-sqlite3';
import { check, Edge, SymbolRow } from './model';

export type Relation = 'callers' | 'callees' | 'dependencies' | 'references' | 'path' | 'impact';
export interface Route {
  nodes: SymbolRow[];
  edges: Edge[];
}
export function walk(
  db: Database.Database,
  root: SymbolRow,
  relation: Relation,
  depth: number,
  destination: SymbolRow | undefined,
  allowed: (file: string) => boolean,
  verify: (file: string) => unknown,
  emit: (route: Route) => boolean,
  signal?: AbortSignal
) {
  const reverse = ['callers', 'references', 'impact'].includes(relation);
  const direction = reverse ? 'target' : 'source';
  const kinds =
    relation === 'references' || relation === 'dependencies'
      ? "'calls','references','imports','exports','extends','implements'"
      : relation === 'impact'
        ? "'calls','references','extends','implements'"
        : "'calls'";
  const find = db.prepare('SELECT * FROM symbols WHERE id=?');
  // On impact queries put test entry points ahead of a long tail of
  // importers. Keep each level breadth first and stop at the edge budget.
  const order =
    relation === 'impact'
      ? " ORDER BY CASE WHEN (SELECT role FROM symbols WHERE id=edges.source)='test' THEN 0 ELSE 1 END, kind, file,line,col"
      : '';
  const adjacent = db.prepare(
    'SELECT * FROM edges WHERE ' + direction + '=? AND kind IN (' + kinds + ')' + order + ' LIMIT ?'
  );
  const pending: Route[] = [{ nodes: [root], edges: [] }];
  const seen = new Set([root.id]);
  let examined = 0;
  if (destination?.id === root.id) {
    emit(pending[0]);
    return;
  }
  // Breadth first. Expand a symbol once but preserve distinct call sites.
  for (const route of pending) {
    check(signal);
    if (route.edges.length >= depth) continue;
    const here = route.nodes[route.nodes.length - 1];
    for (const edge of adjacent.iterate(here.id, 501 - examined) as IterableIterator<Edge>) {
      if (++examined > 500) return 'edges';
      const node = find.get(reverse ? edge.source : edge.target) as SymbolRow | undefined;
      if (!node || !allowed(node.file) || !allowed(edge.file)) continue;
      const via: string[] = JSON.parse(edge.via);
      if (!via.every(allowed)) continue;
      if (!seen.has(node.id) && seen.size >= 200) return 'nodes';
      if (destination && seen.has(node.id)) continue;
      if (relation === 'impact' && route.nodes.some(n => n.id === node.id)) continue;
      verify(node.file);
      verify(edge.file);
      via.forEach(verify);
      const next = { nodes: [...route.nodes, node], edges: [...route.edges, edge] };
      if (!destination || destination.id === node.id) {
        if (!emit(next)) return 'response';
        if (destination) return;
      }
      if (!seen.has(node.id)) {
        seen.add(node.id);
        pending.push(next);
      }
    }
  }
}
