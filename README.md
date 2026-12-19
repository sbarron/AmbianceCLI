# Ambiance CLI

CLI-first code evidence for agent workflows. Build context incrementally with agent-selected search, source reads, and relationship expansion; use semantic discovery when the implementation vocabulary is unknown.

### `ambiance context` — Semantic code search

Ask a code question and get ranked source locations, key symbols, and configuration evidence.

![ambiance context demo](https://raw.githubusercontent.com/sbarron/AmbianceCLI/master/demo/context-scenario-c-demo.gif)

## What's new in 0.8.0-rc.5

The optional Qwen profile now uses Ambiance Vector 0.5.0 by default on Node 22.12 or later. Existing SQLite indexes open directly. Older Node versions and installations without Vector use the legacy scorer. Set `AMBIANCE_QWEN_SEARCH=legacy` to select it explicitly. See the [profile guide](docs/local-quality-profile.md) for compatibility and rollback.

## Earlier 0.7.0 update

This release adds multi-term discovery, batched searches and reads, reusable
source references, and numbered source for AI advice. Discovery starts with
lexical search. Hybrid discovery uses an existing ready local index and
reports when it falls back to lexical search.

## Optional Qwen profile for larger codebases

Ambiance CLI uses its lightweight MiniLM local profile by default. For larger
codebases, try **Qwen3-Embedding-0.6B plus BM25** when you need to find
behavior across modules using issue wording. Ambiance MCP uses
this profile by default for semantic context.

Prepare Python, PyTorch and the local model
cache using the [Qwen setup guide](docs/local-quality-profile.md), then run
from your project directory:

```bash
ambiance context "How are duplicate uploads handled?" --local-profile qwen3
```

The first lookup can build a separate Qwen index. Set
`AMBIANCE_LOCAL_PROFILE=qwen3` in your environment to opt in for a session,
or use `--local-profile default` to select MiniLM explicitly.

## Earlier 0.6.0 update

- Reduce local embedding work by deduplicating cold inputs and reusing unchanged vectors.
- Keep indexes current across file additions, renames and deletions; recover interrupted writes and report inference failures.
- Fix project-relative imports and summary paths, plus watcher retries and shutdown cleanup.

## Install

Requires Node.js 22 or newer. Use a patched Node.js 22 or 24 LTS release.

```bash
npm install -g @jackjackstudios/ambiance-cli@latest
```

### Install Agent Skill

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

`context` and `explore discover` focus short symbol lookups automatically.
For example, `ambiance explore discover "Where is parseBody defined?" --project-path .`
searches for `parseBody`. In a batch, each request is prepared separately.
Add `--query-mode verbatim` to either command to disable preparation. The default
is `auto`. Questions with extra constraints retain their wording. Literal
`explore search`, reads and follow operations are unchanged.

For issue reports in Python and other scopes without JavaScript or TypeScript,
`discover` ranks the scoped files by the rarity and frequency of
the requested terms and by matches in paths. It returns a representative location
per file, so five calls to one helper cannot consume five results. Use a returned
reference with `read` to check the implementation. Python locations use the
installed Tree-sitter grammar, including decorated methods. The CLI does not
run the project's Python code. A parser failure leaves source ranges available.
Scopes containing JavaScript or TypeScript keep declaration-based ranking to
avoid replacing named functions with matching comments or imports.

On a new single lexical issue lookup, a clear lead can include a ready-to-use
`nextAction` with `action: "read"` and the first target's `ref`. The top file
must contain at least two distinct search terms and score at least 1.5 times
the runner-up, if present. Use this as a starting point. The ranking alone
cannot establish which file needs a fix. No file content is returned until
you ask to read it. A tight response budget can omit the suggestion.

For a quick first look, `inspect` ranks one query and returns source in a single
process. For example, run this from the project root.

```sh
ambiance explore inspect "Search for failed invoice validation" --project-path . --max-tokens 1000 --json
```

Read `evidence[0]` for the highest-ranked excerpt. The default is one result
and up to 12 complete lines. Use `--max-targets` (1–5) and `--max-lines`
(1–30 per result) to adjust those limits. The response budget is shared across
all hits. For a Python issue in a scope without JS or TS, inspection scores
nearby statements together and favors code in named functions and classes.
It can skip an import or docstring that matched first. The default preview
trims neighboring paragraphs in long bodies. Set `--max-lines` to request a
fixed window within the target and response budget. For a declaration the
excerpt starts at the definition.
Each hit carries the file, rank, hash, exact line range and a reference.
Use `ambiance explore read --ref <ref> --project-path . --json` for the full
target if needed. After editing a file, repeat inspection to get a current
reference. A line too large for the budget is deferred without cutting it.
Use `discover` for batch questions or a list of locations without source.

When a fresh, single-target lexical inspection returns `hasAlternative: true`
and the first excerpt gives you no usable answer, you can request one more
location. Use the first evidence item's ref. A successful second read
consumes the option, even if you ask again from another process.

```sh
ambiance explore alternative --ref <inspect-ref> --project-path . --max-lines 6 --max-tokens 650 --json
```

This returns at most six complete lines under a 650-token estimated budget.
It can try a separate passage in a strongly matched Python file or the next
ranked file. Reinspect after edits. No model runs inside the CLI, so the
caller decides whether to ask again. Skip the extra call for a grounded answer.

### Reuse one CLI process on Windows

Agents that control stdin and stdout can launch one process for a project.

```sh
ambiance explore stream --project-path . --json
```

Write one JSON object per line and read a single JSON response before the
next request. Close stdin to stop the process. For example, send
`{"action":"inspect","query":"Search for invoice validation","maxTokens":1000}`.
If needed, send `{"action":"alternative","ref":"<first evidence ref>"}`.
The stream supports lexical `inspect` and `alternative` only. The accepted
fields are `action`, `query`, `queryMode`, `ref`, `scope`, `maxLines` and
`maxTokens`. Each record is capped at 16 KiB. A rejected request returns
`success: false` and the stream remains ready for the next line. Source and
ignore rules are checked again on each request. No listener or background
process remains after the caller closes the pipe.

The CLI build bundles Babel analysis and file discovery with esbuild to reduce
the number of files opened on a cold launch. Native grammars stay external.
Bundled notices are included under `dist/src/core/compactor`.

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

MCP uses this package's supported `@jackjackstudios/ambiance-cli/runtime` export.
Retrieval and index improvements belong here; MCP owns protocol schemas and response limits.
See the [paired MCP evaluation](https://github.com/sbarron/AmbianceCLI/blob/master/docs/mcp-interface-evaluation-2026-11-15.md) for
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
See [local embedding refresh](https://github.com/sbarron/AmbianceCLI/blob/master/docs/local-embedding-efficiency.md) for cache compatibility and rebuild limits.

## Development

```bash
npm run build
npm run verify:skills
npm test
```

## License

MIT. See `LICENSE`.
