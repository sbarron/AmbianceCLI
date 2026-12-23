/** Match the implementation exclusions on MCP local_context. This is a search
 * preference only. Explicit reads and subsequent searches keep normal access. */
const supportingDirectories = new Set([
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'docs',
  'changelogs',
  'examples',
  'demo',
  'demos',
  'benches',
  'benchmarks',
  'fixtures',
  'type-definitions',
]);

export function isImplementationPath(file: string): boolean {
  const parts = file.replace(/\\/g, '/').split('/');
  const name = parts.pop()!;
  return (
    !parts.some(part => supportingDirectories.has(part)) &&
    !/\.(?:d\.[cm]?ts|mdx?|rst)$|\.(?:test|spec)\./.test(name)
  );
}
