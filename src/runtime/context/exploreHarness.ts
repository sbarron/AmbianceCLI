/** Opt-in, per-task policy shared by CLI invocations and MCP. No source is cached. */
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { GraphRequest } from '../graph/query';
import type { ExploreRequest, ExploreSelection, HarnessMode } from './explore';
import { loadExplorationSession } from './explorationSession';
import { addAssistHints } from './exploreAssist';

type Request = ExploreRequest | GraphRequest;
type Dispatch = (request: Request, recoverRanges?: boolean) => Promise<any>;
interface State {
  calls: number;
  lines: Record<string, string>;
  mode?: HarnessMode;
  spent?: number;
  misses?: string[];
  recovery?: boolean;
  inventorySent?: boolean;
}
interface Excerpt {
  file: string;
  start: number;
  end: number;
  content: string;
  lineEnding?: string;
  ref?: string;
  targetId?: string;
  completeSymbol?: boolean;
}
interface Target {
  ref: string;
  file: string;
  start: number;
  end: number;
  reason?: { line?: number; detail?: string };
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const maxCalls = 6;
const taskTokens = 24000;
const recoveryTokens = 2000;

// Discovery batches can carry candidates inside results rather than targets.
function recoveryHint(action: string, data: any): string | undefined {
  const results = data.results || [];
  if (action === 'read') {
    const missing = results.filter((r: any) => ['error', 'budget_deferred'].includes(r.outcome));
    if (
      missing.length ||
      data.deferred?.length ||
      (data.metadata?.truncated && !data.evidence?.length && !data.alreadyDelivered?.length)
    ) {
      const indexes = missing.map((r: any) => r.index).join(',');
      return `Retry only missing reads${indexes ? ' at indexes ' + indexes : ''} with corrected locators or shorter ranges.`;
    }
  }
  if (
    ['search', 'discover', 'inspect'].includes(action) &&
    !data.targets?.length &&
    !data.known?.length &&
    !data.evidence?.length &&
    !data.alreadyDelivered?.length &&
    !results.some((r: any) => r.targets?.length || r.known?.length)
  )
    return 'Try another symbol or subsystem with discover before shell. Widen scope only if permitted.';
}
const validText = (v: unknown, n = 300) =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= n;

function validateSelection(s: ExploreSelection, session?: string) {
  if (
    !s ||
    typeof s !== 'object' ||
    [s.ref, s.filePath, s.targetIds].filter(x => x !== undefined).length !== 1
  )
    throw Error('Supply exactly one of ref, filePath or targetIds per selection');
  if (
    (s.ref !== undefined && !validText(s.ref, 160)) ||
    (s.filePath !== undefined && !validText(s.filePath, 4096)) ||
    (s.symbol !== undefined && (!s.filePath || !validText(s.symbol))) ||
    (s.targetIds !== undefined &&
      (!session ||
        !Array.isArray(s.targetIds) ||
        !s.targetIds.length ||
        s.targetIds.length > 10 ||
        s.targetIds.some(x => !validText(x))))
  )
    throw Error('Use a file with optional symbol, a ref, or sessionId with 1-10 targetIds');
  if (
    (s.startLine !== undefined && (!Number.isInteger(s.startLine) || s.startLine < 1)) ||
    (s.endLine !== undefined &&
      (!Number.isInteger(s.endLine) || !s.startLine || s.endLine < s.startLine)) ||
    (s.ref && s.startLine !== undefined && s.endLine === undefined)
  )
    throw Error('Expected positive, ordered source line numbers');
}

function validate(a: Request) {
  const action = a.action || 'search';
  const request = a as ExploreRequest;
  const { queries, selections } = request;
  for (const [name, value, min, max] of [
    ['maxTokens', a.maxTokens, 256, 16000],
    ['maxTargets', a.maxTargets, 1, 50],
    ['maxLines', (a as GraphRequest).maxLines, 1, 30],
    ['depth', (a as GraphRequest).depth, 1, 3],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < min || value > max))
      throw Error(name + ' must be an integer from ' + min + ' to ' + max);
  }
  if (a.query !== undefined && !validText(a.query, action === 'evidence' ? 1200 : 300))
    throw Error('Invalid or overlong exploration query');
  if (
    queries !== undefined &&
    (!['search', 'discover'].includes(action) ||
      a.query !== undefined ||
      !Array.isArray(queries) ||
      !queries.length ||
      queries.length > 10 ||
      queries.some(q => !validText(q)))
  )
    throw Error('Use queries instead of query for 1-10 search or discovery terms');
  if (['search', 'discover', 'inspect', 'evidence'].includes(action) && !a.query && !queries)
    throw Error('A query is required');
  if (selections !== undefined) {
    if (
      action !== 'read' ||
      !Array.isArray(selections) ||
      !selections.length ||
      selections.length > 10 ||
      a.ref ||
      a.filePath ||
      request.targetIds ||
      a.symbol ||
      request.startLine !== undefined ||
      request.endLine !== undefined
    )
      throw Error('Use 1-10 read selections without top-level locators');
    for (const selection of selections) validateSelection(selection, a.sessionId);
  } else if (action === 'read' || action === 'follow') {
    validateSelection(request, a.sessionId);
  }
  if (
    action === 'follow' &&
    !['definition', 'references', 'dependencies', 'routes'].includes(a.relation || '')
  )
    throw Error('Use follow with definition, references, dependencies or routes');
}

