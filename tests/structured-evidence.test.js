const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const cli = path.resolve(__dirname, '../dist/src/cli.js');

describe('opt-in evidence through the built CLI', () => {
  let root, home;
  function write(file, text) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  function run(args, success = true, env = {}) {
    const vars = {
      ...process.env,
      AMBIANCE_HOME: home,
      AMBIANCE_ETTIN_MODEL_DIR: '',
      AMBIANCE_ETTIN_PYTHON: '',
      AMBIANCE_PYTHON: '',
      ...env,
    };
    delete vars.JEST_WORKER_ID;
    const child = spawnSync(
      process.execPath,
      [cli, 'explore', ...args, '--project-path', root, '--json'],
      { encoding: 'utf8', env: vars }
    );
    if (!success) {
      expect(child.status).not.toBe(0);
      return child.stdout + child.stderr;
    }
    if (child.status !== 0) throw Error(child.stdout + child.stderr);
    const result = JSON.parse(child.stdout);
    expect(result.success).toBe(true);
    return result;
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-evidence-'));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-evidence-home-'));
    write('package.json', '{"name":"fixture"}');
  });
  afterEach(() => {
    for (const dir of [root, home]) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a paginated table keeps the exact source labels, then expands only its section', () => {
    const labels = [
      '# Site inspections',
      '## East parapet',
      'Table 2. Crack widths',
      'As of 2026-04-30',
      'Units: mm',
      '| Location | Width |',
    ];
    const rows = Array.from({ length: 80 }, (_, i) => '| joint ' + i + ' | 1.8 |');
    const doc = [
      ...labels,
      '|---|---|',
      ...rows,
      '\f',
      '| capstone | 9.2 |',
      '## West facade',
      'Replace cladding.',
    ].join('\r\n');
    write('report.md', doc);
    const a = run(['evidence', 'capstone', '--max-tokens', '600']);
    expect(a.metadata.retrieval).toBe('bm25');
    const hit = a.evidence[0];
    expect(hit.page).toBe(2);
    expect(hit.context.map(r => r.text)).toEqual(labels);
    expect(hit.context.map(r => r.line)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(hit.hash).toBe(createHash('sha256').update(doc).digest('hex'));
    expect(hit.lineEnding).toBe('CRLF');
    const start = doc.indexOf('\f');
    const end = doc.indexOf('\r\n## West facade');
    expect(hit.content).toBe(doc.slice(start, end));
    expect([hit.start, hit.end]).toEqual([88, 89]);
    expect(hit.parent.start).toBe(2);
    const small = run(['read', '--ref', hit.ref, '--max-tokens', '256']);
    expect(small.deferred).toHaveLength(1);
    const partial = run(['read', '--ref', hit.ref, '--start-line', '89', '--end-line', '89']);
    expect(partial.evidence[0].content).toBe('| capstone | 9.2 |');
    expect(
      run(['read', '--ref', hit.ref, '--start-line', '89', '--end-line', '90'], false)
    ).toMatch(/inside its parent/);
    const b = run(['read', '--ref', hit.ref]).evidence[0];
    expect(b.lineEnding).toBe('CRLF');
    expect(b.content).toBe(doc.slice(doc.indexOf('## East parapet'), end));
    expect(b.content).toContain('## East parapet');
    expect(b.content).toContain('capstone');
    expect(b.content).not.toContain('West facade');
    write('report.md', doc + 'changed');
    expect(run(['read', '--ref', hit.ref], false)).toMatch(/Stale target/);
  }, 20000);

  test('long single lines have exact offsets, including Unicode and the owning heading', () => {
    const line = 'stone 🪨 '.repeat(180) + 'flashingneedle ' + 'end '.repeat(240);
    write('report.txt', '***West Wing***\n' + line);
    const hit = run(['evidence', 'flashingneedle', '--scope', 'report.txt']).evidence[0];
    const [a, b] = hit.columns;
    expect(hit.content).toBe(line.slice(a - 1, b - 1));
    expect(hit.context[0].text).toBe('***West Wing***');
    expect(run(['read', '--ref', hit.ref]).evidence[0].content).toContain(line);
    expect(run(['search', 'flashingneedle']).outcome).toBe('no_matches');
  });

  test('a long paragraph about units cannot label a later section or crowd out source', () => {
    const long = 'All amounts in thousands. ' + 'Background text. '.repeat(300);
    write('costs.md', '# Notes\n' + long + '\nMaterial overrun needle123');
    const hit = run(['evidence', 'needle123', '--max-tokens', '500']).evidence[0];
    expect(hit.content).toContain('needle123');
    expect(hit.context.map(x => x.text)).toEqual(['# Notes']);
  });

  test('named TypeScript definitions use the directly imported symbol and exclude unrelated declarations', () => {
    write(
      'source.ts',
      "import { cap as amount } from './cost';\nexport function budget() { return amount; }"
    );
    write('cost.ts', 'export const cap = 100;');
    write('other.ts', 'export const cap = 99;');
    const hit = run(['evidence', 'budget', '--scope', 'source.ts']).evidence[0];
    const links = run([
      'follow',
      '--ref',
      hit.ref,
      '--relation',
      'definition',
      '--query',
      'amount',
    ]);
    expect(links.targets.map(x => x.file)).toEqual(['cost.ts']);
    expect(run(['read', '--ref', links.targets[0].ref]).evidence[0].content).toBe(
      'export const cap = 100;'
    );
  });

  test('scope, ignores, implementation filtering and standalone BM25 need no model', () => {
    write('src/warranty.ts', 'export function sealantClaim() { return 1; }');
    write('src/tests/sample.ts', 'export const sealantClaim = 0;');
    write('warranty.md', 'sealantClaim');
    write('hidden.md', 'sealantClaim');
    write('.gitignore', 'hidden.md\n');
    write('auth.json', '{"key":"sealantClaim"}');
    write('leak.txt', 'sealantClaim');
    write('.ambianceignore', 'leak.txt\n');
    const q = ['evidence', 'sealantClaim', '--reranker', 'bm25'];
    const a = run(q, true, { AMBIANCE_ETTIN_MODEL_DIR: 'invalid' });
    expect(new Set(a.evidence.map(x => x.file))).toEqual(
      new Set(['src/warranty.ts', 'src/tests/sample.ts', 'warranty.md'])
    );
    const b = run([...q, '--scope', 'src', '--evidence-scope', 'implementation']);
    expect(b.evidence.map(x => x.file)).toEqual(['src/warranty.ts']);
    expect(run([...q, '--scope', '..'], false)).toMatch(/leaves project/);
    expect(run(['evidence', 'notpresentxyz']).outcome).toBe('no_matches');
  }, 20000);

  test('imports and dependency refs reach the exact definition in another Python file', () => {
    write('src/config.py', 'MAX_FILE_BYTES = 2 * 1024 * 1024\n');
    write(
      'src/open.py',
      'from .config import MAX_FILE_BYTES as LIMIT\n\ndef read_file(size):\n    return size <= LIMIT\n'
    );
    const packet = run(['evidence', 'read_file', '--scope', 'src/open.py']);
    const hit = packet.evidence.find(x => x.parent.symbol === 'read_file');
    const def = run(['follow', '--ref', hit.ref, '--relation', 'definition', '--query', 'LIMIT']);
    expect(def.targets[0]).toMatchObject({
      file: 'src/config.py',
      symbol: 'MAX_FILE_BYTES',
      start: 1,
      end: 1,
    });
    const refs = run(['follow', '--ref', hit.ref, '--relation', 'dependencies']);
    expect(refs.known[0].ref).toBe(def.targets[0].ref);
    const read = run(['read', '--ref', def.targets[0].ref]);
    expect(read.evidence[0].content).toBe('MAX_FILE_BYTES = 2 * 1024 * 1024');
    expect(
      run(['follow', '--ref', hit.ref, '--relation', 'definition', '--query', 'UNKNOWN']).unresolved
    ).toHaveLength(1);
  }, 20000);

  test('bounds responses and never slices away labels to squeeze in a hit', () => {
    write(
      'records.csv',
      'Part,Date,Size mm\n' +
        'hardware,2025-01-01,1\n'.repeat(110) +
        'finial,2026-12-01,12\n' +
        'hardware,2025-01-01,1\n'.repeat(25)
    );
    const small = run(['evidence', 'finial', '--max-tokens', '256']);
    expect(small.outcome).toBe('budget_deferred');
    expect(small.evidence).toEqual([]);
    const hit = run(['evidence', 'finial', '--max-tokens', '800']).evidence[0];
    expect(hit.context[0]).toEqual({ kind: 'columns', line: 1, text: 'Part,Date,Size mm' });
  });

  test('rejects unconfigured or invalid rerankers and incompatible modes', () => {
    write('example.md', '# Search\nflashing');
    expect(run(['evidence', 'flashing', '--reranker', 'ettin'], false)).toMatch(/AMBIANCE_ETTIN/);
    expect(run(['evidence', 'flashing', '--reranker', 'unknown'], false)).toMatch(
      /Unknown reranker/
    );
    expect(run(['evidence', 'flashing', '--mode', 'hybrid'], false)).toMatch(/one query/);
    expect(run(['discover', 'flashing', '--reranker', 'ettin'], false)).toMatch(
      /only applies to evidence/
    );
  }, 20000);
});
