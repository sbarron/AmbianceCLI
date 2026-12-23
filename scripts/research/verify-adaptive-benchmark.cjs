// Offline audit of the shareable rows. Run with node scripts/research/verify-adaptive-benchmark.cjs.
const assert = require('node:assert/strict');
const report = require('../../docs/adaptive-exploration-benchmark.json');
const tasks = report.tasks.map(t => t.id);
const metrics = [
  'sourceLineReturned', 'copiedExample', 'resolved', 'applied', 'passedChecks', 'seconds', 'inputTokens', 'outputTokens',
  'totalTokens', 'calls', 'fallbacks', 'toolSeconds', 'granted', 'used', 'graph',
  'toolErrors', 'recoveredRanges', 'selectionErrors', 'dispatches', 'blocked',
];
const median = values => {
  const v = values.slice().sort((a, b) => a - b);
  return (v[3] + v[4]) / 2;
};
assert.equal(new Set(tasks).size, 8);
assert.equal(report.sessions.length, 192);
assert.equal(report.totals.length, 24);
assert.equal(report.models['7b'].weights, report.models['7b-clean'].weights);
assert.deepEqual(report.models['7b'].settings, report.models['7b-clean'].settings);
for (const model of ['luna', '14b', '7b', '7b-clean']) {
  for (const arm of ['cli', 'mcp']) {
    for (const mode of ['fixed', 'range', 'adaptive']) {
      const match = r => r.model === model && r.arm === arm && r.mode === mode;
      const group = report.sessions.filter(match);
      assert.deepEqual(group.map(r => r.task).sort(), tasks.slice().sort());
      const total = report.totals.find(match);
      assert.equal(group.length, total.n);
      for (const r of group) {
        assert.equal(r.totalTokens, r.inputTokens + r.outputTokens);
        assert.equal(r.resolved, r.applied && r.passedChecks === 6);
        assert.ok(r.seconds > 0 && r.totalTokens > 0);
        assert.ok(!r.used || r.granted);
        assert.ok(!r.granted || mode === 'adaptive');
        assert.ok((r.dispatches || 0) <= 6 + Number(r.granted));
        assert.ok(!r.recoveredRanges || mode !== 'fixed');
      }
      for (const key of metrics) {
        const sum = group.reduce((s, r) => s + Number(r[key] ?? 0), 0);
        assert.ok(Math.abs(sum - total[key]) < 1e-4, [model, arm, mode, key].join('/'));
      }
      assert.equal(total.medianTokens, median(group.map(r => r.totalTokens)));
      assert.ok(Math.abs(total.medianSeconds - median(group.map(r => r.seconds))) < 0.00051);
      console.log(model, arm, mode, total.resolved, total.seconds, total.totalTokens);
    }
  }
}
for (const mode of ['fixed', 'range', 'adaptive']) {
  const calls = report.replay.filter(r => r.mode === mode);
  assert.equal(calls.length, 37);
  const selections = calls.flatMap(r => r.outcomes);
  assert.equal(selections.length, 48);
  assert.equal(selections.filter(s => s === 'error').length, mode === 'fixed' ? 11 : 1);
  const clips = calls.flatMap(r => r.verifiedRanges);
  assert.equal(clips.filter(s => s === 'delivered').length, mode === 'fixed' ? 0 : 8);
  assert.equal(clips.filter(s => s === 'already_delivered').length, mode === 'fixed' ? 0 : 2);
}
assert.equal(report.boundary.length, 48);
const keys = new Set();
for (const r of report.boundary) {
  assert.ok(tasks.includes(r.id));
  assert.ok(['cli', 'mcp'].includes(r.arm));
  assert.ok(['fixed', 'range', 'adaptive'].includes(r.mode));
  assert.equal(r.bounded, r.mode !== 'fixed');
  assert.equal(r.seventhReturnedDefect, r.mode === 'adaptive');
  assert.ok(r.eighthBlocked);
  keys.add([r.id, r.arm, r.mode].join('/'));
}
assert.equal(keys.size, 48);
console.log('Verified 144 primary repairs, 48 prompt checks, 111 recorded-request replays and 48 boundary checks.');
