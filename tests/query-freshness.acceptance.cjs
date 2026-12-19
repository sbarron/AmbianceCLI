// Run after build with node --test tests/query-freshness.acceptance.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('a prepared query cannot bypass a fresh compatibility check', async t => {
  const env = { ...process.env };
  process.env.AMBIANCE_LOCAL_PROFILE = 'qwen3';
  process.env.USE_LOCAL_EMBEDDINGS = 'true';
  delete process.env.AMBIANCE_QWEN_OVERLAP;
  const { QwenEmbeddingProvider } = require('../dist/src/local/qwenEmbeddingProvider');
  const { LocalEmbeddingGenerator } = require('../dist/src/local/embeddingGenerator');
  const provider = new QwenEmbeddingProvider();
  t.after(async () => {
    await provider.dispose();
    process.env = env;
  });

  const calls = [];
  let compatible = true;
  const generator = new LocalEmbeddingGenerator({
    async validateEmbeddingCompatibility(project) {
      calls.push('validate ' + project);
      return { compatible };
    },
  });
  generator.localProvider = provider;
  t.mock.method(provider, 'generateQueryEmbedding', async text => {
    calls.push('encode ' + text);
    if (text === 'broken') throw new Error('encoder unavailable');
    return { embedding: [text.length] };
  });

  assert.equal(generator.prepareQualityQuery('cold'), undefined);
  t.mock.getter(provider, 'isWarm', () => true);
  const prepared = generator.prepareQualityQuery('hello');
  assert.deepEqual(calls, ['encode hello']);
  compatible = false;
  await assert.rejects(
    generator.generateQueryEmbedding('hello', 'edited', prepared),
    /incompatible/
  );
  compatible = true;
  assert.deepEqual(await generator.generateQueryEmbedding('hello', 'ok', prepared), [5]);
  assert.deepEqual(await generator.generateQueryEmbedding('other text', 'ok', prepared), [10]);
  assert.deepEqual(calls, [
    'encode hello',
    'validate edited',
    'validate ok',
    'validate ok',
    'encode other text',
  ]);

  const failed = generator.prepareQualityQuery('broken');
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(
    generator.generateQueryEmbedding('broken', 'ok', failed),
    /encoder unavailable/
  );
  process.env.AMBIANCE_QWEN_OVERLAP = '0';
  assert.equal(generator.prepareQualityQuery('serialized'), undefined);
});

test('only CPU queries opt into a different thread count', () => {
  const { execFileSync } = require('node:child_process');
  const worker = require('node:path').resolve(__dirname, '../dist/src/local/qwen_worker.py');
  execFileSync(
    process.env.AMBIANCE_PYTHON || 'python',
    [
      '-B',
      '-c',
      `
import os, runpy, sys
threads = runpy.run_path(sys.argv[1])['encoder_threads']
key = 'AMBIANCE_QWEN_QUERY_THREADS'
os.environ.pop(key, None)
assert threads(True, 'cpu') == 4
for n in [1, 4, 6, 16]:
    os.environ[key] = str(n)
    assert threads(True, 'cpu') == n
    assert threads(False, 'cpu') == threads(True, 'cuda') == 4
for invalid in ['', '0', '-1', '17', '1.5', 'many']:
    os.environ[key] = invalid
    try:
        threads(True, 'cpu')
    except ValueError as error:
        assert key in str(error)
    else:
        raise AssertionError(invalid)
`,
      worker,
    ],
    { input: '', windowsHide: true }
  );
});
