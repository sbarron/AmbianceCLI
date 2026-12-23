# CLI and MCP routing benchmark

Compared the working builds on 22 December 2026. The baseline includes the source-aware graph from the previous iteration. Both sides run locally with embeddings and automatic indexing disabled. No live account, external retrieval service or private model project is required by the new runtime.

## Findings

| Workload | Correct, before → after | Median ms | p95 ms | Response tokens |
| --- | ---: | ---: | ---: | ---: |
| **Primary suite** (116) | 110 → 112 | 11.462 → 10.747 | 23.912 → 23.648 | 67,820 → 58,364 |
| Required files first (24) | 21 → 23 | 11.881 → 11.528 | 24.049 → 23.928 | 11,334 → 9,545 |
| Preact and Vue inspections (32) | 29 → 29 | 12.741 → 11.825 | 29.071 → 28.46 | 22,522 → 19,440 |
| Controlled checks (60) | 60 → 60 | 10.738 → 9.88 | 13.611 → 12.461 | 33,933 → 29,375 |
| Additional descriptions (12) | 7 → 7 | 22.391 → 21.287 | 31.893 → 29.727 | 13,158 → 11,196 |

The primary suite combines 24 file-navigation questions, 32 source inspections and 60 controlled checks. The new build changed primary accuracy from 110/116 to 112/116 and used 13.9% fewer response tokens. Of the 24 navigation requests, the expected files were within the first five targets on 22 of 24 before and 24 of 24 after the changes. The two gains in first-place navigation came from distinguishing a declaration from its consumers. We reviewed the misses during development, so these results reflect performance on known questions.

The separate 12-question set was written after the ranking changes and before scoring it. Both builds found the correct source range on 7 of 12. These extra questions use the same Preact and Vue snapshots. They do not demonstrate an accuracy gain on new repositories. The remaining misses concern descriptions of behavior, where file selection and pinpointing the right source lines are separate problems.

## What happens when an agent opens the result

For the same 24 navigation questions the harness asked for five targets. It passed the first returned reference to `read`, or the first two in a batch when two files were required. The reader received no answer paths. Each returned excerpt had to match the exact file, range and source bytes after normalizing line endings.

| Discover and read | Baseline | Updated |
| --- | ---: | ---: |
| Correct files out of 24 | 21 | 23 |
| Median paired time, ms | 125.729 | 29.48 |
| p95 paired time, ms | 225.569 | 138.347 |
| Response tokens for 24 pairs | 26,397 | 23,972 |
| Request argument tokens for 24 pairs | 5,245 | 4,522 |

All 24 requests delivered every selected excerpt in both versions. Median time across the two calls fell by 76.6%. Graph-only reads now validate the project, saved generation, source digest and current ignore rules and reuse the verified content. They skip rediscovering the workspace. Mixed requests still use ordinary discovery. This test uses a deterministic first-choice rule. It measures file selection and verified retrieval, with no model deciding which files to open.

## Index maintenance

On the 40-file fixture, the direct CLI runtime was warmed once, then exercised for ten rounds in alternating order. Each round rebuilt the graph, synced an unchanged tree and synced ten edited files. Process startup is excluded.

| Median ms | Baseline | Updated |
| --- | ---: | ---: |
| Rebuild | 120.65 | 81.634 |
| Unchanged sync | 83.618 | 82.798 |
| Ten edited files | 125.078 | 68.002 |

Both versions parsed and rebound zero files on the unchanged sync and ten on the edit. Timings on this small fixture varied across runs. A previous pass measured 73.9 versus 75.1 ms for rebuilds and 58.4 versus 55.8 ms for ten edits. The updated build preserves references across an unchanged sync. It still checks file contents. One-off CLI process and index preparation measurements are included in the JSON for context. The six projects differ in size and these single runs are sensitive to machine load and disk cache.

## Protocol and limits

- The baseline is a snapshot of both compiled working trees taken before this task. This includes previously uncommitted functionality. The candidate is the compiled pair from this task. Both use Node 22.12.0, the same dependencies, the same project paths and separate CLI homes. The dataset contains 1,195 indexed files across six snapshots. The locked navigation portion has 390 files. No question, expected source, ref or private filesystem path is published in the aggregate.
- Navigation used a single automatic discovery query, five candidates and a 3,000-token limit. We used the shared `AMBIANCE_GRAPH=auto` setting so the baseline could accept the same requests as the new runtime. All required files had to appear within the first N targets, where N is the required file count. A paired request is one task. The additional read used a 4,000-token limit. For inspection the limit was 2,000, with up to three targets for descriptions. A hit requires the labeled source lines. Missing-symbol checks require an empty response. Structural checks require the expected file and symbol and reject the specified distractor. Impact must identify the target as a test.
- Each arm ran a persistent MCP stdio process per group. The harness shuffled requests with seed 66271 and alternated which arm ran first. One warm-up and five measured rounds yielded 580 measured calls per arm for the primary suite, 60 for supplemental questions and 120 for the two-step sequence. Returned path order and grades had to repeat. Requests after the controlled changes ran against refreshed indexes. No latency from another run was substituted.
- Timings cover the MCP round trip, excluding harness scoring and tokenization. The two-step measurement sums both calls. We count `o200k_base` tokens on the text payload once, verify its equality to structured content and report the median total over five rounds. Request argument totals are separate. A client which forwards both copies, its full tool catalog, conversation history or a model response will use a different number of tokens. These are retrieval measurements. The comparison measures neither an entire coding session nor model accuracy or embedding latency.
- The optional semantic path was tested with a real, scoped CLI index and a controlled encoder. Its availability, freshness and opt-out behavior were tested separately from the timed comparison. The new router is opt-in. The benchmark does not compare the existing lexical-only default to automatic routing.

## Reproduce with the frozen fixtures

Before changing the code, save the compiled baseline and package metadata in `ROUTING_DIR/AmbianceCLI` and `ROUTING_DIR/AmbianceMCP`. Both need Node module resolution for the same installed dependencies. Set `GRAPH_BENCH_DIR` to the previous local benchmark directory containing `protocol.json`, `inputs` and the frozen `source-aware/final` fixture. Set `ROUTING_DIR` to a new private working directory outside both repositories. Rebuild both candidate projects. Use Python 3.12 with `tiktoken` and cached `o200k_base` data.

```powershell
python -B scripts/benchmark-graph-routing.py freeze
python -B scripts/benchmark-graph-routing.py build before
python -B scripts/benchmark-graph-routing.py build after
python -B scripts/benchmark-graph-routing.py compare
python -B scripts/benchmark-graph-routing.py follow
node scripts/benchmark-graph-sync.cjs
```

See the [aggregate results](graph-routing-benchmark.json) and [local graph guide](local-graphs.md). The scripts in the CLI source checkout save raw trials and fixture copies only under the selected private directory.
