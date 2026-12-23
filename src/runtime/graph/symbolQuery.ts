// Shared by Ambiance Memory and CLI. No model, filesystem, or query history.
export type QueryMode = 'auto' | 'verbatim';
export interface SymbolQuery {
  text: string;
  symbols: string[];
}

const common =
  /^(?:true|false|null|undefined|this|self|super|return|class|function|async|await|new|const|var|let|import|export|default|from|if|else|for|while|switch|catch|throw|int|string|boolean|number|void|type|object|array|error|file|code|example|test|tests|it|describe|expect|console|log|require|module|npm|node|index|http|https)$/i;
const navigation =
  /\b(?:find|locate|open|search for|jump to|go to|definition|declaration|defined|declared|implemented|implements|implementation|source file|which file|what file|where (?:is|are|does|can)|show me)\b/i;
// Accept only navigation wording around the name. An unknown qualifier,
// relationship or error description can be more important than the name.
const framing =
  /^(?:please|can|could|you|i|we|me|find|locate|open|search|jump|go|show|where|which|what|is|are|does|the|a|an|of|to|for|and|in|this|our|project|repository|repo|file|source|code|class|function|method|symbol|definition|declaration|defined|declared|declares|defines|implemented|implements|implementation|contains|lives?|located)$/i;
const symbolShape = /[a-z0-9][A-Z]|[a-zA-Z0-9]_[a-zA-Z0-9]|^[$_][a-zA-Z]|^[A-Z]\w*\./;
const file = /\.(?:[mc]?[jt]sx?|py|rb|java|go|rs|cpp|cs|md|json|yaml|yml|vue|html|css)\b/i;

export function prepareSymbolQuery(query: string, mode: QueryMode = 'auto'): SymbolQuery {
  const keep = { text: query, symbols: [] as string[] };
  // A quoted identifier in a navigation request is an explicit name.
  if (mode !== 'verbatim' && navigation.test(query) && query.length <= 220)
    query = query.replace(/(["'])([a-zA-Z_$][\w$]*(?:\.[\w$]+)*)\1/g, '\x60$2\x60');
  if (
    mode === 'verbatim' ||
    !query ||
    query.length > 220 ||
    /[^\w$.,?`() \t]/.test(query) ||
    file.test(query)
  )
    return keep;

  const names = new Set<string>();
  const tokens = /(`?)([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*)(\(\))?\1/g;
  let end = 0;
  let framed = false;
  for (const m of query.matchAll(tokens)) {
    // No partial tokens, argument lists, unmatched quotes, or pasted code.
    if (!/^[ \t,]*$/.test(query.slice(end, m.index))) return keep;
    end = m.index! + m[0].length;
    const token = m[2]!;
    if (!m[1] && !m[3] && !symbolShape.test(token)) {
      if (!framing.test(token)) return keep;
      framed = true;
      continue;
    }
    const name = token.slice(token.lastIndexOf('.') + 1);
    if (token.length > 96 || name.length < 3 || common.test(name) || /^[a-f0-9]{12,}$/i.test(name))
      return keep;
    names.add(token);
    if (names.size > 2) return keep;
  }
  if (
    !names.size ||
    (framed && !navigation.test(query)) ||
    !/^[ \t]*[.?]?[ \t]*$/.test(query.slice(end))
  )
    return keep;
  const symbols = [...names];
  return { text: symbols.join(' '), symbols };
}
