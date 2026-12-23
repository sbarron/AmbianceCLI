# Where P0 MCP spent the extra 105 seconds

Both MCP versions repaired **7 of 7 issues** in the [Luna High benchmark](luna-p0-benchmark.md) with embeddings disabled. P0 used **41.37% fewer total tokens** and took **12.71% longer** than previous MCP. Shell commands account for the largest change in recorded time. One Vue issue accounts for 87.8% of the net slowdown.

## Time by activity

| Seven repairs | Previous MCP | P0 MCP | Change |
| --- | ---: | ---: | ---: |
| MCP bridge, including first-call startup | 22.04 s | 18.23 s | −3.81 s |
| Shell command execution | 0.00 s | 123.75 s | +123.75 s |
| Remaining elapsed time | 803.03 s | 787.94 s | −15.08 s |
| Total elapsed | 825.07 s | 929.93 s | +104.86 s |
| Total tokens | 2,555,010 | 1,497,913 | −1,057,097 |

The bridge handled 80 calls before P0 and 37 with P0. The median call rose from 171 to 233 ms. First calls across seven sessions took 9.82 and 10.63 seconds respectively. Subsequent calls together fell from 12.22 to 7.60 seconds. P0 batches more work into fewer calls.

All 15 shell commands completed successfully, averaging 8.25 seconds each. Native Luna averaged 8.55 seconds across 39 shell commands on this host. The traces do not isolate shell startup from individual searches and file reads.

| Issue | Previous seconds | P0 seconds | Delta | Shell seconds | Commands before / after exhaustion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Immutable.js 2005 | 105.06 | 115.60 | +10.54 | 20.17 | 3 / 0 |
| Immutable.js 2006 | 68.30 | 51.99 | −16.32 | 0 | 0 / 0 |
| Preact 3345 | 139.83 | 126.18 | −13.65 | 0 | 0 / 0 |
| Preact 3739 | 38.18 | 44.12 | +5.94 | 0 | 0 / 0 |
| Preact 4245 | 121.19 | 119.18 | −2.02 | 17.60 | 2 / 0 |
| Vue 11589 | 105.70 | 134.00 | +28.30 | 11.90 | 1 / 0 |
| Vue 11739 | 246.79 | 338.87 | +92.07 | 74.08 | 1 / 8 |

Without Vue 11739, the other six took 578.27 seconds before P0 and 591.06 seconds with P0, a 2.21% increase. P0 saved 17.2% of total tokens on those six. All seven count in the headline comparison.

## What preceded the switch to shell

Every session that used shell first switched immediately after **call five of six**. Three fifth calls were partially successful reads with errors. The fourth was an empty scoped search. Seven commands ran with one call left (59.95 seconds), and eight ran after exhaustion (63.80 seconds). No request was refused for exceeding the limit. The [harness](../src/runtime/context/exploreHarness.ts#L178-L201) encourages finishing when two or fewer calls remain. The benchmark also permitted shell for gaps. Either could influence the choice, but the traces cannot establish the model's motive.

The top-level error count fell from six to one. Inside batch reads, **13 of 107 selections** failed previously and **11 of 48** failed with P0. The [range check](../src/runtime/context/explore.ts#L1105-L1114) rejects an entire selection if its final line exceeds the file length. The [batch handler](../src/runtime/context/explore.ts#L1168) can still return success for the surrounding call. Ten P0 selections started in bounds and ended past the file. One had an unknown target ID.

### Replay of all 37 P0 requests

I verified source and build fingerprints, used scratch copies of the indexes and replayed each task in order with fresh task IDs. The control matched all 48 recorded selection outcomes. A second pass changed only direct file reads with valid starts and excessive end lines, reducing each end to the last line before dispatch.

| Batch selections | Delivered | Previously supplied | Errors |
| --- | ---: | ---: | ---: |
| Recorded and control | 35 | 2 | 11 |
| End lines bounded | 39 | 8 | 1 |

Eight of the ten affected requests returned the exact source text. The other two were covered by earlier excerpts, verified against `Set.js` lines 190–236 and `create-element.js` lines 1–102. Earlier successful reads also changed which later selections were duplicates. The unknown target and a separate top-level argument error remained.

### Vue 11739

1. Call five searched only `packages/compiler-ssr/src/transforms`. None of the three literals occurred there. Luna used shell to widen the search while one call remained.
2. Call six delivered one of three selections. It rejected lines 1–110 of `ssrInjectFallthroughAttrs.ts` (92 lines) and 20–105 of `ssrRenderAttrs.ts` (97 lines). The next shell command read the first file directly.
3. Subsequent shell searches reached `packages/runtime-core/src/hydration.ts`, the file eventually edited. Previous MCP targeted it on call 15. P0's six MCP calls never surfaced it. The nine shell commands consumed 74.08 seconds of the 338.87-second session.

I also replayed the first five calls and substituted different sixth requests at the same 3,500-token limit. Removing the scope returned 12 literal targets, including eight test matches. Implementation-only discovery returned 30 targets across the three queries. Neither surfaced `hydration.ts`. The other successful variants also missed it. Literal search rejects `evidenceScope`, so the implementation filter was tested through `discover`. More results alone would not have solved this case.

## Next experiment

Keep fixed P0 as the control. Compare it with bounded end lines alone, then with bounded end lines plus one adaptive recovery call. Expose partial failures and the actual returned range, retain checks for invalid starts, paths and stale references, and avoid resending covered text. When a scoped search misses, suggest a different lead or scope before the last call. Allow an extra call only for a specific unresolved gap within a cumulative evidence budget.

Use previously unseen repositories and smaller models with embeddings off and matched permissions, prompts and effort within each model. Measure verified repairs, elapsed time, total and uncached tokens, selection failures, shell fallback and when the edited file first appears. Report per-task results and repeated trials so a single outlier is visible.

## Evidence and limits

[Per-session timing and replay data](luna-p0-mcp-diagnosis.json) includes the digest of the [original benchmark](luna-p0-benchmark.json). I checked 14 MCP session traces for overlapping command and tool windows and found none. Shell time uses Codex `durationMs`. Full command windows totaled 142.65 seconds and include that execution time. The residual includes orchestration, waiting and model work. It cannot isolate inference time. Deltas use unrounded values.

This is one paired run per issue. The replays tested retrieval with fixed requests. They did not rerun Luna, measure a speedup, or show how many shell commands a model would avoid. No runtime or budget changed.
