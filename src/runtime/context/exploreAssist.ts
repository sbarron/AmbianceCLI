/** Read-only helpers for planning source changes. No index, parser or model needed. */
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { FileDiscovery } from '../../core/compactor/fileDiscovery';
import { isImplementationPath } from './discoveryScope';
import type { ExploreRequest } from './explore';
import { editText, sourceText, type SourceText } from './sourceText';

export interface EditRequest {
  filePath: string;
  startLine?: number;
  endLine?: number;
  old?: string;
  new?: string;
  expectedHash?: string;
}

export const sensitive = (s: string) =>
  /(?:^|\/)(?:\.env(?:\..*)?|auth\.json|\.git)(?:\/|$)|\.(?:pem|key|pfx|p12)$/i.test(s);
const posix = (s: string) => s.replace(/\\/g, '/');

async function catalog(root: string, scope?: string, implementation = false) {
  const discovery = new FileDiscovery(root, { maxFileSize: 200000 });
  const prefix = scope ? posix(path.relative(root, await realpath(path.resolve(root, scope)))) : '';
  if (prefix === '..' || prefix.startsWith('../') || path.isAbsolute(prefix))
    throw Error('Scope leaves project');
  const files = (await discovery.discoverFiles())
    .map(f => posix(f.relPath))
    .filter(
      f =>
        !sensitive(f) &&
        (!prefix || f === prefix || f.startsWith(prefix + '/')) &&
        (!implementation || isImplementationPath(f))
    )
    .sort();
  return { files, limited: discovery.truncated };
}

// Call only for a catalog member or evidence admitted by the ordinary reader.
async function source(root: string, file: string) {
  if (
    sensitive(file) ||
    path.isAbsolute(file) ||
    file.split('/').some(p => !p || p === '..' || p === '.')
  )
    throw Error('Invalid source path');
  const absolute = path.resolve(root, file);
  if ((await realpath(absolute)) !== absolute) throw Error('Source path changed or is a link');
  const info = await stat(absolute);
  if (!info.isFile() || info.size > 200000) throw Error('Source outside file limit');
  const text = await readFile(absolute, 'utf8');
  if (text.includes('\0')) throw Error('Binary source');
  return { ...sourceText(text), hash: createHash('sha256').update(text).digest('hex') };
}

export function validateAssist(a: ExploreRequest) {
  if (a.edits !== undefined && a.action !== 'prepareEdit')
    throw Error('edits requires prepareEdit');
  if (a.offset !== undefined && a.action !== 'inventory') throw Error('offset requires inventory');
  if (a.action !== 'inventory' && a.action !== 'prepareEdit') return;
  if (
    a.mode ||
    a.sessionId ||
    a.ref ||
    a.targetIds ||
    a.selections ||
    a.filePath ||
    a.symbol ||
    a.startLine !== undefined ||
    a.endLine !== undefined ||
    a.queries ||
    a.reranker ||
    a.relation
  )
    throw Error('Do not combine inventory or prepareEdit with other exploration locators');
  if (a.scope !== undefined && (typeof a.scope !== 'string' || !a.scope.trim()))
    throw Error('Invalid scope');
  if (a.evidenceScope !== undefined && !['all', 'implementation'].includes(a.evidenceScope))
    throw Error('Invalid evidenceScope');
  if (a.action === 'inventory') {
    if (
      a.query !== undefined &&
      (typeof a.query !== 'string' || !a.query.trim() || a.query.length > 300)
    )
      throw Error('Use a path fragment of 1-300 characters');
    if (a.offset !== undefined && (!Number.isSafeInteger(a.offset) || a.offset < 0))
      throw Error('Invalid offset');
    return;
  }
  if (a.query !== undefined || !Array.isArray(a.edits) || !a.edits.length || a.edits.length > 10)
    throw Error('prepareEdit requires 1-10 edits');
  for (const e of a.edits) {
    if (
      !e ||
      typeof e.filePath !== 'string' ||
      !e.filePath.trim() ||
      e.filePath.length > 4096 ||
      Object.keys(e).some(
        k => !['filePath', 'startLine', 'endLine', 'old', 'new', 'expectedHash'].includes(k)
      ) ||
      (e.expectedHash !== undefined &&
        (typeof e.expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(e.expectedHash))) ||
      (e.new !== undefined && (typeof e.new !== 'string' || e.new.length > 16000)) ||
      (e.old !== undefined
        ? typeof e.old !== 'string' ||
          !e.old.length ||
          e.old.length > 16000 ||
          e.startLine !== undefined ||
          e.endLine !== undefined
        : !Number.isSafeInteger(e.startLine) ||
          e.startLine! < 1 ||
          !Number.isSafeInteger(e.endLine) ||
          e.endLine! < e.startLine!)
    )
      throw Error(
        'Each edit needs a filePath and either exact old text or a positive startLine/endLine range'
      );
  }
}

