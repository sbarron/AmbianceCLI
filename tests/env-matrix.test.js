const localContextProject = require('./helpers/local-context-project.cjs');
const { resolveWorkspacePath } = require('../dist/src/tools/utils/pathUtils.js');

// Allow a bit more time for enhanced AST analysis
jest.setTimeout(30000);

describe('Environment Matrix Coverage', () => {
  let project;

  beforeEach(() => {
    project = localContextProject();
    process.env.JEST_DOTENV_SILENT = '1';
  });

  afterEach(() => {
    project.close();
  });

  it('WORKSPACE_FOLDER only: resolves workspace and runs locally', async () => {
    delete process.env.USE_LOCAL_EMBEDDINGS;
    delete process.env.OPENAI_API_KEY;
    delete process.env.AMBIANCE_API_KEY;

    process.env.WORKSPACE_FOLDER = project.root;

    const resolved = resolveWorkspacePath();
    expect(resolved).toBe(process.env.WORKSPACE_FOLDER);

    const res = project.run({
      query: 'project overview and entrypoints',
      // Explicit projectPath matches resolved workspace
      format: 'compact',
      useEmbeddings: false,
      maxTokens: 1500,
      projectPath: process.env.WORKSPACE_FOLDER,
    });

    expect(res).toBeDefined();
    expect(res.success).toBe(true);
    expect(typeof res.compactedContent).toBe('string');
    expect(res.compactedContent.length).toBeGreaterThan(0);
  });

  it('Embeddings enabled (USE_LOCAL_EMBEDDINGS=true): runs without generating new embeddings', async () => {
    process.env.USE_LOCAL_EMBEDDINGS = 'true';
    delete process.env.OPENAI_API_KEY;
    delete process.env.AMBIANCE_API_KEY;

    const res = project.run({
      query: 'authentication and storage layers',
      format: 'enhanced',
      useEmbeddings: true,
      // Do not generate embeddings in tests (offline)
      generateEmbeddingsIfMissing: false,
      maxTokens: 1500,
      projectPath: project.root,
    });

    expect(res).toBeDefined();
    expect(res.success).toBe(true);
    expect(typeof res.compactedContent).toBe('string');
    expect(res.compactedContent.length).toBeGreaterThan(0);
    // embeddingsUsed may be false if no prior embeddings exist; do not assert true
  });

  it('OpenAI present (OPENAI_API_KEY set): local handler remains stable offline', async () => {
    delete process.env.USE_LOCAL_EMBEDDINGS;
    process.env.OPENAI_API_KEY = 'test-openai-key';
    delete process.env.AMBIANCE_API_KEY;

    const res = project.run({
      query: 'fallback behavior and provider selection',
      format: 'compact',
      useEmbeddings: false,
      maxTokens: 1200,
      projectPath: project.root,
    });

    expect(res).toBeDefined();
    expect(res.success).toBe(true);
  });

  it('Ambiance present (AMBIANCE_API_KEY set): local handler remains stable offline', async () => {
    delete process.env.USE_LOCAL_EMBEDDINGS;
    delete process.env.OPENAI_API_KEY;
    process.env.AMBIANCE_API_KEY = 'amb_test_key_123';

    const res = project.run({
      query: 'cloud integration capability selection',
      format: 'compact',
      useEmbeddings: false,
      maxTokens: 1200,
      projectPath: project.root,
    });

    expect(res).toBeDefined();
    expect(res.success).toBe(true);
  });
});