// Only hash lines that actually reached the caller. Always run the ordinary
// discovery, permissions and stale-ref checks before comparing fresh content.
function fingerprints(e: Excerpt): [string, string][] {
  const file = digest(e.file);
  const lines = e.lineEnding === 'CRLF' ? e.content.split('\r\n') : e.content.split('\n');
  return lines.map((line, i) => [
    file + ':' + (e.start + i),
    digest((e.lineEnding || '') + '\0' + line),
  ]);
}

function additions(targets: Target[], evidence: Excerpt[]): ExploreSelection[] {
  const chosen: ExploreSelection[] = [];
  const seen = new Set<string>();
  // Give different terms a chance before expanding a second hit for one term.
  const candidates = targets.filter(t => {
    if (!t.ref || evidence.some(e => e.ref === t.ref && e.completeSymbol)) return false;
    const key = t.reason?.detail || t.file;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const t of candidates.slice(0, 3)) {
    const at = t.reason?.line;
    // Very long literal matches can still yield a useful window in this call.
    if (at && t.end - t.start > 75) {
      chosen.push({
        filePath: t.file,
        startLine: Math.max(t.start, at - 10),
        endLine: Math.min(t.end, at + 20),
      });
    } else chosen.push({ ref: t.ref });
  }
  return chosen;
}

export async function runHarness(
  args: Request & { harnessId?: string; harnessMode?: HarnessMode },
  dispatch: Dispatch,
  signal?: AbortSignal
) {
  const { harnessId, harnessMode, ...query } = args;
  if (harnessMode !== undefined && !['fixed', 'range', 'adaptive', 'assist'].includes(harnessMode))
    throw Error('harnessMode must be fixed, range, adaptive or assist');
  if (typeof harnessId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(harnessId))
    throw Error('Use a task-specific harnessId of 1-80 letters, digits, underscores or hyphens');
  validate(query);
  const root = await realpath(args.projectPath || process.cwd());
  const fileKey = digest(root + '\0' + harnessId);
  const dir = join(
    process.env.AMBIANCE_HOME || join(homedir(), '.ambiance'),
    'exploration',
    'tasks'
  );
  const session = await loadExplorationSession(dir, fileKey, 'openOrCreate');
  const state: State = session.state
    ? JSON.parse(session.state)
    : { calls: 0, lines: {}, mode: harnessMode };
  // Existing P0 sessions have no mode. Pin each ID to its original policy.
  const mode = state.mode ?? 'fixed';
  if (harnessMode !== undefined && harnessMode !== mode)
    throw Error('Use a fresh harnessId to change harnessMode');
  const adaptive = mode === 'adaptive';
  const recover = adaptive || mode === 'range';
  const action = args.action || 'search';
  const left = adaptive ? taskTokens - (state.spent ?? 0) : Infinity;
  const limit = maxCalls + (adaptive && state.recovery ? 1 : 0);
  const budget = Math.min(
    args.maxTokens ?? 4000,
    left,
    state.calls >= maxCalls ? recoveryTokens : Infinity
  );
  const fits = (value: unknown) => {
    const json = JSON.stringify(value);
    return (
      json.length <= budget * 4 &&
      (args.maxEncodedChars === undefined ||
        json.length + JSON.stringify(json).length <= args.maxEncodedChars)
    );
  };
  const stop = 'Stop exploring. Use the evidence already returned and submit the repair.';
  if (state.calls >= limit || budget < 256)
    return {
      success: true,
      kind: 'exploration',
      action,
      targets: [],
      evidence: [],
      metadata: { evidenceScope: args.evidenceScope || 'all' },
      harness: {
        remaining: 0,
        exhausted: true,
        guidance: stop,
        ...(mode === 'fixed' ? {} : { mode }),
      },
    };

  state.calls++;
  const remaining = limit - state.calls;
  const harness = {
    ...(mode === 'fixed' ? {} : { mode }),
    ...(adaptive ? { recovery: !!state.recovery } : {}),
    remaining,
    exhausted: remaining === 0,
    batchedReads: 0,
    omitted: 0,
    guidance: !remaining
      ? stop
      : remaining <= 2
        ? 'Finish now if possible. Batch only missing lines in one read.'
        : 'Stop if the fix is grounded. Otherwise batch missing queries or read selections.',
  };
  try {
    const data = await dispatch({ ...query, maxTokens: budget }, recover);
    const response = { ...data, harness };
    const proposed: Excerpt[] = [...(data.evidence || [])];
    if (['search', 'discover', 'inspect'].includes(action) && budget >= 1000) {
      const selections = additions(data.targets || [], proposed);
      if (selections.length) {
        const more = await dispatch(
          {
            projectPath: root,
            action: 'read',
            selections,
            maxTokens: Math.min(budget, 3200),
            maxEncodedChars: args.maxEncodedChars,
          },
          recover
        );
        harness.batchedReads = selections.length;
        for (const extra of more.evidence as Excerpt[]) {
          const i = proposed.findIndex(
            e => e.file === extra.file && extra.start <= e.start && extra.end >= e.end
          );
          if (i >= 0) {
            const candidate = proposed.slice();
            candidate[i] = extra;
            if (fits({ ...response, evidence: candidate })) proposed[i] = extra;
          } else if (fits({ ...response, evidence: [...proposed, extra] })) proposed.push(extra);
        }
      }
    }

    response.evidence = [];
    const fresh = new Map<Excerpt, [string, string][]>();
    for (const e of proposed) {
      if (typeof e.content !== 'string' || !e.file || !Number.isInteger(e.start)) {
        response.evidence.push(e);
        continue;
      }
      const lines = fingerprints(e);
      if (
        lines.every(([key, value]) => state.lines[key] === value) ||
        [...fresh.keys()].some(x => x.file === e.file && x.start <= e.start && x.end >= e.end)
      ) {
        harness.omitted++;
        // Acknowledge the selection without replaying the source.
        (response.alreadyDelivered ??= []).push({
          file: e.file,
          start: e.start,
          end: e.end,
          ref: e.ref,
        });
        for (const item of response.results || [])
          if (e.targetId && item.targetIds?.includes(e.targetId))
            item.outcome = 'already_delivered';
      } else {
        fresh.set(e, lines);
        response.evidence.push(e);
      }
    }
    if (harness.omitted && remaining)
      harness.guidance =
        'Unchanged source omitted. Use prior excerpts or select a different region.';

    if (adaptive && remaining && !harness.omitted)
      harness.guidance =
        'Stop when grounded. For gaps, batch missing reads or try a different lead before shell.';

    if (
      response.evidence.some((e: Excerpt) => e.lineEnding === 'CRLF' || e.lineEnding === 'mixed')
    ) {
      const guidance = harness.guidance;
      harness.guidance += ' Copy exact line endings in old and new. For CRLF use \\r\\n in JSON.';
      if (!fits(response)) harness.guidance = guidance;
    }

    // Guidance and all auto-reads share the caller's original response limit.
    function trimToBudget() {
      if (!fits(response)) {
        response.metadata = { ...response.metadata, truncated: true };
        if (response.inventory) {
          const page = response.inventory;
          const offset = (args as ExploreRequest).offset ?? 0;
          while (!fits(response) && page.files.length > 1) {
            page.files.pop();
            page.nextOffset = offset + page.files.length;
          }
        }
        for (const key of ['known', 'alreadyDelivered', 'targets', 'evidence']) {
          while (!fits(response) && response[key]?.length) {
            const removed = response[key].pop();
            if (key === 'evidence' && removed.targetId)
              for (const item of response.results || [])
                if (item.targetIds?.includes(removed.targetId)) item.outcome = 'budget_deferred';
          }
        }
        if (!fits(response)) throw Error('Response metadata exceeds budget; increase maxTokens');
      }
    }
    trimToBudget();
    if (mode === 'assist') {
      if (['search', 'inspect', 'discover', 'read'].includes(action)) {
        try {
          await addAssistHints(
            root,
            query as ExploreRequest,
            response,
            !state.inventorySent,
            fits,
            signal
          );
        } catch {
          // A file may disappear after retrieval. Optional hints must not lose a valid read.
          signal?.throwIfAborted();
        }
      }
      if (response.inventory) state.inventorySent = true;
    }
    if (adaptive) {
      const hint = recoveryHint(action, response);
      if (hint && state.calls <= maxCalls) {
        // Changing just the token allowance does not make a repeated miss new.
        const { maxTokens, maxEncodedChars, ...locator } = query;
        const key = digest(JSON.stringify(locator));
        const misses = (state.misses ??= []);
        if (!misses.includes(key)) {
          misses.push(key);
          if (!state.recovery && state.calls >= maxCalls - 1 && left >= 512) {
            state.recovery = harness.recovery = true;
            harness.remaining++;
            harness.exhausted = false;
          }
        }
        if (harness.remaining) harness.guidance = hint;
      }
      trimToBudget();
      const cost = () => Math.ceil(JSON.stringify(response).length / 4);
      if (left - cost() < 256) {
        harness.remaining = 0;
        harness.exhausted = true;
        harness.guidance = stop;
        trimToBudget();
        // Do not reopen a task if shorter stop guidance freed a few characters.
        state.spent = taskTokens;
      } else state.spent = (state.spent ?? 0) + cost();
    }
    for (const e of response.evidence)
      for (const [key, value] of fresh.get(e) || []) state.lines[key] = value;
    return response;
  } finally {
    // Failed backend calls also spend a turn. Concurrent updates fail the
    // revision check rather than overwriting another process's history.
    if (!signal?.aborted) session.save(JSON.stringify(state));
  }
}
