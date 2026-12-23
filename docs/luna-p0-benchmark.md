# GPT-6 Luna High with bounded Ambiance exploration

22 December 2026 · 35 matched Codex sessions · Seven public issue repairs · Embeddings off

**Both P0 harnesses resolved all seven repairs and used less time and fewer total tokens than native Luna on this sample.** CLI used the fewest total tokens. The previous MCP configuration had the shortest aggregate time. P0 trades some of that speed for fewer model tokens.

| Harness | Resolved | Edits applied | Total time | Median seconds | Total tokens | Median tokens | Uncached input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Native | 6/7 | 7/7 | 20m 23s | 150.1 | 1,964,427 | 156,610 | 275,841 |
| Previous CLI | 6/7 | 7/7 | 16m 02s | 120.0 | 2,268,563 | 184,757 | 205,466 |
| P0 CLI | 7/7 | 7/7 | 16m 02s | 125.1 | 1,418,417 | 166,187 | 216,225 |
| Previous MCP | 7/7 | 7/7 | 13m 45s | 105.7 | 2,555,010 | 218,162 | 224,697 |
| P0 MCP | 7/7 | 7/7 | 15m 30s | 119.2 | 1,497,913 | 199,130 | 193,760 |

## Change from each baseline

Negative values mean fewer seconds or tokens. Each previous build ran again in the same waves as its P0 counterpart. Percentages compare sums over all seven issues, including failures.

| Harness | Time vs native | Tokens vs native | Uncached vs native | Time vs previous | Tokens vs previous | Uncached vs previous |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P0 CLI | -21.29% | -27.79% | -21.61% | +0.08% | -37.48% | +5.24% |
| P0 MCP | -23.94% | -23.75% | -29.76% | +12.71% | -41.37% | -13.77% |

- **CLI.** P0 resolved one additional issue at essentially the same elapsed time as the previous CLI (0.8 seconds longer across seven repairs). It saved 850,146 total tokens. The savings came from cached input. Uncached input rose 5.2% versus the previous CLI. Among the six issues all conditions solved, P0 CLI took 11.3% less time than previous CLI.
- **MCP.** Both versions passed 7/7. P0 saved 1,057,097 total tokens and took 104.9 seconds longer. On Vue hydration alone, P0 took 92.1 seconds longer and used 849,835 fewer tokens.
- **Effect of the most expensive issue.** Removing Vue hydration from every setup leaves the P0 token savings over the corresponding previous builds at 24.6% for CLI and 17.2% for MCP. Against native on those six issues, CLI used 6.8% fewer tokens and MCP used 0.2% more. All seven issues remain in the primary scores.
- **Test failures.** Native and previous CLI both failed the targeted Preact 3345 test `useEffect > handles errors correctly`. Both passed the remaining seven targeted and 186 regression checks. Previous MCP and both P0 harnesses passed all 194 checks each. The difference in issue accuracy rests on one repair.

## Per-issue tests and usage

Each cell shows the grade, elapsed seconds and total tokens. A failed test means the submitted patch did not resolve the issue by the benchmark's definition.

| Issue | Native | Previous CLI | P0 CLI | Previous MCP | P0 MCP |
| --- | ---: | ---: | ---: | ---: | ---: |
| Immutable.js 2005 | Pass · 134.2s · 146,716 | Pass · 119.9s · 301,437 | Pass · 91.0s · 143,445 | Pass · 105.1s · 347,366 | Pass · 115.6s · 234,159 |
| Immutable.js 2006 | Pass · 150.1s · 156,610 | Pass · 74.0s · 144,364 | Pass · 74.7s · 90,230 | Pass · 68.3s · 240,861 | Pass · 52.0s · 88,731 |
| Preact 3345 | Fail · 101.2s · 88,775 | Fail · 45.1s · 43,918 | Pass · 149.5s · 188,580 | Pass · 139.8s · 144,480 | Pass · 126.2s · 148,841 |
| Preact 3739 | Pass · 112.8s · 131,489 | Pass · 75.0s · 184,757 | Pass · 59.6s · 95,691 | Pass · 38.2s · 97,744 | Pass · 44.1s · 117,876 |
| Preact 4245 | Pass · 198.8s · 246,658 | Pass · 140.2s · 180,592 | Pass · 161.3s · 241,873 | Pass · 121.2s · 218,162 | Pass · 119.2s · 199,130 |
| Vue 11589 | Pass · 207.3s · 222,984 | Pass · 232.7s · 372,423 | Pass · 125.1s · 166,187 | Pass · 105.7s · 153,521 | Pass · 134.0s · 206,135 |
| Vue 11739 | Pass · 318.2s · 971,195 | Pass · 274.6s · 1,041,072 | Pass · 301.1s · 492,411 | Pass · 246.8s · 1,352,876 | Pass · 338.9s · 503,041 |

