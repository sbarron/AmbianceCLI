import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { LocalEmbeddingStorage } from '../../local/embeddingStorage';
import { disposeDefaultProvider, LocalEmbeddingProvider } from '../../local/localEmbeddingProvider';
import { getLocalRetrievalProfile } from '../../local/localRetrievalProfile';
import { QwenEmbeddingProvider } from '../../local/qwenEmbeddingProvider';
import { ProjectIdentifier } from '../../local/projectIdentifier';
import { queryReadyIndex, queryReadyIndexBatch } from './readyIndexDiscovery';
import Database from 'better-sqlite3';

jest.mock('../embeddings/indexableFiles', () => ({
  discoverIndexableProjectFiles: async () => ['a.ts', 'b.ts'],
}));
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const vector = (a: number, b: number, dimensions = 384) => [a, b, ...Array(dimensions - 2).fill(0)];
let base: string, projectPath: string, storagePath: string;
const originalEnv = { ...process.env };
let embedding: jest.SpyInstance;
beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'ready-index-test-'));
  projectPath = path.join(base, 'project');
  storagePath = path.join(base, 'storage');
  await fs.mkdir(projectPath);
  await fs.writeFile(path.join(projectPath, 'package.json'), '{}');
  await fs.writeFile(path.join(projectPath, 'a.ts'), 'export function alpha() {}\n');
  await fs.writeFile(path.join(projectPath, 'b.ts'), 'export function beta() {}\n');
  process.env.AMBIANCE_LOCAL_PROFILE = 'default';
  process.env.USE_LOCAL_EMBEDDINGS = 'true';
  process.env.LOCAL_STORAGE_PATH = storagePath;
  embedding = jest
    .spyOn(LocalEmbeddingProvider.prototype, 'generateEmbedding')
    .mockResolvedValue({ embedding: vector(1, 0), model: 'all-MiniLM-L6-v2', dimensions: 384 });
});
afterEach(async () => {
  embedding.mockRestore();
  process.env = { ...originalEnv };
  await fs.rm(base, { recursive: true, force: true });
});
async function seed() {
  const profile = getLocalRetrievalProfile();
  const dimensions = profile?.dimensions ?? 384;
  const project = await ProjectIdentifier.getInstance().identifyProject(projectPath);
  const storage = new LocalEmbeddingStorage();
  const date = new Date();
  await storage.registerProject({
    id: project.id,
    name: 'fixture',
    path: project.path,
    type: 'local',
    workspaceRoot: project.workspaceRoot,
    addedAt: date,
    updatedAt: date,
  });
  for (const [index, file] of ['a.ts', 'b.ts'].entries()) {
    const content = await fs.readFile(path.join(projectPath, file), 'utf8');
    const fileId = `f${index}`;
    await storage.storeFileMetadata({
      id: fileId,
      projectId: project.id,
      path: file,
      hash: hash(content),
      lastModified: date,
      fileSize: content.length,
      lineCount: content.split('\n').length,
      chunkLayoutVersion: 3,
      createdAt: date,
      updatedAt: date,
    });
    await storage.storeEmbedding({
      id: `e${index}`,
      projectId: project.id,
      fileId,
      filePath: file,
      chunkIndex: 0,
      content,
      embedding: index === 0 ? vector(1, 0, dimensions) : vector(0.8, 0.6, dimensions),
      metadata: {
        type: 'code',
        startLine: 1,
        endLine: 1,
        embeddingDimensions: dimensions,
        embeddingProvider: profile?.provider ?? 'all-MiniLM-L6-v2',
      },
      hash: hash(content),
      createdAt: date,
      updatedAt: date,
    });
  }
  await storage.close();
}
const request = () => ({
  projectPath,
  query: 'implementation',
  scopeFiles: ['a.ts', 'b.ts'],
  maxResults: 10,
});
test('auto graph uses the current CLI index only for weak prose and leaves its bytes unchanged', async () => {
  const { manage } = await import('../graph/store');
  const { stopWatching } = await import('../graph/freshness');
  const { FileDiscovery } = await import('../../core/compactor/fileDiscovery');
  const { handleExplore } = await import('./explore');
  const listing = jest
    .spyOn(FileDiscovery.prototype, 'discoverFiles')
    .mockResolvedValue(['a.ts', 'b.ts'].map(relPath => ({ relPath })) as any);
  process.env.AMBIANCE_HOME = path.join(base, 'home');
  process.env.AMBIANCE_GRAPH = 'explicit';
  try {
    await seed();
    const root = await fs.realpath(projectPath);
    await manage(root, 'build');
    const db = path.join(storagePath, 'embeddings.db');
    const before = hash((await fs.readFile(db)).toString('base64'));
    const query = (q: string, scope?: string) =>
      handleExplore({ action: 'discover', mode: 'auto', projectPath: root, query: q, scope });
    const declaration = await query('alpha');
    expect(declaration.metadata.graph.route).toBe('declaration');
    expect(embedding).not.toHaveBeenCalled();
    const semantic = await query('unfamiliar operation involving punctuation', 'b.ts');
    expect(semantic.metadata.graph.indexStatus).toBe('ready');
    expect(semantic.metadata.graph.dense).toBe(true);
    expect(semantic.targets.map((t: { file: string }) => t.file)).toEqual(['b.ts']);
    expect(embedding).toHaveBeenCalledTimes(1);
    expect(hash((await fs.readFile(db)).toString('base64'))).toBe(before);
  } finally {
    listing.mockRestore();
    stopWatching();
  }
});
test('missing index does not create a database or generate a query', async () => {
  expect((await queryReadyIndex(request())).status).toBe('unavailable');
  expect(embedding).not.toHaveBeenCalled();
  await expect(fs.stat(path.join(storagePath, 'embeddings.db'))).rejects.toThrow();
});
test('uses real index ranking, respects scope, and leaves the index unchanged', async () => {
  await seed();
  const db = path.join(storagePath, 'embeddings.db');
  const before = hash((await fs.readFile(db)).toString('base64'));
  const result = await queryReadyIndex({ ...request(), scopeFiles: ['b.ts'] });
  expect(result.status).toBe('ready');
  expect(result.matches.map(match => match.file)).toEqual(['b.ts']);
  expect(result.matches[0].sourceHash).toBe(hash('export function beta() {}\n'));
  expect(hash((await fs.readFile(db)).toString('base64'))).toBe(before);
});
test('changed source falls back before inference; another scope remains available', async () => {
  await seed();
  await fs.writeFile(path.join(projectPath, 'a.ts'), 'export function modified() {}\n');
  expect((await queryReadyIndex(request())).status).toBe('stale');
  expect(embedding).not.toHaveBeenCalled();
  expect((await queryReadyIndex({ ...request(), scopeFiles: ['b.ts'] })).status).toBe('ready');
});
test('unavailable cached model reports fallback', async () => {
  await seed();
  embedding.mockRejectedValue(new Error('model unavailable offline'));
  const result = await queryReadyIndex(request());
  expect(result.status).toBe('unavailable');
  expect(result.reason).toContain('model unavailable offline');
});

