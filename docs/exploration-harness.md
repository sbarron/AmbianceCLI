# Bounded exploration for repairs

Use a fresh task ID when you want a bounded investigation. Keep that ID and the project root fixed until the task ends. CLI and MCP share the same runtime and task state when they use the same Ambiance home. The mode is opt-in. See the [original Luna High study](luna-p0-benchmark.md) and the [fixed, range and adaptive comparison](adaptive-exploration-benchmark.md).

## Choose a policy

Use `--harness-mode` on the CLI or `harnessMode` in MCP. Both require a task ID and the v2 exploration harness. The first dispatched request pins the policy. Follow-ups may omit the mode or repeat it. An existing P0 task stays fixed. Use a fresh ID when changing policies.

| Mode | Maximum calls | Behavior |
| --- | ---: | --- |
| `fixed` (default P0) | 6 | Reject a line range extending past EOF. |
| `range` | 6 | For direct file reads with a valid start, shorten the requested end to the file length. |
| `adaptive` | 7 | Include range recovery, suggest focused retries and allow one extra lookup for a new gap on call five or six. |
| `assist` | 6 | Keep fixed P0 range behavior and add file paths and unique lines to existing source responses when space permits. |

For example, requesting lines 10–60 of a 42-line file in range or adaptive mode reads lines 10–42. The response includes `rangeRecoveries: [{ index: 0, requestedEnd: 60, actualEnd: 42 }]`. The zero-based index identifies the selection, or zero for a single read. The file length follows the reader's line splitting, including a final empty line after a trailing newline. Check `results`, `evidence` and `alreadyDelivered` for delivery. An adjusted range can still exceed the available response budget. Invalid starts, reversed ranges, symbol constraints, reference limits, freshness checks and project boundaries still apply.

Adaptive mode checks for an empty lookup or a failed or deferred read selection. It suggests a new lead or lists missing selection indexes, keeping the caller's original scope intact. A repeated miss with the same arguments and a different token allowance cannot earn an extension. A successful repeat or an already delivered read does not earn one either. A task with an extension reports `harness.recovery: true`. The seventh dispatch is capped at 2,000 estimated tokens.

An adaptive task has a cumulative allowance of 24,000 estimated tokens, the equivalent of six default responses. The runtime charges the serialized response length divided by four, rounded up per answer, including guidance and automatic reads. When less than the minimum 256 tokens remain, retrieval stops early. Actual model usage also includes prompts, history, reasoning, tool wrappers, shell output and generated text.

## From the CLI

Run from the project directory. In PowerShell the following searches for two names in one request and reads two specific regions if they are still needed. Replace the paths and symbols with names from your source.

```powershell
$task = [guid]::NewGuid().ToString()
ambiance explore search --queries '["startUpload","cancelUpload"]' --harness-id $task --harness-mode adaptive --json --project-path .
ambiance explore read --selections '[{"filePath":"src/upload.ts","startLine":20,"endLine":45},{"filePath":"src/queue.ts","symbol":"enqueue"}]' --harness-id $task --json --project-path .
```

If a local graph is ready, start with `ambiance explore inspect --mode auto --query "cancel a pending upload" --harness-id $task --json --project-path .`. For a strictly model-free run set `USE_LOCAL_EMBEDDINGS=false` in the process environment and avoid hybrid mode. A task ID does not select a model or build an index.

## From MCP

Use the same ID for subsequent `local_explore` calls. The adapter checks for the matching CLI runtime capability before enabling the feature.

```json
{
  "action": "search",
  "harnessId": "upload-repair-153",
  "harnessMode": "adaptive",
  "projectPath": "/absolute/project",
  "queries": ["startUpload", "cancelUpload"],
  "maxTokens": 4000
}
```

Use `query` for one literal or `queries` for up to ten. Single-query graph routing uses `mode: "auto"` for inspect or discover. A batch read takes one to ten selections. Use one locator per selection, such as a ref or a project-relative file with a symbol or line range. All refs in a single read must share their source session. The task ID is independent of a source session.

## File inventory and edit previews

Use the standalone actions for a specific gap or opt into `assist` on a fresh task. Both actions work without a graph or embeddings. When a task ID is supplied, each explicit action uses one dispatch. The optional hints in ordinary responses use no additional dispatches.

