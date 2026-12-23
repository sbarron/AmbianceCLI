# File inventory and edit assistance on two-file repairs

December 2026 · 96 solver sessions · 8 paired tasks · Local graphs with embeddings disabled

**Keep fixed P0 as the default.** Luna solved 15/16 with P0 and 16/16 with assistance. It issued six shell commands with P0 and two with assistance. Across both adapters Luna used 1,480,023 and 1,477,383 tokens respectively, a difference of only 0.18%. The CLI saved tokens and MCP spent more. One trial per task and configuration leaves considerable uncertainty.

**Qwen2.5 14B** solved 0/16 with P0 and 0/16 with assistance. The number of submissions that applied went from 1 to 8. Ambiance delivered both defective expressions in 1 and 2 sessions respectively.

**Qwen2.5 7B** solved 1/16 with P0 and 0/16 with assistance. The number of submissions that applied went from 4 to 8. Ambiance delivered both defective expressions in 2 and 0 sessions respectively.

[Use these actions](exploration-harness.md#file-inventory-and-edit-previews) · [Per-task measurements, checks, prompts and controls](assist-multifile-benchmark.json) · [Offline verifier](../scripts/research/verify-assist-multifile.cjs)

## Matched results

Each row includes all eight attempts, including invalid or unsuccessful submissions. Seconds are summed elapsed times per solve. Tokens include all reported input and output, including repeated context. Compare within one model and interface. Median values are per task. Lower resource use on an unsuccessful repair can reflect an early or incomplete answer.

### GPT-6 Luna High

| Interface | Policy | Solved | Applied | Seconds | Δ time | Tokens | Δ tokens | Median seconds | Median tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 8/8 | 8/8 | 469.6 | — | 740,567 | — | 62.1 | 95,876.0 |
| CLI | Assist | 8/8 | 8/8 | 465.7 | -0.8% | 708,609 | -4.3% | 49.2 | 82,624.5 |
| MCP | Fixed P0 | 7/8 | 7/8 | 387.6 | — | 739,456 | — | 45.9 | 88,965.5 |
| MCP | Assist | 8/8 | 8/8 | 359.2 | -7.3% | 768,774 | +4.0% | 40.4 | 85,141.0 |

### Qwen2.5 14B

| Interface | Policy | Solved | Applied | Seconds | Δ time | Tokens | Δ tokens | Median seconds | Median tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 0/8 | 1/8 | 398.1 | — | 80,803 | — | 40.9 | 9,192.0 |
| CLI | Assist | 0/8 | 4/8 | 347.0 | -12.8% | 73,267 | -9.3% | 44.2 | 9,765.5 |
| MCP | Fixed P0 | 0/8 | 0/8 | 263.6 | — | 72,371 | — | 25.8 | 7,186.0 |
| MCP | Assist | 0/8 | 4/8 | 272.2 | +3.3% | 74,317 | +2.7% | 34.2 | 9,554.0 |

### Qwen2.5 7B

| Interface | Policy | Solved | Applied | Seconds | Δ time | Tokens | Δ tokens | Median seconds | Median tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI | Fixed P0 | 0/8 | 2/8 | 162.6 | — | 191,371 | — | 14.6 | 22,427.5 |
| CLI | Assist | 0/8 | 4/8 | 117.3 | -27.8% | 149,835 | -21.7% | 13.1 | 21,899.0 |
| MCP | Fixed P0 | 1/8 | 2/8 | 90.5 | — | 184,080 | — | 8.4 | 22,596.5 |
| MCP | Assist | 0/8 | 4/8 | 65.1 | -28.0% | 143,633 | -22.0% | 6.6 | 18,773.5 |

## What the solvers saw and submitted

“Both seen” requires both distinct defective text fragments to occur in Ambiance source excerpts in their corresponding files. It excludes shell output, summaries and path lists. “Both named” counts submissions naming both affected files, even if an exact replacement failed. Tool seconds measure the full bridge round trip, including first-use server startup or per-call CLI launch. Calls include rejected and exhausted requests. A fallback is a shell command for Luna and a bounded file request for Qwen.

| Model | Interface | Policy | Both seen | Both named | Calls | Tool errors | Tool seconds | Fallbacks |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-6 Luna High | CLI | Fixed P0 | 8 | 8 | 32 | 0 | 82.9 | 3 |
| GPT-6 Luna High | CLI | Assist | 8 | 8 | 32 | 4 | 80.0 | 2 |
| GPT-6 Luna High | MCP | Fixed P0 | 6 | 8 | 32 | 2 | 13.6 | 3 |
| GPT-6 Luna High | MCP | Assist | 8 | 8 | 38 | 5 | 14.6 | 0 |
| Qwen2.5 14B | CLI | Fixed P0 | 1 | 0 | 44 | 0 | 76.5 | 0 |
| Qwen2.5 14B | CLI | Assist | 1 | 2 | 45 | 0 | 92.2 | 0 |
| Qwen2.5 14B | MCP | Fixed P0 | 0 | 0 | 46 | 0 | 9.9 | 0 |
| Qwen2.5 14B | MCP | Assist | 1 | 3 | 44 | 0 | 14.9 | 0 |
| Qwen2.5 7B | CLI | Fixed P0 | 1 | 1 | 47 | 0 | 50.4 | 0 |
| Qwen2.5 7B | CLI | Assist | 0 | 1 | 41 | 0 | 60.6 | 0 |
| Qwen2.5 7B | MCP | Fixed P0 | 1 | 2 | 48 | 0 | 9.3 | 0 |
| Qwen2.5 7B | MCP | Assist | 0 | 0 | 43 | 0 | 10.2 | 0 |

Luna’s one failed P0 MCP submission was for JSON5. A proposed old string did not match exactly. The corresponding assisted run passed. Both CLI runs also passed that task. All successful repairs changed both affected files. The solver saw extra tool instructions in the assisted condition. These observations measure the combined feature and its instructions. They cannot attribute an outcome to one hint.

Luna’s MCP tool time went from 13.6 to 14.6 seconds over eight tasks while its overall time fell from 387.6 to 359.2 seconds. The wall-time difference came from time outside the Ambiance calls. Luna made 32 fixed and 38 assisted MCP calls. Several rejected inspect calls lacked a query. There is no evidence here of a faster MCP transport.

### Assisted sessions only

“Inventory” and “Anchor” count sessions receiving those fields. “At defect” counts sessions with at least one anchor overlapping a seeded fragment. “Exact copies” counts proposed old strings identical to a returned anchor for that file. The last three columns count explicit action calls and complete previews. Automatic hints cost response space without an extra call.

| Model | Interface | Inventory | Anchor | At defect | Exact copies | List calls | Preview calls | Ready |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-6 Luna High | CLI | 8 | 8 | 2 | 2 | 0 | 0 | 0 |
| GPT-6 Luna High | MCP | 8 | 8 | 3 | 3 | 0 | 0 | 0 |
| Qwen2.5 14B | CLI | 8 | 7 | 1 | 3 | 2 | 0 | 0 |
| Qwen2.5 14B | MCP | 8 | 7 | 1 | 4 | 1 | 0 | 0 |
| Qwen2.5 7B | CLI | 8 | 8 | 1 | 5 | 0 | 0 | 0 |
| Qwen2.5 7B | MCP | 8 | 8 | 1 | 5 | 0 | 0 | 0 |

All 48 assisted sessions received a path list. Luna never explicitly requested inventory. No model called prepareEdit. The automatic paths and optional anchors reached all 16 assisted Luna runs. In a separate scripted check, CLI and MCP each listed both affected files and returned the exact two-file reference replacement with the correct hashes on all eight tasks. All 16 stale second-file variants failed as a batch. Source digests stayed unchanged. These checks are excluded from solver times, tokens and accuracy.

Qwen 7B submitted ten old strings identical to returned anchors, yet anchors overlapped a defective expression in only two of its 16 assisted sessions. Qwen 14B also received an anchor at a defect in just two sessions. Uniqueness tells an agent where text can be replaced. It says little about whether that line needs changing.

### Qwen failure breakdown

Each attempt receives one outcome. An invalid replacement stops grading before execution. A capped turn hit the output limit and can be followed by another turn.

| Model | Policy | Solved | No edits | Unknown file | Text mismatch | Unchanged | Failed tests | Capped turns |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen2.5 14B | Fixed P0 | 0 | 2 | 8 | 5 | 0 | 1 | 1 |
| Qwen2.5 14B | Assist | 0 | 0 | 2 | 6 | 0 | 8 | 0 |
| Qwen2.5 7B | Fixed P0 | 1 | 3 | 0 | 9 | 0 | 3 | 9 |
| Qwen2.5 7B | Assist | 0 | 0 | 0 | 8 | 0 | 8 | 1 |

### Partial outcomes for Qwen

Each policy has 16 attempts per model across CLI and MCP. A recovered check failed on the seeded snapshot and passed after the submitted patch. A lost check passed initially and failed after the patch. Execution errors fail every check. An inapplicable submission changes neither count. These are diagnostics only. The primary outcome still requires the entire task to pass.

| Model | Policy | Changed ≥2 files | Recovered checks | Lost checks |
| --- | --- | ---: | ---: | ---: |
| Qwen2.5 14B | Fixed P0 | 0 | 0 | 0 |
| Qwen2.5 14B | Assist | 3 | 4 | 6 |
| Qwen2.5 7B | Fixed P0 | 2 | 6 | 0 |
| Qwen2.5 7B | Assist | 4 | 4 | 12 |

Qwen 14B reduced submissions naming an unknown file from eight to two. Three assisted submissions changed multiple files. The four recovered checks came from two partial repairs of the same diff task. Two other submissions each lost three checks. A more useful next experiment would require evidence from each file and validate the proposed old text before submission, with one bounded retry. That is a hypothesis for a separate comparison.

Qwen 7B solved the diff task with fixed MCP. The assisted runs recovered four checks across 16 attempts and lost twelve previously passing checks. Assistance cut the number of capped turns from nine to one. Its shorter sessions and lower token usage came with lower observed accuracy.

## Task controls

The tasks simulate regressions in snapshots of installed packages. Five packages were new to this series. JSON5, diff and picomatch had appeared with different defects. I introduced controlled defects and wrote new issue descriptions for this benchmark. Familiarity from model pretraining is unknown.

Counts below are checks passed. Each task changes two distinct JavaScript files. Neither single-file reference repair passes the entire suite. The original snapshot provides the expected values. The graders run outside the solver workspace.

| Package | JS files | Broken | First restored | Second restored | Original |
| --- | ---: | ---: | ---: | ---: | ---: |
| source-map 0.6.1 | 11 | 3/7 | 5/7 | 5/7 | 7/7 |
| istanbul-lib-coverage 3.2.2 | 6 | 3/7 | 5/7 | 5/7 | 7/7 |
| flatbuffers 25.9.23 | 35 | 3/7 | 5/7 | 5/7 | 7/7 |
| adm-zip 0.6.1 | 16 | 3/8 | 5/8 | 5/8 | 8/8 |
| json5 2.2.3 | 8 | 3/8 | 5/8 | 5/8 | 8/8 |
| diff 4.0.4 | 20 | 3/7 | 5/7 | 5/7 | 7/7 |
| prelude-ls 1.2.1 | 6 | 3/7 | 5/7 | 4/7 | 7/7 |
| picomatch 2.3.2 | 6 | 3/8 | 5/8 | 5/8 | 8/8 |

## How to interpret the comparison

- Fixed P0 and assist used the same builds, source digests, task budgets and prebuilt local graphs. Every graph was ready with zero reported build errors. Local embeddings were disabled, automatic indexing was skipped and the recorded calls had no dense retrieval. Graph building, model warm-up, patch application and grading are outside the measured solve time.
- The two policies share six dispatched lookups and fixed range behavior. Only assist adds automatic hints, explicit list and preview actions, and instructions for using them. The study rotates which interface and policy encounters each task first, with fresh task IDs. Every model has 32 sessions. No retry replaced a failed submission.
- Both adapters expose local_explore to the solver. CLI launches a fresh local Node process per lookup. MCP uses a real stdio server started on first use and reused within a session. Timing includes tool startup. Voluntary fallback and model reasoning are included in end-to-end totals.
- Luna ran through Codex app-server with gpt-6-luna, high reasoning, read-only sandbox, network disabled and approvals set to never. It could issue native shell reads. Four tasks ran concurrently in waves. The final cumulative usage event includes cached prompt input. Reasoning is already included in output.
- Qwen2.5 14B and 7B ran serially through local Ollama with temperature 0, seed 765, 8,192 context tokens, up to nine JSON turns, 650 generated tokens per turn and a 1,400 estimated token budget per Ambiance response. Earlier tool exchanges drop from history above 15,500 characters while keeping the latest exchange. The fallback reads up to 80 JavaScript lines or 3,600 characters per request. Qwen totals sum prompt_eval_count and eval_count over every turn. Tokenizers, caching and solver loops differ, so absolute token counts across providers are not comparable.
- Each solve submitted exact replacements for existing JavaScript files. A submission must apply uniquely in order, change source and match every expected result for its task. The 59 behavioral checks are targeted. They do not guarantee complete correctness. Candidate trees ran in a pinned, network-disabled Node 22 container as a non-root user with a read-only root, memory and CPU limits. Identical patched trees share a cached verdict.
- Elapsed time is descriptive. Other solvers, tests and grading shared the host for part of the run. The timing totals sum individual solve durations, including concurrent sessions. These small packages have 6–35 JavaScript files. Larger repositories, languages, other solvers and repeated trials could give different results.

The FlatBuffers fixture contains 35 JavaScript files, of which the graph indexed 34. Both modified paths were eligible in both adapters. The inventories use ordinary discovery exclusions and can differ from raw file counts.

## Verification

Run `node scripts/research/verify-assist-multifile.cjs` from the CLI checkout. It checks pairing, grade consistency, control variants, preview results and sums in the exported JSON without executing fixture expressions. The local trace audit also checked every saved tool response and anchor, final token event or turn count, source and build digests, recorded permissions, unique patch application and cached verdict. Private transcripts stay outside the repository.

To reconstruct fixtures, use the recorded package versions. Copy JavaScript files and package manifests, excluding tests, test, node_modules, coverage, dist and examples directories. Normalize the two changed files to LF and replace each unique original fragment with its defect. The source digest hashes the ordered relative paths, each followed by a NUL byte and the binary SHA-256 digest of its contents. The exported checks use `f` for the package entry point. Keep controls and expected values away from solvers. Execute any candidate only inside a disposable, isolated grader.
