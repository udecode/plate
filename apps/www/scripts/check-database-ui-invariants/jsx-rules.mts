import ts from '@typescript/typescript6';

export type DatabaseUiViolation = {
  file: string;
  fix: string;
  invariant: string;
  line: number;
};

export function lineOf(sf: ts.SourceFile, pos: number): number {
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

function isBareStopPropagationArrow(expr: ts.Expression): boolean {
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
}

export function auditDatabaseJsxNode({
  baseName,
  node,
  relPath,
  sf,
  violations,
}: {
  baseName: string;
  node: ts.Node;
  relPath: string;
  sf: ts.SourceFile;
  violations: DatabaseUiViolation[];
}) {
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

  if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) {
    return;
  }

  const tag = getJsxTagName(node.tagName);
  const classAttr = getAttr(node.attributes, 'className');
  const classes = classAttr ? collectClassStrings(classAttr) : [];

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

  if (
    classes.some((c) =>
      c.split(/\s+/).some((t) => /^text-muted-foreground\/[1-6]\d?$/.test(t))
    )
  ) {
    violations.push({
      file: relPath,
      fix: 'Use full text-muted-foreground instead of opacity-dimmed text-muted-foreground/50 or /60.',
      invariant: 'no-low-contrast-muted-text',
      line: lineOf(sf, node.getStart(sf)),
    });
  }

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
