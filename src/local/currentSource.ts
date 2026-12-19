import * as fs from 'fs';
import * as path from 'path';
import type { EmbeddingChunk } from './embeddingStorage';

// A source read is reusable only within the same request.
export function currentSource(projectPath: string) {
  const root = fs.realpathSync(projectPath);
  const files = new Map<string, string[] | null>();
  return (chunk: EmbeddingChunk) => {
    const file = chunk.filePath.replace(/\\/g, '/');
    if (!files.has(file)) {
      try {
        const absolute = fs.realpathSync(path.resolve(root, file));
        const relative = path.relative(root, absolute);
        if (relative.startsWith('..') || path.isAbsolute(relative))
          throw new Error('Source is outside the project.');
        files.set(file, fs.readFileSync(absolute, 'utf8').replace(/\r\n/g, '\n').split('\n'));
      } catch {
        files.set(file, null);
      }
    }
    const lines = files.get(file);
    const start = chunk.metadata.startLine!,
      end = chunk.metadata.endLine!;
    return !(
      !lines ||
      !Number.isInteger(start) ||
      start < 1 ||
      !Number.isInteger(end) ||
      end < start ||
      end > lines.length ||
      lines.slice(start - 1, end).join('\n') !== chunk.content.replace(/\r\n/g, '\n')
    );
  };
}
