import { prepareSymbolQuery } from '../symbolQuery';

describe('identifier navigation', () => {
  test.each([
    ['Where is Worker.parseBody() defined?', 'Worker.parseBody'],
    ['Find parse_body and parse_body', 'parse_body'],
    ['Locate `render`', 'render'],
    ['Which file declares loadHTTPServer and read_cache?', 'loadHTTPServer read_cache'],
  ])('focuses %s', (query, text) => {
    expect(prepareSymbolQuery(query)).toEqual({ text, symbols: text.split(' ') });
    expect(prepareSymbolQuery(query, 'verbatim')).toEqual({ text: query, symbols: [] });
  });
  test.each([
    'Where is the billing service?',
    'Why is parseBody failing?',
    'Find callers of parseBody',
    'Find parseBody in the payments module',
    'Find parseBody without readCache',
    'Where is parseBody defined in the other repository?',
    'Find parseBody(value)',
    'Find parseBody in the tests',
    'Find parseBody in src/input.ts',
    'How does text wrap?\n```\nstartServer()',
    'Find getOne getTwo getThree getFour getFive',
    'Find https://samples.example/readCache',
    'Where is undefined?',
  ])('preserves %s', query => {
    expect(prepareSymbolQuery(query).text).toEqual(query);
    expect(prepareSymbolQuery(query).symbols).toEqual([]);
  });
  test('excludes paths, URL components, fenced traces and oversized input', () => {
    expect(
      prepareSymbolQuery('src/loadData.ts https://a.test/parseData\n```\nrunThis()').symbols
    ).toEqual([]);
    expect(prepareSymbolQuery('Find loadData' + ' '.repeat(16384)).symbols).toEqual([]);
  });
});