test('obsolete layouts and missing interior chunks are stale', async () => {
  await seed();
  let db = new Database(path.join(storagePath, 'embeddings.db'));
  db.prepare('UPDATE files SET chunk_layout_version = 2 WHERE path = ?').run('a.ts');
  db.close();
  expect((await queryReadyIndex(request())).status).toBe('stale');
  db = new Database(path.join(storagePath, 'embeddings.db'));
  db.prepare('UPDATE files SET chunk_layout_version = 3 WHERE path = ?').run('a.ts');
  db.prepare('UPDATE embeddings SET chunk_index = 1 WHERE file_path = ?').run('a.ts');
  db.close();
  expect((await queryReadyIndex(request())).status).toBe('stale');
  expect(embedding).not.toHaveBeenCalled();
});
test('deleted indexed source is stale only within its scope', async () => {
  await seed();
  await fs.unlink(path.join(projectPath, 'a.ts'));
  expect((await queryReadyIndex({ ...request(), scopeFiles: ['b.ts'] })).status).toBe('stale');
  expect(
    (await queryReadyIndex({ ...request(), scope: 'b.ts', scopeFiles: ['b.ts'] })).status
  ).toBe('ready');
});
test('batch reuses index and returns a result for each query', async () => {
  await seed();
  const results = await queryReadyIndexBatch({ ...request(), queries: ['first', 'second'] });
  expect(results.map(result => result.status)).toEqual(['ready', 'ready']);
  expect(embedding).toHaveBeenCalledTimes(2);
});

