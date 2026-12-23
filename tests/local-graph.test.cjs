const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const { manage } = require('../dist/src/runtime/graph/store');
const { dbPath } = require('../dist/src/runtime/graph/model');
const { stopWatching } = require('../dist/src/runtime/graph/freshness');
const { handleExplore } = require('../dist/src/runtime/context/explore');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-graph-'));
process.env.AMBIANCE_HOME = path.join(base, 'home');
process.env.USE_LOCAL_EMBEDDINGS = 'false';
process.env.AMBIANCE_GRAPH = 'explicit';
test.after(() => {
  stopWatching();
  fs.rmSync(base, { recursive: true, force: true });
});
function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(base, 'root-')));
  function put(file, text) {
    const p = path.join(root, file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (text === null) fs.unlinkSync(p);
    else fs.writeFileSync(p, text);
  }
  const run = (a, signal) => handleExplore({ projectPath: root, ...a }, signal);
  const inspect = (query, extra) => run({ action: 'inspect', mode: 'graph', query, ...extra });
  const link = (relation, extra) => run({ action: 'graph', relation, ...extra });
  return { root, put, run, inspect, link };
}
test('aliases, shadowing, barrel, distinct sites, direction, test paths and ordinary read', async () => {
  const { root, put, run, inspect, link } = fixture();
  put('tsconfig.json', '{ // JSONC\n "compilerOptions":{"paths":{"@/*":["./src/*"]},},}');
  put('src/a.ts', 'export function price(n:number){\n return n*2\n}\n');
  put('fixtures/copy.ts', 'export function price(){return 13}');
  put('src/index.ts', "export {price as calc} from './a.js'");
  put(
    'src/run.ts',
    "import {calc as total} from '@/index';\nexport function run(){return total(3)+total(5)}\nfunction shadow(total){return total(1)}"
  );
  put('src/import.ts', "import {price} from './a'; export const saved=price");
  put('src/r.test.ts', "import {run} from './run';export function check(){run()}");
  put('src/template.tsx', 'export const Template = () => <span/>;');
  const summary = await manage(root, 'build');
  assert.equal(summary.errors, 0);
  const item = await inspect('price');
  assert.equal(item.evidence[0].file, 'src/a.ts');
  assert.equal(item.metadata.scannedFiles, 0);
  const ref = item.targets[0].ref;
  const hit = await link('callers', { ref });
  assert.deepEqual(
    hit.targets.map(n => n.symbol),
    ['price', 'run']
  );
  assert.equal(hit.metadata.graph.callSites, 2);
  assert.deepEqual(hit.relationships.map(e => e.col).length, 2);
  assert.equal(new Set(hit.relationships.map(e => e.col)).size, 2);
  assert.equal((await link('callees', { symbol: 'run' })).relationships.length, 2);
  assert.ok(
    (await link('references', { symbol: 'price' })).relationships.some(e => e.kind === 'imports')
  );
  const impact = await link('impact', { symbol: 'price' });
  assert.equal(impact.tests.length, 1);
  assert.equal(impact.targets.find(n => n.id === impact.tests[0]).symbol, 'check');
  assert.equal((await link('path', { symbol: 'check', toRef: ref })).paths[0].length, 3);
  assert.deepEqual((await link('path', { symbol: 'price', toSymbol: 'check' })).paths, []);
  assert.equal((await run({ action: 'read', ref })).evidence[0].file, 'src/a.ts');
  assert.equal((await inspect('Template')).evidence.length, 1);
  assert.equal((await inspect('nothingHere')).metadata.graph.match, 'none');
  assert.equal((await inspect('price', { maxLines: 1 })).evidence[0].end, 1);
  await assert.rejects(link('impact', { symbol: 'price', depth: 4 }));
  await assert.rejects(link('path', { symbol: 'price' }));
  await assert.rejects(link('path', { symbol: 'price', toRef: 'e1.invalid' }));
});
test('ambiguity and scope apply to intermediate barrels, tests and refs', async () => {
  const { root, put, inspect, link } = fixture();
  put('part/a.ts', 'export function price(){}');
  put('other.ts', 'export function price(){}');
  put('barrel.ts', "export {price} from './part/a'");
  put('part/b.ts', "import {price} from '../barrel';export function render(){price()}");
  put('part/c.test.ts', "import {price} from './a';export function covers(){price()}");
  await manage(root, 'build');
  const dup = await link('callers', { symbol: 'price' });
  assert.equal(dup.metadata.graph.match, 'ambiguous');
  assert.equal(dup.targets.length, 2);
  const scoped = await inspect('price', { scope: 'part', evidenceScope: 'implementation' });
  const out = await link('callers', { ref: scoped.targets[0].ref });
  assert.equal(out.relationships.length, 0);
  assert.equal(out.metadata.graph.coverage, undefined);
  assert.equal(
    (await link('callers', { symbol: 'price', filePath: 'part/a.ts' })).relationships.length,
    2
  );
  await assert.rejects(inspect('price', { scope: '..' }));
  const second = fixture();
  second.put('part/a.ts', 'export function price(){}');
  await manage(second.root, 'build');
  await assert.rejects(second.link('callers', { ref: scoped.targets[0].ref }), /project/);
});
test('edits, new resolutions, ignores and deletes reconcile like a clean build', async () => {
  const { root, put, inspect, link, run } = fixture();
  put('src/a.ts', 'export function price(){return 10}');
  put('caller.js', "import {price} from './src/a';export function cart(){price()}");
  put('src/.gitignore', 'secret.ts\n');
  put('src/secret.ts', 'export function secret(){}');
  put('src/.env.ts', 'export function hidden(){}');
  put('other.ts', 'export function other(){}');
  const graph = () => link('callers', { symbol: 'price' });
  await manage(root, 'build');
  assert.equal((await inspect('secret')).targets.length, 0);
  assert.equal((await inspect('hidden')).targets.length, 0);
  const { ref } = (await inspect('price')).targets[0];
  put('src/a.ts', 'export function price(){return 20}');
  const stale = await inspect('price');
  assert.equal(stale.metadata.graph.status, 'stale');
  assert.deepEqual(stale.evidence, []);
  assert.equal((await manage(root, 'sync')).parsed, 1);
  assert.match((await inspect('price')).evidence[0].content, /20/);
  assert.equal((await link('callers', { ref })).metadata.graph.status, 'stale');
  await assert.rejects(run({ action: 'read', ref }), /sync|changed/i);
  const compare = async () => {
    await manage(root, 'sync');
    const incremental = await graph();
    await manage(root, 'build');
    assert.deepEqual(incremental.relationships, (await graph()).relationships);
  };
  put('src/a.ts', null);
  await compare();
  assert.equal((await graph()).metadata.graph.match, 'none');
  put('src/a.js', 'export function price(){}');
  await compare();
  assert.equal((await graph()).relationships.length, 1);
  put('src/.gitignore', 'a.js\n');
  assert.equal((await inspect('price')).metadata.graph.status, 'stale');
  await compare();
  assert.equal((await inspect('secret')).targets.length, 1);
  put('src/.gitignore', '');
  put('tsconfig.json', '{"compilerOptions":{"paths":{"alias":["src/a"]}}}');
  put('caller.js', "import {price} from 'alias';export function cart(){price()}");
  await compare();
  assert.equal((await graph()).relationships.length, 1);
  put('tsconfig.json', '{}');
  await compare();
  assert.equal((await graph()).relationships.length, 0);
});

