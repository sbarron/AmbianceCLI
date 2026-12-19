const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

describe('agent-directed context exploration through the real runtime', () => {
  let root, home, beforeHome;
  const write = (file, source) => {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, source);
  };
  // Use actual Node modules: this repository's Jest globby/tree-sitter mocks
  // must not substitute a canned file list for these integration fixtures.
  const run = async args => {
    const child = spawnSync(
      process.execPath,
      [
        '-e',
        `
      delete process.env.JEST_WORKER_ID;
      require('./dist/src/runtime/api').executeRuntime('explore',JSON.parse(process.env.EXPLORE_ARGS))
        .then(r=>process.stdout.write(JSON.stringify(r)))
        .catch(e=>{process.stderr.write(e.message);process.exitCode=1;});
    `,
      ],
      {
        cwd: path.resolve(__dirname, '..'),
        env: {
          ...process.env,
          LOG_LEVEL: 'silent',
          EXPLORE_ARGS: JSON.stringify({ projectPath: root, ...args }),
        },
        encoding: 'utf8',
      }
    );
    if (child.status !== 0) throw Error(child.stderr);
    return JSON.parse(child.stdout);
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-explore-project-'));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-explore-state-'));
    beforeHome = process.env.AMBIANCE_HOME;
    process.env.AMBIANCE_HOME = home;
    write('package.json', '{"name":"explore-fixture"}');
    write(
      'tsconfig.json',
      '{/* aliases */ "compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]},},}'
    );
    write(
      'src/app/api/launch/route.ts',
      `import { Client } from '@/client';
export async function POST() {
${Array.from({ length: 90 }, (_, i) => `  // unrelated setup ${i}`).join('\n')}
  const client = new Client();
  return client.createRun();
}
`
    );
    write(
      'src/client.ts',
      `import { apiPrefix } from './config';
