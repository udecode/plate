import ts from '@typescript/typescript6';

export type UiOverlayViolation = {
  file: string;
  fix: string;
  invariant: string;
  line: number;
};

export type NamedFunctionBody = Readonly<{
  body: ts.Node;
  name: string;
}>;

export function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}

export function isDocumentBodyAccess(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'document' &&
    node.name.text === 'body'
  );
}

export function getPropertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;

  return null;
}

export function getNamedFunctionBody(node: ts.Node): NamedFunctionBody | null {
  if (ts.isFunctionDeclaration(node) && node.name && node.body) {
    return { body: node.body, name: node.name.text };
  }
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) ||
      ts.isFunctionExpression(node.initializer))
  ) {
    return { body: node.initializer.body, name: node.name.text };
  }

  return null;
}

export function getSelectorStrings(scope: ts.Node): string[] {
  const selectors: string[] = [];
  const walk = (n: ts.Node) => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === 'querySelectorAll' &&
      n.arguments[0] &&
      (ts.isStringLiteral(n.arguments[0]) ||
        ts.isNoSubstitutionTemplateLiteral(n.arguments[0]))
    ) {
      selectors.push(n.arguments[0].text);
    }
    ts.forEachChild(n, walk);
  };
  walk(scope);
  return selectors;
}

export function clauseHasDisabledExclusions(clause: string): boolean {
  return (
    clause.includes(':not([aria-disabled="true"])') &&
    clause.includes(':not([data-disabled])')
  );
}

export function hasResizeListenerOnOwnerView(
  sourceFile: ts.SourceFile,
  scope: ts.Node,
  methodName: 'addEventListener' | 'removeEventListener'
): boolean {
  let found = false;
  const walk = (n: ts.Node) => {
    if (found) return;
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === methodName &&
      n.arguments[0] &&
      (ts.isStringLiteral(n.arguments[0]) ||
        ts.isNoSubstitutionTemplateLiteral(n.arguments[0])) &&
      n.arguments[0].text === 'resize'
    ) {
      const receiver = n.expression.expression.getText(sourceFile).trim();
      if (receiver !== 'window' && receiver !== 'globalThis') {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(scope);
  return found;
}

export function hasKeepSelectionVisibleBeforeSpread(
  sourceFile: ts.SourceFile,
  scope: ts.Node,
  conditionPattern: RegExp
): boolean {
  let found = false;
  const walk = (n: ts.Node) => {
    if (found) return;
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      let keepIndex = -1;
      let spreadIndex = -1;
      const props = n.attributes.properties;

      for (const [index, prop] of props.entries()) {
        if (ts.isJsxSpreadAttribute(prop) && spreadIndex === -1) {
          spreadIndex = index;
        } else if (
          ts.isJsxAttribute(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === 'data-editor-keep-selection-visible' &&
          prop.initializer &&
          ts.isJsxExpression(prop.initializer) &&
          prop.initializer.expression &&
          ts.isConditionalExpression(prop.initializer.expression)
        ) {
          const cond = prop.initializer.expression;
          const condText = cond.condition.getText(sourceFile).trim();
          const { whenFalse, whenTrue } = cond;
          const trueIsEmptyStr =
            ts.isStringLiteral(whenTrue) && whenTrue.text === '';
          const falseIsUndefined =
            ts.isIdentifier(whenFalse) && whenFalse.text === 'undefined';

          if (
            conditionPattern.test(condText) &&
            trueIsEmptyStr &&
            falseIsUndefined
          ) {
            keepIndex = index;
          }
        }
      }

      if (keepIndex !== -1 && (spreadIndex === -1 || keepIndex < spreadIndex)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(scope);
  return found;
}

export function hasSearchFlattenBranch(body: ts.Node): boolean {
  let callsQuery = false;
  let hasBranch = false;

  const walk = (n: ts.Node) => {
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'useBlockMenuQuery'
    ) {
      callsQuery = true;
    }
    if (ts.isIfStatement(n) || ts.isConditionalExpression(n)) {
      hasBranch = true;
    }
    if (!callsQuery || !hasBranch) {
      ts.forEachChild(n, walk);
    }
  };

  walk(body);
  return callsQuery && hasBranch;
}

export function hasOpenBlockMenuShortcutBinding(
  shortcutsInit: ts.Node
): boolean {
  if (!ts.isObjectLiteralExpression(shortcutsInit)) return false;
  for (const prop of shortcutsInit.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      getPropertyName(prop.name) !== 'openBlockMenu'
    ) {
      continue;
    }
    if (!ts.isObjectLiteralExpression(prop.initializer)) continue;
    if (
      prop.initializer.properties.some(
        (inner) =>
          ts.isPropertyAssignment(inner) &&
          getPropertyName(inner.name) === 'keys'
      )
    ) {
      return true;
    }
  }
  return false;
}
