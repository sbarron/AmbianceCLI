# Local code graphs

See the [routing benchmark](graph-routing-benchmark.md) for measured limits.

The CLI owns the graph and the source term index. MCP uses the CLI runtime. Existing search modes keep their defaults. SpannerCG is an external benchmark reference only.

## Start here

Install `npm install -g @jackjackstudios/ambiance-cli@0.9.0` and run the following in PowerShell. Replace the project path and example symbol names.

```powershell
$project = 'D:\Dev\my-project'
ambiance graph build --project-path $project --json
ambiance graph status --project-path $project --json
ambiance explore inspect --mode graph --query queueJob --project-path $project --json
ambiance explore discover --mode graph --query 'schedule a pending flush' --project-path $project --json
ambiance explore graph --relation callers --symbol queueJob --project-path $project --json
ambiance explore graph --relation path --symbol queueJob --to-symbol queueFlush --depth 3 --project-path $project --json
ambiance graph sync --project-path $project --json
```

For a persistent local client, start `ambiance explore stream --project-path <root> --json`. Supply one request per line, for example `{"action":"inspect","mode":"graph","query":"queueJob"}`. Each response occupies one line. The root is fixed for the process. MCP clients use `local_explore` with the same fields and an explicit project or the negotiated workspace.

- The first build is explicit. A read never provisions the index. Run `sync` after edits or a checkout change. It discovers eligible files, verifies contents, parses changes and rebinds affected users of changed exports. A membership or resolver configuration change can rebind all cached units. A no-op sync preserves the generation. `build` replaces all cached facts transactionally.
- `AMBIANCE_GRAPH=explicit` is the default. `off` disables access. Opt-in `auto` tries the graph for single-query inspect and discover without an explicit mode. A missing, dirty or empty graph can fall back to legacy discovery with a reason in metadata. Explicit graph queries return the graph result, including empty matches, without switching providers. Use literal search or lexical mode for arbitrary body fragments and other languages.
- Sources include JS, JSX, TS, TSX, MJS and CJS. The index applies file discovery, nested ignore rules, a 200,000-byte per-file cap and a 10,000 candidate ceiling. It stores paths, hashes, symbol locations, normalized terms and binding facts under `AMBIANCE_HOME/graphs/<worktree hash>/graph.sqlite`. The default home is `~/.ambiance`. Treat this directory as private source-derived data. Keep it outside the repository. Session refs also use the CLI home.
- An identifier or qualified name requests an exact match. Use `queryMode=issue` for a single prose term in the workspace build. Missing exact symbols return no evidence. Equal-ranked definitions produce candidates. Narrow with `scope`, or use the appropriate ref. By default inspect returns one definition, up to five tied definitions or up to three excerpts for prose. Limits include `maxTargets`, `maxLines` (1–30), and `maxTokens`. A very small budget can leave no room for a complete line.
- Relationship requests use a symbol with an optional relative file, or a graph ref. Only path also takes `toSymbol` or `toRef`. A successful traversal includes the anchor. Edges point from source to target, including when traversing backwards. `callers` and `callees` require call syntax. Multiple sites can share a caller. `references` includes imports and exports. `path` follows directed calls. `impact` walks backwards through calls, references and inheritance, with candidate tests and chains in traversal order. Paths contain target IDs. The maximum depth is three, with 200 distinct nodes and 500 examined edges. Response budgets can truncate earlier.
- Ref reads validate root, generation, file policy and content. After a generation change, request a new ref. A scoped graph ref keeps its scope during graph traversal. Watch notifications are invalidation hints on Windows and macOS. Status validates membership and known files and may be expensive. A cold reader cannot detect all new files or callers. A ready snapshot always reports `complete=false`. Check `metadata.graph` for age, coverage, stale status and truncation.
- This is static syntax analysis. It supports lexical bindings, relative imports, barrels and basic TypeScript path mappings. Dynamic dispatch, package exports, inherited compiler configuration, framework wiring and some type bindings remain incomplete. An empty path cannot establish absence of runtime dependencies. Use a compiler or application tests for consequential changes.

## Routing discovery and inspection

Use **`mode=auto`** for a single navigation request. Alternatively set `AMBIANCE_GRAPH=auto` on the host to route eligible calls that omit a mode. The default for existing clients is unchanged. Literal `search`, batch requests and explicit lexical or hybrid retrieval retain their own behavior.

```powershell
ambiance explore discover --mode auto --query 'Where are queueJob and queueFlush implemented?' --project-path $project --json
ambiance explore inspect --mode auto --query 'schedule a pending flush' --project-path $project --json
ambiance explore graph --relation dependencies --symbol queueJob --depth 2 --project-path $project --json
```

- Named requests, including quoted names and pairs, go to the graph's declaration index. A partial pair reports the number missing. On a ready graph, set `queryMode=symbol` for an exact lookup with no approximate substitutes. Use `mode=graph` for strict graph lookup even if the index is unavailable.
- Descriptions combine source frequencies, path terms, declaration names and neighboring symbols. A trailing alternative such as “rather than the test helper” does not increase the lexical score of the excluded alternative.
- Automatic routing can consult the existing local semantic index for weak descriptions when the host enables embeddings. It considers a match weak if the graph has no lexical candidates or no file covers 60% of the query terms. The graph still works with embeddings disabled. No query builds an index.
- Auto mode falls back to lexical discovery when appropriate, including a missing or stale graph, unsupported file extensions and empty matches. A description with no usable graph may use ordinary hybrid discovery when embeddings are enabled. The effective route and reason appear under `metadata.graph`.
- For explicit `mode=graph`, `graphBackend=none` is the default. Use `--graph-backend index` for semantic assistance with descriptions from the configured CLI index. Prepare that index separately using `ambiance embeddings create` for the project and the same profile. Check `metadata.graph.indexStatus` and `dense` for actual usage. An unavailable or stale index leaves graph ranking intact. A disabled host rejects an explicit semantic backend. The experimental `graph prepare` command and external encoder and backend paths have been retired.
- `dependencies` follows outgoing calls, references, imports, exports and inheritance edges. `callees` remains restricted to call syntax. Impact walks avoid cyclic chains and prioritize test entry points within each level. Use `evidenceScope=implementation` to suppress tests.
- `graph sync` verifies files even if their timestamps are unchanged. It preserves the generation and references when no indexed content, policy or resolver input changed. `graph status` also checks membership after a restart. A new file can affect resolution even if all known files are unchanged. Run sync after edits.
- Treat references as opaque. Both prior and shorter graph references work with read and graph traversal in the paired builds. Store references only for the lifetime of a matching project snapshot.

The [paired benchmark](graph-routing-benchmark.md) includes accuracy, timing and token counts.

## Verification

Check `ambiance graph status --project-path . --json` from your project root. Ambiance MCP 0.6.0 installs its own copy of the CLI runtime. Use the same project path and Ambiance home in both tools. Contributors can run `npm run test:graph` after compilation.
