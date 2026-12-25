import { type AstNode, getNodeEnd, getNodeStart } from '../../ast';
import {
  detectQuote,
  formatImportDeclaration,
  getImportedName,
  type SpecifierEntry,
  statementDeleteEnd,
} from '../../imports';
import type { CodemodEdit } from '../../types';

export type ExistingTargetImport = {
  addedEntries: SpecifierEntry[];
  defaultLocal?: string;
  nodes: AstNode[];
  quote: "'" | '"';
  stmtEntries: Map<AstNode, SpecifierEntry[]>;
  touched: boolean;
};

export type NewTargetImport = {
  entries: SpecifierEntry[];
  quote: "'" | '"';
};

export const collectExistingTargetImports = (
  body: readonly AstNode[],
  source: string
): Map<string, ExistingTargetImport> => {
  const existingTargetImports = new Map<string, ExistingTargetImport>();

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const sourceNode = stmt.source as AstNode;
    const mod = String(sourceNode.value);
    const quote = detectQuote(
      source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
    );
    const specifiers = (stmt.specifiers as AstNode[]) ?? [];
    const declKind = stmt.importKind === 'type' ? 'type' : 'value';
    const hasDefault = specifiers.some(
      (s) => s.type === 'ImportDefaultSpecifier'
    );
    if (
      specifiers.length === 0 ||
      specifiers.some((s) => s.type === 'ImportNamespaceSpecifier') ||
      (declKind === 'type' && hasDefault)
    ) {
      continue;
    }

    if (
      mod !== 'platejs' &&
      !mod.startsWith('platejs/') &&
      mod !== '@platejs/test/playwright'
    ) {
      continue;
    }

    let defaultLocal: string | undefined;
    const entries: SpecifierEntry[] = [];

    for (const spec of specifiers) {
      if (spec.type === 'ImportDefaultSpecifier') {
        defaultLocal = String((spec.local as AstNode).name);
      } else if (spec.type === 'ImportSpecifier') {
        const importedName = getImportedName(spec.imported as AstNode);
        const localName = String((spec.local as AstNode).name);
        const specKind =
          declKind === 'type' || spec.importKind === 'type' ? 'type' : 'value';
        entries.push({ importKind: specKind, importedName, localName });
      }
    }

    const existing = existingTargetImports.get(mod);
    if (existing) {
      if (defaultLocal && existing.defaultLocal) continue;
      if (defaultLocal) existing.defaultLocal = defaultLocal;
      existing.nodes.push(stmt);
      existing.stmtEntries.set(stmt, entries);
    } else {
      existingTargetImports.set(mod, {
        addedEntries: [],
        defaultLocal,
        nodes: [stmt],
        quote,
        stmtEntries: new Map([[stmt, entries]]),
        touched: false,
      });
    }
  }

  return existingTargetImports;
};

export const flushTargetImports = (
  source: string,
  body: readonly AstNode[],
  firstLegacyImportNode: AstNode | null,
  existingTargetImports: ReadonlyMap<string, ExistingTargetImport>,
  newTargetImports: ReadonlyMap<string, NewTargetImport>,
  edits: CodemodEdit[]
) => {
  for (const [mod, existing] of existingTargetImports) {
    if (!existing.touched) continue;
    const allEntries: SpecifierEntry[] = [];
    for (const node of existing.nodes) {
      allEntries.push(...(existing.stmtEntries.get(node) ?? []));
    }
    allEntries.push(...existing.addedEntries);

    const primaryNode = existing.nodes[0];
    if (!primaryNode) continue;

    if (allEntries.length === 0 && !existing.defaultLocal) {
      for (const node of existing.nodes) {
        edits.push({
          end: statementDeleteEnd(source, getNodeEnd(node)),
          replacement: '',
          start: getNodeStart(node),
        });
      }
    } else {
      edits.push({
        end: getNodeEnd(primaryNode),
        replacement: formatImportDeclaration(mod, allEntries, existing.quote, {
          defaultLocal: existing.defaultLocal,
        }),
        start: getNodeStart(primaryNode),
      });
      for (const extraNode of existing.nodes.slice(1)) {
        edits.push({
          end: statementDeleteEnd(source, getNodeEnd(extraNode)),
          replacement: '',
          start: getNodeStart(extraNode),
        });
      }
    }
  }

  if (newTargetImports.size === 0) return;

  const newLines = [...newTargetImports.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([mod, bucket]) =>
      formatImportDeclaration(mod, bucket.entries, bucket.quote)
    )
    .join('\n');

  const firstImport =
    firstLegacyImportNode ?? body.find((s) => s.type === 'ImportDeclaration');
  const anchorOffset = firstImport ? getNodeStart(firstImport) : 0;

  const existingAtAnchorIndex = edits.findIndex(
    (e) => e.start === anchorOffset && e.replacement === ''
  );
  const existingAtAnchor =
    existingAtAnchorIndex === -1 ? undefined : edits[existingAtAnchorIndex];
  if (existingAtAnchor) {
    edits[existingAtAnchorIndex] = {
      end: existingAtAnchor.end,
      replacement: `${newLines}\n`,
      start: existingAtAnchor.start,
    };
  } else {
    edits.push({
      end: anchorOffset,
      replacement: `${newLines}\n`,
      start: anchorOffset,
    });
  }
};
