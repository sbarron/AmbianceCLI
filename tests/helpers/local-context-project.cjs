const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

// Use real project files without scanning the developer's checkout or its benchmark archives.
module.exports = function localContextProject() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiance-context-test-'));
  const root = path.join(base, 'app');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  const files = {
    'package.json': JSON.stringify({ name: 'auth-fixture', main: 'src/index.js' }),
    'src/index.js': "export { authenticate } from './auth.js';\n",
    'src/auth.js':
      "import { getUser } from './storage.js';\nexport function authenticate(id) { return getUser(id) !== undefined; }\n",
    'src/storage.js':
      'const users = new Map();\nexport function getUser(id) { return users.get(id); }\n',
    'README.md': '# User management\nAuthentication and storage entrypoints.\n',
  };
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, file), text);
  const original = { ...process.env };
  process.env.AMBIANCE_HOME = path.join(base, 'home');
  process.env.LOCAL_STORAGE_PATH = path.join(base, 'storage');
  return {
    root,
    run(args) {
      // Each real runtime owns a SQLite connection. Let it exit before removing its directory.
      const script = `
        const { handleSemanticCompact } = require(process.argv[1]);
        const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
        handleSemanticCompact(input).then(value => {
          require('node:fs').writeFileSync(3, JSON.stringify(value));
        }).catch(e => { console.error(e); process.exitCode = 1; });
      `;
      const entry = require.resolve('../../dist/src/tools/localTools/index.js');
      const env = { ...process.env, AMBIANCE_SKIP_INDEXING: 'true', LOG_LEVEL: 'silent' };
      delete env.JEST_WORKER_ID;
      const result = spawnSync(process.execPath, ['-e', script, entry], {
        cwd: root,
        env,
        encoding: 'utf8',
        input: JSON.stringify(args),
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
        timeout: 30000,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw Error(result.stderr || result.stdout);
      return JSON.parse(result.output[3]);
    },
    close() {
      process.env = original;
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
    },
  };
};