export async function assistAction(a: ExploreRequest, signal?: AbortSignal) {
  const budget = a.maxTokens ?? 4000,
    limit = a.maxTargets ?? 30;
  if (
    !Number.isInteger(budget) ||
    budget < 256 ||
    budget > 16000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (a.maxEncodedChars !== undefined &&
      (!Number.isFinite(a.maxEncodedChars) || a.maxEncodedChars < 1024))
  )
    throw Error('Invalid inventory or edit budget');
  const root = await realpath(a.projectPath || process.cwd());
  const { files, limited } = await catalog(root, a.scope, a.evidenceScope === 'implementation');
  const result: any = {
    success: true,
    kind: 'exploration',
    action: a.action,
    targets: [],
    evidence: [],
    metadata: { evidenceScope: a.evidenceScope || 'all', discoveryLimited: limited },
  };
  const fits = () => {
    const raw = JSON.stringify(result);
    return (
      raw.length <= budget * 4 &&
      (a.maxEncodedChars === undefined ||
        raw.length + JSON.stringify(raw).length <= a.maxEncodedChars)
    );
  };
  signal?.throwIfAborted();
  if (a.action === 'inventory') {
    const term = a.query?.trim().toLowerCase();
    const matches = term ? files.filter(f => f.toLowerCase().includes(term)) : files;
    const offset = a.offset ?? 0;
    const page = (result.inventory = {
      total: matches.length,
      files: [] as string[],
      nextOffset: null as number | null,
    });
    for (const f of matches.slice(offset, offset + limit)) {
      page.files.push(f);
      const next = offset + page.files.length;
      page.nextOffset = next < matches.length ? next : null;
      if (!fits()) {
        page.files.pop();
        if (!page.files.length) throw Error('Increase maxTokens to fit the next path');
        page.nextOffset = next - 1;
        break;
      }
    }
    return result;
  }
  const known = new Set(files),
    loaded = new Map<string, Awaited<ReturnType<typeof source>>>();
  const plans: {
    file: string;
    old: string;
    new?: string;
    lineEnding: SourceText['lineEnding'];
    hash: string;
    startLine: number;
    endLine: number;
  }[] = [];
  const spans: { file: string; start: number; end: number }[] = [];
  for (const [index, e] of a.edits!.entries()) {
    signal?.throwIfAborted();
    const file = posix(e.filePath);
    if (!known.has(file)) throw Error('Edit ' + index + ' is outside the discovered source set');
    const src = loaded.get(file) ?? (await source(root, file));
    loaded.set(file, src);
    if (e.expectedHash && e.expectedHash !== src.hash)
      throw Error('Stale source for edit ' + index + '. Read it again.');
    const count = src.lines.length - Number(src.text.endsWith('\n'));
    if (e.old === undefined && e.endLine! > count)
      throw Error('Edit ' + index + ' exceeds ' + count + ' lines');
    const old =
      e.old === undefined ? src.excerpt(e.startLine!, e.endLine!) : editText(e.old, src.lineEnding);
    const replacement = e.new === undefined ? undefined : editText(e.new, src.lineEnding);
    const start = src.text.indexOf(old);
    if (!old || start < 0)
      throw Error('Missing text at edit ' + index + '. Read the current source.');
    if (src.text.indexOf(old, start + 1) >= 0)
      throw Error('Ambiguous edit ' + index + '. Include more context.');
    if (old === replacement) throw Error('Unchanged edit ' + index);
    const end = start + old.length;
    if (
      (src.text[start - 1] === '\r' && src.text[start] === '\n') ||
      (src.text[end - 1] === '\r' && src.text[end] === '\n')
    )
      throw Error('Edit ' + index + ' splits a CRLF pair. Include both characters.');
    if (spans.some(s => s.file === file && s.start < end && start < s.end))
      throw Error('Overlapping edit ' + index);
    spans.push({ file, start, end });
    const startLine = src.text.slice(0, start).split('\n').length;
    plans.push({
      file,
      old,
      new: replacement,
      lineEnding: src.lineEnding,
      hash: src.hash,
      startLine,
      endLine: startLine + old.split('\n').length - 1,
    });
  }
  // Sequential exact replacement must also work after earlier replacements.
  const preview = new Map<string, string>();
  for (const p of plans) {
    const current = preview.get(p.file) ?? loaded.get(p.file)!.text;
    const at = current.indexOf(p.old);
    if (at < 0 || at !== current.lastIndexOf(p.old))
      throw Error('Earlier replacement invalidates a later edit');
    if (p.new !== undefined)
      preview.set(p.file, current.slice(0, at) + p.new + current.slice(at + p.old.length));
  }
  result.edits = plans;
  result.ready = plans.every(p => p.new !== undefined);
  if (!fits()) throw Error('Edit preview exceeds budget. Narrow the edits or increase maxTokens.');
  return result;
}