```powershell
ambiance explore inventory --scope src --query upload --max-targets 12 --json --project-path .
ambiance explore prepare-edit --edits '[{"filePath":"src/upload.ts","startLine":20,"endLine":22},{"filePath":"src/queue.ts","old":"maxRetries = 2","new":"maxRetries = 3"}]' --json --project-path .
```

`inventory` lists sorted, project-relative paths. The optional query is a case-insensitive path fragment. Use `--evidence-scope implementation` for implementation files only. Follow `inventory.nextOffset` with `--offset` (zero-based) until null. Each live scan uses discovery exclusions and the 200,000-byte file limit. Check `metadata.discoveryLimited` before interpreting `inventory.total` as exhaustive. A page defaults to 30 paths and accepts 1–50, subject to response size.

`assist` can include a one-time list of up to 12 paths and `evidence[].editAnchor` for up to three files per response. The anchor is a line matched against the live file and unique as a substring. Check that the line is relevant to your fix. The list and anchors use space left after source evidence. For a worked comparison see the [multi-file benchmark](assist-multifile-benchmark.md).

### Exact source text on Windows

CLI and MCP return the original line breaks in exploration excerpts. The lineEnding field describes the source file as CRLF, LF, mixed or none. In JSON edits, use \r\n for CRLF and \n for LF. Copy mixed excerpts literally. No platform default is assumed.

For files with one line-ending convention, prepareEdit adapts real newline characters in both old and new before checking uniqueness. It returns text that can be matched directly against the file. A mixed file or one with no newline keeps the supplied text unchanged. Hashes always cover the original source. Use the returned old and new strings verbatim and avoid text-mode conversions during application.

For MCP, use `local_explore` with a runtime advertising `editAssistance: 1`. The following calls illustrate an assisted search and a read-only preview in the same task.

```json
{"action":"search","query":"maxRetries","harnessId":"retry-155","harnessMode":"assist"}
```

```json
{"action":"prepareEdit","harnessId":"retry-155","edits":[{"filePath":"src/queue.ts","old":"maxRetries = 2","new":"maxRetries = 3"}]}
```

Pass 1–10 edits, each with an eligible relative `filePath` and either a unique exact `old` string or a one-based inclusive line range. Ranges preserve indentation and interior line endings and omit the final line break. The result includes each file's SHA-256 text `hash`, lines and exact text. Supply it as `expectedHash` on a subsequent preview to catch changes. Missing, ambiguous, unchanged, overlapping, stale or oversized replacements fail the batch. Omit `new` to extract text or use an empty string to preview deletion. `ready` means every replacement was supplied and passed the text checks. Review and apply with your editor, then test the result. A preview never writes to the project or verifies program behavior.

## Response and limits

- Check `harness.remaining` and `harness.guidance` before asking for more source and stop once the edit is grounded. When `harness.exhausted` is true, use the evidence already available. Further requests for that ID return guidance without source retrieval. This budget applies to Ambiance only. The host controls shell access and total model usage.
- The runtime validates query forms, batch sizes, locators and limits before task dispatch. After dispatch, backend errors also consume a call. A rejected request can still consume model tokens. Serialize calls for a given task. A concurrent write conflict returns an error to prevent losing state.
- Search, discover and inspect can request up to three additional source selections in one internal batch when the response budget is at least 1,000 tokens. `harness.batchedReads` counts requested selections. Large, stale or deferred targets may require a narrower read. Additional excerpts share the original response limit.
- Already delivered ranges are identified in `alreadyDelivered` and counted by `harness.omitted`. A selected range with changed text is eligible again. A stale reference must be rediscovered. Source permissions and freshness checks still run. The runtime omits redundant output and does not eliminate all disk reads.
- The per-project task key is derived from the canonical root and a caller-supplied ID of 1–80 letters, digits, underscores or hyphens. The ledger under `AMBIANCE_HOME/exploration/tasks` stores the policy, counters, recovery state and fingerprints of misses and delivered lines. It stores no raw source. Use a new ID for a new task or a fresh context that cannot see previous excerpts.
- Ordinary calls without a task ID keep their existing budget and replay behavior. Literal search also accepts a batch of queries without a task ID on matching builds.
