import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  isReferenceIdentifier,
  walkAst,
} from './ast';
import type { CodemodEdit } from './types';

export type SpecifierEntry = {
  importKind: 'type' | 'value';
  importedName: string;
  localName: string;
};

export const dedupeSpecifiers = (
  entries: readonly SpecifierEntry[]
): SpecifierEntry[] => {
  const deduped = new Map<string, SpecifierEntry>();
  for (const entry of entries) {
    const key = `${entry.importedName}\0${entry.localName}`;
    const existing = deduped.get(key);
    // Value import subsumes type-only import of the same binding.
    if (
      !existing ||
      (existing.importKind === 'type' && entry.importKind === 'value')
    ) {
      deduped.set(key, entry);
    }
  }
  return [...deduped.values()].sort(
    (a, b) =>
      a.importedName.localeCompare(b.importedName) ||
      a.localName.localeCompare(b.localName)
  );
};

const formatSpecifierItems = (
  list: readonly SpecifierEntry[],
  useInlineType: boolean
) =>
  list.map((entry) => {
    const prefix = useInlineType && entry.importKind === 'type' ? 'type ' : '';
    return entry.importedName === entry.localName
      ? `${prefix}${entry.importedName}`
      : `${prefix}${entry.importedName} as ${entry.localName}`;
  });

export const formatImportDeclaration = (
  moduleSpecifier: string,
  entries: readonly SpecifierEntry[],
  quote: "'" | '"',
  options?: Readonly<{ defaultLocal?: string; wrapWidth?: number }>
): string => {
  const defaultLocal = options?.defaultLocal;
  const wrapWidth = options?.wrapWidth ?? 80;
  const list = dedupeSpecifiers(entries);

  if (list.length === 0 && defaultLocal) {
    return `import ${defaultLocal} from ${quote}${moduleSpecifier}${quote};`;
  }

  // `import Foo, type { Bar }` is invalid TS; keep inline `type` when a default import is present.
  const allTypes =
    !defaultLocal &&
    list.length > 0 &&
    list.every((e) => e.importKind === 'type');
  const formatted = formatSpecifierItems(list, !allTypes);
  const lead = defaultLocal
    ? `import ${defaultLocal},`
    : allTypes
      ? 'import type'
      : 'import';

  const singleLine = `${lead} { ${formatted.join(', ')} } from ${quote}${moduleSpecifier}${quote};`;
  if (singleLine.length <= wrapWidth) return singleLine;

  return `${lead} {\n  ${formatted.join(',\n  ')},\n} from ${quote}${moduleSpecifier}${quote};`;
};

export const formatExportDeclaration = (
  moduleSpecifier: string,
  entries: readonly SpecifierEntry[],
  quote: "'" | '"',
  wrapWidth = 80
): string => {
  const list = dedupeSpecifiers(entries);
  const allTypes =
    list.length > 0 && list.every((e) => e.importKind === 'type');
  const formatted = formatSpecifierItems(list, !allTypes);
  const lead = allTypes ? 'export type' : 'export';

  const singleLine = `${lead} { ${formatted.join(', ')} } from ${quote}${moduleSpecifier}${quote};`;
  if (singleLine.length <= wrapWidth) return singleLine;

  return `${lead} {\n  ${formatted.join(',\n  ')},\n} from ${quote}${moduleSpecifier}${quote};`;
};

export const statementDeleteEnd = (source: string, nodeEnd: number): number => {
  if (source[nodeEnd] === '\r' && source[nodeEnd + 1] === '\n') {
    return nodeEnd + 2;
  }
  if (source[nodeEnd] === '\n') return nodeEnd + 1;
  return nodeEnd;
};

export const collectIdentifierRenameEdits = (
  root: AstNode,
  renames: ReadonlyMap<string, string>,
  edits: CodemodEdit[],
  options?: Readonly<{ includeExportLocal?: boolean; includeJsx?: boolean }>
): void => {
  if (renames.size === 0) return;

  const includeExportLocal = Boolean(options?.includeExportLocal);
  const includeJsx = Boolean(options?.includeJsx);

  walkAst(root, (node, walk) => {
    const { parent } = walk;

    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      isReferenceIdentifier(node, parent, { includeExportLocal }) &&
      !(
        parent?.type === 'ExportSpecifier' &&
        isAstNode(walk.ancestors.at(-2)?.source)
      )
    ) {
      const nextName = renames.get(node.name);
      if (!nextName || walk.isShadowed(node.name)) return;

      if (
        parent?.type === 'ObjectProperty' &&
        parent.shorthand &&
        parent.key === node
      ) {
        edits.push({
          end: getNodeEnd(node),
          replacement: `${node.name}: ${nextName}`,
          start: getNodeStart(node),
        });
        return;
      }
      // Skip the value node of a shorthand object property since key already rewrote it.
      if (
        parent?.type === 'ObjectProperty' &&
        parent.shorthand &&
        parent.value === node
      ) {
        return;
      }

      const isShorthandExport =
        includeExportLocal &&
        parent?.type === 'ExportSpecifier' &&
        parent.local === node &&
        isAstNode(parent.exported) &&
        getNodeStart(parent.exported) === getNodeStart(node) &&
        getNodeEnd(parent.exported) === getNodeEnd(node);

      edits.push({
        end: getNodeEnd(node),
        replacement: isShorthandExport
          ? `${nextName} as ${node.name}`
          : nextName,
        start: getNodeStart(node),
      });
      return;
    }

    if (
      includeJsx &&
      node.type === 'JSXIdentifier' &&
      typeof node.name === 'string'
    ) {
      const nextName = renames.get(node.name);
      if (!nextName || walk.isShadowed(node.name)) return;

      const isTagName =
        (parent?.type === 'JSXOpeningElement' && parent.name === node) ||
        (parent?.type === 'JSXClosingElement' && parent.name === node) ||
        (parent?.type === 'JSXMemberExpression' && parent.object === node);
      if (!isTagName) return;

      edits.push({
        end: getNodeEnd(node),
        replacement: nextName,
        start: getNodeStart(node),
      });
    }
  });
};