// Optional hints never evict primary evidence. Check anchors in the full live file.
export async function addAssistHints(
  root: string,
  a: ExploreRequest,
  result: any,
  includeInventory: boolean,
  fits: (r: unknown) => boolean,
  signal?: AbortSignal
) {
  if (includeInventory) {
    const { files, limited } = await catalog(root, a.scope, a.evidenceScope === 'implementation');
    result.inventory = {
      total: files.length,
      files: files.slice(0, 12),
      discoveryLimited: limited,
    };
    while (
      result.inventory.files.length &&
      (!fits(result) || JSON.stringify(result.inventory).length > 640)
    )
      result.inventory.files.pop();
    if ((!result.inventory.files.length && files.length) || !fits(result)) delete result.inventory;
  }
  const terms =
    (a.queries ?? [a.query ?? ''])
      .join(' ')
      .toLowerCase()
      .match(/[a-z0-9_$]{3,}/g) ?? [];
  const seen = new Set<string>();
  for (const e of result.evidence ?? []) {
    signal?.throwIfAborted();
    if (seen.size >= 3) break;
    if (!e.file || seen.has(e.file) || !e.content || !Number.isInteger(e.start)) continue;
    seen.add(e.file);
    const src = await source(root, e.file);
    const lines = src.lines;
    const candidates = (e.content as string)
      .split(/\r?\n/)
      .map((old, i) => ({
        old,
        line: e.start + i,
        score: terms.filter(term => old.toLowerCase().includes(term)).length,
      }))
      .filter(
        x =>
          x.old.length <= 160 &&
          x.old.trim().length >= 6 &&
          !/^\s*(\/\/|\/\*|\*)/.test(x.old) &&
          lines[x.line - 1] === x.old
      )
      .sort((x, y) => y.score - x.score);
    const anchor = candidates
      .slice(0, 12)
      .find(x => src.text.indexOf(x.old) === src.text.lastIndexOf(x.old));
    if (!anchor) continue;
    e.editAnchor = { line: anchor.line, old: anchor.old };
    if (!fits(result)) delete e.editAnchor;
  }
}
