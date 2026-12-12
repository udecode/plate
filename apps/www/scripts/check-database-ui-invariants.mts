import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';

export type DatabaseUiViolation = {
  file: string;
  fix: string;
  invariant: string;
  line: number;
};

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..'
);

const MIT_DATABASE_FILES = [
  'database.tsx',
  'database-autofill.tsx',
  'database-board.tsx',
  'database-board-dnd.ts',
  'database-calendar.tsx',
  'database-cell.tsx',
  'database-chart.tsx',
  'database-gallery.tsx',
  'database-list.tsx',
  'database-pickers.tsx',
  'database-row-properties.tsx',
  'database-static.tsx',
  'database-table.tsx',
  'database-table-parts.tsx',
  'database-timeline.tsx',
  'database-toolbar.tsx',
  'database-toolbar-filters.tsx',
  'database-views.tsx',
] as const;

const ROOTS = [
  {
    dir: 'apps/www/src/registry/components/editor',
    omit: new Set<string>(),
    required: true,
  },
  {
    dir: 'private-apps/space/src/registry/components/editor',
    omit: new Set<string>(),
    required: false,
  },
  {
    dir: 'private-apps/space/apps/web/src/registry/components/editor',
    omit: new Set<string>(),
    required: false,
  },
  {
    dir: 'private-apps/agent/src/registry/components/editor',
    omit: new Set<string>(['database-static.tsx']),
    required: false,
  },
] as const;

function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function getJsxTagName(tagName: ts.JsxTagNameExpression): string {
  return ts.isIdentifier(tagName) ? tagName.text : tagName.getText();
}

