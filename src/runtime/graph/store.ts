import * as fs from 'node:fs';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import { sourcePostings } from './issueQuery';

import {
  check,
  dbPath,
  extensions,
  hash,
  live,
  Manifest,
  maxSize,
  policy,
  posix,
  SymbolRow,
  terms,
  Unit,
  validPath,
  version,
} from './model';

export const schema = `
CREATE TABLE IF NOT EXISTS manifest(id INTEGER PRIMARY KEY, data TEXT);

CREATE TABLE IF NOT EXISTS files(file TEXT PRIMARY KEY, digest TEXT, mtime REAL, size INTEGER, rules TEXT, failed INTEGER, unresolved INTEGER, unit TEXT);
CREATE TABLE IF NOT EXISTS symbols(id TEXT PRIMARY KEY, file TEXT, name TEXT, qualified TEXT, kind TEXT, start INTEGER, end INTEGER, col INTEGER, role TEXT);
CREATE INDEX IF NOT EXISTS byName ON symbols(name);
CREATE INDEX IF NOT EXISTS byQualified ON symbols(qualified);
CREATE INDEX IF NOT EXISTS byFile ON symbols(file,start);
CREATE TABLE IF NOT EXISTS terms(term TEXT, id TEXT REFERENCES symbols(id) ON DELETE CASCADE, weight INTEGER, PRIMARY KEY(term,id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bySymbol ON terms(id);
CREATE TABLE IF NOT EXISTS source_sizes(file TEXT PRIMARY KEY REFERENCES files(file) ON DELETE CASCADE, words INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS source_terms(term TEXT, file TEXT REFERENCES files(file) ON DELETE CASCADE, frequency INTEGER, inPath INTEGER, PRIMARY KEY(term,file)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS source_by_file ON source_terms(file);
CREATE TABLE IF NOT EXISTS dependencies(file TEXT, other TEXT,PRIMARY KEY(file,other)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS reverseDeps ON dependencies(other);
CREATE TABLE IF NOT EXISTS edges(source TEXT,target TEXT,kind TEXT,file TEXT,line INTEGER,col INTEGER,origin TEXT,via TEXT);
CREATE INDEX IF NOT EXISTS forward ON edges(source,kind);
CREATE INDEX IF NOT EXISTS backward ON edges(target,kind);
CREATE INDEX IF NOT EXISTS owned ON edges(file);
`;
export function manifest(db: Database.Database): Manifest | undefined {
  const row = db.prepare('SELECT data FROM manifest WHERE id=1').get() as
    | { data: string }
    | undefined;
  return row && JSON.parse(row.data);
}
export function filePolicy(root: string, file: string, cache: Map<string, string>) {
  return policy(root, path.posix.dirname(file), cache);
}

function addTerms(add: Database.Statement, s: SymbolRow, lines: string[]) {
  if (s.kind === 'module') return;
  const weights = new Map<string, number>();
  function include(text: string, w: number) {
    for (const term of terms(text)) weights.set(term, Math.max(w, weights.get(term) || 0));
  }
  include(s.qualified, 12);
  include(s.file, 3);
  include(lines[s.start - 1] || '', 5);
  include(
    lines
      .slice(Math.max(0, s.start - 4), Math.min(s.start + 28, s.end))
      .join(' ')
      .slice(0, 3000),
    1
  );
  for (const [term, w] of weights) add.run(term, s.id, w);
}

