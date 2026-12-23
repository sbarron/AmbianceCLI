# Range recovery and adaptive exploration without embeddings

23 December 2026 UTC · 144 primary repair sessions · 48 follow-up prompt checks · Eight packages

**Keep fixed P0 as the default.** All six Luna configurations repaired all eight defects. Range-only MCP had the lowest Luna token total, 17.0% below fixed MCP, with 5.7% more elapsed time. Luna used the shell once in each configuration. Neither extension reliably improved accuracy, speed and token use together across models.

[Policy and usage](exploration-harness.md) · [Session measurements, prompts, fixture changes and checks](adaptive-exploration-benchmark.json) · [Original MCP diagnosis](luna-p0-mcp-diagnosis.md)

Each row is a sum over the same eight tasks, including failures. Medians are per task. Compare policies within one model and interface. A fallback is a native shell command for Luna and a bounded source file request for Qwen.

## GPT-6 Luna High

| Interface | Policy | Solved | Seconds | Time vs P0 | Tokens | Tokens vs P0 | Median seconds | Median tokens | Fallbacks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 8/8 | 303.7 | — | 377,673 | — | 35.8 | 39,640.0 | 1 |
| CLI | Range | 8/8 | 385.1 | +26.8% | 439,720 | +16.4% | 45.3 | 58,439.0 | 1 |
| CLI | Adaptive | 8/8 | 346.3 | +14.0% | 399,184 | +5.7% | 38.5 | 40,866.0 | 1 |
| MCP | Fixed P0 | 8/8 | 274.0 | — | 404,502 | — | 34.2 | 49,671.5 | 1 |
| MCP | Range | 8/8 | 289.6 | +5.7% | 335,786 | -17.0% | 34.6 | 28,732.0 | 1 |
| MCP | Adaptive | 8/8 | 276.5 | +0.9% | 384,424 | -5.0% | 33.8 | 49,367.5 | 1 |

Every shell command occurred on the `diff` task. The traces show file listings, sometimes alongside package metadata, after Ambiance had already returned `lib/diff/line.js`. These requests came well before the call limit. No Luna session used the extension. The range-only MCP runs used 15 Ambiance requests versus 19 for fixed MCP. None of the eight range-only MCP sessions clipped a read, so its token difference cannot be credited to successful clipping.

## Qwen 2.5 14B

| Interface | Policy | Solved | Seconds | Time vs P0 | Tokens | Tokens vs P0 | Median seconds | Median tokens | Fallbacks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 1/8 | 129.3 | — | 52,996 | — | 15.4 | 4,947.0 | 0 |
| CLI | Range | 2/8 | 135.6 | +4.9% | 58,870 | +11.1% | 15.0 | 5,042.0 | 0 |
| CLI | Adaptive | 2/8 | 168.7 | +30.4% | 51,423 | -3.0% | 18.6 | 4,429.0 | 0 |
| MCP | Fixed P0 | 4/8 | 61.7 | — | 50,210 | — | 7.0 | 4,451.0 | 0 |
| MCP | Range | 1/8 | 86.3 | +39.9% | 58,386 | +16.3% | 9.1 | 6,108.0 | 0 |
| MCP | Adaptive | 3/8 | 75.1 | +21.8% | 56,022 | +11.6% | 8.8 | 6,213.0 | 0 |

Ambiance returned the exact changed expression in 34 of 48 sessions. Of those, 21 still failed the grader. Retrieving the relevant code was often insufficient for this model to produce a correct edit.

## Qwen 2.5 7B

| Interface | Policy | Solved | Seconds | Time vs P0 | Tokens | Tokens vs P0 | Median seconds | Median tokens | Fallbacks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 1/8 | 85.3 | — | 77,934 | — | 7.8 | 6,626.0 | 0 |
| CLI | Range | 0/8 | 80.1 | -6.1% | 81,583 | +4.7% | 4.9 | 5,607.0 | 0 |
| CLI | Adaptive | 0/8 | 81.4 | -4.6% | 93,823 | +20.4% | 6.1 | 7,880.5 | 1 |
| MCP | Fixed P0 | 1/8 | 49.5 | — | 73,561 | — | 3.3 | 5,592.5 | 0 |
| MCP | Range | 0/8 | 53.8 | +8.7% | 81,819 | +11.2% | 3.3 | 6,600.5 | 0 |
| MCP | Adaptive | 0/8 | 26.8 | -45.9% | 74,569 | +1.4% | 3.4 | 8,718.5 | 1 |

