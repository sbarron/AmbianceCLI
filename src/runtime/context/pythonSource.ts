import type { ParsedFile, Symbol } from '../../core/compactor/astParser';
import type Parser from 'tree-sitter';

// Never execute the target's interpreter, imports or initialization files.
export function pythonSource(file: string, text: string, docLines?: Set<number>): ParsedFile {
  const symbols: Symbol[] = [];
  const errors: string[] = [];
  try {
    const NativeParser = require('tree-sitter') as typeof Parser;
    const parser = new NativeParser();
    parser.setLanguage(require('tree-sitter-python'));
    // The Node binding rejects larger strings at its default input buffer.
    // Discovery already bounds the file size. Include room for the terminator.
    const tree = parser.parse(text, undefined, {
      bufferSize: Math.max(32768, Buffer.byteLength(text) + 2),
    });
    const visit = (node: Parser.SyntaxNode, owner?: string) => {
      if (docLines && (node.type === 'module' || node.type === 'block')) {
        const first = node.namedChildren.find(c => c.type !== 'comment');
        if (first?.type === 'expression_statement' && first.firstNamedChild?.type === 'string')
          for (let line = first.startPosition.row; line <= first.endPosition.row; line++)
            docLines.add(line + 1);
      }
      const cls = node.type === 'class_definition';
      const fn = node.type === 'function_definition';
      if (cls || fn) {
        const name = node.childForFieldName('name')?.text;
        if (!name || node.hasError) return;
        const start = node.parent?.type === 'decorated_definition' ? node.parent : node;
        symbols.push({
          name,
          signature: name + (node.childForFieldName('parameters')?.text ?? ''),
          type: cls ? 'class' : owner ? 'method' : 'function',
          ...(fn && owner ? { className: owner, isMethod: true } : {}),
          startLine: start.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          isExported: !name.startsWith('_'),
        });
        owner = cls ? name : undefined;
      }
      for (const child of node.namedChildren) {
        if (
          child.type === 'class_definition' ||
          child.type === 'function_definition' ||
          child.type === 'decorated_definition' ||
          child.type === 'block'
        )
          visit(child, owner);
      }
    };
    visit(tree.rootNode);
    if (tree.rootNode.hasError) errors.push('Incomplete Python syntax');
  } catch {
    errors.push('Python syntax parser unavailable');
  }
  return { absPath: file, language: 'python', symbols, imports: [], exports: [], errors };
}
