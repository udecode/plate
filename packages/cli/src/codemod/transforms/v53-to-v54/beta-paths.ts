import {
  type AstNode,
  findEnclosingStatementOrJsx,
  getNodeEnd,
  getNodeStart,
  getPropertyName,
  isAstNode,
  makeDiagnostic,
  unwrapTsExpr,
  walkAst,
} from '../../ast';
import { detectQuote } from '../../imports';
import { buildTodoCommentEdit } from '../../splice';
import type { CodemodDiagnostic, CodemodEdit } from '../../types';
import {
  AX_W11_REMOVED_EXPORTS,
  resolveSymbolRename,
  V54_BETA_EXPORT_NOTES,
  V54_BETA_MODULE_MAP,
} from '../v53-to-v54-classification';

const STATIC_SOURCES = new Set([
  'ExportAllDeclaration',
  'ExportNamedDeclaration',
  'ImportDeclaration',
]);

const nameOf = (node: unknown): string | null =>
  isAstNode(node) && typeof node.name === 'string' ? node.name : null;

const staticStringValue = (node: unknown): string | null => {
  if (!isAstNode(node)) return null;
  if (node.type === 'StringLiteral') return String(node.value);
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    isAstNode(node.quasis[0]) &&
    node.quasis[0].value &&
    typeof node.quasis[0].value === 'object'
  ) {
    const val = node.quasis[0].value as { cooked?: unknown; raw?: unknown };
    return typeof val.cooked === 'string'
      ? val.cooked
      : typeof val.raw === 'string'
        ? val.raw
        : '';
  }
  return null;
};

/** The property that an expression or a type reads, as in `a.b`, `a['b']` and `A.B`. */
const memberName = (node: AstNode): string | null => {
  if (node.type === 'TSQualifiedName') return nameOf(node.right);
  const property = node.property as AstNode | undefined;
  return node.computed ? staticStringValue(property) : nameOf(property);
};

/** The names that a pattern takes from a module, or `null` when it takes the rest too. */
const patternNames = (pattern: AstNode): readonly string[] | null => {
  const names = (pattern.properties as AstNode[]).map((property) =>
    property.type === 'ObjectProperty' ? getPropertyName(property) : null
  );
  return names.includes(null) ? null : (names as string[]);
};

/** The names that code reads from a variable, or `null` when it also uses the variable whole. */
const readsOfVariable = (
  name: string,
  nodes: readonly AstNode[]
): readonly string[] | null => {
  const reads = new Set<string>();
  let isWhole = false;
  for (const root of nodes) {
    walkAst(root, (node, { isShadowed, parent, parentKey }) => {
      const isTag = node.type === 'JSXIdentifier' && parentKey === 'object';
      if (!isTag && node.type !== 'Identifier') return;
      if (node.name !== name || isShadowed(name) || parentKey === 'id') return;
      if (parentKey === 'property' && !parent?.computed) return;
      if (parentKey === 'key' && !parent?.computed && !parent?.shorthand) {
        return;
      }
      if (
        parent?.type === 'VariableDeclarator' &&
        parentKey === 'init' &&
        isAstNode(parent.id) &&
        parent.id.type === 'ObjectPattern'
      ) {
        const names = patternNames(parent.id);
        if (names) {
          for (const n of names) reads.add(n);
        } else {
          isWhole = true;
        }
        return;
      }
      if (
        parent?.type === 'AssignmentExpression' &&
        parentKey === 'right' &&
        isAstNode(parent.left) &&
        parent.left.type === 'ObjectPattern'
      ) {
        const names = patternNames(parent.left);
        if (names) {
          for (const n of names) reads.add(n);
        } else {
          isWhole = true;
        }
        return;
      }
      const read =
        parent && (parentKey === 'object' || parentKey === 'left')
          ? memberName(parent)
          : null;
      if (read) reads.add(read);
      else isWhole = true;
    });
  }
  return isWhole ? null : [...reads];
};

const readsOfBinding = (
  binding: unknown,
  nodes: readonly AstNode[]
): readonly string[] | null => {
  if (!isAstNode(binding)) return null;
  if (binding.type === 'ObjectPattern') return patternNames(binding);
  const name = nameOf(binding);
  return name ? readsOfVariable(name, nodes) : null;
};