describe('ready Qwen profile', () => {
  let encode: jest.SpyInstance;
  let dbPath: string;
  beforeEach(() => {
    process.env.AMBIANCE_LOCAL_PROFILE = 'qwen3';
    process.env.USE_LOCAL_EMBEDDINGS = 'true';
    const profile = getLocalRetrievalProfile()!;
    dbPath = path.join(storagePath, 'profiles', profile.storageKey, 'embeddings.db');
    encode = jest
      .spyOn(QwenEmbeddingProvider.prototype, 'generateQueryEmbedding')
      .mockResolvedValue({
        model: profile.provider,
        dimensions: profile.dimensions,
        embedding: vector(1, 0, profile.dimensions),
      });
  });
  afterEach(async () => {
    encode.mockRestore();
    await disposeDefaultProvider();
  });
  test('uses query encoding against the packed index, respects scope and never writes', async () => {
    await seed();
    const before = await fs.readFile(dbPath);
    const results = await queryReadyIndexBatch({
      ...request(),
      scopeFiles: ['b.ts'],
      queries: ['change value', 'set value'],
    });
    expect(results.map(r => r.status)).toEqual(['ready', 'ready']);
    expect(results.map(r => r.matches.map(m => m.file))).toEqual([['b.ts'], ['b.ts']]);
    expect(encode.mock.calls).toEqual([['change value'], ['set value']]);
    expect(embedding).not.toHaveBeenCalled();
    expect(before.equals(await fs.readFile(dbPath))).toBe(true);
  });
  test('missing, stale and disabled indexes skip the encoder', async () => {
    expect((await queryReadyIndex(request())).status).toBe('unavailable');
    await expect(fs.stat(dbPath)).rejects.toThrow();
    await seed();
    process.env.USE_LOCAL_EMBEDDINGS = 'false';
    expect((await queryReadyIndex(request())).reason).toContain('disabled');
    process.env.USE_LOCAL_EMBEDDINGS = 'true';
    await fs.appendFile(path.join(projectPath, 'a.ts'), 'changed');
    expect((await queryReadyIndex(request())).status).toBe('stale');
    expect(encode).not.toHaveBeenCalled();
  });
  test('implementation scope excludes a test file from semantic scoring and freshness checks', async () => {
    await seed();
    const db = new Database(dbPath);
    try {
      db.exec(
        "UPDATE files SET path = 'a.test.ts' WHERE path = 'a.ts'; UPDATE embeddings SET file_path = 'a.test.ts' WHERE file_path = 'a.ts'"
      );
    } finally {
      db.close();
    }
    await fs.rename(path.join(projectPath, 'a.ts'), path.join(projectPath, 'a.test.ts'));
    const args = {
      ...request(),
      scopeFiles: ['a.test.ts', 'b.ts'],
      evidenceScope: 'implementation' as const,
    };
    const result = await queryReadyIndex(args);
    expect(result.matches.map(m => m.file)).toEqual(['b.ts']);
    await fs.unlink(path.join(projectPath, 'a.test.ts'));
    expect((await queryReadyIndex(args)).status).toBe('ready');
    expect((await queryReadyIndex({ ...args, evidenceScope: 'all' })).status).toBe('stale');
  });
  test.each([
    "metadata_embedding_provider = 'local-qwen3-old-revision'",
    'metadata_embedding_dimensions = 384',
    "metadata_embedding_format = 'turbo2'",
    "embedding = CAST(substr(embedding, 1, 4) || x'63000000' || substr(embedding, 9) AS BLOB)",
  ])('rejects incompatible stored rows before inference (%s)', async update => {
    await seed();
    const db = new Database(dbPath);
    try {
      db.prepare('UPDATE embeddings SET ' + update + " WHERE file_path = 'a.ts'").run();
    } finally {
      db.close();
    }
    const result = await queryReadyIndex(request());
    expect(result.status).toBe('unavailable');
    expect(result.reason).toContain('Qwen profile');
    expect(encode).not.toHaveBeenCalled();
  });
  test('reports an offline worker failure per query without substituting a different model', async () => {
    await seed();
    encode.mockRejectedValueOnce(new Error('worker offline'));
    const results = await queryReadyIndexBatch({ ...request(), queries: ['one', 'two'] });
    expect(results[0]).toMatchObject({ status: 'unavailable', matches: [] });
    expect(results[0].reason).toContain('worker offline');
    expect(results[1].status).toBe('ready');
    expect(embedding).not.toHaveBeenCalled();
  });
});
