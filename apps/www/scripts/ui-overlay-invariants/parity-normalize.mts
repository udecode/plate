import ts from '@typescript/typescript6';
import { twMerge } from 'tailwind-merge';

const CN_POPOVER_CONTENT_NOVA =
  'bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 flex flex-col gap-2.5 rounded-lg p-2.5 text-sm shadow-md ring-1 duration-100';

const sharedPrinter = ts.createPrinter({
  newLine: ts.NewLineKind.LineFeed,
  removeComments: false,
});

function sortTailwindTokens(raw: string): string {
  const hasPopoverToken = raw.includes('cn-popover-content');
  if (
    !hasPopoverToken &&
    !raw.includes(' ') &&
    !raw.includes('\t') &&
    !raw.includes('\n')
  ) {
    return raw.trim();
  }
  const expanded =
    hasPopoverToken && /\bcn-popover-content\b/.test(raw)
      ? twMerge(
          raw.replaceAll(/\bcn-popover-content\b/g, CN_POPOVER_CONTENT_NOVA)
        )
      : raw;
  const tokens = expanded.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return tokens[0] ?? '';

  return tokens.toSorted((a, b) => a.localeCompare(b)).join(' ');
}

function unwrapParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function trimWhitespaceJsxChildren(
  children: readonly ts.JsxChild[]
): ts.JsxChild[] {
  const out: ts.JsxChild[] = [];
  for (const child of children) {
    if (ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces) {
      continue;
    }
    out.push(child);
  }
  return out;
}

