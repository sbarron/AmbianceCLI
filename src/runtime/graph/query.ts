import * as path from 'node:path';
import { sourceText, type SourceText } from '../context/sourceText';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { loadExplorationSession } from '../context/explorationSession';
import { check, dbPath, home, posix, role, SymbolRow, validPath, version } from './model';
import { manifest } from './store';
import { exact, prefer } from './rank';
import { lookup } from './source';
import { decodeGraphRef, graphRef } from './ref';
import { maxSize, extensions } from './model';
import { issueTerms, sourceMatch } from './issueQuery';
import { Stale, verifier, watch } from './freshness';
import { walk, Relation, Route } from './walk';

export interface GraphRequest {
  projectPath: string;
  action?: string;
  mode?: string;
  query?: string;
  queryMode?: string;
  graphBackend?: 'none' | 'index';
  useEmbeddings?: boolean;
  disableEmbeddings?: boolean;
  scope?: string;
  filePath?: string;
  symbol?: string;
  ref?: string;
  toSymbol?: string;
  toRef?: string;
  relation?: Relation;
  evidenceScope?: string;
  depth?: number;
  maxTargets?: number;
  maxLines?: number;
  maxTokens?: number;
  maxEncodedChars?: number;
  sessionId?: string;
}
interface GraphTarget {
  id: string;
  file: string;
  symbol: string;
  start: number;
  end: number;
  hash: string;
  generation: number;
  graphScope: string;
  implementationOnly: boolean;
  reason: { kind: string };
}
function connect(root: string) {
  const db = new Database(dbPath(root), { readonly: true, fileMustExist: true, timeout: 100 });
  db.exec('BEGIN');
  return db;
}
// Also called on the ordinary explore read/follow path.
export function verifyTarget(
  root: string,
  target: { file: string; hash: string; generation: unknown }
) {
  if (process.env.AMBIANCE_GRAPH === 'off' || !fs.existsSync(dbPath(root))) throw new Stale();
  const db = connect(root);
  try {
    const current = manifest(db);
    if (
      !current ||
      current.root !== root ||
      current.generation !== target.generation ||
      current.schema !== version
    )
      throw new Stale();
    const snapshot = verifier(db, root).source(target.file);
    if (snapshot.digest !== target.hash) throw new Stale();
    return snapshot;
  } finally {
    db.close();
  }
}
function limit(x: number | undefined, fallback: number, max: number, min = 1) {
  if (x === undefined) return fallback;
  if (!Number.isInteger(x) || x < min || x > max)
    throw Error('Invalid graph limit. Expected ' + min + ' through ' + max + '.');
  return x;
}
function scopePath(root: string, input?: string) {
  if (!input || input === '.') return '';
  const dir = path.resolve(root, input);
  const relative = posix(path.relative(root, dir));
  if ((relative && !validPath(relative)) || fs.realpathSync.native(dir) !== dir)
    throw Error('Invalid graph scope');
  return relative;
}
function makeRef(id: string, target: string) {
  return 'e1.' + Buffer.from(id + ':' + target).toString('base64url');
}
async function resume(root: string, ref: string, generation: number) {
  const packed = ref.startsWith('e2.') ? decodeGraphRef(ref) : undefined;
  const pair = packed
    ? ['', packed.sessionId, packed.targetId]
    : /^e1\.[\w-]{1,156}$/.test(ref) &&
      Buffer.from(ref.slice(3), 'base64url')
        .toString()
        .match(/^([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}):(t_[a-f\d]{20})$/);
  if (!pair || (!packed && makeRef(pair[1], pair[2]) !== ref))
    throw Error('Invalid graph reference');
  const saved = await loadExplorationSession(path.join(home(), 'exploration'), pair[1], true);
  const state = JSON.parse(saved.state || '{}');
  const target = state.targets?.[pair[2]] as GraphTarget | undefined;
  if (!target || state.project !== root) throw Error('Unknown reference for this project');
  if (target.generation !== generation) throw new Stale();
  return target;
}
function validate(a: GraphRequest) {
  if (
    a.graphBackend !== undefined &&
    (a.mode !== 'graph' || !['none', 'index'].includes(a.graphBackend))
  )
    throw Error('graphBackend requires explicit graph inspection or discovery');
  if (
    a.graphBackend &&
    a.graphBackend !== 'none' &&
    (a.disableEmbeddings === true ||
      a.useEmbeddings === false ||
      process.env.USE_LOCAL_EMBEDDINGS === 'false')
  )
    throw Error('Graph embeddings are disabled');
  const relation = a.action === 'graph',
    pathQuery = a.relation === 'path';
  if (!['graph', 'graphStatus', 'inspect', 'discover'].includes(a.action || ''))
    throw Error('Use graph mode with inspect or discover');
  if (
    (a.mode && a.mode !== 'graph') ||
    (a.evidenceScope && !['implementation', 'all'].includes(a.evidenceScope))
  )
    throw Error('Invalid graph mode or evidence scope');
  const unsupported = [
    'sessionId',
    'selections',
    'queries',
    'targetIds',
    'startLine',
    'endLine',
    'reranker',
  ];
  if (unsupported.some(k => a[k as keyof GraphRequest] !== undefined))
    throw Error('Unsupported graph argument');
  if (relation) {
    if (
      !['callers', 'callees', 'dependencies', 'references', 'path', 'impact'].includes(
        a.relation || ''
      ) ||
      !!a.ref === !!a.symbol ||
      (!!a.filePath && !!a.ref) ||
      a.query ||
      a.mode ||
      a.queryMode ||
      (pathQuery ? !!a.toSymbol === !!a.toRef : !!(a.toRef || a.toSymbol))
    )
      throw Error('Expected one graph anchor and a destination only for path');
    for (const key of [a.symbol, a.toSymbol])
      if (key !== undefined && (typeof key !== 'string' || !key.trim() || key.length > 300))
        throw Error('Invalid graph symbol');
    if (a.filePath && !validPath(posix(a.filePath)))
      throw Error('Expected a project-relative file');
  } else {
    if (
      a.relation ||
      a.ref ||
      a.filePath ||
      a.symbol ||
      a.toRef ||
      a.toSymbol ||
      a.depth !== undefined
    )
      throw Error('Unexpected graph locator');
    if (a.action === 'graphStatus') {
      if (a.query || a.mode || a.queryMode) throw Error('Unexpected status argument');
      return;
    }
    if (typeof a.query !== 'string' || !a.query.trim() || a.query.length > 300)
      throw Error('Use one graph query up to 300 characters');
    if (a.queryMode && !['auto', 'verbatim', 'symbol', 'issue'].includes(a.queryMode))
      throw Error('Invalid graph query mode');
  }
}

