const localContextProject = require('./helpers/local-context-project.cjs');

describe('Local Context Tool', () => {
  let project;
  beforeEach(() => {
    project = localContextProject();
  });
  afterEach(() => project.close());

  it('should handle local context without embeddings', async () => {
    const testConfig = {
      explanation: 'Testing local_context basic functionality',
      query: 'What is this project about?',
      projectPath: project.root,
      maxTokens: 2000,
      useEmbeddings: false,
      taskType: 'understand',
      format: 'compact',
    };

    const result = project.run(testConfig);

    expect(result).toBeDefined();
    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.metadata).toBeDefined();
      expect(result.metadata.filesProcessed).toBeGreaterThan(0);
    }
  }, 30000);

  it('should handle local context with embeddings if available', async () => {
    const testConfig = {
      explanation: 'Testing local_context with embeddings',
      query: 'authentication and user management',
      projectPath: project.root,
      maxTokens: 4000,
      useEmbeddings: true,
      generateEmbeddingsIfMissing: false, // Don't generate during tests
      taskType: 'understand',
      format: 'compact',
    };

    const result = project.run(testConfig);

    expect(result).toBeDefined();
    expect(result.success).toBe(true);

    // Should work even if embeddings aren't available (fallback)
    if (result.success) {
      expect(result.metadata).toBeDefined();
      expect(result.compactedContent).toBeDefined();
    }
  }, 30000);
});
