import { scoreEttin } from '../../local/ettin';
import { passages, rankPassages } from './evidence';

jest.mock('../../local/ettin', () => ({ scoreEttin: jest.fn() }));

const score = jest.mocked(scoreEttin);

beforeEach(() => score.mockReset());

test('only lexical candidates reach the scorer and rank fusion breaks ties in BM25 order', async () => {
  const docs = Array.from(
    { length: 45 },
    (_, i) => passages(String(i).padStart(2, '0') + '.md', ['matched word'], false)[0]
  );
  docs.push(passages('other.md', ['different term'], false)[0]);
  const lexical = await rankPassages(docs, 'matched', 'bm25');
  expect(score).not.toHaveBeenCalled();
  expect(lexical).toHaveLength(40);
  score.mockResolvedValueOnce(lexical.map((_, i) => (i === 2 ? 5 : i === 0 ? -2 : 1)));
  const reranked = await rankPassages(docs, 'matched', 'ettin');
  expect(score).toHaveBeenCalledTimes(1);
  expect(score.mock.calls[0][1]).toHaveLength(40);
  expect(reranked[0]).toMatchObject({ bm25Rank: 3, ettinRank: 1 });
  expect(reranked[1]).toMatchObject({ bm25Rank: 2, ettinRank: 2 });
  expect(reranked.map(r => r.passage.filePath).sort()).toEqual(
    lexical.map(r => r.passage.filePath)
  );
});

test('a nested label is local to its section and code fences cannot create headings', () => {
  const lines = [
    '# Contract',
    '## Reseal',
    '### Warranty',
    '~~~md',
    '# sample',
    '~~~',
    'valid for 12 months',
    '## Replacement',
    'No coverage',
  ];
  const docs = passages('scope.md', lines, false);
  const warranty = docs.find(d => d.content.includes('12 months'))!;
  expect(warranty.section).toEqual({ start: 3, end: 7 });
  expect(warranty.context.map(l => l.text)).toEqual(lines.slice(0, 3));
  const replacement = docs.find(d => d.content.includes('No coverage'))!;
  expect(replacement.context.map(l => l.text)).toEqual(['# Contract', '## Replacement']);
});

test('separate rows retain only the current table caption, columns, period and unit lines', () => {
  const lines = [
    '# Project',
    'Table 1. Original',
    'Units: USD',
    'Year ended 2024',
    '| Item | Price |',
    '|---|---|',
    '| Paint | 25 |',
    'Table 2. Revision',
    'Units: hours',
    'Year ended 2025',
    '| Work | Duration |',
    '|---|---|',
    '| Primer | 40 |',
  ];
  const docs = passages('work.md', lines, false);
  expect(docs.find(d => d.content.includes('Primer'))!.context.map(x => x.line)).toEqual([
    1, 8, 9, 10, 11,
  ]);
});