export async function graphQuery(a: GraphRequest, signal?: AbortSignal) {
  check(signal);
  validate(a);
  const root = fs.realpathSync.native(path.resolve(a.projectPath)),
    file = dbPath(root);
  const scope = scopePath(root, a.scope),
    action = a.action;
  const max = limit(
    a.maxTargets,
    action === 'inspect' ? (a.queryMode === 'issue' || /\s/.test(a.query || '') ? 3 : 1) : 12,
    action === 'inspect' ? 5 : 50
  );
  const lines = limit(a.maxLines, 12, 30);
  const depth = limit(a.depth, a.relation === 'impact' ? 2 : a.relation === 'path' ? 3 : 1, 3);
  const budget = limit(a.maxTokens, 2000, 32000, 256) * 4;
  const id = randomUUID();
  const graph: Record<string, unknown> = {
    status: 'ready',
    requestedMode: a.mode || (action === 'graph' || action === 'graphStatus' ? 'graph' : 'auto'),
    effectiveMode: 'graph',
    complete: false,
  };
  const metadata = {
    graph,
    evidenceScope: a.evidenceScope || 'all',
    scannedFiles: 0,
    sourceFilesRead: 0,
  };
  const empty = () => ({
    kind: 'exploration',
    success: true,
    action,
    targets: [],
    evidence: [],
    metadata,
  });
  function failure(status: string) {
    graph.status = status;
    const nextAction =
      status === 'disabled'
        ? 'Use lexical mode'
        : status === 'busy'
          ? 'Retry'
          : status === 'stale'
            ? 'ambiance graph sync'
            : 'ambiance graph build';
    return { ...empty(), nextAction };
  }
  if (process.env.AMBIANCE_GRAPH === 'off') return failure('disabled');
  if (!fs.existsSync(file)) return failure('missing');
  let db: Database.Database | undefined;
  try {
    const conn = (db = connect(root));
    const info = manifest(conn);
    if (!info || info.root !== root || info.schema !== version) return failure('incompatible');
    const { generation, checkedAt } = info;
    const tracking = watch(root, generation + ':' + checkedAt);
    Object.assign(graph, { generation, checkedAt, tracking });
    const { source, cache } = verifier(conn, root);
    const restrictions = [scope];
    let implementationOnly = a.evidenceScope === 'implementation';
    const allowed = (f: string) =>
      restrictions.every(s => !s || s === f || f.startsWith(s + '/')) &&
      (!implementationOnly || role(f) === 'implementation');
    if (!scope && !implementationOnly)
      graph.coverage = {
        files: info.files,
        parseErrors: info.errors,
        unresolved: info.unresolved,
        limited: info.limited,
      };
    if (tracking === 'dirty') return failure('stale');
    if (action === 'graphStatus') {
      // A new file can introduce a declaration or make an unresolved import
      // resolvable even when every previously indexed byte still matches.
      const { FileDiscovery } = await import('../../core/compactor/fileDiscovery');
      const discovery = new FileDiscovery(root, { maxFileSize: maxSize, graph: true });
      const current = new Set(
        (await discovery.discoverFiles())
          .map(f => posix(f.relPath))
          .filter(f => extensions.test(f) && validPath(f) && allowed(f))
      );
      check(signal);
      for (const row of conn.prepare('SELECT file FROM files').iterate() as Iterable<{
        file: string;
      }>) {
        if (!allowed(row.file)) continue;
        if (!current.delete(row.file)) throw new Stale();
        check(signal);
        source(row.file);
      }
      if (current.size || (!scope && !implementationOnly && discovery.truncated !== info.limited))
        throw new Stale();
      metadata.sourceFilesRead = cache.size;
      if (!scope && !implementationOnly)
        Object.assign(graph, { symbols: info.symbols, edges: info.edges });
      return empty();
    }
    const saved: Record<string, GraphTarget> = {};
    const out = {
      ...empty(),
      sessionId: id,
      targets: [] as {
        id: string;
        file: string;
        symbol: string;
        start: number;
        end: number;
        role: string;
        ref: string;
        kind: string;
      }[],
      evidence: [] as {
        targetId: string;
        ref: string;
        file: string;
        symbol: string;
        start: number;
        end: number;
        content: string;
        lineEnding: SourceText['lineEnding'];
        completeSymbol: boolean;
      }[],
      ...(action === 'graph'
        ? {
            relation: a.relation,
            relationships: [] as object[],
            tests: [] as string[],
            paths: [] as string[][],
          }
        : {}),
    };
    function fits() {
      const json = JSON.stringify(out);
      return (
        json.length + 64 <= budget &&
        (!a.maxEncodedChars || json.length + JSON.stringify(json).length + 128 <= a.maxEncodedChars)
      );
    }
    function add(n: SymbolRow, inspect = false) {
      if (saved[n.id]) return true;
      const live = source(n.file),
        ref = graphRef(id, n.id);
      const {
        id: key,
        file,
        symbol,
        start,
        end,
      } = { id: n.id, file: n.file, symbol: n.qualified, start: n.start, end: n.end };
      saved[key] = {
        id: key,
        file,
        symbol,
        start,
        end,
        hash: live.digest,
        generation,
        reason: { kind: 'graph' },
        graphScope: restrictions.slice().sort((a, b) => b.length - a.length)[0],
        implementationOnly,
      };
      out.targets.push({ id: key, file, symbol, start, end, ref, role: n.role, kind: n.kind });
      if (inspect) {
        const view = sourceText(live.text);
        const body = view.lines.slice(start - 1, end);
        // Keep refs anchored at the declaration. Show the matching source
        // line even when it is far below the header of a long function.
        let first = start;
        if (graph.route === 'source' && body.length > lines) {
          const { line } = sourceMatch(issueTerms(a.query!), file, body.join('\n'));
          if (line > lines) first = start + line - 1;
        }
        const excerpt = body.slice(first - start, first - start + lines);
        while (excerpt.length) {
          const last = first + excerpt.length - 1;
          out.evidence.push({
            targetId: key,
            ref,
            file,
            symbol,
            start: first,
            end: last,
            lineEnding: view.lineEnding,
            content: view.excerpt(first, last),
            completeSymbol: first === start && last === end,
          });
          if (fits()) return true;
          out.evidence.pop();
          excerpt.pop();
        }
      } else if (fits()) return true;
      out.targets.pop();
      delete saved[key];
      return false;
    }
    if (action !== 'graph') {
      const { nodes: candidates, meta } = await lookup(
        conn,
        root,
        generation,
        a,
        allowed,
        source,
        signal
      );
      Object.assign(graph, meta);
      // Do not arbitrarily select the first alphabetical implementation.
      const tied =
        graph.ambiguous &&
        graph.requestedNames === 1 &&
        action === 'inspect' &&
        a.maxTargets === undefined;
      const defaultNames =
        action === 'inspect' && graph.exact && a.maxTargets === undefined && !graph.ambiguous;
      const targetLimit = tied ? 5 : defaultNames ? Number(graph.requestedNames) : max;
      for (const n of candidates) {
        if (tied && prefer(candidates[0], n) !== 0) break;
        check(signal);
        if (out.targets.length >= targetLimit) {
          graph.truncated = 'targets';
          break;
        }
        if (!add(n, action === 'inspect')) {
          graph.truncated = 'budget';
          break;
        }
      }
    } else {
      const from = a.ref ? await resume(root, a.ref, generation) : undefined;
      const to = a.toRef ? await resume(root, a.toRef, generation) : undefined;
      for (const t of [from, to])
        if (t) {
          restrictions.push(t.graphScope);
          implementationOnly ||= t.implementationOnly;
          if (t.graphScope || implementationOnly) delete graph.coverage;
        }
      function anchor(target: GraphTarget | undefined, symbol?: string, locator?: string) {
        if (target) {
          if (!allowed(target.file)) throw Error('Reference outside graph scope');
          const n = conn.prepare('SELECT * FROM symbols WHERE id=?').get(target.id) as
            | SymbolRow
            | undefined;
          if (!n || n.file !== target.file || source(n.file).digest !== target.hash)
            throw new Stale();
          return n;
        }
        const candidates = exact(
          conn,
          symbol!,
          f => allowed(f) && (!locator || f === posix(locator))
        );
        if (candidates.length === 0) {
          graph.match = 'none';
          return;
        }
        const best = candidates.filter(n => !prefer(candidates[0], n));
        if (best.length !== 1) {
          graph.match = 'ambiguous';
          for (const n of best)
            if (out.targets.length >= max || !add(n)) {
              graph.truncated = 'candidates';
              break;
            }
          return;
        }
        source(best[0].file);
        return best[0];
      }
      const start = anchor(from, a.symbol, a.filePath);
      const dest = start && a.relation === 'path' ? anchor(to, a.toSymbol) : undefined;
      if (start && (dest || a.relation !== 'path')) {
        graph.match = 'resolved';
        graph.staticOnly = true;
        graph.depth = depth;
        graph.anchor = start.id;
        const paths = out.paths!,
          edges = out.relationships!,
          tests = out.tests!;
        const seen = new Set<string>();
        function emit(route: Route) {
          const lengths = [out.targets.length, edges.length, tests.length, paths.length];
          const staged: string[] = [];
          let ok = true;
          for (const node of route.nodes) {
            if (!saved[node.id] && (out.targets.length >= max + 1 || !add(node))) {
              ok = false;
              break;
            }
            if (node.role === 'test' && !tests.includes(node.id)) tests.push(node.id);
          }
          for (const edge of route.edges) {
            const key = JSON.stringify(edge);
            if (seen.has(key)) continue;
            const { via, ...details } = edge;
            edges.push({
              ...details,
              resolution: edge.origin === 'lexical' ? 'lexical-binding' : 'resolved-import',
            });
            staged.push(key);
          }
          if (a.relation === 'path' || a.relation === 'impact') {
            const chain = route.nodes.map(n => n.id);
            if (!paths.some(p => p.join() === chain.join())) paths.push(chain);
          }
          if (!ok || !fits()) {
            for (const n of out.targets.splice(lengths[0])) delete saved[n.id];
            edges.length = lengths[1];
            tests.length = lengths[2];
            paths.length = lengths[3];
            return false;
          }
          staged.forEach(k => seen.add(k));
          return true;
        }
        if (!add(start)) {
          delete graph.anchor;
          graph.truncated = 'budget';
        } else {
          const reason = walk(conn, start, a.relation!, depth, dest, allowed, source, emit, signal);
          if (reason) graph.truncated = reason;
          graph.callSites = (edges as { kind: string }[]).filter(e => e.kind === 'calls').length;
        }
      }
    }
    check(signal);
    metadata.sourceFilesRead = cache.size;
    if (out.targets.length) {
      const session = await loadExplorationSession(path.join(home(), 'exploration'), id, false);
      check(signal);
      session.save(JSON.stringify({ version: 1, project: root, targets: saved, returned: {} }));
    }
    return out;
  } catch (err: any) {
    if (err instanceof Stale) return failure('stale');
    if (err.code === 'SQLITE_BUSY') return failure('busy');
    if (err.code?.startsWith('SQLITE_')) return failure('incompatible');
    throw err;
  } finally {
    db?.close();
  }
}