## What changed in the investigation

| Harness | Ambiance requests | Shell commands | Auto-selected reads | Omitted excerpts | Tasks reaching limit | Blocked calls | Tool errors | Ambiance seconds | Shell seconds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Native | 0 | 39 | 0 | 0 | 0 | 0 | 0 | 0.0 | 333.4 |
| Previous CLI | 68 | 1 | 0 | 0 | 0 | 0 | 8 | 224.5 | 7.5 |
| P0 CLI | 39 | 10 | 35 | 11 | 2 | 0 | 4 | 144.0 | 69.7 |
| Previous MCP | 80 | 0 | 0 | 0 | 0 | 0 | 6 | 22.0 | 0.0 |
| P0 MCP | 37 | 15 | 33 | 10 | 3 | 0 | 1 | 18.2 | 123.8 |

Auto-selected reads count requested selections, including ones that may not fit, in P0's automatic batches. Omitted excerpts include overlap with another returned excerpt in the same call. Previous builds lack these counters. Errors count rejected operations as well as backend failures. Shell command durations may overlap.

Across the two interfaces, P0 reduced model requests to Ambiance from 148 to 76. It attempted 68 automatic read selections, suppressed 21 covered excerpts and reduced tool errors from 14 to 5. Shell commands increased from 1 to 25. Five sessions reached the limit. No further requests were blocked after exhaustion. In the P0 MCP hydration run, Luna used nine shell commands, eight of them after the final Ambiance request.

The time spent in P0 MCP calls was only 18.2 seconds across seven tasks. The model followed different investigation paths, so the difference in overall duration cannot be attributed to transport alone. All 14 P0 inspections used a ready graph without dense search.

## Token accounting and graph preparation

| Harness | Input | Cached input | Output | Reasoning in output | Usage reports | Graph build seconds | Time including builds vs native |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Native | 1,934,116 | 1,658,275 | 30,311 | 23,228 | 72 | 0.0 | — |
| Previous CLI | 2,240,328 | 2,034,862 | 28,235 | 22,658 | 76 | 40.4 | -18.05% |
| P0 CLI | 1,390,403 | 1,174,178 | 28,014 | 23,199 | 57 | 34.5 | -18.46% |
| Previous MCP | 2,523,819 | 2,299,122 | 31,191 | 24,064 | 84 | 39.2 | -29.31% |
| P0 MCP | 1,468,509 | 1,274,749 | 29,404 | 23,618 | 62 | 35.5 | -21.04% |

## Sensitivity to individual issues

Each range removes one issue at a time from both totals. The two counts compare with the corresponding previous harness.

| Harness | Faster | Fewer tokens | Time change vs previous | Token change vs previous | Token change vs native |
| --- | ---: | ---: | ---: | ---: | ---: |
| P0 CLI | 3/7 | 5/7 | -11.31% to +14.87% | -44.72% to -24.56% | -34.43% to -6.77% |
| P0 MCP | 3/7 | 4/7 | +2.21% to +17.30% | -46.21% to -17.24% | -30.48% to +0.17% |

