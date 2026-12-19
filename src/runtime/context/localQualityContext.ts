import { currentSource } from '../../local/currentSource';
import * as path from 'path';
import { LocalEmbeddingStorage } from '../../local/embeddingStorage';
import { embeddingGenerator, type PreparedQuery } from '../../local/embeddingGenerator';
import { getDefaultLocalProvider } from '../../local/localEmbeddingProvider';
import { QwenEmbeddingProvider } from '../../local/qwenEmbeddingProvider';
import { getLocalRetrievalProfile } from '../../local/localRetrievalProfile';
import { retrieveLocalHybrid } from '../../local/localHybridRetrieval';
import { compileExcludePatterns, isExcludedPath } from '../../tools/utils/toolHelpers';
import { ProjectIdentifier } from '../../local/projectIdentifier';

export async function localQualityContext(
  projectPath: string,
  query: string,
  maxTokens: number,
  excludePatterns: string[],
  preparedQuery?: PreparedQuery,
  symbols: readonly string[] = []
) {
  const profile = getLocalRetrievalProfile()!;
  if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 50000)
    throw new Error('maxTokens must be an integer from 256 to 50000.');
  const storage = new LocalEmbeddingStorage();
  try {
    const project = await ProjectIdentifier.getInstance().identifyProject(projectPath);
    const vector = await embeddingGenerator.generateQueryEmbedding(
      query,
      project.id,
      preparedQuery
    );
    const excludes = compileExcludePatterns(excludePatterns);
    const result = await retrieveLocalHybrid(
      storage,
      project.id,
      query,
      vector,
      chunk => !isExcludedPath(chunk.filePath.replace(/\\/g, '/'), excludes),
      undefined,
      symbols
    );
    const current = currentSource(projectPath);
    const chunks = [];
    for (const { chunk } of result.chunks) {
      if (!current(chunk)) continue;
      const file = chunk.filePath.replace(/\\/g, '/');
      const start = chunk.metadata.startLine!;
      chunks.push({
        file,
        content: chunk.content,
        startLine: start,
        symbol: chunk.metadata.symbols?.[0] || path.basename(file),
      });
    }
    if (!chunks.length)
      throw new Error('No current source evidence is available in the local quality index.');
    const provider = getDefaultLocalProvider() as QwenEmbeddingProvider;
    const envelope = {
      success: true,
      command: 'context',
      exitCode: 0,
      version: 2,
      responseMode: 'compact',
      enhanced: true,
      embeddingsUsed: true,
      metadata: {
        localProfile: profile.name,
        model: profile.model,
        dimensions: 512,
        quantization: 'turbo4',
        retrievalStrategy: 'qwen-contextual-bm25-rrf',
        searchBackend: result.backend,
        totalChunks: result.totalChunks,
        currentSourceCandidates: chunks.length,
        staleCandidatesSkipped: result.chunks.length - chunks.length,
        budget: { tokenizer: 'o200k_base', scope: 'whole-json', maxTokens, usedTokens: 0 },
      },
    };
    const packed: any = await provider.request('pack', { query, maxTokens, chunks, envelope });
    if (!packed.jumpTargets.length)
      throw new Error('No source evidence fits this token budget. Increase maxTokens.');
    for (let i = 0; i < 8; i++) {
      const count = await provider.request<number>('count', {
        text: JSON.stringify(packed, null, 2),
      });
      if (count > maxTokens) throw new Error('Local response exceeded its token budget.');
      if (packed.metadata.budget.usedTokens === count) return packed;
      packed.metadata.budget.usedTokens = count;
    }
    throw new Error('Unable to stabilize the local response token receipt.');
  } finally {
    await storage.close();
  }
}
