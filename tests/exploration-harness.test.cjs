const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { handleExplore } = require('../dist/src/runtime/context/explore');
const { runHarness } = require('../dist/src/runtime/context/exploreHarness');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amb-harness-'));
  const projectPath = path.join(dir, 'src');
  fs.mkdirSync(projectPath);
  const before = process.env.AMBIANCE_HOME;
  process.env.AMBIANCE_HOME = path.join(dir, 'home');
  t.after(() => {
    if (before === undefined) delete process.env.AMBIANCE_HOME;
    else process.env.AMBIANCE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(
    path.join(projectPath, 'a.ts'),
    'export function apple(){return 1}\nexport function pear(){return 2}\n'
  );
  fs.writeFileSync(path.join(projectPath, 'b.ts'), 'export function banana(){return 3}\n');
  return { projectPath, harnessId: 'repair' };
}

test('literal batches share discovery and expand related code on the CLI', async t => {
  const opts = fixture(t);
  const command = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, '../dist/src/cli.js'),
          'explore',
          ...args,
          '--project-path',
          opts.projectPath,
          '--harness-id',
          opts.harnessId,
          '--json',
        ],
        { env: { ...process.env, USE_LOCAL_EMBEDDINGS: 'false', AMBIANCE_SKIP_INDEXING: 'true' } }
      )
    );
  const first = command('search', '--queries', JSON.stringify(['apple', 'banana', 'apple']));
  assert.deepEqual(
    first.targets.map(x => x.file),
    ['a.ts', 'b.ts']
  );
  assert.equal(first.harness.batchedReads, 2);
  assert.equal(first.evidence.length, 2);
  const repeated = command('read', '--ref', first.targets[0].ref);
  assert.equal(repeated.harness.remaining, 4);
  assert.equal(repeated.harness.omitted, 1);
  assert.deepEqual(repeated.evidence, []);
  assert.doesNotMatch(JSON.stringify(repeated), /return 1/);
  fs.writeFileSync(path.join(opts.projectPath, 'a.ts'), 'export function apple(){return 99}');
  await assert.rejects(
    handleExplore({ ...opts, action: 'read', ref: first.targets[0].ref }),
    /stale/i
  );
  const changed = await handleExplore({ ...opts, action: 'read', filePath: 'a.ts' });
  assert.match(changed.evidence[0].content, /return 99/);
});

test('new and overlapping selections, task boundaries, project isolation and stopping', async t => {
  const opts = fixture(t);
  const read = { ...opts, action: 'read', filePath: 'a.ts', startLine: 1, endLine: 2 };
  const first = await handleExplore(read);
  assert.equal(first.harness.remaining, 5);
  const second = await handleExplore({
    ...opts,
    action: 'read',
    selections: [
      { filePath: 'a.ts', startLine: 1, endLine: 1 },
      { filePath: 'b.ts', startLine: 1, endLine: 1 },
    ],
  });
  assert.equal(second.harness.omitted, 1);
  assert.deepEqual(
    second.evidence.map(x => x.file),
    ['b.ts']
  );
  assert.equal(second.results[0].outcome, 'already_delivered');
  for (let remaining = 3; remaining >= 0; remaining--)
    assert.equal((await handleExplore(read)).harness.remaining, remaining);
  const blocked = await runHarness(read, () => assert.fail('no dispatch when exhausted'));
  assert.equal(blocked.harness.exhausted, true);
  assert.match(blocked.harness.guidance, /stop/i);
  assert.equal((await handleExplore({ ...read, harnessId: 'new' })).evidence.length, 1);
  const another = path.join(opts.projectPath, 'other');
  fs.mkdirSync(another);
  fs.copyFileSync(path.join(opts.projectPath, 'a.ts'), path.join(another, 'a.ts'));
  assert.equal((await handleExplore({ ...read, projectPath: another })).harness.remaining, 5);
  const plain = await handleExplore({ ...read, harnessId: undefined });
  assert.equal(plain.harness, undefined);
  assert.equal(plain.evidence.length, 1);
});

test('bad input is rejected before a backend call and does not spend the task budget', async t => {
  const opts = fixture(t);
  let count = 0;
  for (const request of [
    { action: 'search', query: 'x', queries: ['y'] },
    { action: 'search', queries: [] },
    { action: 'inspect', queries: ['x'] },
    { action: 'search', query: 'x', maxTargets: 51 },
    { action: 'read', filePath: 'a.ts', startLine: 2, endLine: 1 },
    { action: 'read', selections: [{ filePath: 'a.ts', ref: 'r' }] },
    { action: 'read', filePath: 'a.ts', harnessId: '../other' },
  ])
    await assert.rejects(
      runHarness({ ...opts, ...request }, async () => {
        count++;
        return {};
      })
    );
  assert.equal(count, 0);
  const small = await handleExplore({ ...opts, action: 'search', query: 'apple', maxTokens: 256 });
  assert.ok(JSON.stringify(small).length <= 1024);
  assert.equal(small.harness.remaining, 5);
});

