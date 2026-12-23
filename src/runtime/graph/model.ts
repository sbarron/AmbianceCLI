import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';

export const version = 2;
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const posix = (s: string) => s.replace(/\\/g, '/');
export const home = () => process.env.AMBIANCE_HOME || path.join(os.homedir(), '.ambiance');
export const dbPath = (root: string) => path.resolve(home(), 'graphs', hash(root), 'graph.sqlite');
export const sensitive = (s: string) =>
  /(?:^|\/)(?:\.env(?:\..*)?|auth\.json|\.git)(?:\/|$)|\.(?:pem|key|pfx|p12)$/i.test(s);
export const extensions = /\.(?:[jt]sx?|[cm]js)$/i;
export const maxSize = 200000;
export const role = (file: string) =>
  /(^|\/)(?:fixtures?|__fixtures__|benches|benchmarks?|demos?|examples?|generated|__generated__)(\/|$)|\.generated\./i.test(
    file
  )
    ? 'fixture'
    : /(?:^|\/)(?:test[s]?|specs?|__tests__)(?:\/|$)|\.(?:test|spec)\./i.test(file)
      ? 'test'
      : /\.d\.ts$/i.test(file)
        ? 'declaration'
        : 'implementation';

export function validPath(p: string) {
  return (
    !!p &&
    !path.isAbsolute(p) &&
    !/[:\\\0]/.test(p) &&
    !p.split('/').some(x => x === '.' || x === '..' || !x) &&
    !sensitive(p)
  );
}
export function live(root: string, file: string) {
  if (!validPath(file)) return;
  const p = path.join(root, file);
  try {
    if (fs.realpathSync.native(p) !== p || fs.statSync(p).size > maxSize) return;
    return fs.readFileSync(p, 'utf8');
  } catch {
    return;
  }
}
export function terms(text: string) {
  return [
    ...new Set(
      text
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu)
        ?.filter(
          t =>
            t.length > 1 &&
            t.length <= 48 &&
            !/^(?:with|function|const|let|var|export|import|the|where|how|what|which|are|is|this|for|and|from|into|does|that|when|return|put|can|why|to|of|in|an|at)$/.test(
              t
            )
        )
        .map(t =>
          t.length > 4 ? t.replace(/(?:ies|ed|ing|s)$/, s => (s === 'ies' ? 'y' : '')) : t
        )
    ),
  ];
}
export type EdgeKind =
  | 'calls'
  | 'references'
  | 'imports'
  | 'exports'
  | 'contains'
  | 'extends'
  | 'implements';
export interface SymbolRow {
  id: string;
  file: string;
  name: string;
  qualified: string;
  kind: string;
  start: number;
  end: number;
  col: number;
  role: string;
}
export interface Site {
  source: string;
  line: number;
  col: number;
  kind: EdgeKind;
  target?: string;
  module?: string;
  name?: string;
}
export type Binding = { id?: string; module?: string; name?: string };
export interface Unit {
  unknownCalls?: number;
  symbols: SymbolRow[];
  exports: [string, Binding][];
  sites: Site[];
  failed: boolean;
}
export interface Manifest {
  root: string;
  generation: number;
  schema: number;
  checkedAt: string;
  files: number;
  errors: number;
  symbols: number;
  edges: number;
  unresolved: number;
  config: string;
  limited: boolean;
}
export interface Edge {
  source: string;
  target: string;
  file: string;
  kind: EdgeKind;
  line: number;
  col: number;
  origin: string;
  via: string;
}
export const nodeId = (file: string, name: string, start: number, col: number) =>
  't_' + hash(JSON.stringify([file, name, start, col])).slice(0, 20);
export const ignoreFiles = ['.gitignore', '.ambianceignore', '.cursorignore', '.vscodeignore'];
// Capture the exact ignore-file state used to admit a file. A changed rule
// invalidates evidence before it can leave the runtime, even after restart.
export function policy(root: string, dir: string, cache: Map<string, string>): string {
  if (cache.has(dir)) return cache.get(dir)!;
  const prior = dir === '.' ? '' : policy(root, path.posix.dirname(dir), cache);
  const parts = ignoreFiles.map(name => {
    const relative = path.posix.join(dir, name);
    try {
      if (!fs.lstatSync(path.join(root, relative), { throwIfNoEntry: false })) return '-';
    } catch (e: any) {
      if (e.code === 'ENOENT') return '-';
      throw e;
    }
    const body = live(root, relative);
    if (body === undefined) throw Error('Cannot verify ignore rules');
    return hash(body);
  });
  const value = hash([prior, ...parts].join('/'));
  cache.set(dir, value);
  return value;
}
export function check(signal?: AbortSignal) {
  if (signal?.aborted)
    throw Object.assign(Error('Graph request cancelled'), { name: 'AbortError' });
}
