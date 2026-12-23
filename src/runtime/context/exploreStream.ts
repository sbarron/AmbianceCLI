import { realpath } from 'node:fs/promises';
import { once } from 'node:events';
import { handleExplore } from './explore';

// A pipe owned by the caller, not a daemon. Pin the root for this process.
// No cached source, retained requests, or shared project state between lines.
const fields = new Set([
  'action',
  'query',
  'queryMode',
  'graphBackend',
  'ref',
  'mode',
  'relation',
  'symbol',
  'toSymbol',
  'toRef',
  'depth',
  'filePath',
  'maxTargets',
  'scope',
  'evidenceScope',
  'maxLines',
  'maxTokens',
]);
const maxBytes = 16 * 1024;

export async function exploreStream(projectPath: string): Promise<void> {
  const root = await realpath(projectPath);
  let pending = '';
  let tooLarge = false;

  async function reply() {
    let result;
    try {
      if (tooLarge) throw Error('Request exceeds 16 KiB');
      const args = JSON.parse(pending);
      if (
        !args ||
        !['inspect', 'graph', 'graphStatus', 'discover'].includes(args.action) ||
        Object.keys(args).some(key => !fields.has(key)) ||
        (args.scope !== undefined && (typeof args.scope !== 'string' || !args.scope.trim()))
      )
        throw Error(
          'Expected an inspect, discover, graph or graphStatus request for the current project'
        );
      result = await handleExplore({ ...args, projectPath: root });
    } catch (error) {
      result = {
        success: false,
        error:
          error instanceof SyntaxError
            ? 'Invalid JSON request'
            : error instanceof Error
              ? error.message
              : 'Exploration failed',
      };
    }
    pending = '';
    tooLarge = false;
    if (!process.stdout.write(JSON.stringify(result) + '\n')) await once(process.stdout, 'drain');
  }

  // Bound the buffer even when a writer fails to send a newline.
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    const lines = (chunk as string).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!tooLarge) {
        pending += lines[i];
        if (Buffer.byteLength(pending) > maxBytes) {
          tooLarge = true;
          pending = '';
        }
      }
      if (i < lines.length - 1) await reply();
    }
  }
  if (pending || tooLarge) await reply();
}
