# Standardized local benchmark validation

Eight of the ten preselected SWE-bench Multilingual tasks passed local environment validation before model scoring. Every admitted task has a pinned source archive and evaluation-image digest, healthy baseline regression tests, failing designated bug tests without the fix, and passing bug/regression tests with the reference fix. The pinned official parser function bodies extract named results; missing tests cannot count as passing.

| Task | Validation |
| --- | --- |
| axios__axios-4731 | Passed |
| axios__axios-5085 | Excluded: regression calls postman-echo.com; fails offline on unchanged and reference-fixed source |
| axios__axios-5316 | Excluded: test patch requires formdata-node absent from the unfixed image; reference dependency installation cannot finish offline; baseline test IDs are also renamed by the test patch |
| immutable-js__immutable-js-2005 | Passed |
| immutable-js__immutable-js-2006 | Passed |
| preactjs__preact-3345 | Passed |
| preactjs__preact-3739 | Passed |
| preactjs__preact-4245 | Passed |
| vuejs__core-11589 | Passed |
| vuejs__core-11739 | Passed |

All ten clean source snapshots were downloaded at their pre-fix commits and hashed. Solver workspaces contain no git history, reference patch or evaluator test patch. A grader smoke rejected an empty patch and accepted the reference fix. Gold patches remain in evaluator-only artifacts. These checks validate the evaluation setup; they are not model results.

The new two-arm runner uses fast native list/search/read and exact-replacement edit tools, plus real Linux terminal commands in owned offline containers, with image-supplied dependencies, identical limits and alternating native/Qwen order. Qwen also receives a real stdio MCP context service using the current CLI checkout. There is no synthetic check action. Agents may edit multiple files and run existing tests; independent evaluators apply the hidden test patch only after the attempt.

Commands:

```powershell
node scripts/research/validate-standard-benchmark.cjs
node scripts/research/run-standard-local-benchmark.cjs --validation ".artifacts/standard-validation-2026-11-18T04-41-07-394Z" --sources ".artifacts/standard-sources-2026-11-18T04-42-04-856Z"
```

The runner admits only validated tasks. Eight are eligible by environment validation, but Axios 4731 was used for scaffold calibration. The main comparison uses the other seven tasks (fourteen attempts); pass their explicit IDs as documented in `benchmarks/standard-local/README.md`. Agent completion, executable repair success, model/tool time, grading time and cold indexing must be reported separately. Immutable.js build-generated package copies require verified exclusion from separately archived source-only candidate patches. No full SWE-bench or cloud-model parity claim is justified by this small adapted subset.

Detailed environment/test receipts: `docs/research/standard-task-validation-2026-11-17.json`. Raw validation cohort: `.artifacts/standard-validation-2026-11-18T04-41-07-394Z`. Raw model traces belong to separate `standard-local-*` cohorts.
