import Parser from 'tree-sitter';
import Python from 'tree-sitter-python';
import type { ParsedFile, ImportStatement } from '../../core/compactor/astParser';

/** Static declarations and named imports for targeted reads. Never execute project code. */
export function pythonEvidence(absPath: string, text: string): ParsedFile {
  const parser = new Parser();
  parser.setLanguage(Python);
  const root = parser.parse(text).rootNode;
  const symbols: ParsedFile['symbols'] = [];
  const imports: ImportStatement[] = [];
  const lines = text.split(/\r?\n/);
  for (const node of root.descendantsOfType([
    'class_definition',
    'function_definition',
    'assignment',
    'import_from_statement',
  ])) {
    if (node.type === 'import_from_statement') {
      const source = node.childForFieldName('module_name')?.text;
      if (!source) continue;
      const specifiers: ImportStatement['specifiers'] = [];
      for (const item of node.childrenForFieldName('name')) {
        const name = item.childForFieldName('name')?.text || item.text;
        const alias = item.childForFieldName('alias')?.text;
        specifiers.push({ name, alias, type: 'named' });
      }
      imports.push({ source, specifiers });
      continue;
    }
    const variable = node.type === 'assignment';
    const key = node.childForFieldName(variable ? 'left' : 'name');
    if (key?.type !== 'identifier') continue;
    const span = node.parent?.type === 'decorated_definition' ? node.parent : node;
    symbols.push({
      name: key.text,
      type: variable ? 'variable' : node.type === 'class_definition' ? 'class' : 'function',
      startLine: span.startPosition.row + 1,
      endLine: span.endPosition.row + 1,
      signature: lines[node.startPosition.row].trim(),
      isExported:
        !key.text.startsWith('_') &&
        (span.parent?.type === 'module' || span.parent?.parent?.type === 'module'),
    });
  }
  return {
    absPath,
    language: 'python',
    symbols,
    imports,
    exports: [],
    errors: root.hasError ? ['Incomplete Python parse'] : [],
  };
}