The following check retains only issues that all five setups solved. It helps distinguish changes in solution quality from changes in efficiency.

| Harness | Common successes | Seconds | Total tokens |
| --- | ---: | ---: | ---: |
| Native | 6 | 1121.4 | 1,875,652 |
| Previous CLI | 6 | 916.5 | 2,224,645 |
| P0 CLI | 6 | 812.9 | 1,229,837 |
| Previous MCP | 6 | 685.2 | 2,410,530 |
| P0 MCP | 6 | 803.7 | 1,349,072 |

## Recommendation

Keep the six-call policy opt-in. For total token efficiency, the strongest result here was P0 CLI. For the shortest aggregate time, the previous MCP setup won. Compare an adaptive final read with the fixed budget on more issues before making it the default. Measure both shell fallback and total tokens, and repeat the paired trials to check how stable the differences are.

## Method

- **Fixed task and model.** All 35 independent Codex sessions used GPT-6 Luna at high reasoning effort, Codex app-server 0.179.0, identical issue prompts and the same exact-edit answer schema. The solver had read-only native shell tools, approvals disabled, no solver network, no memory and no external servers. Each condition got one attempt on each of the same seven public JavaScript and TypeScript issues from [SWE-bench Multilingual](https://huggingface.co/datasets/SWE-bench/SWE-bench_Multilingual).
- **Fresh controls.** The previous CLI and MCP builds were copied before implementation. Their compiled source hashes match the [earlier Luna benchmark](luna-harness-benchmark.json). We ran those builds again, with the original adapter behavior, alongside native and P0. All five conditions appear once per wave, on different issues, over seven waves. Tasks rotate between conditions. Compare within this run because model variation, concurrency, host load and cache hits change over time.
- **P0 intervention.** Each assisted session had a single dynamic exploration tool using the real CLI commands or MCP stdio calls. All used the same solver instruction to start with exploration if available. P0 adds a host-generated task ID and exposes the budget, argument bounds and batch guidance in the shared tool schema. The runtime validates arguments, accepts batched literal searches, reads up to three related candidates together, and omits unchanged ranges already in context. It returns stopping guidance after six dispatches under one ID. Pre-dispatch validation errors and requests after exhaustion can still spend model tokens. The same shell fallback remains available to all conditions.
- **Retrieval.** Each assisted condition used an independent prebuilt graph on each snapshot, with embeddings disabled. CLI starts a new command process for each operation. MCP starts a local stdio server per task and calls the matching CLI runtime. Inspection defaults to four targets and 30 lines per graph excerpt. The per-request retrieval budget defaults to 4,000 tokens. The previous harness could separately expand the top partial result with up to 2,800 tokens. P0 keeps automatic reads inside the original result budget. Luna can specify a different supported per-request limit.
- **Accuracy.** The solver sees pre-fix source without Git history. The evaluator applies unique literal replacements and runs the previously validated hidden tests inside network-disabled Docker containers using pinned image digests. Every targeted and regression check must pass to resolve the issue. No retry on a wrong patch. The [validation records](standard-benchmark-validation-2026-11-17.md) cover eight targeted failures in the original sources, 186 original passing regression checks, and 194 passing checks after reference fixes.
- **Time and tokens.** Seconds run from before app-server startup to the completed answer, including inference, native commands, tool startup, failed calls and follow-ups. Totals sum individual session times even though sessions run concurrently. Teardown, separate graph setup and grading are excluded. Total tokens are the last cumulative thread usage record, input plus output. Cached input and reasoning output are each counted once as part of those categories. Uncached input equals input minus cached input. This is usage, with no dollar estimate.
- **Limits.** One trial per condition on a small, previously used public cohort cannot establish general performance. A shorter failed attempt can also reduce time or tokens. Separate paired comparisons on shared successes help check for that effect. The comparison estimates the combined change to the tool, runtime and instructions. It cannot identify a single feature as the cause.

See [per-session data and frozen settings](luna-p0-benchmark.json) and the [guide to using the harness](exploration-harness.md).
