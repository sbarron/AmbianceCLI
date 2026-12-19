import * as crypto from 'crypto';
import type { EmbeddingChunk, LocalEmbeddingStorage } from './embeddingStorage';
import { getLocalRetrievalProfile, qwenSearchBackend } from './localRetrievalProfile';
import {
  isTurboQuantized,
  buildDistanceLookupTable,
  turboApproxDotProduct,
  type TurboQuantizedEmbedding,
} from './quantization';
import {
  type PackedProject,
  packedSearch,
  chunkOrder as key,
  compareText as compare,
} from './packedQualityIndex';

const stop = new Set(
  'a an the of in to and or for is are do does what where how return report boolean string number with this that from on as by be it at all when if no not can has have'.split(
    ' '
  )
);
const words = (text: string) =>
  (
    text
      .replace(/([a-z\d])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  ).filter(word => !stop.has(word));
/** Holds terms/postings and IDs, without retaining duplicate source or vector objects. */
export class CodeLexicalIndex {
  private postings = new Map<string, Array<{ id: string; frequency: number }>>();
  private lengths = new Map<string, number>();
  private keys = new Map<string, string>();
  private average: number;

  constructor(chunks: EmbeddingChunk[]) {
    for (const chunk of chunks) {
      const terms = words(chunk.filePath + '\n' + chunk.content);
      this.lengths.set(chunk.id, terms.length);
      this.keys.set(chunk.id, key(chunk));
      const counts = new Map<string, number>();
      for (const word of terms) counts.set(word, (counts.get(word) || 0) + 1);
      for (const [word, frequency] of counts) {
        const values = this.postings.get(word) || [];
        values.push({ id: chunk.id, frequency });
        this.postings.set(word, values);
      }
    }
    this.average =
      [...this.lengths.values()].reduce((sum, n) => sum + n, 0) / (chunks.length || 1) || 1;
  }

  search(query: string, limit = 50, eligible?: Set<string>): Array<{ id: string; score: number }> {
    // The packed generation is immutable. Filter postings and recompute all
    // corpus statistics before scoring, as if we had indexed just this subset.
    const size = eligible?.size ?? this.lengths.size;
    if (!size) return [];
    let average = this.average;
    if (eligible) {
      let sum = 0;
      for (const id of eligible) sum += this.lengths.get(id)!;
      average = sum / size || 1;
    }
    const scores = new Map<string, number>();
    for (const term of new Set(words(query))) {
      const postings = this.postings.get(term) || [];
      const values = eligible ? postings.filter(item => eligible.has(item.id)) : postings;
      const idf = Math.log(1 + (size - values.length + 0.5) / (values.length + 0.5));
      for (const { id, frequency } of values) {
        const score =
          (idf * frequency * 2.2) /
          (frequency + 1.2 * (0.25 + (0.75 * this.lengths.get(id)!) / average));
        scores.set(id, (scores.get(id) || 0) + score);
      }
    }
    return [...scores]
      .map(([id, score]) => ({ id, score }))
      .sort((a, b) => b.score - a.score || compare(this.keys.get(a.id)!, this.keys.get(b.id)!))
      .slice(0, limit);
  }
}

const legacyCache = new Map<string, CodeLexicalIndex>();
const packedCaches = new WeakMap<PackedProject, CodeLexicalIndex>();

// The same raw Turbo4 LUT as the storage scorer, retaining at most 50 entries.
// Apply source order during insertion so equal scores cannot lose the cutoff tie.
function boundedRaw(chunks: EmbeddingChunk[], vector: number[], limit: number) {
  if (!chunks.length) return [];
  const lut = buildDistanceLookupTable(vector, 4, 42);
  const top: { chunk: EmbeddingChunk; similarity: number }[] = [];
  for (const chunk of chunks) {
    const similarity = turboApproxDotProduct(lut, chunk.embedding as TurboQuantizedEmbedding);
    if (!(similarity > 0.05) || (top.length === limit && similarity < top[limit - 1].similarity))
      continue;
    let lo = 0,
      hi = top.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const other = top[mid];
      if (
        other.similarity > similarity ||
        (other.similarity === similarity && compare(key(other.chunk), key(chunk)) <= 0)
      )
        lo = mid + 1;
      else hi = mid;
    }
    if (lo === limit) continue;
    if (top.length === limit) top.pop();
    top.splice(lo, 0, { chunk, similarity });
  }
  return top;
}

export async function qualityCandidates(
  storage: LocalEmbeddingStorage,
  projectId: string,
  packed: PackedProject | undefined,
  all: EmbeddingChunk[],
  vector: number[],
  limit: number
) {
  const profile = getLocalRetrievalProfile()!;
  if (!packed)
    for (const chunk of all) {
      const value = chunk.embedding;
      if (
        chunk.projectId !== projectId ||
        chunk.metadata.embeddingProvider !== profile.provider ||
        !isTurboQuantized(value) ||
        value.dimensions !== 512 ||
        value.bits !== 4 ||
        value.rotationSeed !== 42
      ) {
        throw new Error(
          'The local quality index contains incompatible vectors. Rebuild this profile index.'
        );
      }
    }
  const backend = packed ? 'vector' : qwenSearchBackend() === 'bounded' ? 'bounded' : 'legacy';
  const dense = packed
    ? packedSearch(packed, vector, all, limit, 0)
    : backend === 'bounded'
      ? boundedRaw(all, vector, limit)
      : (await storage.searchSimilarEmbeddings(projectId, vector, all.length, 0, all))
          .sort((a, b) => b.similarity - a.similarity || compare(key(a.chunk), key(b.chunk)))
          .slice(0, limit);
  return { backend, dense };
}

