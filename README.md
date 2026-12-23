# Ambiance CLI

Find definitions, trace callers and read the source behind a search result. Ambiance CLI runs locally and works without embeddings or an API key. Semantic retrieval is optional.

## Install

Use Node.js 22 or newer. The release checks cover Node.js 22 and 24 on Windows and Linux.

```bash
npm install -g @jackjackstudios/ambiance-cli@0.9.0
ambiance --version
```

For a one-off command, use `npx -y @jackjackstudios/ambiance-cli@0.9.0 --help`.

## What's new in 0.9.0

- Build a local JavaScript or TypeScript graph and follow definitions, callers and dependencies without embeddings.
- Give an agent a six-call exploration budget with fixed P0. Batch related reads and skip excerpts it has already seen.
- Check `lineEnding` on returned excerpts. Reads preserve LF, CRLF and mixed line endings. Use `ambiance explore prepare-edit` to preview replacements in the file's convention before your editor applies them. Mixed files require literal matches.

### `ambiance context` — Semantic code search

Ask a code question and get ranked source locations, key symbols, and configuration evidence.

![ambiance context demo](https://raw.githubusercontent.com/sbarron/AmbianceCLI/master/demo/context-scenario-c-demo.gif)

## Local code navigation

From the repository root, replace `createSession` with a symbol in your project.

```bash
ambiance graph build --project-path . --json
ambiance explore inspect --mode graph --query createSession --harness-id repair-1 --harness-mode fixed --project-path . --json
ambiance graph sync --project-path . --json
```

Build once and sync after editing files. Reuse the same harness ID for follow-ups and choose a new ID for the next task. Omit the ID for ordinary exploration. See the [local graph guide](docs/local-graphs.md) for graph coverage and automatic routing.

## Experimental local retrieval profile

The optional [Qwen local profile](docs/local-quality-profile.md) combines contextual embeddings, compact four-bit vector storage and BM25 fusion. It requires optional Python dependencies and cached model assets. In a checkout containing this implementation, select it with `--local-profile qwen3`; the normal mode remains `--local-profile default`.

## Install Agent Skill

To integrate Ambiance directly into your favorite AI environments, install the Ambiance Agent Skill:

```bash
ambiance skill install
```

By default, this will copy the skill definitions into the known configuration directories of `.claude`, `.gemini`, `.antigravity`, `.codex`, and `.cursor`.

## Quick Start

```bash
ambiance --help
ambiance doctor --json
ambiance skill verify --json
```

## More Demos

### `ambiance explore` — Agent-directed context

For a bounded repair, pass the same `--harness-id` on each call for that task.
The [exploration harness](docs/exploration-harness.md) batches source reads,
suppresses unchanged excerpts and reports remaining calls. Fixed P0 gives six
calls by default. Add `--harness-mode range` on the first call to recover
reads past EOF, or `--harness-mode adaptive` to include range recovery and
allow one extra lookup for a late gap under a cumulative response budget.
Use `--harness-mode assist` to keep P0's six calls and add a compact file
list and unique source lines when space permits. You can also
[list paths and preview exact replacements](docs/exploration-harness.md#file-inventory-and-edit-previews)
without a harness or embeddings. Neither action writes project files.

```bash
ambiance explore discover "cancel upload retry" --scope src --json --project-path <root>
ambiance explore read --ref '<returned ref>' --json --project-path <root>
ambiance explore follow --ref '<returned ref>' --relation dependencies --json --project-path <root>
ambiance explore search "<literal identifier>" --scope src --json --project-path <root>
```

The agent chooses each hop. Use `discover` for issue wording and `search` for an
exact string. If literal search returns no matches, reuse the words with
discovery and inspect its outcome and recovery suggestions. Read a relevant
target, refine using symbols observed in its source, and verify the caller's
imports before following another relationship. A result can be sufficient
after one call; continue only for named evidence gaps.

Batch independent discovery with `--queries '["upload retry","abortUpload"]'`
and selected reads with `--selections '[{"ref":"<first ref>"},{"ref":"<second ref>"}]'`.
Inspect each outcome for empty, delivered, deferred, or rejected evidence.
Sessions and target IDs remain supported alongside reusable refs. Changed source
invalidates old references. Static links are candidates, not proven execution
paths. Lexical discovery, literal search, reads, and following require no model
calls. Opt-in `--mode hybrid` uses a ready local embedding index and reports its
effective mode and index status. `maxTokens` bounds the shared JSON evidence;
MCP exposes the same API as `local_explore` and adds transport allowance.

#### Optional structured evidence

Use `evidence` when the host AI needs passages with their section headings,
table headers, units and dates. The host chooses which references to expand.

```bash
ambiance explore evidence "Which joint exceeded tolerance?" --scope reports --json
ambiance explore read --ref '<excerpt-ref>' --json
ambiance explore evidence "What limits file size?" --scope src --reranker ettin --json
ambiance explore follow --ref '<code-ref>' --relation definition --query MAX_FILE_BYTES --json
ambiance explore read --ref '<definition-ref>' --json
```

Use the same `--project-path` on every call. BM25 works standalone. To add local
Ettin, install the optional packages from `dist/src/local/ettin-requirements.txt` in
a Python 3.12 environment. Set `AMBIANCE_ETTIN_PYTHON` to its absolute executable
path and `AMBIANCE_ETTIN_MODEL_DIR` to a trusted local copy of
[`cross-encoder/ettin-reranker-32m-v1`](https://huggingface.co/cross-encoder/ettin-reranker-32m-v1/tree/b33e5ceb5110773ea9cf5e00c9bedc83a8c2afdd)
at revision `b33e5ceb5110773ea9cf5e00c9bedc83a8c2afdd`. Keep the pooling,
dense and normalization folders. The worker verifies the checkpoint and a score
pair, runs on CPU offline, and exits after each batch. Startup can take several
seconds. An unavailable or incompatible configured model raises an error.
Use `--reranker bm25` to explicitly skip Python.

Evidence scans eligible local text and code on demand. It ranks passages with
BM25, then optionally fuses the top 40 with Ettin using reciprocal ranks
(`k=60`). It requires no vector index or adviser account. The JSON response
includes `metadata.retrieval`, ranks, original source, SHA-256 hashes, context
lines and a `ref` to the enclosing section, symbol or range. Line numbers are
one-based and inclusive. Long lines have one-based UTF-16 `columns` with an
exclusive end. Form feeds at the start of a line separate extracted pages.
Markdown, text, RST, HTML and delimited files up to 2 MB are eligible in evidence
sessions. Convert PDFs to text first. Headings and table associations are
heuristic. Check the parent before attributing figures or inferring an absence.

Each call has its own `--max-tokens` budget estimated at four JSON characters
per token. A complete parent that exceeds it is deferred. Increase the budget
or read an explicit `--start-line` and `--end-line` inside the excerpt's parent.
`follow` returns both new `targets` and previously seen `known` references.
Definition matching covers local declarations and direct named imports in
TypeScript, JavaScript and Python. Inspect the source for ambiguous names,
re-exports, package resolution and dynamic imports.

#### Discovery scope

For a repair, try the issue title or a short description of the failing behavior.
To focus the first lookup on implementation files, run
`ambiance explore discover "cancel upload retry" --evidence-scope implementation --json`.
This skips common tests, fixtures, declarations, docs and examples before ranking.
It combines with `--scope` and works without an index. Omit the option on a later
lookup to find tests or check supporting evidence.

With `--mode hybrid --local-profile qwen3`, discovery uses the offline Qwen query
encoder for a compatible, current Qwen index. Check `effectiveMode`, `indexStatus`
and `indexReason` for fallback. Discovery never builds or repairs the index.

Exploration saves sessions in `exploration/sessions.sqlite` under `AMBIANCE_HOME`
(default `~/.ambiance`). After an interruption, retry the same session ID or
reference. The first successful call on an older session imports its saved JSON.
Use the updated runtime in each client that shares a session so all clients see
subsequent changes.

### `ambiance handoff` — Portable agent continuity

Discover locally retained Codex and Claude sessions by numbered provider title, or search normalized
conversation text with local BM25 ranking. Then create a compact, evidence-linked handoff that
reconciles the selected conversation with the repository's current state.

```bash
ambiance handoff list --all-projects --limit 10
ambiance handoff search "Temporal cancellation" --all-projects --limit 10
ambiance handoff create 2 --compact
ambiance handoff create --session-id <session-id> --compact --all-projects
ambiance handoff evidence <handoff-id> --tests --json
```

Handoffs are stored outside the repository under `~/.ambiance/handoffs` by default. Source
transcripts are read-only and are copied only when `--include-transcript` is explicitly supplied.
Search uses a redacted, reasoning-free incremental FTS cache under `~/.ambiance/cache`.
Handoff creation does not create, refresh, or query the project embedding index. If the result warns
that symbol-level code evidence was unavailable, use its referenced files and exact identifiers in
one bounded `ambiance context --no-embeddings --format index` query.

### `ambiance hints` — Instant project orientation

One command gives any agent or developer a full orientation to an unfamiliar codebase: architecture patterns, key folders, entry points, and top functions.

![ambiance hints demo](https://raw.githubusercontent.com/sbarron/AmbianceCLI/master/demo/hints-scenario-d-demo.gif)

### `ambiance summary` — File complexity at a glance

Instantly surfaces cyclomatic complexity, symbol counts, and architectural patterns so you know which files need attention.

![ambiance summary demo](https://raw.githubusercontent.com/sbarron/AmbianceCLI/master/demo/filesummary-scenario-b-demo.gif)

### `ambiance grep` — AST-aware pattern matching

Finds exact function invocations, not comments or string matches. Compared here against standard text grep on the same codebase.

![ambiance grep demo](https://raw.githubusercontent.com/sbarron/AmbianceCLI/master/demo/astgrep-scenario-a-comparison.gif)

### `ambiance debug` — Log-to-code tracing

Paste a log line and get back the relevant source locations, stack context, and suggested fix targets.

![ambiance debug demo](https://raw.githubusercontent.com/sbarron/AmbianceCLI/master/demo/debug-scenario-e-demo.gif)

## CLI Commands

All commands support JSON mode via `--json`.

- `ambiance context "<query>" --json --project-path <path>`
- `ambiance hints --json --project-path <path>`
- `ambiance summary <file> --json`
- `ambiance manifest --json --project-path <path>` - **NEW**: Project-wide function listing
- `ambiance debug "<log text>" --json --project-path <path>`
- `ambiance grep "<ast pattern>" --json --project-path <path>`
- `ambiance frontend --json --project-path <path>`
- `ambiance embeddings <action> --json --project-path <path>`
- `ambiance packs <create|list|get|delete|template|ui> --json`
- `ambiance handoff [list|search|create|show|evidence] --json`
- `ambiance compare --prompt "<prompt>" --json`

## Agent Skill Workflows

Ambiance ships versioned skill templates in `skills/ambiance`.

- Validate templates: `ambiance skill verify --json`
- Workflow docs and examples: `skills/ambiance/README.md`
- Workflow files: `skills/ambiance/workflows/*.json`

## Migration from MCP

MCP remains available as a compatibility path, but CLI is now the primary interface.

- Bridge command: `ambiance migrate mcp-map --json`

[Ambiance MCP 0.6.0](https://www.npmjs.com/package/@jackjackstudios/ambiance-mcp) installs CLI 0.9.0 as its runtime dependency and uses the supported `@jackjackstudios/ambiance-cli/runtime` export.
The CLI handles retrieval and indexing. MCP handles protocol schemas and response limits.
See the [paired MCP evaluation](docs/mcp-interface-evaluation-2026-11-15.md) for
retrieval parity, local embedding maintenance, and the bounded interface-choice pilot.

```js
const { executeRuntime } = require('@jackjackstudios/ambiance-cli/runtime');
const context = await executeRuntime('context', {
  projectPath: '/absolute/project',
  query: 'resolveSessionSelection',
  format: 'index',
  maxTokens: 1200,
  useEmbeddings: false,
});
```

Importing this export does not start the CLI, register signal handlers, probe providers,
or load embedding models. Operations load their implementation on demand. Pass
`{ signal: abortController.signal }` as the third argument to stop waiting for a request;
work already running may finish. The API does not change the process working directory
or environment per request. Context requests coalesce only when every input matches.

## Notes for Automation

- Prefer `--json` for machine parsing.
- Non-zero exit codes are returned for usage/runtime failures.
- Use explicit `--project-path` for deterministic runs.

Local embedding refreshes reuse unchanged inference inputs and group batches by length.
See [local embedding refresh](docs/local-embedding-efficiency.md) for cache compatibility and rebuild limits.

## Development

```bash
npm run build
npm run verify:skills
npm test
```

## License

MIT. See `LICENSE`.
