import type { ParsedFile } from '../../core/compactor/astParser';
import type { Node } from '@babel/types';

// Discovery only needs names and source spans. For function-only modules
// use the actual Babel syntax tree without loading the scope/traversal stack.
// Decline unfamiliar shapes. In particular, never silently omit nested names.
export function functionModule(
  absPath: string,
  language: 'javascript' | 'typescript',
  text: string
): ParsedFile | undefined {
  // Avoid a second parse on the common mixed-module path.
  if (!text.includes('function') || /\b(?:class|const|let|var|interface|type|import)\b/.test(text))
    return;
  const { parse } = require('@babel/parser') as typeof import('@babel/parser');
  try {
    const { program } = parse(text, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
    const symbols: ParsedFile['symbols'] = [];
    for (const statement of program.body) {
      const exported =
        statement.type === 'ExportNamedDeclaration' ||
        statement.type === 'ExportDefaultDeclaration';
      const fn = exported ? statement.declaration : statement;
      if (fn?.type !== 'FunctionDeclaration' || !fn.loc || !fn.id) return;
      if (fn.params.some(p => p.type !== 'Identifier') || fn.typeParameters) return;
      if (!simpleBody(fn.body)) return;
      symbols.push({
        name: fn.id.name,
        type: 'function',
        signature: fn.id.name,
        startLine: fn.loc.start.line,
        endLine: fn.loc.end.line,
        isExported: exported,
        isAsync: fn.async,
      });
    }
    return { absPath, language, symbols, imports: [], exports: [], errors: [] };
  } catch {
    return; // Let ASTParser apply its normal recovery and diagnostics.
  }
}

function simpleBody(node: Node): boolean {
  switch (node.type) {
    case 'BlockStatement':
      return node.body.every(simpleBody);
    case 'ExpressionStatement':
      return simpleBody(node.expression);
    case 'ReturnStatement':
      return !node.argument || simpleBody(node.argument);
    case 'AwaitExpression':
    case 'UnaryExpression':
      return simpleBody(node.argument);
    case 'CallExpression':
    case 'OptionalCallExpression':
      return simpleBody(node.callee) && node.arguments.every(simpleBody);
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return simpleBody(node.object) && simpleBody(node.property);
    case 'BinaryExpression':
    case 'LogicalExpression':
      return simpleBody(node.left) && simpleBody(node.right);
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'ThisExpression':
    case 'Identifier':
      return true;
    default:
      return false;
  }
}