function findRenderSelfClosing(
  props: ts.NodeArray<ts.JsxAttributeLike>
): Readonly<{
  index: number;
  inner: ts.JsxSelfClosingElement;
}> | null {
  for (let index = 0; index < props.length; index += 1) {
    const prop = props[index];
    if (
      ts.isJsxAttribute(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === 'render' &&
      prop.initializer &&
      ts.isJsxExpression(prop.initializer) &&
      prop.initializer.expression
    ) {
      const inner = unwrapParens(prop.initializer.expression);
      if (ts.isJsxSelfClosingElement(inner)) {
        return { index, inner };
      }
    }
  }
  return null;
}

// The ui-sdk dialog, popover and sheet variants only re-export these primitives,
// and the templates install ui-sdk.
const UI_PRIMITIVE_SPECIFIER_RE =
  /^@\/registry\/(?:bases\/ui-sdk\/ui|ui|components\/editor(?=\/(?:dialog|popover|sheet)$))\//;

const normalizeSpecifier = (specifier: string) =>
  specifier.replace(UI_PRIMITIVE_SPECIFIER_RE, '@/components/ui/');

/**
 * Normalizes a mirrored registry module across the mechanical `sync:plate`
 * transforms so template parity checks stay green after sync while catching
 * any real semantic or style-token drift:
 * 1. `@/registry/bases/ui-sdk/ui/`, `@/registry/ui/` and the editor's dialog,
 *    popover and sheet variants -> `@/components/ui/`
 * 2. Sorted leading import declarations and named specifiers
 * 3. `cn-popover-content` nova expansion via `twMerge` and sorted Tailwind
 *    class tokens inside JSX `className` attributes and `cva(...)` definitions
 * 4. Base UI `render={<Child ... />}` <-> Radix `asChild` trigger wrapping
 */
export function normalizeCommentDiscussionParitySource(
  filePath: string,
  sourceText: string
): string {
  const isTsx = filePath.endsWith('.tsx');
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const { factory } = context;

    const normalizeClassNameStrings = (node: ts.Node): ts.Node => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node)
      ) {
        return factory.createStringLiteral(sortTailwindTokens(node.text), true);
      }
      if (ts.isConditionalExpression(node)) {
        return factory.updateConditionalExpression(
          node,
          node.condition,
          node.questionToken,
          normalizeClassNameStrings(node.whenTrue) as ts.Expression,
          node.colonToken,
          normalizeClassNameStrings(node.whenFalse) as ts.Expression
        );
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        return factory.updateBinaryExpression(
          node,
          node.left,
          node.operatorToken,
          normalizeClassNameStrings(node.right) as ts.Expression
        );
      }
      if (
        ts.isCallExpression(node) ||
        ts.isArrayLiteralExpression(node) ||
        ts.isObjectLiteralExpression(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isJsxExpression(node)
      ) {
        return ts.visitEachChild(node, normalizeClassNameStrings, context);
      }
      return node;
    };

    const normalizeJsxAttributes = (
      attrs: ts.JsxAttributes
    ): ts.JsxAttributes =>
      ts.visitEachChild(
        attrs,
        (prop) => {
          if (
            ts.isJsxAttribute(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === 'className' &&
            prop.initializer
          ) {
            const nextInit = normalizeClassNameStrings(
              prop.initializer
            ) as ts.JsxAttributeValue;
            return factory.updateJsxAttribute(prop, prop.name, nextInit);
          }
          return visit(prop);
        },
        context
      );

    const visit = <T extends ts.Node>(node: T): T => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'cva'
      ) {
        return factory.updateCallExpression(
          node,
          node.expression,
          node.typeArguments,
          node.arguments.map(
            (arg) => normalizeClassNameStrings(arg) as ts.Expression
          )
        ) as unknown as T;
      }

      if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const specText = normalizeSpecifier(node.moduleSpecifier.text);

        return factory.updateExportDeclaration(
          node,
          node.modifiers,
          node.isTypeOnly,
          node.exportClause,
          factory.createStringLiteral(specText, true),
          node.attributes
        ) as unknown as T;
      }

      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const specText = normalizeSpecifier(node.moduleSpecifier.text);
        const nextSpec = factory.createStringLiteral(specText, true);

        let nextClause = node.importClause;
        if (
          nextClause?.namedBindings &&
          ts.isNamedImports(nextClause.namedBindings)
        ) {
          const sortedElements = [
            ...nextClause.namedBindings.elements,
          ].toSorted(
            (a, b) =>
              a.name.text.localeCompare(b.name.text) ||
              (a.propertyName?.text ?? '').localeCompare(
                b.propertyName?.text ?? ''
              )
          );
          nextClause = factory.updateImportClause(
            nextClause,
            nextClause.phaseModifier,
            nextClause.name,
            factory.updateNamedImports(nextClause.namedBindings, sortedElements)
          );
        }

        return factory.updateImportDeclaration(
          node,
          node.modifiers,
          nextClause,
          nextSpec,
          node.attributes
        ) as unknown as T;
      }

      if (ts.isJsxElement(node)) {
        const visitedOpening = ts.visitEachChild(
          node.openingElement,
          (child) =>
            ts.isJsxAttributes(child)
              ? normalizeJsxAttributes(child)
              : visit(child),
          context
        );
        const visitedChildren = node.children.map((child) => visit(child));

        const props = visitedOpening.attributes.properties;
        const renderMatch = findRenderSelfClosing(props);

        if (renderMatch) {
          const { index: renderIdx, inner: innerSelfClosing } = renderMatch;
          const nextOuterProps = [
            ...props.filter((_, idx) => idx !== renderIdx),
            factory.createJsxAttribute(
              factory.createIdentifier('asChild'),
              undefined
            ),
          ];
          const cleanChildren = trimWhitespaceJsxChildren(visitedChildren);
          const innerElement =
            cleanChildren.length > 0
              ? factory.createJsxElement(
                  factory.createJsxOpeningElement(
                    innerSelfClosing.tagName,
                    innerSelfClosing.typeArguments,
                    innerSelfClosing.attributes
                  ),
                  cleanChildren,
                  factory.createJsxClosingElement(innerSelfClosing.tagName)
                )
              : innerSelfClosing;

          return factory.createJsxElement(
            factory.updateJsxOpeningElement(
              visitedOpening,
              visitedOpening.tagName,
              visitedOpening.typeArguments,
              factory.createJsxAttributes(nextOuterProps)
            ),
            [innerElement],
            node.closingElement
          ) as unknown as T;
        }

        const asChildIdx = props.findIndex(
          (prop) =>
            ts.isJsxAttribute(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === 'asChild' &&
            prop.initializer === undefined
        );

        if (asChildIdx !== -1) {
          const reorderedProps = [
            ...props.filter((_, idx) => idx !== asChildIdx),
            props[asChildIdx],
          ];
          const cleanOuterChildren = trimWhitespaceJsxChildren(visitedChildren);
          const normalizedOuterChildren = cleanOuterChildren.map((child) =>
            ts.isJsxElement(child)
              ? factory.updateJsxElement(
                  child,
                  child.openingElement,
                  trimWhitespaceJsxChildren(child.children),
                  child.closingElement
                )
              : child
          );

          return factory.updateJsxElement(
            node,
            factory.updateJsxOpeningElement(
              visitedOpening,
              visitedOpening.tagName,
              visitedOpening.typeArguments,
              factory.createJsxAttributes(reorderedProps)
            ),
            normalizedOuterChildren,
            node.closingElement
          ) as unknown as T;
        }

        return factory.updateJsxElement(
          node,
          visitedOpening,
          visitedChildren,
          node.closingElement
        ) as unknown as T;
      }

      if (ts.isJsxSelfClosingElement(node)) {
        const visitedSelf = ts.visitEachChild(
          node,
          (child) =>
            ts.isJsxAttributes(child)
              ? normalizeJsxAttributes(child)
              : visit(child),
          context
        );
        const props = visitedSelf.attributes.properties;
        const renderMatch = findRenderSelfClosing(props);

        if (renderMatch) {
          const { index: renderIdx, inner: innerSelfClosing } = renderMatch;
          const nextOuterProps = [
            ...props.filter((_, idx) => idx !== renderIdx),
            factory.createJsxAttribute(
              factory.createIdentifier('asChild'),
              undefined
            ),
          ];

          return factory.createJsxElement(
            factory.createJsxOpeningElement(
              visitedSelf.tagName,
              visitedSelf.typeArguments,
              factory.createJsxAttributes(nextOuterProps)
            ),
            [innerSelfClosing],
            factory.createJsxClosingElement(visitedSelf.tagName)
          ) as unknown as T;
        }

        return visitedSelf;
      }

      return ts.visitEachChild(node, visit, context);
    };

    return (sf) => {
      const visited = ts.visitEachChild(sf, visit, context);
      const statements = [...visited.statements];
      let idx = 0;

      while (idx < statements.length) {
        const stmt = statements[idx];
        if (
          !ts.isExpressionStatement(stmt) ||
          !ts.isStringLiteral(stmt.expression)
        ) {
          break;
        }
        idx += 1;
      }

      const importStart = idx;
      while (
        idx < statements.length &&
        ts.isImportDeclaration(statements[idx])
      ) {
        idx += 1;
      }
      const importEnd = idx;

      if (importEnd - importStart > 1) {
        const imports = statements.slice(
          importStart,
          importEnd
        ) as ts.ImportDeclaration[];
        const sortedImports = imports
          .map((imp) => ({
            imp,
            key: `${ts.isStringLiteral(imp.moduleSpecifier) ? imp.moduleSpecifier.text : ''}\0${sharedPrinter.printNode(ts.EmitHint.Unspecified, imp, visited)}`,
          }))
          .toSorted((a, b) => a.key.localeCompare(b.key))
          .map((entry) => entry.imp);
        statements.splice(
          importStart,
          importEnd - importStart,
          ...sortedImports
        );
      }

      return factory.updateSourceFile(visited, statements);
    };
  };

  const result = ts.transform(sourceFile, [transformer]);
  const transformed = result.transformed[0];
  const printed = sharedPrinter.printFile(transformed);
  result.dispose();

  return printed;
}