/** The names that code takes from the module that `import()` or `require()` loads, or `null` when that is not plain from the code. */
const readsOfModule = (
  ancestors: readonly AstNode[]
): readonly string[] | null => {
  let depth = ancestors.length - 1;
  const call = ancestors[depth];
  if (call?.type === 'TSImportType') {
    let type = call.qualifier;
    while (isAstNode(type) && type.type === 'TSQualifiedName') type = type.left;
    const name = nameOf(type);
    return name ? [name] : null;
  }
  const callee = call?.callee as AstNode | undefined;
  if (callee?.type !== 'Import' && nameOf(callee) !== 'require') return null;

  let value = call;
  for (;;) {
    depth -= 1;
    const outer = ancestors[depth];
    if (!outer) return null;
    if (outer.type !== 'AwaitExpression' && unwrapTsExpr(outer) === outer) {
      break;
    }
    value = outer;
  }

  const outer = ancestors[depth];
  if (outer?.type === 'VariableDeclarator' && outer.init === value) {
    const block = ancestors.findLast(
      ({ type }, index) =>
        index < depth && (type === 'BlockStatement' || type === 'Program')
    );
    return readsOfBinding(outer.id, (block?.body as AstNode[]) ?? []);
  }
  if (
    (outer?.type !== 'MemberExpression' &&
      outer?.type !== 'OptionalMemberExpression') ||
    outer.object !== value
  ) {
    return null;
  }
  const name = memberName(outer);
  const then = ancestors[depth - 1];
  if (name !== 'then' || then?.callee !== outer) return name ? [name] : null;
  const loaded = (then.arguments as AstNode[])[0];
  return loaded &&
    (loaded.type === 'ArrowFunctionExpression' ||
      loaded.type === 'FunctionExpression')
    ? readsOfBinding((loaded.params as AstNode[])[0], [loaded.body as AstNode])
    : null;
};

/**
 * Rewrites a moved beta path wherever it is a plain string: `import()`,
 * `require()`, `import('…').Type`, `declare module`, module mocks and lists of
 * modules in a config.
 */
export const rewriteBetaPaths = (
  source: string,
  program: AstNode,
  filePath: string,
  namespaceImports: Map<string, string>,
  edits: CodemodEdit[],
  diagnostics: CodemodDiagnostic[],
  todoInsertions: CodemodEdit[]
) => {
  walkAst(program, (node, { ancestors, parent }) => {
    const from = STATIC_SOURCES.has(parent?.type ?? '')
      ? null
      : staticStringValue(node);
    if (from === null || !Object.hasOwn(V54_BETA_MODULE_MAP, from)) return;
    const moved = V54_BETA_MODULE_MAP[from];

    const report = (code: string, message: string, hint?: string) => {
      diagnostics.push(
        makeDiagnostic(filePath, node, 'manual', code, message, hint)
      );
      const { inJsxChildren, target } = findEnclosingStatementOrJsx(
        ancestors,
        node
      );
      const todo = buildTodoCommentEdit(
        source,
        getNodeStart(target),
        inJsxChildren,
        code,
        hint ?? message
      );
      if (todo) todoInsertions.push(todo);
    };

    let to = moved;
    const declared = ancestors.at(-2);
    const reads = readsOfModule(ancestors);
    if (declared?.type === 'TSImportEqualsDeclaration') {
      namespaceImports.set(String(nameOf(declared.id)), moved);
    } else if (reads) {
      const rules = reads.map((name) => resolveSymbolRename(from, name));
      const [first] = rules;
      // One path can serve the whole import when every name is on it.
      const isOnePath = rules.every(
        (rule, i) =>
          rule?.targetName === reads[i] &&
          rule.targetModule === first?.targetModule
      );
      if (first && isOnePath) to = first.targetModule;
      for (const [i, name] of reads.entries()) {
        const rule = rules[i];
        const gone = AX_W11_REMOVED_EXPORTS[`${moved}#${name}`];
        if (rule?.diagnostic) {
          const { code, hint, kind, message } = rule.diagnostic;
          diagnostics.push(
            makeDiagnostic(filePath, node, kind, code, message, hint)
          );
        }
        if (rule && (rule.targetModule !== to || rule.targetName !== name)) {
          report(
            'v54-namespace-retired-member',
            `Load "${rule.targetName}" from "${rule.targetModule}" in place of "${name}" from "${moved}".`
          );
        } else if (gone) {
          report(
            'v54-removed-export',
            `"${name}" was removed from "${moved}" in v54.`,
            gone
          );
        }
      }
    } else if (V54_BETA_EXPORT_NOTES[from]) {
      diagnostics.push(
        makeDiagnostic(
          filePath,
          node,
          'warning',
          'v54-moved-exports',
          `"${moved}" does not have every export that "${from}" had.`,
          V54_BETA_EXPORT_NOTES[from]
        )
      );
    }

    const quote =
      node.type === 'TemplateLiteral'
        ? '`'
        : detectQuote(source.slice(getNodeStart(node), getNodeEnd(node)));
    edits.push({
      end: getNodeEnd(node),
      replacement: `${quote}${to}${quote}`,
      start: getNodeStart(node),
    });
  });
};