The first inspection copied the example query `symbols or behavior` in 48 of 48 sessions. Keep this result as the original protocol. The example may have distracted the model from the actual issue.

## Follow-up on the 7B prompt

I repeated all six arms after seeing the copied query. The revised prompt described fields in prose and omitted example values. Weights, settings, tools, tasks, edit format, time measurement and grading stayed the same. This follow-up ran later and separately, so machine load could differ.

| Interface | Policy | Solved | Seconds | Time vs P0 | Tokens | Tokens vs P0 | Median seconds | Median tokens | Fallbacks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 2/8 | 68.1 | — | 46,823 | — | 3.7 | 3,220.5 | 0 |
| CLI | Range | 2/8 | 72.7 | +6.7% | 49,300 | +5.3% | 4.2 | 4,364.0 | 0 |
| CLI | Adaptive | 2/8 | 75.5 | +10.8% | 49,612 | +6.0% | 5.1 | 3,625.0 | 0 |
| MCP | Fixed P0 | 2/8 | 61.6 | — | 54,718 | — | 3.7 | 4,434.5 | 0 |
| MCP | Range | 2/8 | 61.7 | +0.1% | 50,844 | -7.1% | 4.1 | 4,437.0 | 0 |
| MCP | Adaptive | 2/8 | 61.5 | -0.3% | 68,058 | +24.4% | 3.4 | 4,940.5 | 0 |

The copied query appeared in 0 of the 48 repeat sessions. On the `ignore` task, all six repeat sessions hit the 350-token output limit on eight turns and yielded no applicable edit. Those failures count toward elapsed time and token totals. The original and follow-up cohorts are separate. Their scores should not be pooled when choosing a policy. The revised prompt solved 12/48 compared with 2/48 originally. All six configurations solved the same two packages, `semver` and `diff`.

## How often did the policies change retrieval?

Each row covers 48 live sessions. “Defect text returned” counts sessions where the exact changed expression appeared in Ambiance source evidence at least once. It excludes file and shell fallback. The extra call count requires a dispatch, even if it returned no evidence.

| Model | Edits applied | Defect text returned | Solved | Clipped ranges | Extra calls offered | Extra calls used |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-6 Luna High | 48 | 48 | 48 | 3 | 0 | 0 |
| Qwen 2.5 14B | 41 | 34 | 13 | 0 | 0 | 0 |
| Qwen 2.5 7B | 33 | 12 | 2 | 0 | 1 | 0 |
| Qwen 2.5 7B without example values | 30 | 24 | 12 | 0 | 1 | 0 |

Only three of 144 primary sessions clipped a read. Adaptive offered an extra call once in the primary study and once in the prompt follow-up. Neither session used it. The live comparison measures the policy as a whole, including its guidance. These data cannot establish the effect of an extra call on completed repairs.

### Two separate checks without a model

- **Original workload.** Replayed 37 previously recorded MCP requests in order on seven earlier snapshots under each policy. All 48 fixed selection outcomes matched the prior trace. Each new mode reduced selection errors from 11 to one. Eight clipped reads returned verified source, and two were verified against earlier excerpts. The remaining selection was an unknown reference. Adaptive offered an extension on Immutable.js 2005 and Vue 11739. No new repair was attempted in this replay.
- **Policy boundaries.** For each of the eight new packages, I ran the CLI runtime in process and the MCP server over stdio under all three policies. Four initial reads were followed by a direct read beyond EOF, a scoped miss, a read at a known defect line and another request. Range and adaptive recovered every overshoot. Only adaptive returned the seventh read. All 48 sequences stopped by call eight. This checks retrieval behavior under prescribed conditions. It cannot establish a model speedup.

## Tasks and grading

Each package contributes one newly introduced regression. The final four columns count solutions across the six configurations. The source snapshots were absent from the previous seven-issue suite. Model training familiarity is unknown.

