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
  let hasCellOverlayVisualViewport = false;
  let hasCellOverlayVvListener = false;

  const isBareStopPropagationArrow = (expr: ts.Expression): boolean => {
    if (!ts.isArrowFunction(expr)) return false;
    const { body } = expr;
    const call = ts.isCallExpression(body)
      ? body
      : ts.isBlock(body) &&
          body.statements.length === 1 &&
          ts.isExpressionStatement(body.statements[0]) &&
          ts.isCallExpression(body.statements[0].expression)
        ? body.statements[0].expression
        : null;
    return Boolean(
      call &&
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === 'stopPropagation'
    );
  };

  const visit = (node: ts.Node) => {
    // Rule 16: Curated database package barrel (zero export *)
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

    // Rule 15: Single horizontal scroll-fade state owner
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

    // Rule 10a: TITLE_LEFT in database-table-parts.tsx must be sm:-prefixed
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

    // Rule 13: CellOverlay in database-cell.tsx must clamp and listen to visualViewport
    if (baseName === 'database-cell.tsx') {
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === 'visualViewport'
      ) {
        hasCellOverlayVisualViewport = true;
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
        hasCellOverlayVvListener = true;
      }
    }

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

      // Rule 11: No bare onKeyDown={(e) => e.stopPropagation()} swallowing Escape in database-*.tsx
      const onKeyDownAttr = getAttr(node.attributes, 'onKeyDown');
      if (
        onKeyDownAttr?.initializer &&
        ts.isJsxExpression(onKeyDownAttr.initializer) &&
        onKeyDownAttr.initializer.expression &&
        isBareStopPropagationArrow(onKeyDownAttr.initializer.expression)
      ) {
        violations.push({
          file: relPath,
          fix: 'Use stopNonEscapeKeys from ./database-cell instead of unconditional onKeyDown stopPropagation so Escape bubbles to popovers.',
          invariant: 'no-unconditional-keydown-stop',
          line: lineOf(sf, onKeyDownAttr.getStart(sf)),
        });
      }

      // Rule 14: No low-contrast text-muted-foreground/<10..69> tokens in database-*.tsx
      if (
        classes.some((c) =>
          c
            .split(/\s+/)
            .some((t) => /^text-muted-foreground\/[1-6]\d?$/.test(t))
        )
      ) {
        violations.push({
          file: relPath,
          fix: 'Use full text-muted-foreground instead of opacity-dimmed text-muted-foreground/50 or /60.',
          invariant: 'no-low-contrast-muted-text',
          line: lineOf(sf, node.getStart(sf)),
        });
      }

      // Rule 12: isQuietInline toolbar must stay visible on touch devices
      if (
        baseName === 'database.tsx' &&
        hasToken(classes, 'opacity-0') &&
        hasToken(classes, 'group-hover/database:opacity-100') &&
        !hasToken(classes, '[@media(hover:none)]:opacity-100') &&
        !hasToken(classes, 'pointer-coarse:opacity-100')
      ) {
        violations.push({
          file: relPath,
          fix: 'Add `[@media(hover:none)]:opacity-100 pointer-coarse:opacity-100` whenever hiding database toolbar controls behind group-hover.',
          invariant: 'quiet-inline-touch-visible',
          line: lineOf(sf, node.getStart(sf)),
        });
      }

      // Rule 10b: Table <td>/<th> cells must not apply unprefixed horizontal left-* pinning (or bare sticky on <td>)
      if (
        (baseName === 'database-table.tsx' ||
          baseName === 'database-table-parts.tsx') &&
        (tag === 'td' || tag === 'th')
      ) {
        const hasBareLeft = classes.some((c) =>
          c.split(/\s+/).some((t) => t.startsWith('left-'))
        );
        const hasBareStickyOnTd = tag === 'td' && hasToken(classes, 'sticky');
        if (hasBareLeft || hasBareStickyOnTd) {
          violations.push({
            file: relPath,
            fix: 'Scope horizontal table column pinning to `sm:sticky` and `sm:left-*` (keeping `relative` on <td> and `sticky top-0` on <th>) so phones can scroll horizontally (plate-private#509).',
            invariant: 'table-mobile-no-sticky-left',
            line: lineOf(sf, node.getStart(sf)),
          });
        }
      }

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

      // Rule 17: Always-visible touch Open button in TitleCell must leave absolute flow so it never overlaps title text (plate-private#519)
      if (
        baseName === 'database-table-parts.tsx' &&
        tag === 'button' &&
        hasToken(classes, 'absolute') &&
        hasToken(classes, '[@media(hover:none)]:opacity-100') &&
        (!hasToken(classes, '[@media(hover:none)]:static') ||
          !hasToken(classes, '[@media(hover:none)]:shrink-0') ||
          (classes.some((c) =>
            c.split(/\s+/).some((t) => /^-?translate-y-/.test(t))
          ) &&
            !hasToken(classes, '[@media(hover:none)]:translate-y-0')))
      ) {
        violations.push({
          file: relPath,
          fix: 'Return always-visible touch overlay buttons in database-table-parts.tsx to flex flow (`[@media(hover:none)]:static [@media(hover:none)]:shrink-0 [@media(hover:none)]:translate-y-0`) so they never overlap truncated title text (plate-private#519).',
          invariant: 'table-title-open-no-touch-overlap',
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
    baseName === 'database-cell.tsx' &&
    (!hasCellOverlayVisualViewport || !hasCellOverlayVvListener) &&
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

  const barrelRel = 'packages/platejs/src/features/database/lib/index.ts';
  const barrelAbs = path.join(repoRoot, barrelRel);
  if (fs.existsSync(barrelAbs)) {
    violations.push(
      ...auditDatabaseUiSource(barrelRel, fs.readFileSync(barrelAbs, 'utf-8'))
    );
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