test('range mode is pinned, preserves strict P0 and reports the actual EOF per selection', async t => {
  const opts = fixture(t);
  const request = { ...opts, action: 'read', filePath: 'a.ts', startLine: 2, endLine: 100 };
  await assert.rejects(handleExplore(request), /valid startLine/);
  await assert.rejects(handleExplore({ ...request, harnessMode: 'range' }), /fresh harnessId/);
  await assert.rejects(
    handleExplore({ ...request, harnessId: undefined, harnessMode: 'range' }),
    /requires/
  );
  await assert.rejects(handleExplore({ ...request, harnessMode: 'open' }), /harnessMode/);
  const range = { ...request, harnessId: 'r', harnessMode: 'range' };
  const first = await handleExplore(range);
  assert.deepEqual(first.rangeRecoveries, [{ index: 0, requestedEnd: 100, actualEnd: 3 }]);
  assert.equal(first.evidence[0].content, 'export function pear(){return 2}\n');
  assert.equal(first.evidence[0].end, 3);
  const batch = await handleExplore({
    ...opts,
    harnessId: 'r',
    action: 'read',
    selections: [
      { filePath: 'a.ts', startLine: 2, endLine: 99 },
      { filePath: 'b.ts', startLine: 1, endLine: 10 },
      { filePath: 'a.ts', startLine: 4, endLine: 99 },
      { filePath: '../secret.ts', startLine: 1, endLine: 99 },
      { filePath: 'a.ts', symbol: 'pear', startLine: 1, endLine: 99 },
    ],
  });
  assert.equal(batch.harness.mode, 'range');
  assert.deepEqual(
    batch.results.map(r => r.outcome),
    ['already_delivered', 'delivered', 'error', 'error', 'error']
  );
  assert.deepEqual(
    batch.rangeRecoveries.map(r => r.actualEnd),
    [3, 2]
  );
  assert.equal(batch.evidence.length, 1);
  fs.writeFileSync(path.join(opts.projectPath, 'a.ts'), 'export function pear(){return 7}');
  await assert.rejects(
    handleExplore({ ...opts, harnessId: 'r', action: 'read', ref: first.evidence[0].ref }),
    /stale/i
  );
});

test('a late scoped miss earns at most one capped call, with no scope changes', async t => {
  const opts = { ...fixture(t), harnessMode: 'adaptive' };
  const read = { ...opts, action: 'read', filePath: 'a.ts', startLine: 1, endLine: 120 };
  for (let n = 0; n < 4; n++) {
    const result = await handleExplore(read);
    assert.equal(result.harness.remaining, 5 - n);
    assert.equal(result.harness.recovery, false);
  }
  const missed = await handleExplore({ ...opts, action: 'search', query: 'banana', scope: 'a.ts' });
  assert.equal(missed.targets.length, 0);
  assert.equal(missed.harness.remaining, 2);
  assert.equal(missed.harness.recovery, true);
  assert.match(missed.harness.guidance, /different|another/);
  const partial = await handleExplore({
    ...opts,
    action: 'read',
    selections: [{ filePath: 'b.ts' }, { filePath: 'missing.ts' }],
  });
  assert.equal(partial.harness.remaining, 1);
  assert.match(partial.harness.guidance, /indexes 1/);
  const last = await runHarness({ ...read, maxTokens: 16000 }, async next => {
    assert.equal(next.maxTokens, 2000);
    return { evidence: [] };
  });
  assert.equal(last.harness.exhausted, true);
  assert.equal((await runHarness(read, () => assert.fail('eighth dispatch'))).harness.remaining, 0);
});

test('no extra calls for repeated misses, successful reads, or fixed budgets', async t => {
  const opts = fixture(t);
  for (const mode of ['adaptive', 'fixed', 'range']) {
    for (let n = 0; n < 6; n++) {
      const result = await handleExplore({
        ...opts,
        harnessId: mode,
        harnessMode: mode,
        action: 'search',
        query: mode === 'adaptive' ? 'absent' : 'absent' + n,
      });
      assert.equal(result.harness.remaining, 5 - n);
    }
  }
  for (let n = 0; n < 6; n++) {
    const result = await handleExplore({
      ...opts,
      harnessId: 'success',
      harnessMode: 'adaptive',
      action: 'read',
      filePath: 'b.ts',
    });
    assert.equal(result.harness.remaining, 5 - n);
  }
});

test('adaptive policy respects the cumulative ceiling and a late partial batch earns a recovery', async t => {
  const opts = {
    ...fixture(t),
    harnessMode: 'adaptive',
    action: 'read',
    filePath: 'a.ts',
    maxTokens: 16000,
  };
  let total = 0;
  for (let i = 0; i < 2; i++) {
    const r = await runHarness(opts, async ({ maxTokens }) => {
      assert.equal(maxTokens, Math.min(16000, 24000 - total));
      return {
        evidence: [
          { file: 'x', start: i + 1, end: i + 1, content: 'x'.repeat(maxTokens * 4 - 600) },
        ],
      };
    });
    total += Math.ceil(JSON.stringify(r).length / 4);
    assert.equal(r.harness.exhausted, i === 1);
  }
  assert.ok(total <= 24000);
  await runHarness(opts, () => assert.fail('budget exceeded'));
  for (let n = 0; n < 5; n++) await handleExplore({ ...opts, harnessId: 'late' });
  const result = await handleExplore({
    ...opts,
    harnessId: 'late',
    filePath: undefined,
    selections: [{ filePath: 'b.ts' }, { filePath: 'absent.ts' }],
  });
  assert.equal(result.harness.remaining, 1);
  assert.equal(result.harness.exhausted, false);
  assert.match(result.harness.guidance, /indexes 1/);
});
