const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { handleExplore } = require('../dist/src/runtime/context/explore');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amb-edit-'));
  const root = path.join(dir, 'src');
  const before = process.env.AMBIANCE_HOME;
  process.env.AMBIANCE_HOME = path.join(dir, 'home');
  t.after(() => {
    if (before === undefined) delete process.env.AMBIANCE_HOME;
    else process.env.AMBIANCE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  for (const [file, text] of Object.entries({
    'lib/one.ts': '// repeat\r\nexport const one = 1;\r\n// repeat\r\nexport const two = 2;\r\n',
    'lib/other.ts': 'export const other = true;\n',
    'lib/a.test.ts': 'export const test = 3;',
    '.gitignore': 'ignored.ts\n',
    'lib/ignored.ts': 'ignore',
    'auth.json': '{}',
    '.env': 'x',
    'package.json': '{}',
  }))
    fs.writeFileSync(path.join(root, file), text);
  return { root, ask: args => handleExplore({ projectPath: root, ...args }) };
}

test('inventory filters by scope, ignores, query, implementation and stable pages', async t => {
  const { ask, root } = fixture(t);
  const opts = { action: 'inventory', scope: 'lib', evidenceScope: 'implementation' };
  const page = (await ask({ ...opts, maxTargets: 1 })).inventory;
  assert.deepEqual(page, { files: ['lib/one.ts'], total: 2, nextOffset: 1 });
  assert.deepEqual((await ask({ ...opts, offset: page.nextOffset })).inventory, {
    files: ['lib/other.ts'],
    total: 2,
    nextOffset: null,
  });
  assert.deepEqual((await ask({ ...opts, query: 'ONE' })).inventory.files, ['lib/one.ts']);
  const all = (await ask({ action: 'inventory' })).inventory;
  assert.ok(all.files.includes('package.json') && all.files.includes('lib/a.test.ts'));
  assert.ok(!all.files.some(x => /ignored|auth|\.env/.test(x)));
  for (let i = 0; i < 45; i++)
    fs.writeFileSync(path.join(root, 'lib', 'long-file-name-for-inventory-' + i + '.js'), '');
  const tight = await ask({ ...opts, harnessId: 'page', maxTargets: 50, maxTokens: 256 });
  assert.ok(JSON.stringify(tight).length <= 1024);
  assert.equal(tight.inventory.nextOffset, tight.inventory.files.length);
  await assert.rejects(ask({ ...opts, scope: '..' }), /leaves project/);
  await assert.rejects(ask({ ...opts, offset: -1 }), /offset/);
});

test('ranges, whole files and ranked evidence return exact source, including mixed EOL', async t => {
  const { root, ask } = fixture(t);
  for (const [style, text] of [
    ['CRLF', 'export function apple() {\r\n  return "café";\r\n}\r\n'],
    ['mixed', 'export function apple() {\r\n  return "café";\n}'],
    ['LF', 'export function apple() {\n  return "café";\n}'],
    ['none', 'export const apple = 1;'],
  ]) {
    const filePath = 'lib/one.ts';
    fs.writeFileSync(path.join(root, filePath), text);
    const whole = await ask({ action: 'read', filePath });
    assert.equal(whole.evidence[0].lineEnding, style);
    assert.equal(whole.evidence[0].content, text);
    const ranked = await ask({ action: 'evidence', query: 'apple', reranker: 'bm25' });
    const passage = ranked.evidence.find(e => e.file === filePath);
    assert.ok(passage && text.includes(passage.content));
    assert.equal(passage.lineEnding, style);
    if (style === 'none') continue;
    const selected = await ask({
      action: 'read',
      selections: [{ filePath, startLine: 1, endLine: 2 }],
    });
    assert.equal(selected.evidence[0].content, text.slice(0, text.indexOf(';') + 1));
    assert.equal(selected.evidence[0].lineEnding, style);
  }
});

test('fixed P0 preserves original breaks in auto-reads and detects EOL-only changes', async t => {
  const { root, ask } = fixture(t);
  const filePath = 'lib/one.ts';
  const file = path.join(root, filePath);
  const raw = 'export function banana() {\r\n  return 1;\r\n}';
  fs.writeFileSync(file, raw);
  const task = { harnessId: 'eol', harnessMode: 'fixed' };
  const found = await ask({ ...task, action: 'search', query: 'banana' });
  assert.equal(found.evidence[0].content, raw);
  assert.match(found.harness.guidance, /CRLF/);
  const repeated = await ask({ ...task, action: 'read', filePath, startLine: 1, endLine: 2 });
  assert.equal(repeated.harness.omitted, 1);
  fs.writeFileSync(file, raw.replace(/\r\n/g, '\n'));
  await assert.rejects(ask({ action: 'read', ref: found.evidence[0].ref }), /Stale/);
  const fresh = await ask({ ...task, action: 'read', filePath });
  assert.equal(fresh.evidence[0].lineEnding, 'LF');
  assert.equal(fresh.evidence[0].content, fs.readFileSync(file, 'utf8'));
});

test('preview aligns both sides before uniqueness, unchanged, overlap and sequential checks', async t => {
  const { root, ask } = fixture(t);
  const filePath = 'lib/one.ts';
  const input = path.join(root, filePath);
  const before = 'a\r\nb\r\nc\r\n';
  fs.writeFileSync(input, before);
  const plan = (...edits) =>
    ask({ action: 'prepareEdit', edits: edits.map(e => ({ filePath, ...e })) });
  const r = await plan(
    { old: 'a\nb', new: 'x\ny\nz' },
    { filePath: 'lib/other.ts', old: 'true;\r\n', new: 'false;\r\n' }
  );
  assert.equal(r.edits[0].old, 'a\r\nb');
  assert.equal(r.edits[0].new, 'x\r\ny\r\nz');
  assert.equal(r.edits[1].old, 'true;\n');
  assert.equal(r.edits[1].new, 'false;\n');
  assert.equal(before.replace(r.edits[0].old, r.edits[0].new), 'x\r\ny\r\nz\r\nc\r\n');
  assert.equal((await plan({ startLine: 1, endLine: 2, new: '1\n2' })).edits[0].new, '1\r\n2');
  await assert.rejects(plan({ old: 'a\nb', new: 'a\r\nb' }), /Unchanged/);
  await assert.rejects(plan({ old: 'a\nb' }, { old: 'b\nc' }), /Overlapping/);
  await assert.rejects(plan({ old: 'a', new: 'b\nc' }, { old: 'b\nc' }), /invalidates/);
  assert.equal(fs.readFileSync(input, 'utf8'), before);
  fs.writeFileSync(input, 'a\r\nb\r\na\r\nb');
  await assert.rejects(plan({ old: 'a\nb' }), /Ambiguous/);
  fs.writeFileSync(input, 'a\r\nb\nc');
  await assert.rejects(plan({ old: 'a\nb' }), /Missing/);
  await assert.rejects(plan({ old: '\nb' }), /CRLF/);
  const mixed = (await plan({ old: 'a\r\nb\nc', new: 'x\r\ny\nz' })).edits[0];
  assert.equal(mixed.lineEnding, 'mixed');
  assert.equal(mixed.new, 'x\r\ny\nz');
});

test('prepareEdit preserves CRLF, validates multiple files, and never writes', async t => {
  const { root, ask } = fixture(t);
  const first = { filePath: 'lib/one.ts', startLine: 1, endLine: 2 };
  const second = { filePath: 'lib/other.ts', old: 'true', new: 'false' };
  const prepare = edits => ask({ action: 'prepareEdit', edits });
  const r = await prepare([first, second]);
  assert.equal(r.ready, false);
  assert.equal(r.edits[0].old, '// repeat\r\nexport const one = 1;');
  const file = path.join(root, first.filePath);
  const before = fs.readFileSync(file, 'utf8');
  const result = await prepare([{ ...first, new: '', expectedHash: r.edits[0].hash }, second]);
  assert.equal(result.ready, true);
  assert.equal(result.edits.length, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.match(fs.readFileSync(path.join(root, second.filePath), 'utf8'), /true/);
  fs.appendFileSync(file, '// modify');
  await assert.rejects(prepare([{ ...first, expectedHash: r.edits[0].hash }]), /Stale/);
});

test('previews fail closed on ambiguous, missing, overlapping, out-of-scope and oversized edits', async t => {
  const { ask } = fixture(t);
  const one = { filePath: 'lib/one.ts', old: 'one = 1', new: 'one = 7' };
  const plan = (edits, options = {}) => ask({ action: 'prepareEdit', edits, ...options });
  await assert.rejects(plan([{ ...one, old: 'repeat' }]), /Ambiguous/);
  await assert.rejects(plan([{ ...one, old: 'lost' }]), /Missing/);
  await assert.rejects(plan([one, { ...one, old: 'one' }]), /Overlapping/);
  await assert.rejects(
    plan([
      { ...one, new: 'two = 2' },
      { ...one, old: 'two = 2' },
    ]),
    /invalidates/
  );
  await assert.rejects(plan([one], { scope: 'lib/other.ts' }), /outside/);
  for (const filePath of ['../one.ts', 'auth.json', 'lib/ignored.ts'])
    await assert.rejects(plan([{ ...one, filePath }]), /outside/);
  await assert.rejects(plan([{ ...one, new: 'x'.repeat(1600) }], { maxTokens: 256 }), /budget/);
  await assert.rejects(plan([{ ...one, startLine: 1, endLine: 1 }]), /Each edit/);
  await assert.rejects(plan([{ filePath: one.filePath, startLine: 1, endLine: 200 }]), /exceeds/);
  await assert.rejects(plan([]), /1-10/);
  await assert.rejects(ask({ action: 'search', query: 'one', edits: [one] }), /requires/);
});

test('assist attaches unique verified lines without extra turns or repeated file lists', async t => {
  const { root, ask } = fixture(t);
  const a = {
    action: 'search',
    query: 'const one',
    scope: 'lib',
    harnessId: 'a',
    harnessMode: 'assist',
  };
  const r = await ask(a);
  assert.equal(r.harness.remaining, 5);
  assert.ok(r.inventory.files.includes('lib/one.ts'));
  assert.ok(r.evidence.some(e => e.editAnchor?.old === 'export const one = 1;'));
  for (const e of r.evidence.filter(e => e.editAnchor)) {
    const body = fs.readFileSync(path.join(root, e.file), 'utf8');
    assert.equal(body.split(e.editAnchor.old).length, 2);
  }
  const next = await ask({ ...a, harnessMode: undefined, query: 'other' });
  assert.equal(next.inventory, undefined);
  assert.equal(next.harness.mode, 'assist');
  const control = await ask({ ...a, harnessMode: 'fixed', harnessId: 'f' });
  assert.equal(control.inventory, undefined);
  assert.ok(control.evidence.every(e => !e.editAnchor));
  for (let n = 0; n < 4; n++) await ask({ ...a, query: 'notfound' });
  const stop = await ask({ action: 'inventory', harnessId: 'a' });
  assert.equal(stop.inventory, undefined);
  assert.equal(stop.harness.exhausted, true);
});

test('CLI inventory and prepare-edit parse paths and exact edits', t => {
  const { root } = fixture(t);
  const run = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.resolve(__dirname, '../dist/src/cli.js'),
          'explore',
          ...args,
          '--project-path',
          root,
          '--json',
        ],
        { env: { ...process.env, USE_LOCAL_EMBEDDINGS: 'false', AMBIANCE_SKIP_INDEXING: 'true' } }
      )
    );
  assert.equal(run('inventory', '--query', 'one.ts').inventory.files[0], 'lib/one.ts');
  const preview = run(
    'prepare-edit',
    '--edits',
    JSON.stringify([{ filePath: 'lib/one.ts', old: 'one = 1', new: 'one = 4' }]),
    '--harness-mode',
    'assist',
    '--harness-id',
    'cli'
  );
  assert.equal(preview.ready, true);
  assert.equal(preview.harness.remaining, 5);
});
