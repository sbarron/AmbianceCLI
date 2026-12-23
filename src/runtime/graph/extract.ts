import { parse } from '@babel/parser';
import traverse, { NodePath } from '@babel/traverse';
import { Binding, EdgeKind, Unit, nodeId, role } from './model';

const label = (n: any): string => n?.name ?? n?.value ?? '';
const isMember = (n: any) =>
  n?.type === 'MemberExpression' || n?.type === 'OptionalMemberExpression';

// Bindings come from Babel's lexical scopes. A same-spelled parameter, callback
// or unknown receiver is never resolved by searching for a global name.
export function extract(file: string, text: string): Unit {
  const unit: Unit = { symbols: [], exports: [], sites: [], failed: false };
  const ids = new Map<any, string>(),
    imports = new Map<any, Binding>(),
    methods = new Map<string, string>();
  const fileId = nodeId(file, '<module>', 1, 0);
  unit.symbols.push({
    id: fileId,
    file,
    name: '<module>',
    qualified: '<module>',
    kind: 'module',
    start: 1,
    end: 1,
    col: 0,
    role: role(file),
  });
  function owner(p: NodePath | null) {
    while (p) {
      const id = ids.get(p.node);
      if (id) return id;
      p = p.parentPath;
    }
    return fileId;
  }
  function define(p: NodePath, n: any, name: string, kind: string) {
    if (!name || typeof name !== 'string' || !n.loc) return;
    const { line: start, column: col } = n.loc.start;
    const parent = owner(p.parentPath);
    const qualified =
      parent === fileId ? name : unit.symbols.find(x => x.id === parent)!.qualified + '.' + name;
    const id = nodeId(file, qualified, start, col);
    ids.set(n, id);
    unit.symbols.push({
      id,
      file,
      name: name.split('.').pop()!,
      qualified,
      kind,
      start,
      end: n.loc.end.line,
      col,
      role: role(file),
    });
    unit.sites.push({ source: parent, target: id, line: start, col, kind: 'contains' });
    if (kind === 'method') methods.set(parent + '.' + name, id);
  }
  function caller(p: NodePath | null) {
    while (p) {
      const id = ids.get(p.node);
      if (id && (!p.isVariableDeclarator() || p.get('init').isFunction())) return id;
      p = p.parentPath;
    }
    return fileId;
  }
  function binding(p: NodePath, name: string): Binding | undefined {
    const b = p.scope.getBinding(name);
    if (!b || !b.constant) return;
    const n = b.path.node;
    const id = ids.get(n);
    return id ? { id } : imports.get(n);
  }
  try {
    const ast = parse(text, {
      sourceType: 'unambiguous',
      plugins: [
        ...(file.endsWith('.ts') || file.endsWith('.tsx')
          ? [['typescript', { dts: file.endsWith('.d.ts') }] as ['typescript', { dts: boolean }]]
          : []),
        ...(file.endsWith('.ts') ? [] : ['jsx' as const]),
        'decorators-legacy',
        'classProperties',
        'dynamicImport',
        'importAttributes',
      ],
      attachComment: false,
    });
    traverse(ast, {
      enter(p) {
        const n: any = p.node;
        switch (n.type) {
          case 'ImportDeclaration':
            for (const spec of n.specifiers) {
              const name =
                spec.type === 'ImportDefaultSpecifier'
                  ? 'default'
                  : spec.type === 'ImportNamespaceSpecifier'
                    ? '*'
                    : label(spec.imported);
              const target = { module: n.source.value, name };
              imports.set(spec, target);
              unit.sites.push({
                source: fileId,
                kind: 'imports',
                line: spec.loc.start.line,
                col: spec.loc.start.column,
                ...target,
              });
            }
            break;
          case 'FunctionDeclaration':
          case 'ClassDeclaration':
          case 'TSDeclareFunction':
          case 'TSInterfaceDeclaration':
          case 'TSTypeAliasDeclaration':
          case 'TSEnumDeclaration':
            define(
              p,
              n,
              label(n.id) || (p.parentPath?.isExportDefaultDeclaration() ? 'default' : ''),
              n.type === 'ClassDeclaration'
                ? 'class'
                : n.type === 'FunctionDeclaration'
                  ? 'function'
                  : n.type === 'TSDeclareFunction'
                    ? 'declaration'
                    : 'type'
            );
            break;
          case 'AssignmentExpression':
            if (isMember(n.left) && !n.left.computed && /FunctionExpression/.test(n.right.type)) {
              const key = label(n.left.property);
              const receiver = n.left.object;
              const prefix =
                receiver.type === 'Identifier'
                  ? receiver.name
                  : isMember(receiver) && label(receiver.property) === 'prototype'
                    ? label(receiver.object)
                    : '';
              if (prefix && key) define(p, n, prefix + '.' + key, 'method');
            }
            break;
          case 'VariableDeclarator':
            if (n.id.type === 'Identifier')
              define(
                p,
                n,
                n.id.name,
                /FunctionExpression/.test(n.init?.type || '') ? 'function' : 'variable'
              );
            break;
          case 'ClassMethod':
          case 'ObjectMethod':
          case 'ClassProperty':
          case 'ObjectProperty':
            if (
              !n.computed &&
              (n.type.endsWith('Method') || /FunctionExpression/.test(n.value?.type || ''))
            )
              define(p, n, label(n.key), 'method');
            break;
          case 'ExportAllDeclaration':
            unit.exports.push(['*', { module: n.source.value, name: '*' }]);
            break;
        }
      },
    });
    const site = (p: NodePath, b: Binding | undefined, kind: EdgeKind) => {
      if (!b || !p.node.loc) return;
      const { line, column: col } = p.node.loc.start;
      unit.sites.push({
        source: kind === 'calls' ? caller(p.parentPath) : owner(p.parentPath),
        line,
        col,
        kind,
        target: b.id,
        module: b.module,
        name: b.name,
      });
    };
    traverse(ast, {
      enter(p) {
        const n: any = p.node;
        if (p.isExportNamedDeclaration() || p.isExportDefaultDeclaration()) {
          const decl = n.declaration;
          const pairs: [string, Binding][] = [];
          for (const d of decl?.declarations ?? (decl ? [decl] : [])) {
            const id = ids.get(d);
            const b = id ? { id } : binding(p, label(d));
            if (b) pairs.push([p.isExportDefaultDeclaration() ? 'default' : label(d.id), b]);
          }
          for (const spec of n.specifiers || []) {
            const b = n.source
              ? { module: n.source.value, name: label(spec.local) }
              : binding(p, label(spec.local));
            if (b) pairs.push([label(spec.exported), b]);
          }
          for (const [name, b] of pairs) {
            unit.exports.push([name, b]);
            site(p, b, 'exports');
          }
          return;
        }
        if (!p.isReferencedIdentifier() && !isMember(n)) return;
        const parent: any = p.parent;
        if (parent.type === 'ExportSpecifier' || (isMember(parent) && parent.object === n)) return;
        let b: Binding | undefined;
        if (isMember(n)) {
          if (n.computed && n.property.type !== 'StringLiteral') return;
          const key = label(n.property);
          if (n.object.type === 'ThisExpression') {
            const c = p.findParent(a => a.isClassDeclaration());
            const id = c && methods.get(ids.get(c.node) + '.' + key);
            if (id) b = { id };
          } else if (n.object.type === 'Identifier') {
            const base = binding(p, n.object.name);
            if (base?.name === '*') b = { module: base.module, name: key };
            else if (base?.id) {
              const id = methods.get(base.id + '.' + key);
              if (id) b = { id };
            }
          }
        } else b = binding(p, n.name);
        const kind: EdgeKind =
          parent.callee === n &&
          ['CallExpression', 'OptionalCallExpression', 'NewExpression'].includes(parent.type)
            ? 'calls'
            : parent.superClass === n
              ? 'extends'
              : parent.type === 'TSExpressionWithTypeArguments'
                ? 'implements'
                : 'references';
        if (!b && kind === 'calls') unit.unknownCalls = (unit.unknownCalls || 0) + 1;
        site(p, b, kind);
      },
    });
    return unit;
  } catch {
    return { symbols: [], exports: [], sites: [], failed: true };
  }
}