export async function retrieveLocalHybrid(
  storage: LocalEmbeddingStorage,
  projectId: string,
  query: string,
  vector: number[],
  eligible: (chunk: EmbeddingChunk) => boolean = () => true,
  observe?: (stage: 'load' | 'prepare' | 'dense' | 'lexical' | 'fusion', ms: number) => void,
  symbols: readonly string[] = []
) {
  const profile = getLocalRetrievalProfile();
  if (!profile) throw new Error('Hybrid quality retrieval requires the qwen3 profile.');
  let started = observe ? performance.now() : 0;
  const mark = (stage: 'load' | 'prepare' | 'dense' | 'lexical' | 'fusion') => {
    if (observe) {
      const now = performance.now();
      observe(stage, now - started);
      started = now;
    }
  };
  const packed = await storage.getPackedQualityProject(projectId);
  const rows = packed?.chunks ?? (await storage.getProjectEmbeddings(projectId));
  mark('load');
  const filtered = rows.filter(eligible);
  const all = filtered.length === rows.length ? rows : filtered;
  const lookup = packed?.lookup ?? new Map(all.map(chunk => [chunk.id, chunk]));
  let lexical: CodeLexicalIndex | undefined;
  let eligibleIds: Set<string> | undefined;
  if (packed) {
    lexical = packedCaches.get(packed);
    if (!lexical) {
      lexical = new CodeLexicalIndex(rows);
      packedCaches.set(packed, lexical);
    }
    if (all !== rows) eligibleIds = new Set(all.map(chunk => chunk.id));
  } else {
    // External writers may reuse IDs and declared hashes across edits or databases.
    const hash = crypto.createHash('sha256').update(JSON.stringify([profile.identity, projectId]));
    for (const chunk of all)
      hash.update(JSON.stringify([chunk.id, chunk.filePath, chunk.chunkIndex, chunk.content]));
    const signature = hash.digest('hex');
    lexical = legacyCache.get(signature);
    if (!lexical) {
      lexical = new CodeLexicalIndex(all);
      if (legacyCache.size >= 4) legacyCache.delete(legacyCache.keys().next().value!);
      legacyCache.set(signature, lexical);
    }
  }
  mark('prepare');
  const { backend, dense } = await qualityCandidates(storage, projectId, packed, all, vector, 50);
  // Vector normalizes reconstructed lengths. Preserve its candidate set, but
  // use the original score order for RRF so near-ties do not displace evidence
  // from small JSON budgets. Only the selected rows need to be decoded.
  let fusionDense = dense;
  if (packed && dense.length > 1) {
    const lut = buildDistanceLookupTable(vector, 4, 42);
    fusionDense = dense
      .map(({ chunk }) => ({
        chunk,
        similarity: turboApproxDotProduct(lut, chunk.embedding as TurboQuantizedEmbedding),
      }))
      .sort((a, b) => b.similarity - a.similarity || compare(key(a.chunk), key(b.chunk)));
  }
  mark('dense');
  const matches = lexical.search(query, 50, eligibleIds);
  mark('lexical');
  const scores = new Map<string, number>();
  for (const ranking of [fusionDense.map(item => item.chunk.id), matches.map(item => item.id)]) {
    ranking.forEach((id, i) => scores.set(id, (scores.get(id) || 0) + 1 / (60 + i + 1)));
  }
  // Reorder eligible candidates only. Never introduce a chunk from outside
  // the filtered rankings or let a short substring count as an identifier.
  if (symbols.length) {
    const names = new Set(symbols.map(s => s.slice(s.lastIndexOf('.') + 1)));
    for (const [id, score] of scores) {
      const chunk = lookup.get(id)!;
      // Metadata can also name imports and enclosing scopes. A declaration
      // inside this chunk is stronger evidence than a use at a call site.
      const declarations = new Set<string>();
      const declaration =
        /^[ \t]*(?:(?:export|default|async|pub|declare|abstract|public|private|static)[ \t]+)*(?:function\*?|class|const|let|var|type|interface|def|fn|struct|enum|func)[ \t]+([a-zA-Z_$][\w$]*)/gm;
      for (const match of chunk.content.matchAll(declaration)) declarations.add(match[1]!);
      const identifiers = new Set(chunk.content.match(/[a-zA-Z_$][\w$]*/g) || []);
      let matched = 0;
      for (const name of names) {
        if (declarations.has(name)) matched += 4;
        else if (chunk.metadata.symbols?.includes(name)) matched += 2;
        else if (identifiers.has(name)) matched++;
      }
      if (matched) scores.set(id, score + matched / (120 * names.size));
    }
  }
  const chunks = [...scores]
    .map(([id, score]) => ({ chunk: lookup.get(id)!, score }))
    .sort((a, b) => b.score - a.score || compare(key(a.chunk), key(b.chunk)))
    .slice(0, 50);
  mark('fusion');
  return { chunks, totalChunks: all.length, backend, dense };
}
