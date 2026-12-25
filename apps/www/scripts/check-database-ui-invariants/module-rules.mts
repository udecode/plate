import ts from '@typescript/typescript6';

import { type DatabaseUiViolation, lineOf } from './jsx-rules.mts';

export type DatabaseFileFlags = {
  hasCellIsolate: boolean;
  hasCellOverlayVisualViewport: boolean;
  hasCellOverlayVvListener: boolean;
  hasEditingGuard: boolean;
  hasHrefGuard: boolean;
  hasSwallowPreventDefault: boolean;
};

export function createDatabaseFileFlags(): DatabaseFileFlags {
  return {
    hasCellIsolate: false,
    hasCellOverlayVisualViewport: false,
    hasCellOverlayVvListener: false,
    hasEditingGuard: false,
    hasHrefGuard: false,
    hasSwallowPreventDefault: false,
  };
}

export function auditDatabaseModuleNode({
  baseName,
  flags,
  node,
  relPath,
  sf,
  violations,
}: {
  baseName: string;
  flags: DatabaseFileFlags;
  node: ts.Node;
  relPath: string;
  sf: ts.SourceFile;
  violations: DatabaseUiViolation[];
}) {
  if (
    relPath.endsWith('packages/platejs/src/features/database/lib/index.ts') &&
    ts.isExportDeclaration(node) &&
    !node.exportClause
  ) {
    violations.push({
      file: relPath,
      fix: 'Replace `export *` in packages/platejs/src/features/database/lib/index.ts with explicit curated exports.',
      invariant: 'no-barrel-export-star',
      line: lineOf(sf, node.getStart(sf)),
    });
  }

  if (
    baseName !== 'database-views.tsx' &&
    ts.isIdentifier(node) &&
    node.text === 'setCanScrollRight'
  ) {
    violations.push({
      file: relPath,
      fix: 'Reuse useHorizontalScrollFade from ./database-views instead of rolling custom setCanScrollRight state.',
      invariant: 'single-scroll-fade-owner',
      line: lineOf(sf, node.getStart(sf)),
    });
  }

  if (
    baseName === 'database-table-parts.tsx' &&
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === 'TITLE_LEFT' &&
    node.initializer &&
    ts.isStringLiteralLike(node.initializer) &&
    node.initializer.text.split(/\s+/).some((t) => t.startsWith('left-'))
  ) {
    violations.push({
      file: relPath,
      fix: 'Prefix TITLE_LEFT with `sm:` (for example `sm:left-15`) so mobile table views do not pin the title column across the viewport.',
      invariant: 'table-mobile-no-sticky-left',
      line: lineOf(sf, node.getStart(sf)),
    });
  }

  if (baseName === 'database-cell.tsx') {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'visualViewport'
    ) {
      flags.hasCellOverlayVisualViewport = true;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'addEventListener' &&
      node.arguments.length >= 1 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text === 'resize' &&
      node.expression.expression.getText(sf).includes('vv')
    ) {
      flags.hasCellOverlayVvListener = true;
    }
  }

  if (
    ts.isImportDeclaration(node) &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    const spec = node.moduleSpecifier.text;
    if (baseName === 'database-cell.tsx' && spec.startsWith('./database-')) {
      violations.push({
        file: relPath,
        fix: 'Keep database-cell.tsx as Layer 0 with zero ./database-* imports to prevent import cycles.',
        invariant: 'database-cell-layer-zero',
        line: lineOf(sf, node.getStart(sf)),
      });
    }
    if (
      (baseName === 'database.tsx' ||
        baseName === 'database-row-properties.tsx') &&
      spec === './database-table' &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const el of node.importClause.namedBindings.elements) {
        if (
          ['AddPropertyMenu', 'isTyping', 'SelectCell'].includes(el.name.text)
        ) {
          violations.push({
            file: relPath,
            fix: `Import ${el.name.text} from ./database-cell or ./database-pickers instead of ./database-table.`,
            invariant: 'no-inverted-table-imports',
            line: lineOf(sf, el.getStart(sf)),
          });
        }
      }
    }
    if (
      baseName === 'database-timeline.tsx' &&
      spec === './database-calendar'
    ) {
      violations.push({
        file: relPath,
        fix: 'Import rowAccent from ./database-views instead of ./database-calendar.',
        invariant: 'no-cross-view-calendar-import',
        line: lineOf(sf, node.getStart(sf)),
      });
    }
  }

  if (
    ts.isFunctionDeclaration(node) &&
    node.name &&
    (node.name.text === 'moveFocusByArrow' ||
      node.name.text === 'moveMenuFocusByArrow') &&
    baseName !== 'database-cell.tsx'
  ) {
    violations.push({
      file: relPath,
      fix: 'Import moveMenuFocusByArrow from ./database-cell instead of defining a duplicate arrow-focus helper.',
      invariant: 'single-arrow-focus-owner',
      line: lineOf(sf, node.getStart(sf)),
    });
  }

  if (
    baseName === 'database-table-parts.tsx' &&
    ts.isStringLiteralLike(node) &&
    node.text.split(/\s+/).includes('relative') &&
    node.text.split(/\s+/).includes('isolate')
  ) {
    flags.hasCellIsolate = true;
  }

  if (
    baseName === 'database-timeline.tsx' &&
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'Math' &&
    (node.expression.name.text === 'min' ||
      node.expression.name.text === 'max') &&
    node.arguments.some((arg) => ts.isSpreadElement(arg))
  ) {
    violations.push({
      file: relPath,
      fix: 'Compute min/max timeline days with an explicit loop and clamp total span instead of Math.min/max(...days).',
      invariant: 'timeline-bounded-span',
      line: lineOf(sf, node.getStart(sf)),
    });
  }

  if (baseName === 'database-board-dnd.ts') {
    if (ts.isStringLiteralLike(node)) {
      if (node.text.includes('a[href]')) flags.hasHrefGuard = true;
      if (node.text.includes('[data-editing]')) flags.hasEditingGuard = true;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'swallow' &&
      node.initializer?.getText(sf).includes('preventDefault()')
    ) {
      flags.hasSwallowPreventDefault = true;
    }
  }
}

export function auditDatabasePostChecks({
  baseName,
  content,
  flags,
  relPath,
  violations,
}: {
  baseName: string;
  content: string;
  flags: DatabaseFileFlags;
  relPath: string;
  violations: DatabaseUiViolation[];
}) {
  if (baseName === 'database-table-parts.tsx' && !flags.hasCellIsolate) {
    violations.push({
      file: relPath,
      fix: 'Add `relative isolate` on non-title <td> cells in TableRow so z-10 links/autofill never bleed over sticky Title.',
      invariant: 'table-cell-isolation',
      line: 1,
    });
  }

  if (
    baseName === 'database-cell.tsx' &&
    (!flags.hasCellOverlayVisualViewport || !flags.hasCellOverlayVvListener) &&
    content.includes('function CellOverlay(')
  ) {
    violations.push({
      file: relPath,
      fix: 'Clamp CellOverlay against anchor.ownerDocument.defaultView?.visualViewport and subscribe to visualViewport resize/scroll events.',
      invariant: 'cell-overlay-visual-viewport',
      line: 1,
    });
  }

  if (
    baseName === 'database-board-dnd.ts' &&
    (!flags.hasHrefGuard ||
      !flags.hasEditingGuard ||
      !flags.hasSwallowPreventDefault)
  ) {
    violations.push({
      file: relPath,
      fix: 'Guard `a[href]` and `[data-editing]` in useCardDrag pointerdown and call preventDefault() in swallow.',
      invariant: 'board-drag-guards',
      line: 1,
    });
  }
}