export class Client {
  createRun() { return this.request('/runs'); }
  private request(p: string) { return fetch(apiPrefix + p); }
}
`
    );
    write('src/config.ts', `export const apiPrefix = '/api/v1';`);
    write(
      'remote/app/api/v1/runs/route.ts',
      'export async function POST() { return "versioned-handler"; }'
    );
    write(
      'remote/app/api/runs/route.ts',
      'export async function POST() { return "legacy-handler"; }'
    );
    write('.gitignore', 'hidden.ts\n');
    write('hidden.ts', 'export function hiddenSecret() {}');
  });
  afterEach(() => {
    if (beforeHome === undefined) delete process.env.AMBIANCE_HOME;
    else process.env.AMBIANCE_HOME = beforeHome;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  test('discover focuses per request, preserves the batch and leaves literal search alone', async () => {
    const query = 'Where is Client.createRun defined?';
    const queries = [query, 'Where is apiPrefix defined?'];
    const batch = await run({ action: 'discover', queries });
    expect(batch.results.map(group => group.query)).toEqual(queries);
    expect(batch.results[0].targets[0].file).toEqual('src/client.ts');
    expect(batch.results[0].targets[0].reason.kind).toBe('exact_identifier_or_path');
    expect(batch.results[1].targets[0].file).toEqual('src/config.ts');
    const literal = await run({ action: 'search', query });
    expect(literal.targets).toEqual([]);
    const original = await run({ action: 'discover', query, queryMode: 'verbatim' });
    expect(original.targets[0].reason.kind).toBe('lexical_terms');
  }, 30000);
  test('ranks scoped issue evidence across files and resolves decorated Python methods', async () => {
    write(
      'python/a.py',
      'class Archive:\n    @staticmethod\n    def restore():\n        return handle_checksum_overflow()\n\n    def other(self):\n        pass\n'
    );
    write('python/b.py', 'def log():\n    return checksum()\n');
    write(
      'python/c.py',
      'def unrelated():\n    return implementation + search + searching + file\n'
    );
    write('elsewhere.py', 'def checksum_overflow():\n    pass\n');
    const args = {
      action: 'discover',
      scope: 'python',
      query: 'Search for checksum overflow in the implementation',
    };
    const result = await run(args);
    expect(result.targets[0].file).toBe('python/a.py');
    expect(result.targets[0].symbol).toBe('Archive.restore');
    expect(result.targets[0].start).toBe(2);
    expect(result.targets.map(r => r.file)).toEqual(['python/a.py', 'python/b.py']);
    const read = await run({ action: 'read', ref: result.targets[0].ref });
    expect(read.evidence[0].content).toContain('@staticmethod');
    expect(read.evidence[0].content).not.toContain('def other');
    const batch = await run({
      action: 'discover',
      scope: 'python',
      queries: [args.query, 'Where is Archive.restore defined?'],
    });
    expect(batch.results[0].targets[0].symbol).toBe('Archive.restore');
    expect(batch.results[1].query).toBe('Where is Archive.restore defined?');
  }, 30000);

  test('resolves long Python files and offers only a live first read for a strong lead', async () => {
    const source =
      '# padding \u2603\n'.repeat(4000) +
      'class Ledger:\n    @staticmethod\n    def apply():\n        return reconcile_invoice_overflow()\n';
    write('large/ledger.py', source);
    write('large/empty.py', 'def noop(): pass\n');
    const args = {
      action: 'discover',
      scope: 'large',
      query: 'Search for reconcile invoice overflow in implementation',
    };
    const result = await run(args);
    expect(result.targets[0]).toMatchObject({ symbol: 'Ledger.apply', start: 4002, end: 4004 });
    expect(result.warnings).toEqual([]);
    expect(result.nextAction).toEqual({ action: 'read', ref: result.targets[0].ref });
    const read = await run(result.nextAction);
    expect(read.evidence[0].content).toContain('reconcile_invoice_overflow');
    const known = await run({ ...args, sessionId: result.sessionId });
    expect(known.known).toHaveLength(1);
    expect(known.nextAction).toBeUndefined();
    const compact = await run({ ...args, maxTokens: 256 });
    if (compact.nextAction?.action === 'read')
      expect(compact.nextAction.ref).toBe(compact.targets[0].ref);
    write('large/other.py', source);
    const tie = await run({ ...args, maxTargets: 1 });
    expect(tie.nextAction).toBeUndefined();
    expect(tie.metadata.truncated).toBe(true);
  }, 45000);

  test('parallel discovery still excludes ignored, oversized and out-of-scope files', async () => {
    write('.ambianceignore', 'scoped/hidden.py\n');
    for (let i = 0; i < 24; i++) write('scoped/task' + i + '.py', 'def step(): pass\n');
    const text = 'def export_manifest():\n    return package_checksum()\n';
    write('scoped/hidden.py', text);
    write('scoped/too_big.py', text + '#'.repeat(200001));
    write('outside.py', text);
    write('scoped/current.py', text);
    const args = { action: 'discover', scope: 'scoped', query: 'Search for package checksum' };
    const result = await run(args);
    expect(result.targets.map(t => t.file)).toEqual(['scoped/current.py']);
    write('scoped/current.py', 'def step(): pass\n');
    expect((await run(args)).targets).toEqual([]);
  }, 30000);

  test('inspect uses the ranked file and matching line while preserving the full ref', async () => {
    write(
      'code/a.py',
      'def adjust():\n' + '    x = 1\n'.repeat(30) + '    return invoice_overflow()\n'
    );
    write('code/b.py', 'def render():\n    return invoice()\n');
    write('outside.py', 'def invoice_overflow(): pass\n');
    const args = { scope: 'code', query: 'Search for invoice overflow in the implementation' };
    const result = await run({ action: 'inspect', ...args });
    expect(result.evidence).toHaveLength(1);
    const hit = result.evidence[0];
    expect(hit).toMatchObject({
      rank: 1,
      file: 'code/a.py',
      symbol: 'adjust',
      completeSymbol: false,
    });
    expect(hit.content).toContain('invoice_overflow');
    expect(hit.end - hit.start + 1).toBe(12);
    const ranked = await run({ action: 'discover', ...args });
    expect(hit.targetId).toBe(ranked.targets[0].id);
    const full = await run({ action: 'read', ref: hit.ref });
    expect(full.evidence[0]).toMatchObject({ start: 1, end: 32, completeSymbol: true });
    const two = await run({ action: 'inspect', ...args, maxTargets: 2, maxLines: 1 });
    expect(two.evidence.map(e => e.file)).toEqual(['code/a.py', 'code/b.py']);
    expect(two.evidence.every(e => e.start === e.end)).toBe(true);
    write('code/a.py', 'def adjust(): pass\n');
    await expect(run({ action: 'read', ref: hit.ref })).rejects.toThrow('Stale target');
  }, 45000);

  test('inspect follows clues in executable statements past imports, docs and unrelated uses', async () => {
    const code = [
      'from helpers import invalid_postage, zone, parcel, weight',
      'def estimate():',
      '    """An invalid postage zone trips the parcel weight check."""',
      '    return 0',
      '',
      'def route_parcel(parcel):',
      '    """Validate the parcel weight and postage zone."""',
      ...Array(18).fill('    setup()'),
      '    zone = parcel.zone',
      '    if weight > zone.limit:',
      '        raise invalid_postage(parcel)',
    ];
    write('parcel/calc.py', code.join('\r\n'));
    const args = {
      scope: 'parcel',
      action: 'inspect',
      query: 'Search for invalid postage when route_parcel exceeds zone weight',
    };
    const result = await run(args);
    const hit = result.evidence[0];
    expect(hit.symbol).toBe('route_parcel');
    expect(hit.content).toContain('raise invalid_postage');
    expect(hit.content).not.toContain('"""');
    expect(hit.content).toBe(code.slice(hit.start - 1, hit.end).join('\n'));
    const one = (await run({ ...args, maxLines: 1 })).evidence[0];
    expect(one.start).toBe(one.end);
    expect(one.content).toMatch(/raise invalid_postage/);
    expect((await run({ action: 'read', ref: hit.ref })).evidence[0].start).toBe(6);
  }, 45000);

  test('flat discovery respects ignore files and falls back for nested declarations', async () => {
    const fixture = path.join(root, 'flat');
    write('flat/entry.ts', 'export function buildEntry(value: string) { return value.trim() }\n');
    const args = { projectPath: fixture, action: 'inspect', query: 'Where is buildEntry defined?' };
    const hit = (await run(args)).evidence[0];
    expect(hit).toMatchObject({ symbol: 'buildEntry', start: 1, end: 1, completeSymbol: true });
    expect(
      (await run({ projectPath: fixture, action: 'read', ref: hit.ref })).evidence[0].content
    ).toBe(hit.content);
    write('flat/.ambianceignore', 'entry.ts\n');
    write(
      'flat/nested.ts',
      'export function wrapper() {\n  function buildEntry() { return 3 }\n  return buildEntry();\n}\n'
    );
    const nested = (await run(args)).evidence[0];
    expect(nested).toMatchObject({ file: 'nested.ts', symbol: 'buildEntry', start: 2, end: 2 });
  }, 45000);

  test('alternative is explicit, scoped, disjoint and limited to one successful read', async () => {
    write(
      'look/invoice.py',
      'def adjust():\n    return invoice_limit()\n' +
        '\n'.repeat(20) +
        'def check():\n    return invoice_limit()\n'
    );
    write('other.py', 'def invoice_limit(): pass\n');
    const first = await run({
      action: 'inspect',
      scope: 'look',
      query: 'Search for invoice limit',
    });
    expect(first.hasAlternative).toBe(true);
    expect(first.evidence).toHaveLength(1);
    const hit = first.evidence[0];
    const req = { action: 'alternative', ref: hit.ref };
    await expect(run({ ...req, maxLines: 7 })).rejects.toThrow(/1–6/);
    await expect(run({ ...req, query: 'other' })).rejects.toThrow(/original inspection ref/);
    const second = await run(req);
    expect(second.evidence).toHaveLength(1);
    const alt = second.evidence[0];
    expect(alt.file).toBe(hit.file);
    expect(alt.end < hit.start || alt.start > hit.end).toBe(true);
    expect(alt.rank).toBe(2);
    expect(alt.end - alt.start).toBeLessThan(6);
    expect(JSON.stringify(second).length).toBeLessThanOrEqual(2600);
    expect((await run(req)).evidence).toEqual([]);
    expect((await run({ action: 'read', ref: alt.ref })).evidence[0].content).toContain(
      'invoice_limit'
    );
  }, 60000);

  test('a second location is invalidated by edits or new ignore rules', async () => {
    const body = 'def validate():\n    return billing_key()\n';
    write('look/a.py', body);
    write('look/b.py', body);
    const req = { action: 'inspect', scope: 'look', query: 'Search for billing key' };
    const first = await run(req);
    const next = { action: 'alternative', ref: first.evidence[0].ref };
    write('look/b.py', 'def changed(): pass\n');
    await expect(run(next)).rejects.toThrow(/Stale inspection/);
    write('look/b.py', body);
    write('.ambianceignore', 'look/b.py\n');
    await expect(run(next)).rejects.toThrow(/non-ignored/);
    write('.ambianceignore', '');
    write('look/a.py', 'def changed(): pass\n');
    await expect(run(next)).rejects.toThrow(/Stale inspection/);
  }, 60000);

  test('inspect respects source and response limits without partial lines', async () => {
    write('wide/a.py', 'def fetch():\n    return deferred_limit("' + 'a'.repeat(1600) + '")\n');
    const args = { action: 'inspect', query: 'Search for deferred limit', scope: 'wide' };
    const tight = await run({ ...args, maxTokens: 256 });
    expect(tight.outcome).toBe('budget_deferred');
    expect(tight.evidence).toHaveLength(0);
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(1024);
    expect(JSON.stringify(tight)).not.toContain('aaaa');
    const missing = await run({ ...args, query: 'nonexistent_zzz' });
    expect(missing.outcome).toBe('no_matches');
    await expect(run({ ...args, maxLines: 31 })).rejects.toThrow(/maxLines/);
    await expect(run({ ...args, maxTargets: 6 })).rejects.toThrow(/maxTargets/);
    await expect(run({ ...args, queries: ['another'] })).rejects.toThrow(/one query/);
  }, 45000);

  test('search is compact, state persists, and read preserves the entire function beyond a prefix', async () => {
    const found = await run({ action: 'search', query: 'client.createRun' });
    expect(found.evidence).toEqual([]);
    expect(found.targets).toHaveLength(1);
    const node = found.targets[0];
    expect(node.symbol).toBe('POST');
    const read = await run({ action: 'read', sessionId: found.sessionId, targetIds: [node.id] });
    expect(read.evidence[0].content).toContain('return client.createRun();');
    expect(read.evidence[0].end).toBeGreaterThan(90);
    expect(read.evidence[0].completeSymbol).toBe(true);
    const again = await run({
      action: 'search',
      query: 'client.createRun',
      sessionId: found.sessionId,
    });
    expect(again.targets).toEqual([]);
    expect(again.known[0].id).toBe(node.id);
    expect(again.evidence).toEqual([]);
  });
  test('object-literal and arrow-property methods retain their full boundaries and qualified owners', async () => {
    write(
      'src/objects.ts',
      `export const first = { async send(input: string) {\n${Array.from({ length: 90 }, (_, i) => `// setup ${i}`).join('\n')}\nreturn input;\n}, arrow: (x: number) => { return x + 1; } };\nexport const second = { send() { return 'other'; } };`
    );
    const result = await run({ action: 'read', filePath: 'src/objects.ts', symbol: 'first.send' });
    expect(result.evidence[0].completeSymbol).toBe(true);
    expect(result.evidence[0].end).toBeGreaterThan(90);
    expect(result.evidence[0].content).toContain('return input;');
    const arrow = await run({ action: 'read', filePath: 'src/objects.ts', symbol: 'first.arrow' });
    expect(arrow.evidence[0].completeSymbol).toBe(true);
    expect(arrow.evidence[0].content).toContain('x + 1');
  });
  test('agent-selected dependency hops resolve alias, class method, local method, and config', async () => {
    const first = await run({
      action: 'read',
      filePath: 'src/app/api/launch/route.ts',
      symbol: 'POST',
    });
    const deps = await run({
      action: 'follow',
      sessionId: first.sessionId,
      targetIds: [first.evidence[0].targetId],
    });
    const method = deps.targets.find(t => t.symbol === 'Client.createRun');
    expect(method.file).toBe('src/client.ts');
    expect(deps.targets.some(t => t.file.includes('remote/'))).toBe(false);
    const next = await run({
      action: 'follow',
      sessionId: first.sessionId,
      targetIds: [method.id],
    });
    const request = next.targets.find(t => t.symbol === 'Client.request');
    expect(request).toBeDefined();
    const config = await run({
      action: 'follow',
      sessionId: first.sessionId,
      targetIds: [request.id],
    });
    expect(config.targets.some(t => t.file === 'src/config.ts')).toBe(true);
  });
  test('does not guess across an HTTP prefix; an agent-verified path selects the versioned route', async () => {
    const read = await run({
      action: 'read',
      filePath: 'src/client.ts',
      symbol: 'Client.createRun',
    });
    const base = {
      action: 'follow',
      relation: 'routes',
      sessionId: read.sessionId,
      targetIds: [read.evidence[0].targetId],
    };
    const unknown = await run(base);
    expect(unknown.targets).toEqual([]);
    expect(unknown.unresolved[0].reason).toMatch(/base URL/);
    const resolved = await run({ ...base, query: '/api/v1/runs' });
    expect(resolved.targets.map(t => t.file)).toEqual(['remote/app/api/v1/runs/route.ts']);
    expect(resolved.targets[0].reason.kind).toBe('route_path_candidate');
    const scoped = await run({ action: 'search', query: 'POST', scope: 'remote/app/api/v1' });
    expect(scoped.targets.map(t => t.file)).toEqual(['remote/app/api/v1/runs/route.ts']);
    const pathSearch = await run({ action: 'search', query: '/api/launch' });
    expect(pathSearch.targets.find(t => t.file === 'src/app/api/launch/route.ts').symbol).toBe(
      'POST'
    );
  });
  test('changed source invalidates old IDs and re-search returns its new revision', async () => {
    const found = await run({ action: 'search', query: 'client.createRun' });
    const old = found.targets[0];
    write(old.file, 'export function POST() { return "changed"; }');
    await expect(
      run({ action: 'read', sessionId: found.sessionId, targetIds: [old.id] })
    ).rejects.toThrow(/Stale target/);
    const status = await run({ action: 'status', sessionId: found.sessionId });
    expect(status.state.staleTargets).toContain(old.id);
    const fresh = await run({ action: 'search', sessionId: found.sessionId, query: 'changed' });
    expect(fresh.targets[0].id).not.toBe(old.id);
  });
  test('defers oversized source atomically instead of cutting a function or marking it returned', async () => {
    const result = await run({
      action: 'read',
      filePath: 'src/app/api/launch/route.ts',
      symbol: 'POST',
      maxTokens: 256,
    });
    expect(result.evidence).toEqual([]);
    expect(result.deferred).toHaveLength(1);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1024);
    const status = await run({ action: 'status', sessionId: result.sessionId });
    expect(status.state.returnedSourceTargets).toBe(0);
    const retried = await run({
      action: 'read',
      sessionId: result.sessionId,
      targetIds: [result.deferred[0].id],
      maxTokens: 6000,
    });
    expect(retried.evidence[0].completeSymbol).toBe(true);
  });
  test('ignores excluded source, rejects path escape and project/session mixing', async () => {
    await expect(run({ action: 'read', filePath: 'hidden.ts' })).rejects.toThrow(
      /non-ignored source/
    );
    await expect(run({ action: 'read', filePath: '../outside.ts' })).rejects.toThrow(
      /leaves project/
    );
    const found = await run({ action: 'search', query: 'client.createRun' });
    await expect(
      run({ projectPath: home, action: 'status', sessionId: found.sessionId })
    ).rejects.toThrow(/another project/);
  });
  test('CLI sessions work across fresh processes and do not load embedding/model providers', () => {
    const probe = spawnSync(
      process.execPath,
      [
        '-e',
        `
      const {executeRuntime}=require('./dist/src/runtime/api');
      executeRuntime('explore',{projectPath:process.env.EXPLORE_FIXTURE,query:'client.createRun'}).then(r=>{
        if(Object.keys(require.cache).some(p=>/embeddingGenerator|localEmbeddingProvider|openaiService/.test(p)))throw Error('provider loaded');
        process.stdout.write(JSON.stringify(r));
      }).catch(e=>{console.error(e);process.exitCode=1;});
    `,
      ],
      {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, EXPLORE_FIXTURE: root },
        encoding: 'utf8',
      }
    );
    expect(probe.status).toBe(0);
    const found = JSON.parse(probe.stdout);
    const read = spawnSync(
      process.execPath,
      [
        'dist/src/cli.js',
        'explore',
        'read',
        '--session-id',
        found.sessionId,
        '--target-ids',
        found.targets[0].id,
        '--project-path',
        root,
        '--json',
      ],
      { cwd: path.resolve(__dirname, '..'), env: process.env, encoding: 'utf8' }
    );
    expect(read.status).toBe(0);
    expect(JSON.parse(read.stdout).evidence[0].content).toContain('client.createRun');
  });
  test('discovers multi-term words, batches queries fairly, and reads copied references', async () => {
    write(
      'src/upload.ts',
      `export function cancelUploadAfterRetry() {\n  return abortUpload();\n}\nexport function abortUpload() { return 'cancelled'; }`
    );
    const literal = await run({ action: 'search', query: 'cancel upload retry' });
    expect(literal.targets).toEqual([]);
    expect(literal.nextAction).toMatchObject({ action: 'discover', query: 'cancel upload retry' });
    const found = await run({
      action: 'discover',
      queries: ['cancel upload retry', 'createRun'],
      maxTokens: 2000,
    });
    expect(found.results).toHaveLength(2);
    expect(found.results[0].targets[0].symbol).toBe('cancelUploadAfterRetry');
    expect(found.results[1].targets[0].symbol).toBe('Client.createRun');
    const refs = found.results.map(g => g.targets[0].ref);
    const read = await run({
      action: 'read',
      selections: [{ ref: refs[0] }, { ref: refs[1] }, { filePath: 'missing.ts' }],
    });
    expect(read.results.map(r => r.outcome)).toEqual(['delivered', 'delivered', 'error']);
    expect(read.evidence.map(e => e.symbol)).toEqual([
      'cancelUploadAfterRetry',
      'Client.createRun',
    ]);
    const hop = await run({ action: 'follow', ref: refs[0] });
    expect([...hop.targets, ...hop.known].some(t => t.symbol === 'abortUpload')).toBe(true);
    write('src/upload.ts', `export function cancelUploadAfterRetry() { return 'new'; }`);
    await expect(run({ action: 'read', ref: refs[0] })).rejects.toThrow(/Stale target/);
    await expect(run({ action: 'read', projectPath: home, ref: refs[1] })).rejects.toThrow(
      /another project/
    );
  });
  test('batch reads report deferred and invalid items while retaining later small bodies', async () => {
    const result = await run({
      action: 'read',
      selections: [
        { filePath: 'src/app/api/launch/route.ts', symbol: 'POST' },
        { filePath: 'src/config.ts', startLine: 1, endLine: 1 },
        { ref: 'bad' },
      ],
      maxTokens: 700,
    });
    expect(result.results.map(r => r.outcome)).toEqual(['budget_deferred', 'delivered', 'error']);
    expect(result.deferred[0].ref).toMatch(/^e1\./);
    expect(result.evidence[0].content).toContain('apiPrefix');
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(2800);
    const retried = await run({ action: 'read', ref: result.deferred[0].ref });
    expect(retried.evidence[0].completeSymbol).toBe(true);
  });
  test('hybrid discovery reports an unavailable ready index and falls back to lexical', async () => {
    const result = await run({ action: 'discover', query: 'createRun', mode: 'hybrid' });
    expect(result.effectiveMode).toBe('lexical');
    expect(result.indexStatus).toBe('unavailable');
    expect(result.targets[0].symbol).toBe('Client.createRun');
  });
  test('finds exact constants, unicode and single-character identifiers', async () => {
    write(
      'src/names.ts',
      'export const stopRetry = true;\nexport const z = 1;\nexport const café = 2;'
    );
    for (const query of ['stopRetry', 'z', 'café']) {
      const result = await run({ action: 'discover', query });
      expect(result.targets[0].symbol).toBe(query);
      expect(result.targets[0].reason.kind).toBe('exact_identifier_or_path');
    }
  });
  test('compactly accounts for ten queries under a small overall budget', async () => {
    const queries = Array.from({ length: 10 }, (_, i) => `createRun ${i} ${'x'.repeat(100)}`);
    const result = await run({ action: 'discover', queries, maxTokens: 256 });
    expect(result.results).toHaveLength(10);
    expect(result.results.map((g, i) => g.index ?? i)).toEqual(queries.map((_, i) => i));
    expect(result.results.some(g => g.outcome === 'budget_deferred')).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1024);
  });
  test('keeps batch read dispositions when errors and large selections exceed budget', async () => {
    const selections = Array.from({ length: 10 }, (_, i) => ({
      filePath: `missing-${i}-${'x'.repeat(100)}.ts`,
    }));
    const result = await run({ action: 'read', selections, maxTokens: 256 });
    expect(result.results.map(r => r.outcome)).toEqual(selections.map(() => 'error'));
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1024);
  });
});