function getAttr(
  attrs: ts.JsxAttributes,
  name: string
): ts.JsxAttribute | undefined {
  for (const prop of attrs.properties) {
    if (
      ts.isJsxAttribute(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === name
    ) {
      return prop;
    }
  }
  return undefined;
}

function collectClassStrings(node: ts.Node): string[] {
  const strings: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteralLike(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      strings.push(n.text);
    } else if (ts.isTemplateExpression(n)) {
      strings.push(n.head.text);
      for (const span of n.templateSpans) {
        strings.push(span.literal.text);
        visit(span.expression);
      }
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return strings;
}

function hasToken(texts: readonly string[], token: string): boolean {
  return texts.some((text) => text.split(/\s+/).includes(token));
}

export function auditDatabaseUiSource(
  relPath: string,
  content: string
): DatabaseUiViolation[] {
  const violations: DatabaseUiViolation[] = [];
  const baseName = path.basename(relPath);
  const kind = relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    kind
  );

  let hasCellIsolate = false;
  let hasHrefGuard = false;
  let hasEditingGuard = false;
  let hasSwallowPreventDefault = false;

  const visit = (node: ts.Node) => {
    // Rule 6: Import DAG & no inverted imports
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

    // Rule 6b: Single moveMenuFocusByArrow owner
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

    // Rule 7a: No checked="indeterminate" on <Checkbox> (breaks Base UI)
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      getJsxTagName(node.tagName) === 'Checkbox'
    ) {
      const checkedAttr = getAttr(node.attributes, 'checked');
      if (checkedAttr?.getText(sf).includes('indeterminate')) {
        violations.push({
          file: relPath,
          fix: 'Use a tri-state <button role="checkbox" aria-checked="mixed"> instead of passing "indeterminate" to <Checkbox checked>, which breaks Base UI.',
          invariant: 'base-ui-checkbox-indeterminate',
          line: lineOf(sf, checkedAttr.getStart(sf)),
        });
      }
    }

    // Rule 7b: No childless <SelectValue /> in database-*.tsx
    if (
      ts.isJsxSelfClosingElement(node) &&
      getJsxTagName(node.tagName) === 'SelectValue'
    ) {
      violations.push({
        file: relPath,
        fix: 'Pass an explicit label child to <SelectValue> so Base UI never renders raw internal values.',
        invariant: 'no-childless-select-value',
        line: lineOf(sf, node.getStart(sf)),
      });
    }

    // JSX Opening element checks
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = getJsxTagName(node.tagName);
      const classAttr = getAttr(node.attributes, 'className');
      const classes = classAttr ? collectClassStrings(classAttr) : [];

      // Rule 1: [data-database-table-scroll] must have isolate and never z-50
      if (
        baseName === 'database-table.tsx' &&
        getAttr(node.attributes, 'data-database-table-scroll') &&
        (hasToken(classes, 'z-50') || !hasToken(classes, 'isolate'))
      ) {
        violations.push({
          file: relPath,
          fix: 'Use `relative isolate` (without `z-50`) on [data-database-table-scroll] so sticky headers stay below [data-bulk-bar] (z-30).',
          invariant: 'table-scroll-isolation',
          line: lineOf(sf, node.getStart(sf)),
        });
      }

      // Rule 2: table-fixed <table> must never carry w-max
      if (
        baseName === 'database-table.tsx' &&
        tag === 'table' &&
        hasToken(classes, 'w-max')
      ) {
        violations.push({
          file: relPath,
          fix: 'Remove `w-max` from DatabaseTable <table> so narrow resized columns are not stretched.',
          invariant: 'table-no-w-max',
          line: lineOf(sf, node.getStart(sf)),
        });
      }

      // Rule 4: CalculationCell button must not dim with opacity-50
      if (
        baseName === 'database-table-parts.tsx' &&
        tag === 'button' &&
        getAttr(node.attributes, 'aria-label')
          ?.getText(sf)
          .includes('Calculate ') &&
        (hasToken(classes, 'opacity-50') ||
          classes.some((c) => c.includes('group-hover/footer:opacity-100')))
      ) {
        violations.push({
          file: relPath,
          fix: 'Keep idle CalculationCell triggers at full text-muted-foreground contrast without opacity-50.',
          invariant: 'calc-footer-contrast',
          line: lineOf(sf, node.getStart(sf)),
        });
      }

      // Rule 5: Gallery <dl> and List metadata wrapper must not carry z-10 over stretched RowTitle
      if (
        baseName === 'database-gallery.tsx' &&
        tag === 'dl' &&
        hasToken(classes, 'z-10')
      ) {
        violations.push({
          file: relPath,
          fix: 'Remove `z-10` from GalleryCard <dl> so stretched RowTitle covers the full card area.',
          invariant: 'gallery-list-hit-target',
          line: lineOf(sf, node.getStart(sf)),
        });
      }
      if (
        baseName === 'database-list.tsx' &&
        tag === 'div' &&
        hasToken(classes, 'z-10') &&
        classes.some((c) => c.includes('sm:max-w-[68%]'))
      ) {
        violations.push({
          file: relPath,
          fix: 'Remove `z-10` from ListRow metadata wrapper so stretched RowTitle covers the full row.',
          invariant: 'gallery-list-hit-target',
          line: lineOf(sf, node.getStart(sf)),
        });
      }
    }

    // Rule 3: Non-title <td> cells in database-table-parts.tsx must isolate stacking context
    if (
      baseName === 'database-table-parts.tsx' &&
      ts.isStringLiteralLike(node) &&
      node.text.split(/\s+/).includes('relative') &&
      node.text.split(/\s+/).includes('isolate')
    ) {
      hasCellIsolate = true;
    }

    // Rule 8: Timeline must never spread row day arrays into Math.min/Math.max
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

    // Rule 9: Board DnD guards
    if (baseName === 'database-board-dnd.ts') {
      if (ts.isStringLiteralLike(node)) {
        if (node.text.includes('a[href]')) hasHrefGuard = true;
        if (node.text.includes('[data-editing]')) hasEditingGuard = true;
      }
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'swallow' &&
        node.initializer?.getText(sf).includes('preventDefault()')
      ) {
        hasSwallowPreventDefault = true;
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (baseName === 'database-table-parts.tsx' && !hasCellIsolate) {
    violations.push({
      file: relPath,
      fix: 'Add `relative isolate` on non-title <td> cells in TableRow so z-10 links/autofill never bleed over sticky Title.',
      invariant: 'table-cell-isolation',
      line: 1,
    });
  }

  if (
    baseName === 'database-board-dnd.ts' &&
    (!hasHrefGuard || !hasEditingGuard || !hasSwallowPreventDefault)
  ) {
    violations.push({
      file: relPath,
      fix: 'Guard `a[href]` and `[data-editing]` in useCardDrag pointerdown and call preventDefault() in swallow.',
      invariant: 'board-drag-guards',
      line: 1,
    });
  }

  return violations;
}

export function runDatabaseUiInvariants(
  repoRoot = REPO_ROOT
): DatabaseUiViolation[] {
  const violations: DatabaseUiViolation[] = [];

  for (const root of ROOTS) {
    const absDir = path.join(repoRoot, root.dir);
    if (!fs.existsSync(absDir)) {
      if (root.required) {
        violations.push({
          file: root.dir,
          fix: 'Restore missing MIT database registry directory.',
          invariant: 'template-module-completeness',
          line: 1,
        });
      }
      continue;
    }

    for (const file of MIT_DATABASE_FILES) {
      if (root.omit.has(file)) continue;
      const rel = `${root.dir}/${file}`;
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs)) {
        violations.push({
          file: rel,
          fix: `Sync missing split database module ${file} into ${root.dir}.`,
          invariant: 'template-module-completeness',
          line: 1,
        });
        continue;
      }
      violations.push(
        ...auditDatabaseUiSource(rel, fs.readFileSync(abs, 'utf-8'))
      );
    }
  }

  return violations;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const violations = runDatabaseUiInvariants();
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(
        `[database-ui-invariants] ${v.file}:${v.line} (${v.invariant}): ${v.fix}`
      );
    }
    process.exit(1);
  }
  console.log('[database-ui-invariants] passed (0 violations)');
}
