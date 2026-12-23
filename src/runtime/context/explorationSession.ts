import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import * as path from 'node:path';
import Database from 'better-sqlite3';

interface SavedSession {
  revision: number;
  state: string;
}

function withDatabase<T>(file: string, run: (db: Database.Database) => T): T {
  const db = new Database(file, { fileMustExist: true });
  try {
    return run(db);
  } finally {
    db.close();
  }
}

export async function loadExplorationSession(
  directory: string, id: string, resume: boolean | 'openOrCreate'
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'sessions.sqlite');
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // New sessions only need a connection at commit. Existing sessions still
  // load a revision before any asynchronous work and compare it on save.
  const ensure = (db: Database.Database) =>
    db.exec(
      'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL)'
    );
  const saved = resume
    ? withDatabase(file, db => {
        ensure(db);
        return db.prepare('SELECT revision, state FROM sessions WHERE id = ?').get(id) as
          | SavedSession
          | undefined;
      })
    : undefined;
  // A pre-upgrade JSON file is an atomic snapshot. Import it on the first successful save,
  // including when the previous CLI crashed and left its empty .lock beside it.
  const state =
    saved?.state ??
    (resume === true ? await readFile(path.join(directory, id + '.json'), 'utf8') : undefined);
  return {
    state,
    save(next: string) {
      if (saved?.state === next) return;
      // Only the commit takes a write lock. A competing call on this session must retry
      // against the new revision rather than silently dropping the other call's targets.
      const changes = withDatabase(file, db => {
        if (!resume) ensure(db);
        return saved
          ? db
              .prepare(
                'UPDATE sessions SET state = ?, revision = revision + 1 WHERE id = ? AND revision = ?'
              )
              .run(next, id, saved.revision).changes
          : db
              .prepare(
                'INSERT INTO sessions (id, revision, state) VALUES (?, 1, ?) ON CONFLICT(id) DO NOTHING'
              )
              .run(id, next).changes;
      });
      if (!changes)
        throw Error('Exploration session changed during this call. Retry with the same session.');
    },
  };
}
