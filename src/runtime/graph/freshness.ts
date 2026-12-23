import * as fs from 'node:fs';
import * as path from 'node:path';
import type Database from 'better-sqlite3';
import { extensions, hash, live, ignoreFiles, posix } from './model';
import { filePolicy } from './store';

export class Stale extends Error {
  constructor() {
    super('Graph snapshot changed. Run ambiance graph sync.');
  }
}

// Watchers are invalidation hints only. A restarted process has a blind interval,
// so reads always verify the actual bytes of every selected file.
interface Watch {
  watcher: fs.FSWatcher;
  generation: string;
  dirty: boolean;
}
const watches = new Map<string, Watch>();
export function stopWatching() {
  for (const w of watches.values()) w.watcher.close();
  watches.clear();
}
export function watch(root: string, generation: string) {
  const prior = watches.get(root);
  if (prior?.generation === generation) return prior.dirty ? 'dirty' : 'watching';
  prior?.watcher.close();
  watches.delete(root);
  if (watches.size >= 8) {
    const first = watches.keys().next().value!;
    watches.get(first)!.watcher.close();
    watches.delete(first);
  }
  if (process.platform !== 'win32' && process.platform !== 'darwin') return 'snapshot';
  try {
    const watcher = fs.watch(root, { recursive: true, persistent: false });
    const item = { watcher, generation, dirty: false };
    watches.set(root, item);
    watcher.on('error', () => {
      item.dirty = true;
      watcher.close();
    });
    watcher.on('change', (_type, name) => {
      if (!name) {
        item.dirty = true;
        return;
      }
      const file = posix(String(name));
      if (/(^|\/)(node_modules|\.git)(\/|$)/i.test(file)) return;
      if (
        extensions.test(file) ||
        ignoreFiles.includes(path.basename(file)) ||
        /(^|\/)[jt]sconfig\.json$/.test(file) ||
        (_type === 'rename' && !path.extname(file))
      )
        item.dirty = true;
    });
    return 'watching';
  } catch {
    return 'snapshot';
  }
}

export function verifier(db: Database.Database, root: string) {
  const cache = new Map<string, { text: string; digest: string }>();
  const checked = new Set<string>(),
    rules = new Map<string, string>();
  const find = db.prepare('SELECT digest,rules FROM files WHERE file=?');
  const config = db.prepare('SELECT digest FROM config WHERE file=?').pluck();
  function source(file: string) {
    if (cache.has(file)) return cache.get(file)!;
    const row = find.get(file) as { digest: string; rules: string } | undefined;
    if (!row) throw new Stale();
    try {
      if (filePolicy(root, file, rules) !== row.rules) throw new Stale();
      for (let dir = path.posix.dirname(file); !checked.has(dir); dir = path.posix.dirname(dir)) {
        checked.add(dir);
        for (const key of ['tsconfig.json', 'jsconfig.json']) {
          const f = path.posix.join(dir, key),
            prior = config.get(f);
          const text = fs.existsSync(path.join(root, f)) ? live(root, f) : undefined;
          if ((text ? hash(text) : undefined) !== prior) throw new Stale();
        }
        if (dir === '.') break;
      }
    } catch {
      throw new Stale();
    }
    const text = live(root, file);
    if (text === undefined || hash(text) !== row.digest) throw new Stale();
    const current = { text, digest: row.digest };
    cache.set(file, current);
    return current;
  }
  return { source, cache };
}