// A transaction owns the writer lock for the complete reconciliation. A killed
// writer rolls back. WAL readers retain the last committed generation.
export async function manage(root: string, action: 'build' | 'sync', signal?: AbortSignal) {
  if (process.env.AMBIANCE_GRAPH === 'off') throw Error('Local graph is disabled');
  const file = dbPath(root);
  if (action === 'sync' && !fs.existsSync(file)) throw Error('Run ambiance graph build first');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file, { timeout: 200 });
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.exec('BEGIN IMMEDIATE');
    db.exec(schema);
    // Discard obsolete experimental payloads when upgrading an older database.
    db.exec('DROP TABLE IF EXISTS graph_vectors');
    const before = manifest(db);
    if (before?.root && before.root !== root) throw Error('Graph belongs to another project');
    const upgrade = before?.schema === 1;
    if (action === 'sync' && !upgrade && before?.schema !== version)
      throw Error('Run ambiance graph build first');
    const force = action === 'build' || upgrade;
    if (force)
      db.exec(
        'DELETE FROM terms;DELETE FROM symbols;DELETE FROM files;DELETE FROM edges;DELETE FROM dependencies;'
      );
    const { FileDiscovery } = await import('../../core/compactor/fileDiscovery');
    const { extract } = await import('./extract');
    const { readConfig, resolver } = await import('./resolve');
    const discovery = new FileDiscovery(root, { maxFileSize: maxSize, graph: true });
    const list = (await discovery.discoverFiles())
      .map(f => posix(f.relPath))
      .filter(f => extensions.test(f) && validPath(f))
      .sort();
    const existing = db.prepare('SELECT file,digest,rules,mtime,size FROM files').all() as {
      mtime: number;
      size: number;
      file: string;
      digest: string;
      rules: string;
    }[];
    const old = new Map(existing.map(f => [f.file, f]));
    const known = new Set(list),
      rules = new Map<string, string>();
    const config = readConfig(root, new Set(list.map(f => path.posix.dirname(f))));
    if (force || config.version !== before?.config) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS config(file TEXT PRIMARY KEY,digest TEXT); DELETE FROM config;'
      );
      const insertConfig = db.prepare('INSERT INTO config VALUES(?,?)');
      for (const [key, digest] of config.digests) insertConfig.run(key, digest);
    }
    let policyChanged = false;
    // Consumers bind to IDs and export mappings. Edits confined to a function
    // body or comments do not change these, even for a widely imported module.
    const changedBindings = new Set<string>();
    const priorFacts = db.prepare('SELECT unit FROM files WHERE file=?').pluck();
    const exported = (unit: Unit) => JSON.stringify([unit.symbols[0]?.id, unit.exports]);
    const affected = new Set<string>(),
      units = new Map<string, Unit>();
    const rm = db.prepare('DELETE FROM symbols WHERE file=?');
    const up = db.prepare('INSERT OR REPLACE INTO files VALUES(?,?,?,?,?,?,0,?)');
    const add = db.prepare(
      'INSERT INTO symbols VALUES(@id,@file,@name,@qualified,@kind,@start,@end,@col,@role)'
    );
    const insert = db.prepare('INSERT INTO terms VALUES(?,?,?)');
    const size = db.prepare('INSERT INTO source_sizes VALUES(?,?)');
    const posting = db.prepare('INSERT INTO source_terms VALUES(?,?,?,?)');
    let removed = 0;
    for (const f of old.keys())
      if (!known.has(f)) {
        affected.add(f);
        rm.run(f);
        db.prepare('DELETE FROM files WHERE file=?').run(f);
        removed++;
      }
    for (const f of list) {
      check(signal);
      const text = live(root, f);
      if (text === undefined)
        throw Error('Source set changed during graph build. Retry the update.');
      const digest = hash(text),
        prior = old.get(f),
        rule = filePolicy(root, f, rules);
      const stat = fs.statSync(path.join(root, f));
      if (prior?.digest === digest) {
        if (prior.rules !== rule) policyChanged = true;
        if (prior.rules !== rule || prior.mtime !== stat.mtimeMs || prior.size !== stat.size)
          db.prepare('UPDATE files SET rules=?, mtime=?, size=? WHERE file=?').run(
            rule,
            stat.mtimeMs,
            stat.size,
            f
          );
        continue;
      }
      const unit = extract(f, text);
      if (prior && exported(JSON.parse(priorFacts.get(f) as string)) !== exported(unit))
        changedBindings.add(f);
      affected.add(f);
      units.set(f, unit);
      rm.run(f);
      // REPLACE cascades to this file's old counters along with its old row.
      up.run(f, digest, stat.mtimeMs, stat.size, rule, Number(unit.failed), JSON.stringify(unit));
      const stats = sourcePostings(f, text);
      size.run(f, stats.length);
      for (const [term, count] of stats.counts)
        posting.run(term, f, count, Number(stats.paths.has(term)));
      const lines = text.split(/\r?\n/);
      for (const s of unit.symbols) {
        add.run(s);
        addTerms(insert, s, lines);
      }
      if (units.size % 16 === 0) await new Promise<void>(done => setImmediate(done));
    }
    const get = db.prepare('SELECT unit FROM files WHERE file=?');
    const parsed = units.size;
    const load = (f: string) => {
      let u = units.get(f);
      if (!u) {
        u = JSON.parse((get.get(f) as { unit: string }).unit) as Unit;
        units.set(f, u);
      }
      return u;
    };
    // A new path can satisfy a previously unresolved import. Rebind stored facts
    // on membership/configuration changes without reparsing unchanged modules.
    if (config.version !== before?.config || removed || list.length !== old.size)
      list.forEach(f => affected.add(f));
    else {
      const parents = db.prepare('SELECT file FROM dependencies WHERE other=?');
      for (const f of changedBindings)
        for (const row of parents.all(f) as { file: string }[]) {
          affected.add(row.file);
          changedBindings.add(row.file);
        }
    }
    const bind = resolver(known, load, config.configs);
    const edge = db.prepare(
      'INSERT INTO edges VALUES(@source,@target,@kind,@file,@line,@col,@origin,@via)'
    );
    const link = db.prepare('INSERT OR IGNORE INTO dependencies VALUES(?,?)');
    let processed = 0;
    for (const f of affected) {
      check(signal);
      if (++processed % 32 === 0) await new Promise<void>(done => setImmediate(done));
      db.prepare('DELETE FROM edges WHERE file=?').run(f);
      db.prepare('DELETE FROM dependencies WHERE file=?').run(f);
      if (!known.has(f)) continue;
      const bound = bind(f);
      for (const e of bound.edges) edge.run(e);
      for (const other of bound.dependencies) link.run(f, other);
      db.prepare('UPDATE files SET unresolved=? WHERE file=?').run(bound.unresolved, f);
    }
    const unchanged =
      !force &&
      before &&
      !affected.size &&
      !policyChanged &&
      config.version === before.config &&
      discovery.truncated === before.limited;
    const count = (sql: string) => Number(db.prepare(sql).pluck().get() || 0);
    const next: Manifest = {
      schema: version,
      root,
      generation: unchanged ? before!.generation : (before?.generation || 0) + 1,
      checkedAt: new Date(
        Math.max(Date.now(), Date.parse(before?.checkedAt || '') + 1 || 0)
      ).toISOString(),
      files: list.length,
      errors: unchanged ? before!.errors : count('SELECT sum(failed) FROM files'),
      symbols: unchanged
        ? before!.symbols
        : count("SELECT count(*) FROM symbols WHERE kind!='module'"),
      edges: unchanged ? before!.edges : count('SELECT count(*) FROM edges'),
      unresolved: unchanged ? before!.unresolved : count('SELECT sum(unresolved) FROM files'),
      config: config.version,
      limited: discovery.truncated,
    };
    db.prepare('INSERT OR REPLACE INTO manifest VALUES(1,?)').run(JSON.stringify(next));
    check(signal);
    db.exec('COMMIT');
    return {
      success: true,
      action,
      status: 'ready',
      ...next,
      unchanged: !!unchanged,
      parsed,
      removed,
      rebound: affected.size - removed,
    };
  } catch (e: any) {
    if (db.inTransaction) db.exec('ROLLBACK');
    if (e.code === 'SQLITE_BUSY') throw Error('Graph writer busy. Retry the update.');
    throw e;
  } finally {
    db.close();
  }
}
