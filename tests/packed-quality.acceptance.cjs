// Run against built CommonJS output with node --test tests/packed-quality.acceptance.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { LocalEmbeddingStorage } = require('../dist/src/local/embeddingStorage');
const { getLocalRetrievalProfile } = require('../dist/src/local/localRetrievalProfile');
const { retrieveLocalHybrid } = require('../dist/src/local/localHybridRetrieval');
const {
  packedSearch,
  closePackedReader,
  supportsPackedSearch,
} = require('../dist/src/local/packedQualityIndex');
const codec = require('../dist/src/local/quantization');

test('older supported Node versions retain the original reader', () => {
  for (const v of ['22.0.0', '22.11.9']) assert.equal(supportsPackedSearch(v), false);
  for (const v of ['22.12.0', '22.23.5', '23.0.0', '24.1.0'])
    assert.equal(supportsPackedSearch(v), true);
});

test('packed BLOBs preserve eligibility, ties, cutoffs, committed state and legacy fallback', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-vector-test-'));
  const env = { ...process.env };
  Object.assign(process.env, {
    USE_LOCAL_EMBEDDINGS: 'true',
    AMBIANCE_LOCAL_PROFILE: 'qwen3',
    LOCAL_STORAGE_PATH: dir,
    LOG_LEVEL: 'silent',
  });
  const provider = getLocalRetrievalProfile().provider;
  const writer = new LocalEmbeddingStorage(),
    reader = new LocalEmbeddingStorage();
  t.after(async () => {
    closePackedReader();
    await writer.close();
    await reader.close();
    fs.rmSync(dir, { recursive: true, force: true });
    process.env = env;
  });
  const now = new Date(),
    v = Array.from({ length: 512 }, (_, i) => Math.sin(i + 1));
  for (const id of ['a', 'b'])
    await writer.registerProject({
      id,
      name: id,
      path: path.join(dir, id),
      workspaceRoot: dir,
      type: 'local',
      addedAt: now,
      updatedAt: now,
    });
  const file = (id, project = 'a', name = id + '.ts') => ({
    id,
    projectId: project,
    path: name,
    hash: 'h',
    lastModified: now,
    fileSize: 48,
    lineCount: 80,
    chunkLayoutVersion: 3,
    createdAt: now,
    updatedAt: now,
  });
  const chunk = (file, id, chunkIndex, content = 'firstAlpha') => ({
    id,
    projectId: file.projectId,
    fileId: file.id,
    filePath: file.path,
    chunkIndex,
    content,
    hash: content,
    embedding: v,
    metadata: {
      type: 'code',
      startLine: chunkIndex + 1,
      endLine: chunkIndex + 1,
      embeddingDimensions: 512,
      embeddingProvider: provider,
    },
    createdAt: now,
    updatedAt: now,
  });
  const a = file('a-file'),
    b = file('b-file', 'b'),
    unrelated = file('early', 'a', '000.ts');
  const rows = Array.from({ length: 61 }, (_, i) =>
    chunk(a, 'id-' + String(61 - i).padStart(3, '0'), i)
  );
  await writer.replaceQualityFile(a, rows);
  await writer.replaceQualityFile(b, [chunk(b, 'other-project', 0)]);
  process.env.AMBIANCE_QWEN_SEARCH = 'legacy';
  assert.equal(await reader.getPackedQualityProject('a'), undefined);
  delete process.env.AMBIANCE_QWEN_SEARCH;
  const automatic = await reader.getPackedQualityProject('a');
  assert.equal(automatic.chunks.length, 61);
  process.env.AMBIANCE_QWEN_SEARCH = 'vector';
  process.env.AMBIANCE_LOCAL_PROFILE = 'default';
  assert.equal(await reader.getPackedQualityProject('a'), undefined);
  process.env.AMBIANCE_LOCAL_PROFILE = 'qwen3';
  const first = await reader.getPackedQualityProject('a');
  assert.equal(first, automatic);
  assert.equal(await reader.getPackedQualityProject('a'), first);
  const score = (p, vs = v, k = 50, threshold = 0, allowed = p.chunks) =>
    packedSearch(p, vs, allowed, k, threshold);
  const ids = hits => hits.map(h => h.chunk.id);
  assert.deepEqual(
    ids(score(first)),
    rows.slice(0, 50).map(c => c.id)
  );
  assert.deepEqual(
    ids(
      score(
        first,
        v,
        50,
        0,
        first.chunks.filter(c => c.chunkIndex >= 58)
      )
    ),
    rows.slice(58).map(c => c.id)
  );
  assert.deepEqual(
    score(
      first,
      v.map(x => -x)
    ),
    []
  );
  assert.deepEqual(
    ids(
      score(
        first,
        v.map(x => -x),
        50,
        0.9
      )
    ),
    rows.slice(0, 3).map(c => c.id)
  );
  const similarity = score(first, v, 1)[0].similarity;
  assert.equal(score(first, v, 50, similarity).length, 50);
  assert.equal(score(first, v, 50, similarity + 1e-7).length, 3);
  // Raw BLOB returned by the writer is the encoding imported under the stable chunk ID.
  const blob = writer.db
    .prepare('SELECT embedding FROM embeddings WHERE id=?')
    .pluck()
    .get(rows[0].id);
  assert.deepEqual(Buffer.from(first.index.getEncoded(rows[0].id)), blob);
  await writer.replaceQualityFile(unrelated, [chunk(unrelated, 'new', 0)]);
  const fresh = await reader.getPackedQualityProject('a');
  assert.notEqual(fresh, first);
  assert.equal(ids(score(fresh))[0], 'new');
  for (const backend of ['legacy', 'bounded', 'vector']) {
    process.env.AMBIANCE_QWEN_SEARCH = backend;
    const filtered = await retrieveLocalHybrid(
      reader,
      'a',
      'firstAlpha',
      v,
      c => c.chunkIndex >= 55
    );
    assert.equal(filtered.backend, backend);
    assert.deepEqual(
      ids(filtered.dense),
      rows.slice(55).map(c => c.id)
    );
    assert.deepEqual(ids(filtered.chunks), ids(filtered.dense));
    const different = await retrieveLocalHybrid(
      reader,
      'a',
      'firstAlpha',
      v,
      c => c.fileId === a.id && c.chunkIndex < 6
    );
    assert.deepEqual(
      ids(different.chunks),
      rows.slice(0, 6).map(c => c.id)
    );
    const tied = await retrieveLocalHybrid(reader, 'a', 'firstAlpha', v);
    assert.deepEqual(ids(tied.dense), ['new', ...rows.slice(0, 49).map(c => c.id)]);
  }
  const parallel = await Promise.all(
    ['a', 'b', 'a', 'b'].map(p => retrieveLocalHybrid(reader, p, 'firstAlpha', v))
  );
  parallel.forEach((r, i) =>
    assert.ok(r.chunks.length && r.chunks.every(x => x.chunk.projectId === (i % 2 ? 'b' : 'a')))
  );
  assert.notEqual(await reader.getPackedQualityProject('a'), fresh);
  const other = await reader.getPackedQualityProject('b');
  assert.deepEqual(ids(score(other)), ['other-project']);
  await reader.getPackedQualityProject('a');
  // Same ID, path, count and declared content hash. SQLite still invalidates both caches.
  writer.db.prepare('UPDATE embeddings SET content=? WHERE id=?').run('freshZephyr', rows[0].id);
  const lexical = await retrieveLocalHybrid(
    reader,
    'a',
    'freshZephyr',
    v.map(x => -x)
  );
  assert.deepEqual(
    lexical.chunks.map(c => c.chunk.id),
    [rows[0].id]
  );
  writer.db.exec('BEGIN');
  writer.db.prepare('DELETE FROM embeddings WHERE id=?').run(rows[0].id);
  assert.equal((await reader.getPackedQualityProject('a')).lookup.has(rows[0].id), true);
  assert.equal(await writer.getPackedQualityProject('a'), undefined);
  writer.db.exec('ROLLBACK');
  const renamed = file(a.id, 'a', 'renamed.ts');
  await writer.replaceQualityFile(renamed, [chunk(renamed, 'replacement', 0)]);
  let snap = await reader.getPackedQualityProject('a');
  assert.equal(snap.chunks.length, 2);
  assert.equal(snap.lookup.get('replacement').filePath, 'renamed.ts');
  assert.ok(!snap.lookup.has(rows[0].id));
  await writer.deleteEmbeddingsByFile(unrelated.id);
  await reader.close();
  closePackedReader();
  snap = await reader.getPackedQualityProject('a');
  assert.deepEqual(ids(score(snap)), ['replacement']);
  const sibling = new LocalEmbeddingStorage(path.join(dir, 'separate'));
  try {
    await sibling.registerProject({
      id: 'a',
      name: 'sibling',
      path: dir,
      workspaceRoot: dir,
      type: 'local',
      addedAt: now,
      updatedAt: now,
    });
    await sibling.replaceQualityFile(a, [chunk(a, 'same-project-new-db', 0)]);
    assert.deepEqual(ids(score(await sibling.getPackedQualityProject('a'))), [
      'same-project-new-db',
    ]);
    assert.deepEqual(ids(score(await reader.getPackedQualityProject('a'))), ['replacement']);
  } finally {
    await sibling.close();
  }
  const external = new (require('better-sqlite3'))(writer.dbPath);
  try {
    external
      .prepare('UPDATE embeddings SET content=? WHERE id=?')
      .run('externalCommit', 'replacement');
    const latest = await reader.getPackedQualityProject('a');
    assert.equal(latest.lookup.get('replacement').content, 'externalCommit');
    external
      .prepare(
        'INSERT INTO embedding_models(project_id,current_provider,current_dimensions,current_format) VALUES (?,?,?,?)'
      )
      .run('a', 'changed-model', 512, 'turbo4');
    assert.equal(await reader.getPackedQualityProject('a'), undefined);
    external.prepare('UPDATE embedding_models SET current_provider=?').run(provider);
    assert.notEqual(await reader.getPackedQualityProject('a'), latest);
  } finally {
    external.close();
  }
  const update = writer.db.prepare(
    "UPDATE embeddings SET metadata_embedding_format=?,metadata_embedding_provider=?,embedding=? WHERE id='replacement'"
  );
  update.run('turbo4', provider, Buffer.from('truncated'));
  assert.equal(await reader.getPackedQualityProject('a'), undefined);
  await assert.rejects(retrieveLocalHybrid(reader, 'a', 'term', v), SyntaxError);
  const variants = [
    ['float32', provider, Buffer.from(JSON.stringify(v))],
    ['int8', provider, codec.serializeQuantizedEmbedding(codec.quantizeFloat32ToInt8(v))],
    ['turbo2', provider, codec.serializeTurboEmbedding(codec.turboQuantize(v, 2, 42))],
    ['turbo4', provider, codec.serializeTurboEmbedding(codec.turboQuantize(v, 4, 99))],
    ['turbo4', 'another-model', blob],
  ];
  await writer.replaceQualityFile(unrelated, [chunk(unrelated, 'valid', 0)]);
  for (const [format, fingerprint, bytes] of variants) {
    update.run(format, fingerprint, bytes);
    assert.equal(await reader.getPackedQualityProject('a'), undefined);
    const all = await reader.getProjectEmbeddings('a');
    const expected = await reader.searchSimilarEmbeddings('a', v, 5, 0, all);
    assert.deepEqual(await reader.searchSimilarEmbeddings('a', v, 5, 0), expected);
    await assert.rejects(retrieveLocalHybrid(reader, 'a', 'term', v), /incompatible vectors/);
    const onlyValid = await retrieveLocalHybrid(reader, 'a', 'term', v, c => c.id === 'valid');
    assert.deepEqual(
      onlyValid.chunks.map(c => c.chunk.id),
      ['valid']
    );
  }
});

test('strict low threshold excludes exactly 0.05 and retains just above it', () => {
  const chunks = ['a', 'b'].map(id => ({ id, filePath: id, chunkIndex: 0 }));
  const p = {
    chunks,
    lookup: new Map(chunks.map(c => [c.id, c])),
    index: {
      search: () => [
        { id: 'a', score: 0.050001 },
        { id: 'b', score: 0.05 },
      ],
    },
  };
  assert.deepEqual(
    packedSearch(p, [], chunks, 50, 0.2).map(h => h.chunk.id),
    ['a']
  );
});
