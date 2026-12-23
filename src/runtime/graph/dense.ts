import Database from 'better-sqlite3';
import { check, dbPath } from './model';
import { manifest } from './store';
import { Stale } from './freshness';
import type { GraphRequest } from './query';

// Read through the same scope, freshness and encoder checks as hybrid
// discovery. Never build a second index or accept a model path from a tool.
export async function searchDense(
  db: Database.Database,
  root: string,
  generation: number,
  request: GraphRequest,
  allowed: (file: string) => boolean,
  signal?: AbortSignal
) {
  check(signal);
  const files = (db.prepare('SELECT file FROM files').pluck().all() as string[]).filter(allowed);
  const eligible = new Set(files);
  const { queryReadyIndex } = await import('../context/readyIndexDiscovery');
  check(signal);
  const result = await queryReadyIndex({
    projectPath: root,
    query: request.query!,
    scopeFiles: files,
    scope: request.scope,
    evidenceScope: request.evidenceScope === 'implementation' ? 'implementation' : 'all',
    maxResults: 32,
  });
  check(signal);
  const scores = new Map<string, number>();
  const lines = new Map<string, number>();
  const hashes = new Map<string, string>();
  for (const hit of result.matches) {
    if (!eligible.has(hit.file) || !Number.isFinite(hit.similarity) || scores.has(hit.file))
      continue;
    scores.set(hit.file, hit.similarity);
    lines.set(hit.file, hit.startLine);
    hashes.set(hit.file, hit.sourceHash);
  }
  const current = new Database(dbPath(root), { readonly: true, fileMustExist: true });
  try {
    if (manifest(current)?.generation !== generation) throw new Stale();
  } finally {
    current.close();
  }
  return { scores, lines, hashes, status: result.status, reason: result.reason };
}
