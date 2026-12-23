# Optional local Qwen retrieval profile

The experimental `qwen3` profile combines contextual Qwen3-Embedding-0.6B embeddings, 512-dimensional normalized vectors, binary `turbo4` storage, code-aware BM25 and reciprocal-rank fusion. Select the lightweight mode with `--local-profile default`.

## Use from this checkout

After building and preparing the optional local dependencies/assets:

```powershell
npm run build
node dist/src/cli.js embeddings create --local-profile qwen3 --project-path "D:\path\to\project" --force true --json
node dist/src/cli.js context "How does this operation handle a denied request?" --local-profile qwen3 --project-path "D:\path\to\project" --max-tokens 6000 --json
```

For a long-lived runtime or MCP adapter using this runtime, set `AMBIANCE_LOCAL_PROFILE=qwen3` and `USE_LOCAL_EMBEDDINGS=true` before starting the process. The CLI enables local embeddings by default; direct runtime callers must enable them explicitly. One encoder is shared **within a Node process**. Independent CLI invocations or MCP processes have separate workers. Choose the profile at process startup.

The compact version-2 response contains numbered current source lines and line-based `jumpTargets`. It omits duplicate `compactedContent` and `byFile` source fields. The `o200k_base` budget covers the complete pretty-printed JSON, including metadata and locations; `metadata.budget` reports its counter and scope. These are not Claude-token counts. The default budget remains 3000; use 6000 for tasks needing more evidence.

## Optional Python environment

This machine already has the required dependencies and cached model. Other machines need a compatible Python environment. Install a PyTorch build suitable for your CPU/CUDA platform, then the optional requirements:

```powershell
python -m pip install -r src/local/qwen-requirements.txt
```

The requirements and worker are also bundled under `dist/src/local/`. Set `AMBIANCE_PYTHON` to the chosen Python executable if it is not `python` on PATH. The development environment used Python 3.12, PyTorch 2.12.1+cu126, Transformers 5.3 and tiktoken 0.8.

Initial asset preparation needs a network connection. Run these deliberately during setup using the same Python environment:

```powershell
python -c "from huggingface_hub import snapshot_download; snapshot_download('Qwen/Qwen3-Embedding-0.6B', revision='c54f2e6e80b2d7b7de06f51cec4959f6b3e03418', allow_patterns=['*.json', '*.safetensors', '*.txt', '*.model'])"
python -c "import tiktoken; tiktoken.get_encoding('o200k_base')"
```

The worker refuses downloads and outbound socket connections. A missing checkpoint, dependency or vocabulary produces an error rather than a cloud request or a different embedding model. `HF_HOME`, `HF_HUB_CACHE` and `TIKTOKEN_CACHE_DIR` can select existing caches. The source vocabulary cache is validated before tiktoken is loaded.

`AMBIANCE_QWEN_DEVICE` accepts `auto`, `cuda` or `cpu`. Auto selects CUDA when available, otherwise CPU. CUDA uses float16; CPU uses float32 and needs more weight memory. macOS CPU use has not been benchmarked here; this iteration has no MPS/MLX backend.

## Index isolation and updates

The profile uses a separate database beneath the selected storage root:

The UTF-8 transport revision uses input identity `contextual-o200k256-overlap4-v2-utf8`. Python pipes explicitly use UTF-8 on Windows. This changes the profile fingerprint and database directory so vectors produced before that transport correction are not reused. Rebuild the selected profile; prior databases remain available for inspecting earlier runs.

```text
<storage-root>/profiles/qwen3-<identity>/embeddings.db
```

`LOCAL_STORAGE_PATH` changes that root. Identity includes the pinned model revision, document format, pooling, dimensions, normalization, query instruction, codec and rotation seed. Existing default indexes are not converted or deleted by profile selection. This profile requires turbo4 and seed 42; incompatible explicit codec overrides are rejected.

Documents use 256-o200k-token source windows with four-line overlap, plus deterministic language, path, enclosing-signature and import metadata. Tests are eligible in this profile. Existing project ignore files and generated/dependency exclusions still apply. Index building and freshness scans share the discovery policy.

File replacements generate vectors before committing source metadata and embeddings in one SQLite transaction. A failed write rolls back the file's previous evidence and freshness stamp. Exact inference inputs and already-compressed vectors can be reused after edits. Renames and deletions are reconciled by the existing freshness scan. Returned intervals are checked against current disk source; stale or unavailable chunks are skipped.

BM25 caches contain terms/postings rather than duplicate source/vector objects. Their identity changes with chunk IDs, paths and source hashes, and four entries are retained. The encoder serializes concurrent requests, uses document batches of eight, and unloads after 60 idle seconds. CLI completion disposes of its worker. Requests have a 90-second default deadline; `AMBIANCE_QWEN_TIMEOUT_MS` can adjust it within 1-300 seconds.

Idle residency is configurable with `AMBIANCE_QWEN_IDLE_MS`: an integer from 0 to
3600000. The CLI retains its 60000 ms default; 0 keeps the worker resident until
explicit disposal or host shutdown. The Qwen-default MCP adapter selects 300000 ms
when no idle value is provided. MCP defaults are applied by the adapter, so a plain
CLI invocation still uses the lightweight profile. Both interfaces retain lazy model
loading, and separate server processes still have separate workers.

## Memory and evaluation limits

Vector compression does not compress encoder weights. Qwen still needs approximately 1.19 GB of 16-bit weights on CUDA, plus working memory. The research backend observed about 1.23 GB allocated GPU memory for queries and 1.93 GB for a 16-document batch. This implementation uses smaller batches and disables unused attention caches; remeasure the actual backend alongside your coding model before choosing deployment concurrency.

The preceding development screen found complete source evidence for 16/17 questions with this representation at a 4K **source** budget. That is not a coding-task success rate and is not directly comparable to this implementation's complete JSON budget. Native/ONNX inference, encoder weight quantization, larger fresh repositories, cross-process sharing and complete local-versus-cloud coding tasks remain evaluation work.

The real-CLI acceptance runner is `scripts/research/retrieval-experiments/qwen_implementation_acceptance.py`. It uses disposable databases and an outbound-network denial guard to check creation, strict JSON budgets, test evidence, edits, renames/deletions, and invalid/disabled profile behavior. Set a new `AMBIANCE_ACCEPTANCE_SUFFIX` for a new cohort. Earlier interrupted and failed attempts remain separate.