| Source | JS files | Defect | Luna | 14B | 7B | 7B revised prompt |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| ms 2.1.3 | 1 | Long durations close to two units are labeled singular | 6/6 | 6/6 | 0/6 | 0/6 |
| minimist 1.2.8 | 2 | With stopEarly enabled the first positional argument appears twice | 6/6 | 0/6 | 0/6 | 0/6 |
| picomatch 2.3.2 | 6 | Matching a filename glob against a nested path fails when only one basename option is enabled | 6/6 | 1/6 | 0/6 | 0/6 |
| json5 2.2.3 | 8 | Pretty printing truncates a custom string indentation after four characters | 6/6 | 0/6 | 0/6 | 0/6 |
| semver 6.3.1 | 2 | Build-aware comparison incorrectly prefers build metadata over version precedence | 6/6 | 3/6 | 0/6 | 6/6 |
| ignore 7.0.5 | 2 | The lowercase ignorecase option is ignored when set to false | 6/6 | 2/6 | 2/6 | 0/6 |
| diff 4.0.4 | 20 | The whitespace-insensitive line comparison still reports differences for indentation changes | 6/6 | 0/6 | 0/6 | 6/6 |
| path-key 3.1.1 | 1 | On Windows a process can have more than one casing of the search-path variable | 6/6 | 1/6 | 0/6 | 0/6 |

The solver saw isolated package sources and an issue description. Grading used the original installed package as the reference. Before any candidate was scored, the modified snapshot had to fail three defect checks and pass three preservation checks. Candidate edits required a unique exact match in an existing JavaScript file. A missing, malformed, unchanged or inapplicable edit failed. Applied candidates ran in a pinned, network-disabled, read-only Node container with resource limits. Identical source trees shared a cached grade. A repair had to pass all six checks. These focused mutation tests cover a smaller scope than full upstream suites or historical issues.

## Protocol and limits

- Each model used the same task order with rotated interface and policy assignments. Each task had a fresh harness ID. All use the same pair of compiled builds, a prebuilt local graph, automatic graph routing, local embeddings disabled and indexing startup skipped. The CLI spawned a process for each lookup. MCP used a new stdio server per session.
- Fixed P0 allows six dispatches. Range adds direct file EOF clipping. Adaptive includes clipping, revised guidance, a 24,000 estimated token task ceiling and one possible 2,000 estimated token recovery on a new late miss. Those ceilings apply to Ambiance responses. The usage columns measure the entire solver conversation.
- Luna used ephemeral signed-in Codex app-server sessions at high reasoning effort with the same read-only permissions, network-disabled shell, disabled web and memory, and a common tool description. Four sessions could run concurrently. Four initial requests were rejected before inference due to an invalid output schema. They had no model usage and were restarted with the corrected schema. All 48 completed repairs count.
- Qwen ran locally through Ollama, one session at a time, with temperature 0, seed 765, 8,192 context, 350 generated tokens per turn and at most nine turns. The local JSON loop supports inspect, search, batched direct read, bounded file fallback and a single exact edit. It requests 1,100 estimated tokens per lookup and drops older tool exchanges past 15,500 history characters. This differs from Codex tool access and its multi-edit output.
- Luna usage is the final cumulative Codex input plus output, including cached input. Ollama usage sums reported prompt and generated tokens across turns. No reasoning or cached tokens are added twice. Elapsed time includes startup of the solver client where applicable, model turns, Ambiance and fallbacks. Graph preparation, local model warmup and grading are excluded. Results sum individual session durations, including sessions that ran concurrently.
- One trial per cell on short, localized defects limits inference. A single repair changes accuracy by 12.5 percentage points. Sessions overlapped with other work on the same host. Differences in provider latency, scheduling and model decisions can dominate these small samples. Evaluate on larger, multi-file tasks with repeated trials before changing the default.

## Verification

From the CLI repository run `node scripts/research/verify-adaptive-benchmark.cjs`. It checks the shared rows, totals, token arithmetic, medians and replay counts. The results file contains build and fixture hashes, model identifiers, prompts, checks, per-session outcomes and counters. Raw traces and candidate patches remain in the private benchmark directory.
