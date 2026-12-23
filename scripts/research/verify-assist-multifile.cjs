#!/usr/bin/env node
// Offline consistency check. Treat fixture source strings as data. Never eval them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const data = JSON.parse(
  fs.readFileSync(process.argv[2] || path.resolve(__dirname, '../../docs/assist-multifile-benchmark.json'), 'utf8')
);
const { isDeepStrictEqual } = require('node:util');
const { rows, fixtures, protocols, summary, previewProbe } = data;
const models = ['luna', '14b', '7b'];
const arms = ['cli', 'mcp'];
const modes = ['fixed', 'assist'];
assert.equal(data.embeddings, false);
assert.match(data.grader, /^sha256:[0-9a-f]{64}$/);
assert.equal(fixtures.length, 8);
assert.equal(new Set(fixtures.map(t => t.id)).size, fixtures.length);
assert.equal(rows.length, 96);
assert.equal(previewProbe.length, 16);
assert.equal(Object.keys(summary).length, 12);
for (const f of fixtures) {
  const c = f.controls;
  assert.equal(f.graph.status, 'ready');
  assert.equal(f.graph.errors, 0);
  assert.equal(new Set(f.changes.map(e => e.file)).size, 2);
  assert.equal(c.gold.length, c.checks.length);
  const fails = actual => {
    assert.equal(actual.length, c.gold.length);
    return actual.filter((value, j) => !isDeepStrictEqual(value, c.gold[j])).length;
  };
  const initial = fails(c.initial);
  assert.ok(initial >= 4 && c.gold.length - initial >= 3);
  for (const repair of [c.onlyFirst, c.onlySecond]) {
    assert.ok(fails(repair) >= 2 && fails(repair) < initial);
  }
  for (const arm of arms) {
    const probes = previewProbe.filter(r => r.arm === arm && r.task === f.id);
    assert.deepEqual(probes, [
      { arm, task: f.id, bothListed: true, bothPreviewed: true, staleRejected: true, unchanged: true },
    ]);
  }
}
assert.equal(protocols.luna.effort, 'high');
assert.equal(protocols.luna.permissions, 'readOnly');
for (const model of models) {
  const p = protocols[model];
  assert.equal(p.slug, model === 'luna' ? 'gpt-6-luna' : 'qwen2.5:' + model);
  assert.deepEqual(p.builds, protocols.luna.builds);
  assert.deepEqual(p.scripts, protocols.luna.scripts);
  assert.deepEqual(p.toolDigests, protocols.luna.toolDigests);
  if (model !== 'luna') {
    assert.deepEqual(p.settings, { temperature: 0, seed: 765, num_ctx: 8192, num_predict: 650 });
    assert.ok(p.weights);
  }
  const slice = rows.filter(r => r.model === model);
  assert.equal(new Set(slice.map(r => r.order)).size, 32);
  for (const arm of arms) for (const mode of modes) {
    const key = [model, arm, mode].join('/');
    const group = slice.filter(r => r.arm === arm && r.mode === mode);
    assert.equal(group.length, 8);
    for (const [i, f] of fixtures.entries()) {
      const r = group.find(x => x.task === f.id);
      assert.ok(r, key + '/' + f.id);
      const armIndex = (i + Math.floor(r.order / 8)) % 4;
      assert.equal(arm, arms[armIndex % 2]);
      assert.equal(mode, modes[Math.floor(armIndex / 2)]);
      assert.equal(r.order % 8, i);
      assert.ok(r.seconds > 0 && r.toolSeconds >= 0 && r.seconds >= r.toolSeconds);
      assert.ok(r.totalTokens > 0 && r.totalTokens === r.inputTokens + r.outputTokens);
      assert.equal(r.bothSeen, r.defectFilesSeen === 2);
      assert.equal(r.applied, Array.isArray(r.passed));
      if (r.applied) {
        assert.equal(r.passed.length, f.controls.gold.length);
        assert.ok(r.passed.every(x => typeof x === 'boolean'));
        assert.match(r.patchHash, /^[a-f0-9]{64}$/);
      }
      assert.equal(r.solved, r.applied && r.passed.every(Boolean));
      assert.equal(r.failure === null, r.solved);
      if (r.solved) {
        for (const e of f.changes) assert.ok(r.changed.includes(e.file));
      }
      if (mode === 'fixed') {
        assert.equal(r.inventoryResponses + r.anchorCount + r.previews + r.inventoryCalls, 0);
      }
    }
    const count = fn => group.reduce((s, r) => s + Number(fn(r)), 0);
    const result = summary[key];
    assert.equal(result.n, group.length);
    for (const field of ['seconds', 'toolSeconds']) {
      assert.ok(Math.abs(count(r => r[field]) - result[field]) < 0.001);
    }
    for (const field of [
      'applied', 'solved', 'bothSeen', 'calls', 'fallbacks', 'toolErrors', 'cappedTurns',
      'inputTokens', 'outputTokens', 'totalTokens', 'inventoryCalls', 'previews',
      'readyPreviews', 'anchorCount', 'exactAnchorEdits',
    ]) assert.equal(count(r => r[field]), result[field], key + ' ' + field);
    assert.equal(count(r => r.inventoryResponses > 0), result.inventorySessions);
    assert.equal(count(r => r.anchorCount > 0), result.anchorSessions);
    assert.equal(count(r => r.anchoredDefectFiles > 0), result.hitSessions);
    console.log(key, result.solved + '/8', result.seconds + 's', result.totalTokens, 'tokens');
  }
}
console.log('Verified matrix, arithmetic, controls and separate preview checks. No models were run.');
