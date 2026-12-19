const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('the CLI stream stays project-bound, recovers after bad records and drains at EOF', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-stream-'));
  try {
    const root = path.join(temp, 'project');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'api.ts'), 'export function applyFee() { return 1 }\n');
    const req = { action: 'inspect', query: 'Where is applyFee defined?' };
    const records = [
      '{',
      'a'.repeat(17000),
      { ...req, projectPath: temp },
      { ...req, scope: '..' },
      { action: 'read', filePath: 'api.ts' },
      req,
      req,
    ];
    const result = spawnSync(
      process.execPath,
      ['dist/src/cli.js', 'explore', 'stream', '--project-path', root, '--json'],
      {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, AMBIANCE_HOME: path.join(temp, 'home') },
        input: records.map(v => (typeof v === 'string' ? v : JSON.stringify(v))).join('\r\n'),
        encoding: 'utf8',
        timeout: 30000,
      }
    );
    expect(result.status).toBe(0);
    const out = result.stdout
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(out).toHaveLength(records.length);
    expect(out.slice(0, 5).every(row => !row.success && !row.evidence)).toBe(true);
    expect(out[1].error).toMatch(/16 KiB/);
    expect(out[5].evidence[0].symbol).toBe('applyFee');
    expect(out[6].evidence[0].hash).toBe(out[5].evidence[0].hash);
    expect(out[6].sessionId).not.toBe(out[5].sessionId);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}, 45000);
