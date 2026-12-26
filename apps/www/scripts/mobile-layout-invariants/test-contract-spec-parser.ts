import ts from '@typescript/typescript6';

import { lineOf } from './source-invariants-ast';

export type SpecTestIdQuery = Readonly<{
  clickedDirectly: boolean;
  expectedLiterals: ReadonlyArray<{ line: number; text: string }>;
  id: string;
  line: number;
}>;

export type SpecButtonQuery = Readonly<{
  line: number;
  name: string;
}>;

export type SpecSlotQuery = Readonly<{
  line: number;
  slot: string;
}>;

const extractTestIdFromCall = (node: ts.Node): string | null => {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'getByTestId' &&
    node.arguments.length >= 1 &&
    (ts.isStringLiteral(node.arguments[0]) ||
      ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
  ) {
    return node.arguments[0].text;
  }
  return null;
};

export const parseMobileSpecContracts = (
  specPath: string,
  specSource: string
): {
  buttonQueries: SpecButtonQuery[];
  slotQueries: SpecSlotQuery[];
  testIdQueries: SpecTestIdQuery[];
} => {
  const sourceFile = ts.createSourceFile(
    specPath,
    specSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );

  const testIdMap = new Map<
    string,
    {
      clickedDirectly: boolean;
      expectedLiterals: Array<{ line: number; text: string }>;
      line: number;
    }
  >();
  const varToTestId = new Map<string, string>();
  const slotSeen = new Set<string>();
  const slotQueries: SpecSlotQuery[] = [];
  const buttonQueries: SpecButtonQuery[] = [];

  const ensureTestId = (id: string, line: number) => {
    let entry = testIdMap.get(id);
    if (!entry) {
      entry = { clickedDirectly: false, expectedLiterals: [], line };
      testIdMap.set(id, entry);
    }
    return entry;
  };

  const resolveExprToTestId = (expr: ts.Expression): string | null =>
    extractTestIdFromCall(expr) ??
    (ts.isIdentifier(expr) ? (varToTestId.get(expr.text) ?? null) : null);

  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const id = extractTestIdFromCall(node.initializer);
      if (id) {
        varToTestId.set(node.name.text, id);
        ensureTestId(id, lineOf(sourceFile, node));
      }
    }

    if (ts.isCallExpression(node)) {
      const testId = extractTestIdFromCall(node);
      if (testId) ensureTestId(testId, lineOf(sourceFile, node));

      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const receiver = node.expression.expression;

        if (method === 'click') {
          const id = resolveExprToTestId(receiver);
          if (id) {
            ensureTestId(id, lineOf(sourceFile, node)).clickedDirectly = true;
          }
        }

        if (
          method === 'toHaveText' &&
          node.arguments.length >= 1 &&
          (ts.isStringLiteral(node.arguments[0]) ||
            ts.isNoSubstitutionTemplateLiteral(node.arguments[0])) &&
          ts.isCallExpression(receiver) &&
          receiver.expression.getText(sourceFile) === 'expect' &&
          receiver.arguments.length >= 1
        ) {
          const id = resolveExprToTestId(receiver.arguments[0]);
          if (id) {
            ensureTestId(id, lineOf(sourceFile, node)).expectedLiterals.push({
              line: lineOf(sourceFile, node),
              text: node.arguments[0].text,
            });
          }
        }

        if (
          (method === 'locator' ||
            method === 'querySelector' ||
            method === 'querySelectorAll') &&
          node.arguments.length >= 1 &&
          (ts.isStringLiteral(node.arguments[0]) ||
            ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
        ) {
          for (const match of node.arguments[0].text.matchAll(
            /\[data-slot="([a-z0-9-]+)"\]/gu
          )) {
            const slot = match[1];
            if (!slotSeen.has(slot)) {
              slotSeen.add(slot);
              slotQueries.push({ line: lineOf(sourceFile, node), slot });
            }
          }
        }

        if (
          method === 'getByRole' &&
          node.arguments.length >= 2 &&
          ts.isStringLiteral(node.arguments[0]) &&
          node.arguments[0].text === 'button' &&
          ts.isObjectLiteralExpression(node.arguments[1])
        ) {
          for (const prop of node.arguments[1].properties) {
            if (
              ts.isPropertyAssignment(prop) &&
              ts.isIdentifier(prop.name) &&
              prop.name.text === 'name' &&
              (ts.isStringLiteral(prop.initializer) ||
                ts.isNoSubstitutionTemplateLiteral(prop.initializer))
            ) {
              buttonQueries.push({
                line: lineOf(sourceFile, prop),
                name: prop.initializer.text,
              });
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  const testIdQueries: SpecTestIdQuery[] = [...testIdMap.entries()].map(
    ([id, info]) => ({
      clickedDirectly: info.clickedDirectly,
      expectedLiterals: info.expectedLiterals,
      id,
      line: info.line,
    })
  );

  return { buttonQueries, slotQueries, testIdQueries };
};
