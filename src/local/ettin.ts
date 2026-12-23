import { execFile } from 'node:child_process';
import * as path from 'node:path';

/** Environment-only configuration. A tool request cannot supply executables or model paths. */
export function ettinConfig() {
  const python = process.env.AMBIANCE_ETTIN_PYTHON || process.env.AMBIANCE_PYTHON;
  const folder = process.env.AMBIANCE_ETTIN_MODEL_DIR;
  if (!python || !path.isAbsolute(python) || !folder || !path.isAbsolute(folder))
    throw new Error(
      'Ettin requires absolute AMBIANCE_ETTIN_PYTHON and AMBIANCE_ETTIN_MODEL_DIR paths. Use reranker=bm25 for lexical evidence.'
    );
  return { python, folder };
}

export async function scoreEttin(
  query: string,
  passages: string[],
  signal?: AbortSignal
): Promise<number[]> {
  const { python, folder } = ettinConfig();
  if (!passages.length) return [];
  if (passages.length > 40) throw new Error('Ettin candidate limit exceeded');
  return new Promise((resolve, reject) => {
    const worker = execFile(
      python,
      ['-I', '-B', '-X', 'utf8', '-u', path.join(__dirname, 'ettin_worker.py')],
      {
        cwd: __dirname,
        windowsHide: true,
        timeout: 120000,
        maxBuffer: 65536,
        signal,
        env: {
          ...process.env,
          AMBIANCE_ETTIN_MODEL_DIR: folder,
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
          HF_HUB_DISABLE_TELEMETRY: '1',
          TOKENIZERS_PARALLELISM: 'false',
        },
      },
      (error, stdout) => {
        if (error) {
          if (signal?.aborted) return reject(error);
          // Never forward raw Python diagnostics containing source text or local paths.
          return reject(
            new Error(
              'Local Ettin inference failed. Check the Python environment, pinned 32M checkpoint and scoring head, or request reranker=bm25.'
            )
          );
        }
        try {
          const scores: unknown = JSON.parse(stdout);
          if (
            Array.isArray(scores) &&
            scores.length === passages.length &&
            scores.every(Number.isFinite)
          )
            return resolve(scores);
        } catch {
          /* malformed worker output */
        }
        reject(new Error('Invalid scores from the local Ettin worker.'));
      }
    );
    worker.stdin?.on('error', () => {
      /* The exit callback reports worker failures. */
    });
    worker.stdin?.end(JSON.stringify({ query, passages }));
  });
}
