/** Rank attributable passages. Metadata always points back into the same source. */
import { CodeLexicalIndex } from '../../local/localHybridRetrieval';
import { scoreEttin } from '../../local/ettin';

type Label = {
  kind: 'heading' | 'caption' | 'units' | 'period' | 'columns' | 'signature';
  line: number;
  text: string;
};
interface Section {
  start: number;
  end: number;
}
export interface Passage {
  filePath: string;
  chunkIndex: number;
  start: number;
  end: number;
  content: string;
  context: Label[];
  section?: Section;
  page?: number;
  /** 1-based, end exclusive, only for excerpts within a single long line. */
  columns?: [number, number];
}

const SIZE = 1000;
const isDivider = (s: string) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(s);
function headingLevel(line: string, next: string): number {
  const atx = line.match(/^(#{1,6})\s+\S/);
  if (atx) return atx[1].length;
  const html = line.match(/^<h([1-6])\b/i);
  if (html) return Number(html[1]);
  if (/^(?:={3,}|-{3,})\s*$/.test(next) && !line.includes('|')) return next.startsWith('=') ? 1 : 2;
  if (/^(?:section|article|part|item)\s+[\dIVX]+\b/i.test(line)) return 2;
  if (/^(?:\*{2,3}|__)[^*_\n]{2,140}(?:\*{2,3}|__)(?:\s|$)/.test(line)) return 3;
  return 0;
}

function metadataKind(text: string): Label['kind'] | undefined {
  // A unit mentioned in a long paragraph isn't a label for following passages.
  if (text.length > 320) return undefined;
  if (/^(?:table|schedule|exhibit|figure)\s+(?!of contents)[\w.-]+/i.test(text)) return 'caption';
  if (
    /(?:\bin (?:thousands|millions|billions)\b|\b(?:units?|currency|scale)\s*[:=]|\b(?:usd|eur|gbp)\s+(?:000|millions|thousands)\b)/i.test(
      text
    )
  )
    return 'units';
  if (
    /^(?:as (?:of|at)|(?:fiscal |calendar )?(?:years?|quarters?|periods?|months?) (?:ending|ended)|(?:effective|inspection|revision|report) date|date\s*:|(?:FY|fiscal)\s*\d{4}\b|(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2})/i.test(
      text
    )
  )
    return 'period';
  return undefined;
}

export function passages(filePath: string, lines: string[], code: boolean): Passage[] {
  const result: Passage[] = [];
  const stack: Array<{ level: number; label: Label; section: Section }> = [];
  const labels = new Map<Label['kind'], Label>();
  const tableFile = /\.(?:csv|tsv)$/i.test(filePath);
  const paged = !code && lines.some(line => line.startsWith('\f'));
  let page = 1;
  let section: Section = { start: 1, end: lines.length };
  let start = 0,
    size = 0;
  let fence = '';
  const emit = (from: number, to: number, content: string, columns?: [number, number]) => {
    if (!content.trim()) return;
    result.push({
      filePath,
      chunkIndex: result.length,
      start: from + 1,
      end: to + 1,
      content,
      context: [...stack.map(x => x.label), ...labels.values()],
      ...(code ? {} : { section }),
      ...(paged && { page }),
      ...(columns && { columns }),
    });
  };
  const flush = (stop: number) => {
    if (stop > start) emit(start, stop - 1, lines.slice(start, stop).join('\n'));
    start = stop;
    size = 0;
  };
  let previousRow = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      text = line.trim(),
      next = (lines[i + 1] || '').trim();
    if (paged && line.startsWith('\f')) {
      flush(i);
      page++;
    }
    const mark = !code && text.match(/^(```|~~~)/)?.[1];
    if (mark) fence = !fence ? mark : fence === mark ? '' : fence;
    if (text && !fence && !mark) {
      const label = (kind: Label['kind']): Label => ({ kind, line: i + 1, text: line });
      if (code) {
        if (
          /^(?:(?:export|default|async|public|private|static|abstract)\s+)*(?:class|function|def|interface|fn|func|type|struct)\s+\w/.test(
            text
          )
        ) {
          flush(i);
          labels.clear();
          if (line.length <= 320) labels.set('signature', label('signature'));
        }
      } else {
        const row = tableFile || text.includes('|') || text.includes('\t') || /<tr\b/i.test(text);
        const level = !row && line.length <= 400 ? headingLevel(text, next) : 0;
        if (level) {
          flush(i);
          while (stack.length && stack[stack.length - 1].level >= level)
            stack.pop()!.section.end = i;
          if (!stack.length && section.start === 1 && section.end === lines.length && i > 0)
            section.end = i;
          section = { start: i + 1, end: lines.length };
          stack.push({ level, label: label('heading'), section });
          labels.clear();
        } else {
          const kind = !row ? metadataKind(text) : undefined;
          const header =
            row &&
            !isDivider(text) &&
            (tableFile
              ? !labels.has('columns')
              : isDivider(next) ||
                /<th\b/i.test(text) ||
                (!previousRow &&
                  !labels.has('columns') &&
                  text.length <= 400 &&
                  /\p{L}/u.test(text)));
          if (
            kind ||
            header ||
            (!row && previousRow && !/^(?:\(?continued\)?|page \d+)/i.test(text))
          ) {
            flush(i);
            if ((kind === 'caption' && labels.has('caption')) || (!row && previousRow))
              labels.clear();
            if (kind) labels.set(kind, label(kind));
            if (header) labels.set('columns', label('columns'));
          }
        }
        previousRow = row;
      }
    }
    if (size + line.length + 1 > SIZE) flush(i);
    if (line.length > SIZE) {
      // Keep exact offsets even for single-line extracts. Prefer a sentence or word boundary.
      let lo = 0;
      while (lo < line.length) {
        let hi = Math.min(line.length, lo + SIZE);
        if (hi < line.length) {
          const sentence = line.lastIndexOf('. ', hi - 2);
          const space = line.lastIndexOf(' ', hi - 1);
          if (sentence > lo + SIZE / 2) hi = sentence + 1;
          else if (space > lo + SIZE / 2) hi = space + 1;
          if (/[\uD800-\uDBFF]/.test(line[hi - 1])) hi--;
        }
        emit(i, i, line.slice(lo, hi), [lo + 1, hi + 1]);
        lo = hi;
      }
      start = i + 1;
    } else size += line.length + 1;
  }
  flush(lines.length);
  return result;
}

export type Reranker = 'bm25' | 'ettin';

/** Always rank the same BM25 shortlist. Fuse ranks rather than incomparable raw scores. */
export async function rankPassages(
  items: Passage[],
  query: string,
  reranker: Reranker,
  signal?: AbortSignal
) {
  const index = new CodeLexicalIndex(
    items.map((p, i) => ({
      id: String(i),
      filePath: p.filePath,
      chunkIndex: p.chunkIndex,
      content: searchText(p),
    }))
  );
  const pool = index
    .search(query, 40)
    .map(({ id }, i) => ({ passage: items[Number(id)], bm25Rank: i + 1 }));
  if (reranker === 'bm25') return pool.map(hit => ({ ...hit, ettinRank: undefined }));
  const scores = await scoreEttin(
    query,
    pool.map(hit => searchText(hit.passage)),
    signal
  );
  const order = pool.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
  const ranked = pool.map((hit, i) => ({ ...hit, ettinRank: order.indexOf(i) + 1 }));
  const rrf = (r: (typeof ranked)[number]) => 1 / (60 + r.bm25Rank) + 1 / (60 + r.ettinRank);
  return ranked.sort((a, b) => rrf(b) - rrf(a) || a.bm25Rank - b.bm25Rank);
}

function searchText(p: Passage) {
  const prefix = p.context
    .filter(x => x.line < p.start)
    .map(x => x.text.slice(0, 300))
    .join('\n');
  return prefix ? prefix + '\n' + p.content : p.content;
}
