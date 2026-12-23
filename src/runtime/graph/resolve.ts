import * as path from 'node:path';
import { parseExpression } from '@babel/parser';
import { Binding, Edge, Unit, live, hash, validPath } from './model';

const p = path.posix;
interface Config {
  dir: string;
  base: string;
  paths: Record<string, string[]>;
}
function value(node: any): any {
  if (node.type === 'ObjectExpression')
    return Object.fromEntries(
      node.properties
        .filter((x: any) => x.type === 'ObjectProperty' && !x.computed)
        .map((x: any) => [x.key.name ?? x.key.value, value(x.value)])
    );
  if (node.type === 'ArrayExpression') return node.elements.map(value);
  return node.value;
}
export function readConfig(root: string, dirs: Set<string>) {
  const files = new Set<string>();
  for (let dir of dirs) {
    for (;;) {
      files.add(p.join(dir, 'tsconfig.json'));
      files.add(p.join(dir, 'jsconfig.json'));
      if (dir === '.') break;
      dir = p.dirname(dir);
    }
  }
  const configs = new Map<string, Config>(),
    digests = new Map<string, string>();
  for (const file of files) {
    const text = live(root, file);
    if (!text) continue;
    digests.set(file, hash(text));
    try {
      const opts = value(parseExpression(text)).compilerOptions ?? {};
      const dir = p.dirname(file);
      if (!configs.has(dir))
        configs.set(dir, { dir, base: p.join(dir, opts.baseUrl || '.'), paths: opts.paths || {} });
    } catch {
      /* Unsupported JSONC is never evaluated. */
    }
  }
  return { configs, digests, version: hash(JSON.stringify([...digests].sort())) };
}

export function resolver(
  files: Set<string>,
  getUnit: (file: string) => Unit,
  configs: Map<string, Config>
) {
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
  function find(base: string) {
    const clean = p.normalize(base);
    if (!validPath(clean)) return;
    const stem = clean.replace(/\.[cm]?js$/, '');
    for (const candidate of [
      clean,
      ...extensions.map(x => stem + x),
      ...extensions.map(x => p.join(clean, 'index' + x)),
    ]) {
      if (files.has(candidate)) return candidate;
    }
  }
  function resolve(from: string, spec: string) {
    if (spec.startsWith('.')) return find(p.join(p.dirname(from), spec));
    if (spec.startsWith('/') || spec.includes('\\')) return;
    for (let dir = p.dirname(from); ; dir = p.dirname(dir)) {
      const config = configs.get(dir);
      if (config) {
        for (const [key, patterns] of Object.entries(config.paths)) {
          if (!Array.isArray(patterns)) continue;
          const [left, right] = key.split('*');
          if (right === undefined ? spec !== left : !spec.startsWith(left) || !spec.endsWith(right))
            continue;
          const token = spec.slice(left.length, spec.length - (right?.length || 0));
          for (const pattern of patterns) {
            if (typeof pattern !== 'string') continue;
            const match = find(p.join(config.base, pattern.replace('*', token)));
            if (match) return match;
          }
        }
        break;
      }
      if (dir === '.') break;
    }
  }
  return function bind(file: string) {
    const unit = getUnit(file),
      edges: Edge[] = [],
      dependencies = new Set<string>();
    let unresolved = unit.unknownCalls || 0;
    function target(from: string, b: Binding, via: string[], depth = 0): string | undefined {
      if (b.id) return b.id;
      if (!b.module || !b.name || depth >= 12) return;
      const other = resolve(from, b.module);
      if (!other || via.includes(other)) return;
      dependencies.add(other);
      via.push(other);
      const to = getUnit(other);
      if (b.name === '*') return to.symbols[0]?.id;
      const direct = to.exports.filter(([name]) => name === b.name);
      if (direct.length === 1) return target(other, direct[0][1], via, depth + 1);
      if (direct.length || b.name === 'default') return;
      let found: string | undefined,
        chain: string[] = [];
      for (const [key, entry] of to.exports) {
        if (key !== '*') continue;
        const branch = via.slice(),
          id = target(other, { ...entry, name: b.name }, branch, depth + 1);
        if (!id) continue;
        if (found && found !== id) return;
        found = id;
        chain = branch;
      }
      if (found) via.splice(0, via.length, ...chain);
      return found;
    }
    for (const site of unit.sites) {
      const via: string[] = [];
      const id = site.target || target(file, { module: site.module, name: site.name }, via);
      if (!id) {
        unresolved++;
        continue;
      }
      edges.push({
        source: site.source,
        target: id,
        kind: site.kind,
        file,
        line: site.line,
        col: site.col,
        origin: site.target ? 'lexical' : 'import',
        via: JSON.stringify(via),
      });
    }
    return { edges, dependencies, unresolved };
  };
}
