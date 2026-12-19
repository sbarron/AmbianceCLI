import Database from 'better-sqlite3';
import { statSync } from 'fs';
import type { EmbeddingChunk } from './embeddingStorage';
import { deserializeTurboEmbedding } from './quantization';
import { getQwenIdleTimeoutMs } from './qwenEmbeddingProvider';
import { importEsm } from '../runtime/utils/esmImport';

// The dependency is optional. Source builds also work when npm omits it.
interface Index {
  addEncoded(id: string, bytes: Uint8Array): void;
  getEncoded(id: string): Uint8Array;
  search(
    query: number[],
    options: { limit: number; allowedIds?: Set<string> }
  ): { id: string; score: number }[];
}
type VectorModule = {
  VectorIndex: new (options: {
    dimensions: number;
    bits: number;
    rotation: string;
    seed: number;
  }) => Index;
};
type Source = Omit<EmbeddingChunk, 'embedding'>;

export const chunkOrder = (chunk: Source) =>
  `${chunk.filePath.replace(/\\/g, '/')}\0${String(chunk.chunkIndex).padStart(10, '0')}`;
export const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function supportsPackedSearch(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 12);
}

let modulePromise: Promise<VectorModule> | undefined;
function loadVector() {
  if (!modulePromise) {
    // Resolve relative to this CLI install, including when hosted by MCP.
    try {
      require.resolve('@jackjackstudios/ambiance-vector');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') return;
      throw error;
    }
    modulePromise = importEsm<VectorModule>('@jackjackstudios/ambiance-vector');
  }
  return modulePromise;
}

export type PackedProject = {
  chunks: EmbeddingChunk[];
  index: Index;
  lookup: Map<string, EmbeddingChunk>;
};

type Reader = {
  file: string;
  inode: bigint;
  device: bigint;
  db: Database.Database;
  version?: number;
  project?: string;
  provider?: string;
  snapshot?: PackedProject;
};
let reader: Reader | undefined;
let idle: NodeJS.Timeout | undefined;

export function closePackedReader() {
  if (idle) clearTimeout(idle);
  reader?.db.close();
  reader = undefined;
}

// A dedicated read-only connection observes all writers, including another CLI
// process. data_version is comparable only on the same open connection.
export async function readPackedProject(
  file: string,
  project: string,
  provider: string,
  toSource: (row: any) => Source
) {
  const vector = await loadVector();
  if (!vector) return;
  const stat = statSync(file, { bigint: true });
  if (!reader || reader.file !== file || reader.inode !== stat.ino || reader.device !== stat.dev) {
    closePackedReader();
    reader = {
      file,
      inode: stat.ino,
      device: stat.dev,
      db: new Database(file, { readonly: true, fileMustExist: true }),
    };
  }
  if (idle) clearTimeout(idle);
  idle = setTimeout(closePackedReader, getQwenIdleTimeoutMs() || 300000).unref();
  const current = reader;
  return current.db.transaction(() => {
    const version = current.db.pragma('data_version', { simple: true }) as number;
    if (current.project === project && current.version === version && current.provider === provider)
      return current.snapshot;
    const model = current.db
      .prepare(
        'SELECT current_provider, current_dimensions, current_format FROM embedding_models WHERE project_id = ?'
      )
      .get(project) as
      | { current_provider: string; current_dimensions: number; current_format: string }
      | undefined;
    if (
      model &&
      (model.current_provider !== provider ||
        model.current_dimensions !== 512 ||
        model.current_format !== 'turbo4')
    )
      return;
    const index = new vector.VectorIndex({ dimensions: 512, bits: 4, rotation: 'dense', seed: 42 });
    const chunks: EmbeddingChunk[] = [];
    let compatible = true;
    for (const row of current.db
      .prepare('SELECT * FROM embeddings WHERE project_id = ?')
      .iterate(project) as Iterable<any>) {
      if (
        !Buffer.isBuffer(row.embedding) ||
        row.embedding.length !== 272 ||
        row.metadata_embedding_provider !== provider ||
        row.metadata_embedding_format !== 'turbo4' ||
        row.metadata_embedding_dimensions !== 512
      ) {
        compatible = false;
        break;
      }
      try {
        index.addEncoded(row.id, row.embedding);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        compatible = false;
        break;
      }
      const source = toSource(row);
      chunks.push({
        ...source,
        get embedding() {
          return deserializeTurboEmbedding(Buffer.from(index.getEncoded(source.id)));
        },
      });
    }
    // One active project bounds resident memory. Publish only a complete read.
    const snapshot = compatible
      ? { chunks, index, lookup: new Map(chunks.map(c => [c.id, c])) }
      : undefined;
    Object.assign(current, { project, provider, version, snapshot });
    return snapshot;
  })();
}

export function packedSearch(
  project: PackedProject,
  query: number[],
  eligible: EmbeddingChunk[],
  limit: number,
  threshold: number
) {
  if (!eligible.length || limit <= 0) return [];
  const allowedIds =
    eligible === project.chunks ? undefined : new Set(eligible.map(chunk => chunk.id));
  const size = allowedIds?.size ?? project.chunks.length;
  const count = Math.min(limit, size);
  const search = (k: number) => project.index.search(query, { limit: k, allowedIds });
  let hits = search(Math.min(count + 1, size));
  // Vector breaks ties by ID. Expand a tied boundary before applying CLI path/chunk order.
  if (hits.length > count && hits[count - 1].score === hits[count].score) hits = search(size);
  const ranked = hits
    .map(hit => ({ chunk: project.lookup.get(hit.id)!, similarity: hit.score }))
    .sort(
      (a, b) => b.similarity - a.similarity || compareText(chunkOrder(a.chunk), chunkOrder(b.chunk))
    )
    .slice(0, count);
  if (threshold < 0.3) return ranked.filter(hit => hit.similarity > 0.05);
  const above = ranked.filter(hit => hit.similarity >= threshold);
  return above.length ? above : ranked.slice(0, 3);
}