test('off by default for existing calls, fallback, cancellation, reader isolation, truncation', async () => {
  const { root, put, inspect, run, link } = fixture();
  put(
    'app.ts',
    'export function alpha(){return beta()}\nexport function beta(){return alpha()}\n' +
      Array.from({ length: 20 }, (_, i) => 'export function demo' + i + '(){alpha()}').join('\n')
  );
  assert.equal((await inspect('alpha')).metadata.graph.status, 'missing');
  process.env.AMBIANCE_GRAPH = 'auto';
  assert.equal(
    (await run({ action: 'discover', query: 'alpha' })).metadata.graph.fallbackReason,
    'missing'
  );
  await manage(root, 'build');
  const auto = await run({ action: 'discover', query: 'alpha' });
  assert.equal(auto.metadata.graph.status, 'ready');
  assert.equal(
    (await run({ action: 'discover', mode: 'lexical', query: 'alpha' })).metadata.graph,
    undefined
  );
  process.env.AMBIANCE_GRAPH = 'off';
  assert.equal((await inspect('alpha')).metadata.graph.status, 'disabled');
  process.env.AMBIANCE_GRAPH = 'explicit';
  const cancelled = AbortSignal.abort();
  await assert.rejects(manage(root, 'sync', cancelled), { name: 'AbortError' });
  await assert.rejects(run({ action: 'graphStatus' }, cancelled), { name: 'AbortError' });
  const other = new Database(dbPath(root));
  other.exec('BEGIN IMMEDIATE; DELETE FROM symbols');
  try {
    assert.equal((await inspect('alpha')).evidence.length, 1);
    await assert.rejects(manage(root, 'sync'), /busy/);
  } finally {
    other.exec('ROLLBACK');
    other.close();
  }
  const bounded = await link('impact', { symbol: 'alpha', depth: 3, maxTokens: 512 });
  assert.ok(bounded.metadata.graph.truncated);
  assert.ok(JSON.stringify(bounded).length <= 2048);
  const ids = bounded.targets.map(t => t.id);
  for (const e of bounded.relationships)
    assert.ok(ids.includes(e.source) && ids.includes(e.target));
  assert.equal((await link('path', { symbol: 'alpha', toSymbol: 'beta' })).paths.length, 1);
});

