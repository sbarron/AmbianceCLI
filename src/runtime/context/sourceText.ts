/** Line numbers for search, original string offsets for edit-ready evidence. */
export function sourceText(text: string) {
  const lines: string[] = [];
  const starts: number[] = [];
  let from = 0;
  let lf = false;
  let crlf = false;
  for (;;) {
    starts.push(from);
    const next = text.indexOf('\n', from);
    if (next === -1) {
      lines.push(text.slice(from));
      break;
    }
    const paired = text[next - 1] === '\r';
    if (paired) crlf = true;
    else lf = true;
    lines.push(text.slice(from, paired ? next - 1 : next));
    from = next + 1;
  }
  const lineEnding: 'CRLF' | 'LF' | 'mixed' | 'none' = crlf
    ? lf
      ? 'mixed'
      : 'CRLF'
    : lf
      ? 'LF'
      : 'none';
  // Inclusive, one-based. A selected final empty line includes the preceding break.
  function excerpt(start: number, end: number) {
    const last = Math.min(lines.length, end) - 1;
    if (start < 1 || start > last + 1) return '';
    return text.slice(starts[start - 1], starts[last] + lines[last].length);
  }
  return { text, lines, lineEnding, excerpt };
}

export type SourceText = ReturnType<typeof sourceText>;

/** A mixed file has no safe default. Require literal matches and keep supplied breaks. */
export function editText(value: string, style: SourceText['lineEnding']) {
  if (style === 'CRLF') return value.replace(/\r?\n/g, '\r\n');
  if (style === 'LF') return value.replace(/\r\n/g, '\n');
  return value;
}
