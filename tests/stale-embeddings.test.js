const mockGlobby = jest.fn();
const { EMBEDDING_CHUNK_LAYOUT_VERSION } = require('../src/local/embeddingDefaults');
const mockStorage = {
  listProjectFilesForSync: jest.fn(),
  close: jest.fn(),
};

jest.mock('fs');

jest.mock('../src/runtime/utils/pathUtils', () => ({
  validateAndResolvePath: jest.fn(input => input),
}));

jest.mock('../src/local/projectIdentifier', () => ({
  ProjectIdentifier: {
    getInstance: jest.fn(() => ({
      identifyProject: jest.fn(async () => ({
        id: 'project-1',
        workspaceRoot: 'C:\\project',
      })),
    })),
  },
  loadIgnorePatterns: jest.fn(async () => []),
}));

jest.mock('../src/local/embeddingStorage', () => ({
  LocalEmbeddingStorage: jest.fn(() => mockStorage),
}));

jest.mock('../src/runtime/utils/esmImport', () => ({
  importEsm: jest.fn(async () => ({ globby: mockGlobby })),
}));

describe('embedding stale checks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.USE_LOCAL_EMBEDDINGS = 'true';
    require('fs').readFileSync.mockReturnValue('export const source = true;');
  });

  test('reports newly discovered indexable files as pending embedding updates', async () => {
    const fs = require('fs');
    fs.existsSync.mockReturnValue(true);
    fs.statSync.mockImplementation(filePath => ({
      size: filePath.includes('new.ts') ? 50 : 100,
      mtime: filePath.includes('index.ts')
        ? new Date('2026-02-01T00:00:00.000Z')
        : new Date('2026-03-01T00:00:00.000Z'),
      isFile: () => true,
      isDirectory: () => false,
    }));

    mockGlobby.mockResolvedValue([
      'src/index.ts',
      'src/new.ts',
      'src/index.test.ts',
      'dist/ignored.ts',
    ]);
    mockStorage.listProjectFilesForSync.mockResolvedValue([
      {
        id: 'file-index',
        hasChunks: true,
        projectId: 'project-1',
        path: 'src/index.ts',
        hash: 'hash',
        chunkLayoutVersion: EMBEDDING_CHUNK_LAYOUT_VERSION,
        lastModified: new Date('2026-01-01T00:00:00.000Z'),
        fileSize: 100,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const { checkStaleFiles } = require('../src/runtime/embeddings/manageEmbeddings');

    const result = await checkStaleFiles({
      projectPath: 'C:\\project',
      autoUpdate: false,
    });

    expect(result.staleCount).toBe(1);
    expect(result.newCount).toBe(1);
    expect(result.newFiles[0].filePath.replace(/\\/g, '/')).toBe('src/new.ts');
    expect(result.newFiles.map(file => file.filePath.replace(/\\/g, '/'))).not.toContain(
      'src/index.test.ts'
    );
    expect(result.newFiles.map(file => file.filePath.replace(/\\/g, '/'))).not.toContain(
      'dist/ignored.ts'
    );
  });

  test('reports tracked files with zero chunks as incomplete', async () => {
    const fs = require('fs');
    fs.existsSync.mockReturnValue(true);
    fs.statSync.mockReturnValue({
      size: 100,
      mtime: new Date('2026-01-01T00:00:00.000Z'),
      isFile: () => true,
      isDirectory: () => false,
    });
    mockGlobby.mockResolvedValue(['src/index.ts']);
    mockStorage.listProjectFilesForSync.mockResolvedValue([
      {
        id: 'file-index',
        hasChunks: false,
        projectId: 'project-1',
        path: 'src/index.ts',
        hash: 'hash',
        chunkLayoutVersion: EMBEDDING_CHUNK_LAYOUT_VERSION,
        lastModified: new Date('2026-01-01T00:00:00.000Z'),
        fileSize: 100,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const { checkStaleFiles } = require('../src/runtime/embeddings/manageEmbeddings');
    const result = await checkStaleFiles({
      projectPath: 'C:\\project',
      autoUpdate: false,
    });

    expect(result.staleCount).toBe(0);
    expect(result.newCount).toBe(0);
    expect(result.incompleteCount).toBe(1);
    expect(result.incompleteFiles[0]).toMatchObject({
      filePath: 'src/index.ts',
      reason: 'Tracked file has zero embedding chunks',
    });
  });
  test('marks unchanged legacy layouts stale even when embedding chunks exist', async () => {
    const fs = require('fs');
    const time = new Date('2026-01-01T00:00:00.000Z');
    fs.existsSync.mockReturnValue(true);
    fs.statSync.mockReturnValue({
      size: 100,
      mtime: time,
      isFile: () => true,
      isDirectory: () => false,
    });
    mockGlobby.mockResolvedValue(['src/index.ts']);
    mockStorage.listProjectFilesForSync.mockResolvedValue([
      {
        id: 'file-index',
        hasChunks: true,
        projectId: 'project-1',
        path: 'src/index.ts',
        hash: 'hash',
        lastModified: time,
        fileSize: 100,
        chunkLayoutVersion: 1,
        createdAt: time,
        updatedAt: time,
      },
    ]);
    const { checkStaleFiles } = require('../src/runtime/embeddings/manageEmbeddings');
    const result = await checkStaleFiles({ projectPath: 'C:\\project', autoUpdate: false });
    expect(result.staleCount).toBe(1);
    expect(result.newCount).toBe(0);
    expect(result.incompleteCount).toBe(0);
  });

  test('does not endlessly repair a tracked BOM-only or whitespace-only file', async () => {
    const fs = require('fs');
    const time = new Date('2026-01-01T00:00:00.000Z');
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue('\uFEFF\n \t');
    fs.statSync.mockReturnValue({
      size: 7,
      mtime: time,
      isFile: () => true,
      isDirectory: () => false,
    });
    mockGlobby.mockResolvedValue(['pkg/__init__.py']);
    mockStorage.listProjectFilesForSync.mockResolvedValue([
      {
        id: 'empty-file',
        projectId: 'project-1',
        path: 'pkg/__init__.py',
        hash: 'hash',
        fileSize: 7,
        lastModified: time,
        chunkLayoutVersion: EMBEDDING_CHUNK_LAYOUT_VERSION,
      },
    ]);
    const { checkStaleFiles } = require('../src/runtime/embeddings/manageEmbeddings');
    const result = await checkStaleFiles({ projectPath: 'C:\\project', autoUpdate: false });
    expect(result.staleCount).toBe(0);
    expect(result.newCount).toBe(0);
    expect(result.incompleteCount).toBe(0);
  });

  test('Qwen checks changed bytes even when size and modification time are restored', async () => {
    const fs = require('fs');
    const original = process.env.AMBIANCE_LOCAL_PROFILE;
    process.env.AMBIANCE_LOCAL_PROFILE = 'qwen3';
    try {
      const time = new Date('2026-01-01');
      const body = 'export const n = 1;';
      const hash = require('crypto').createHash('sha256').update(body).digest('hex');
      fs.statSync.mockReturnValue({ size: body.length, mtime: time });
      mockGlobby.mockResolvedValue(['src/index.ts']);
      mockStorage.listProjectFilesForSync.mockResolvedValue([
        {
          id: 'index',
          path: 'src/index.ts',
          hasChunks: true,
          hash,
          fileSize: body.length,
          lastModified: time,
          chunkLayoutVersion: EMBEDDING_CHUNK_LAYOUT_VERSION,
        },
      ]);
      const { checkStaleFiles } = require('../src/runtime/embeddings/manageEmbeddings');
      const scan = () => checkStaleFiles({ projectPath: 'C:\\project', autoUpdate: false });
      fs.readFileSync.mockReturnValue(body);
      expect((await scan()).staleCount).toBe(0);
      fs.readFileSync.mockReturnValue('export const n = 2;');
      expect((await scan()).staleCount).toBe(1);
      mockGlobby.mockResolvedValue([]);
      fs.statSync.mockReturnValue(undefined);
      expect((await scan()).missingCount).toBe(1);
      expect(mockStorage.close).toHaveBeenCalledTimes(3);
    } finally {
      if (original === undefined) delete process.env.AMBIANCE_LOCAL_PROFILE;
      else process.env.AMBIANCE_LOCAL_PROFILE = original;
    }
  });
});
