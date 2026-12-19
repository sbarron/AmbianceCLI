// Preserve the actual Babel and globby implementations while reducing cold
// CommonJS/ESM file resolution. Keep optional native parsers external.
const esbuild = require('esbuild');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'dist/src/core/compactor');
const inputs = new Set();
function pack(config) {
  const result = esbuild.buildSync({
    absWorkingDir: root,
    platform: 'node',
    target: 'node22',
    bundle: true,
    minifyWhitespace: true,
    legalComments: 'inline',
    metafile: true,
    ...config,
  });
  for (const name of Object.keys(result.metafile.inputs))
    if (name.includes('node_modules/')) inputs.add(name);
}
const ast = path.join(dir, 'astParser.js');
// One cold import for discovery and query preparation. The parser, hybrid
// index, and shared logger keep their normal lazy/package resolution.
const explore = path.resolve(root, 'dist/src/runtime/context/explore.js');
pack({
  entryPoints: [explore],
  outfile: explore,
  allowOverwrite: true,
  sourcemap: 'linked',
  external: [
    '../../core/compactor/astParser',
    './readyIndexDiscovery',
    '../../utils/logger',
    '@babel/parser',
    'tree-sitter',
    'tree-sitter-*',
  ],
});
pack({
  entryPoints: [ast],
  outfile: ast,
  allowOverwrite: true,
  sourcemap: 'linked',
  external: ['../../utils/logger', 'tree-sitter', 'tree-sitter-*'],
});
pack({
  stdin: { contents: "export { globby } from 'globby';", resolveDir: root },
  outfile: path.join(dir, 'discoveryGlob.mjs'),
  format: 'esm',
  banner: {
    js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
  },
});

// Include the license text of packages embedded in the two generated files.
const notices = new Map();
for (const file of inputs) {
  const match = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (!match || notices.has(match[1])) continue;
  const folder = path.resolve(root, match[1]);
  const license = fs
    .readdirSync(folder)
    .find(f => /^licen[cs]e(?:-mit)?(?:\.(?:txt|md))?$/i.test(f));
  if (!license) throw new Error('Missing bundled notice for ' + folder);
  notices.set(match[1], fs.readFileSync(path.join(folder, license), 'utf8'));
}
fs.writeFileSync(
  path.join(dir, 'THIRD_PARTY_NOTICES.txt'),
  [...notices].map(([name, text]) => name + '\n' + text).join('\n\n')
);