test('a killed writer cannot publish a partial generation', async () => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { root, put, inspect } = fixture();
  put('alpha.ts', 'export function alpha(){}');
  const start = await manage(root, 'build');
  const script = `
 const db = new (require('better-sqlite3'))(process.argv[1]);
 db.exec("BEGIN IMMEDIATE; DELETE FROM symbols; DELETE FROM edges; DELETE FROM manifest;");
 process.stdout.write('transaction open');
 setInterval(()=>{},1000);
 `;
  const child = spawn(process.execPath, ['-e', script, dbPath(root)], {
    cwd: path.resolve(__dirname, '..'),
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ended = once(child, 'exit');
  try {
    await Promise.race([
      once(child.stdout, 'data'),
      ended.then(() => {
        throw Error('Writer exited before acquiring the lock');
      }),
    ]);
    const current = await inspect('alpha');
    assert.equal(current.metadata.graph.generation, start.generation);
    assert.equal(current.evidence.length, 1);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await ended;
  }
  assert.equal((await inspect('alpha')).evidence.length, 1);
  assert.equal((await manage(root, 'sync')).parsed, 0);
});
test('tied implementations, symlinks, move and branch-style replacement', async t => {
  const { root, put, inspect, link } = fixture();
  put('a.ts', 'export function build(){}');
  put('b.ts', 'export function build(){}');
  put('uses.ts', "import {build} from './a'; export function main(){build()}");
  const outside = fixture();
  outside.put('private.ts', 'export function privateSymbol(){}');
  const alias = path.join(root, 'alias');
  try {
    fs.symlinkSync(outside.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    if (!['EPERM', 'EACCES'].includes(e.code)) throw e;
    t.diagnostic('No permission to create a symlink');
  }
  await manage(root, 'build');
  assert.equal((await inspect('build')).targets.length, 2);
  assert.equal((await inspect('privateSymbol')).targets.length, 0);
  if (fs.existsSync(alias)) await assert.rejects(inspect('privateSymbol', { scope: 'alias' }));
  fs.renameSync(path.join(root, 'a.ts'), path.join(root, 'moved.ts'));
  put('b.ts', null);
  put('uses.ts', "import {build} from './moved'; export function next(){build()}");
  await manage(root, 'sync');
  const next = await link('callers', { symbol: 'build' });
  assert.deepEqual(
    next.targets.map(n => n.symbol),
    ['build', 'next']
  );
  assert.equal(next.targets[0].file, 'moved.ts');
  await manage(root, 'build');
  assert.deepEqual((await link('callers', { symbol: 'build' })).relationships, next.relationships);
  if (fs.existsSync(alias)) fs.unlinkSync(alias);
});

test('a body edit rebinds only its file while a moved export updates all importers', async () => {
  const { root, put, link } = fixture();
  const fn = 'export function primary(){return 1}';
  put('service.ts', fn);
  put('api.ts', "export {primary as fn} from './service'");
  put('consumer.ts', "import {fn} from './api';export function caller(){return fn()}");
  await manage(root, 'build');
  const query = () => link('callers', { symbol: 'primary' });
  const original = await query();
  assert.equal(original.relationships.length, 1);
  put('service.ts', fn.replace('1', '2'));
  assert.equal((await manage(root, 'sync')).rebound, 1);
  assert.deepEqual((await query()).relationships, original.relationships);
  put('service.ts', '\n' + fn);
  const moved = await manage(root, 'sync');
  assert.equal(moved.parsed, 1);
  assert.equal(moved.rebound, 3);
  const after = await query();
  assert.notEqual(after.relationships[0].target, original.relationships[0].target);
  await manage(root, 'build');
  assert.deepEqual(after.relationships, (await query()).relationships);
});

test('Memory navigation extracts one or two names without promoting mentions', async () => {
  const { root, put, run, inspect } = fixture();
  put('impl/worker.ts', 'export function drainBuffer(){return 2}');
  put('impl/pump.ts', 'export function pumpPackets(){return 3}');
  put(
    'index.ts',
    "export {drainBuffer} from './impl/worker';\nexport function secondary(){return drainBuffer()}"
  );
  put('samples.test.ts', 'export function drainBuffer(){ return -1 }');
  await manage(root, 'build');
  const pair = await run({
    action: 'discover',
    mode: 'graph',
    query: 'Where are drainBuffer and pumpPackets implemented?',
    maxTargets: 2,
  });
  assert.deepEqual(
    pair.targets.map(x => x.symbol),
    ['drainBuffer', 'pumpPackets']
  );
  assert.equal(pair.metadata.graph.route, 'declaration');
  assert.equal(pair.metadata.graph.dense, false);
  assert.equal(pair.metadata.scannedFiles, 0);
  const one = await inspect('Find the implementation of drainBuffer.');
  assert.equal(one.evidence.length, 1);
  assert.equal(
    (await inspect('Find drainBuffer', { queryMode: 'verbatim' })).metadata.graph.route,
    'source'
  );
  assert.equal(one.evidence[0].file, 'impl/worker.ts');
  assert.match(one.evidence[0].content, /return 2/);
  const miss = await inspect('Open pumpPacketsMissing');
  assert.deepEqual(miss.targets, []);
  const partial = await inspect('Locate drainBuffer and pumpPacketsMissing');
  assert.equal(partial.metadata.graph.match, 'partial');
  assert.equal(partial.metadata.graph.missing, 1);
  assert.equal(
    (await inspect('Which worker drains a buffer before pumping packets?')).metadata.graph.route,
    'source'
  );
  assert.equal(
    (await inspect('Show me the implementation of drainBuffer.', { queryMode: 'issue' })).metadata
      .graph.exact,
    false
  );
  await assert.rejects(inspect('worker drain', { graphBackend: 'index' }), /disabled/);
  await assert.rejects(
    run({ action: 'discover', mode: 'lexical', query: 'drainBuffer', graphBackend: 'index' }),
    /mode=graph/
  );
  await assert.rejects(inspect('query', { graphBackend: 'anything' }), /graphBackend/);
});

test('source counters agree with Memory, stay in scope and refresh after an edit', async () => {
  const {
    sourceMatch,
    sourcePostings,
    issueTerms,
    sourceRanks,
  } = require('../dist/src/runtime/graph/issueQuery');
  const { root, put, run } = fixture();
  const q = 'Where are queued retries delivered to foghorn subscribers?';
  const terms = issueTerms(q);
  const sources = {
    'lib/targets.ts':
      'export function dispatch(){\n' +
      '\n'.repeat(55) +
      "  return 'queued retries foghorn subscribers';\n}",
    'lib/next.ts': 'export function next(){return 2}',
    'other/foghorn.ts':
      "export function queue(){return 'queued retries delivered to foghorn subscribers'}",
  };
  const matches = new Map();
  for (const [file, text] of Object.entries(sources)) {
    put(file, text);
    const expected = sourceMatch(terms, file, text);
    matches.set(file, expected);
    const actual = sourcePostings(file, text);
    assert.equal(actual.length, expected.length);
    assert.deepEqual(
      terms.map(t => actual.counts.get(t) || 0),
      expected.counts
    );
    assert.deepEqual(
      terms.map(t => actual.paths.has(t)),
      expected.path
    );
  }
  const all = sourceRanks(matches);
  const subset = sourceRanks(new Map([...matches].filter(([f]) => all.has(f))), {
    files: 3,
    words: [...matches.values()].reduce((sum, m) => sum + m.length, 0),
  });
  assert.deepEqual(all, subset);
  const ask = () =>
    run({ action: 'discover', mode: 'graph', scope: 'lib', query: q, maxTargets: 1 });
  await manage(root, 'build');
  assert.equal((await ask()).targets[0].file, 'lib/targets.ts');
  const view = await run({ action: 'inspect', mode: 'graph', query: q, scope: 'lib', maxLines: 2 });
  assert.equal(view.targets[0].start, 1);
  assert.match(view.evidence[0].content, /foghorn subscribers/);
  assert.equal(view.evidence[0].start, 57);
  assert.equal(view.evidence[0].completeSymbol, false);
  put('lib/targets.ts', 'export function dispatch(){}');
  put('lib/next.ts', sources['lib/targets.ts']);
  await manage(root, 'sync');
  assert.equal((await ask()).targets[0].file, 'lib/next.ts');
  put('lib/next.ts', null);
  await manage(root, 'sync');
  assert.equal((await ask()).targets.length, 0);
});
test('inspection preserves competing symbols when the source and graph winners overlap', async () => {
  const { root, put, run, inspect } = fixture();
  put(
    'mail.ts',
    ['refreshPendingMailbox', 'refreshPendingMail', 'refreshMailbox']
      .map(name => 'export function ' + name + '(){ return true }')
      .join('\n')
  );
  put('other.ts', 'export function deliver(){ return "mailbox" }');
  await manage(root, 'build');
  const query = 'refresh pending mailbox';
  const result = await inspect(query, { maxTargets: 3 });
  assert.equal(new Set(result.targets.map(x => x.symbol)).size, 3);
  assert.ok(result.targets.every(x => x.file === 'mail.ts'));
  const list = await run({ action: 'discover', mode: 'graph', query, maxTargets: 2 });
  assert.deepEqual(
    list.targets.map(x => x.file),
    ['mail.ts', 'other.ts']
  );
});

test('old graphs upgrade and private backends are unavailable', async () => {
  const { root, put, inspect } = fixture();
  put('lib.ts', 'export function processDownload(){return 1}');
  await manage(root, 'build');
  const db = new Database(dbPath(root));
  db.exec(
    "UPDATE manifest SET data=json_set(data,'$.schema',1);DROP TABLE source_terms;DROP TABLE source_sizes;CREATE TABLE graph_vectors(backend TEXT);"
  );
  db.close();
  assert.equal((await inspect('processDownload')).metadata.graph.status, 'incompatible');
  assert.equal((await manage(root, 'sync')).parsed, 1);
  const fresh = new Database(dbPath(root));
  assert.equal(
    fresh.prepare("SELECT name FROM sqlite_master WHERE name='graph_vectors'").get(),
    undefined
  );
  fresh.close();
  await manage(root, 'sync');
  process.env.USE_LOCAL_EMBEDDINGS = 'true';
  try {
    assert.equal(
      (await inspect('Find processDownload', { graphBackend: 'index' })).metadata.graph.dense,
      false
    );
    await assert.rejects(
      inspect('file download', { graphBackend: 'index', disableEmbeddings: true }),
      /disabled/
    );
    await assert.rejects(inspect('file download', { graphBackend: 'vector2' }), /graphBackend/);
  } finally {
    process.env.USE_LOCAL_EMBEDDINGS = 'false';
  }
});

test('auto routes direct names, non-JS files and missing indexes without broadening scope', async () => {
  const { root, put, run } = fixture();
  put('lib/worker.ts', 'export function startJob(){ return 10 }');
  put('worker.py', 'def process_items():\n    return 10\n');
  const ask = changes => run({ action: 'discover', query: 'startJob', mode: 'auto', ...changes });
  const missing = await ask();
  assert.equal(missing.metadata.graph.status, 'missing');
  assert.equal(missing.metadata.graph.effectiveMode, 'lexical');
  await manage(root, 'build');
  const named = await ask({ query: 'Where is "startJob" implemented?' });
  assert.equal(named.metadata.graph.route, 'declaration');
  assert.equal(named.targets[0].file, 'lib/worker.ts');
  const py = await ask({ scope: 'worker.py', query: 'process_items' });
  assert.equal(py.metadata.graph.effectiveMode, 'lexical');
  assert.ok(py.targets.length && py.targets.every(t => t.file === 'worker.py'));
  await assert.rejects(run({ action: 'read', mode: 'auto', query: 'hello' }), /single/);
  await assert.rejects(ask({ sessionId: '123' }), /single/);
  await assert.rejects(ask({ scope: '../' }), /scope/);
  const no = await ask({ query: 'startJobsMissing', queryMode: 'symbol' });
  assert.equal(no.targets.length, 0);
});

test('short and legacy refs round-trip after unchanged sync, status notices new files even after restart', async () => {
  const { root, put, run, inspect, link } = fixture();
  put('a.ts', 'export function makePrice(){ return 17 }');
  const start = await manage(root, 'build');
  const result = await inspect('makePrice');
  const { ref, id } = result.targets[0];
  assert.match(ref, /^e2\./);
  const legacy = 'e1.' + Buffer.from(result.sessionId + ':' + id).toString('base64url');
  assert.ok(ref.length < legacy.length / 2);
  const sync = await manage(root, 'sync');
  assert.equal(sync.unchanged, true);
  assert.equal(sync.generation, start.generation);
  for (const r of [ref, legacy]) {
    assert.equal((await link('references', { ref: r })).metadata.graph.match, 'resolved');
    assert.match((await run({ action: 'read', ref: r })).evidence[0].content, /17/);
  }
  await assert.rejects(link('references', { ref: ref + 'x' }), /reference/);
  stopWatching();
  put('b.ts', 'export function added(){return 5}');
  assert.equal((await run({ action: 'graphStatus' })).metadata.graph.status, 'stale');
  const updated = await manage(root, 'sync');
  assert.equal(updated.parsed, 1);
  assert.equal(updated.unchanged, false);
  assert.equal((await link('references', { ref })).metadata.graph.status, 'stale');
});

test('dependencies include referenced constants, close cycles and prioritize impact tests', async () => {
  const { root, put, link } = fixture();
  put(
    'lib.ts',
    'export const fee=1;\nexport function price(){ return fee+total() }\nexport function total(){ return price() }'
  );
  put('lib.test.ts', "import {price} from './lib';export function checkPrice(){return price()}");
  await manage(root, 'build');
  const deps = await link('dependencies', { symbol: 'price', depth: 2 });
  assert.deepEqual(new Set(deps.targets.map(n => n.symbol)), new Set(['price', 'total', 'fee']));
  assert.ok(deps.relationships.some(e => e.kind === 'references'));
  assert.ok(deps.relationships.some(e => e.kind === 'calls'));
  const impact = await link('impact', { symbol: 'price', maxTargets: 1 });
  assert.equal(impact.tests.length, 1);
  const all = await link('impact', { symbol: 'price', depth: 3 });
  assert.ok(all.paths.every(nodes => nodes.length === new Set(nodes).size));
  const scoped = await link('impact', { symbol: 'price', evidenceScope: 'implementation' });
  assert.equal(scoped.tests.length, 0);
});

test('weak descriptions use the public ready-index API only when enabled, with verified scoped candidates', async () => {
  const { root, put, run } = fixture();
  put('lib/a.ts', 'export function launchBatch(){ return 7 }');
  put('ignore.test.ts', 'export function hiddenMatch(){return 1}');
  await manage(root, 'build');
  const reader = require('../dist/src/runtime/context/readyIndexDiscovery');
  const original = reader.queryReadyIndex;
  let calls = 0;
  const digest = require('node:crypto')
    .createHash('sha256')
    .update('export function launchBatch(){ return 7 }')
    .digest('hex');
  reader.queryReadyIndex = async args => {
    calls++;
    assert.deepEqual(args.scopeFiles, ['lib/a.ts']);
    return {
      status: 'ready',
      matches: [
        { file: 'ignore.test.ts', similarity: 1 },
        { file: 'lib/a.ts', similarity: 0.9, startLine: 1, sourceHash: digest },
      ],
    };
  };
  const ask = extra =>
    run({
      action: 'discover',
      mode: 'auto',
      query: 'execution of nightly processes',
      scope: 'lib',
      ...extra,
    });
  try {
    process.env.USE_LOCAL_EMBEDDINGS = 'true';
    const result = await ask({});
    assert.equal(result.metadata.graph.dense, true);
    assert.deepEqual(
      result.targets.map(t => t.file),
      ['lib/a.ts']
    );
    await ask({ query: 'Where is launchBatch defined?' });
    await ask({ query: 'launch batch' });
    await ask({ disableEmbeddings: true });
    assert.equal(calls, 1);
    const explicit = await ask({ mode: 'graph', graphBackend: 'index' });
    assert.equal(explicit.metadata.graph.denseHits, 1);
    reader.queryReadyIndex = async () => ({ status: 'stale', reason: 'changed', matches: [] });
    const stale = await ask({ mode: 'graph', graphBackend: 'index', query: 'launch batch' });
    assert.equal(stale.metadata.graph.indexStatus, 'stale');
    assert.equal(stale.metadata.graph.dense, false);
    assert.equal(stale.targets[0].file, 'lib/a.ts');
  } finally {
    reader.queryReadyIndex = original;
    process.env.USE_LOCAL_EMBEDDINGS = 'false';
  }
});

test('graph ref reads reuse verified bytes, mixed selections still discover and changed ignore rules invalidate old refs', async () => {
  const { root, put, inspect, run } = fixture();
  put('lib/a.ts', 'export function startTask(){ return 13 }');
  put('lib/b.ts', 'export function stopTask(){ return 16 }');
  await manage(root, 'build');
  const getPair = () => inspect('Locate startTask and stopTask');
  const result = await getPair();
  const selections = result.targets.map(({ ref }) => ({ ref }));
  const both = await run({ action: 'read', selections });
  assert.equal(both.metadata.verifiedGraphRefs, true);
  assert.equal(both.evidence.length, 2);
  assert.ok(both.evidence.every(e => e.ref.startsWith('e2.')));
  const mixed = await run({
    action: 'read',
    selections: [selections[0], { filePath: 'lib/b.ts', symbol: 'stopTask' }],
  });
  assert.equal(mixed.metadata.verifiedGraphRefs, undefined);
  assert.equal(mixed.evidence.length, 2);
  stopWatching();
  put('lib/.gitignore', 'a.ts\n');
  await assert.rejects(run({ action: 'read', ref: selections[0].ref }), /sync|changed/i);
  const changed = await run({ action: 'read', selections });
  assert.equal(changed.results[0].outcome, 'error');
  assert.equal(changed.evidence.length, 0);
});
test('a named declaration with corroborating folder terms beats repeated mentions in consumers', async () => {
  const { root, put, run } = fixture();
  put('jobs/shipping/logic.ts', 'export function dispatch(){return 1}');
  put(
    'jobs/shipping/view.ts',
    'export function showView(){return "dispatch shipping jobs UI dispatch view utility"}'
  );
  await manage(root, 'build');
  const result = await run({
    action: 'discover',
    mode: 'auto',
    query: 'Find the dispatch helper for shipping jobs, not a view utility',
  });
  assert.equal(result.targets[0].symbol, 'dispatch');
});
