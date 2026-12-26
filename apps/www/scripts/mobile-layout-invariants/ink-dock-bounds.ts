import ts from '@typescript/typescript6';

import { hasClassToken, lineOf } from './source-invariants-ast';
import type { MobileLayoutViolation } from './types';

// 390px phone viewport minus InkDock wrapper horizontal padding (px-2 = 16px).
export const INK_DOCK_MOBILE_MAX_ROW_WIDTH_PX = 374;

const getAttrNode = (attrs: ts.JsxAttributes, name: string) =>
  attrs.properties.find(
    (p): p is ts.JsxAttribute =>
      ts.isJsxAttribute(p) && p.name.getText() === name
  ) ?? null;

const getLiteralAttr = (
  attrs: ts.JsxAttributes,
  name: string
): string | null => {
  const init = getAttrNode(attrs, name)?.initializer;
  if (!init) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (
    ts.isJsxExpression(init) &&
    init.expression &&
    (ts.isStringLiteral(init.expression) ||
      ts.isNoSubstitutionTemplateLiteral(init.expression))
  ) {
    return init.expression.text;
  }
  return null;
};

const isTrueWhenSendActive = (expr: ts.Expression): boolean => {
  if (ts.isParenthesizedExpression(expr)) {
    return isTrueWhenSendActive(expr.expression);
  }
  if (ts.isIdentifier(expr)) return expr.text === 'hasSendHandler';
  return (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    (isTrueWhenSendActive(expr.left) || isTrueWhenSendActive(expr.right))
  );
};

const extractClassTokensWhenSendActive = (
  attrs: ts.JsxAttributes
): string[] => {
  const init = getAttrNode(attrs, 'className')?.initializer;
  if (!init) return [];
  const tokens: string[] = [];
  const pushStr = (raw: string) => {
    for (const token of raw.split(/\s+/u)) {
      if (token) tokens.push(token);
    }
  };
  if (ts.isStringLiteral(init)) {
    pushStr(init.text);
    return tokens;
  }
  if (!ts.isJsxExpression(init) || !init.expression) return tokens;

  const visitExpr = (expr: ts.Expression) => {
    if (ts.isParenthesizedExpression(expr)) {
      visitExpr(expr.expression);
    } else if (
      ts.isStringLiteral(expr) ||
      ts.isNoSubstitutionTemplateLiteral(expr)
    ) {
      pushStr(expr.text);
    } else if (
      ts.isCallExpression(expr) &&
      expr.expression.getText() === 'cn'
    ) {
      for (const arg of expr.arguments) visitExpr(arg);
    } else if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      isTrueWhenSendActive(expr.left)
    ) {
      visitExpr(expr.right);
    } else if (
      ts.isConditionalExpression(expr) &&
      isTrueWhenSendActive(expr.condition)
    ) {
      visitExpr(expr.whenTrue);
    }
  };
  visitExpr(init.expression);
  return tokens;
};

const extractAllClassTokens = (attrs: ts.JsxAttributes): string[] => {
  const init = getAttrNode(attrs, 'className')?.initializer;
  if (!init) return [];
  const tokens: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      for (const token of node.text.split(/\s+/u)) {
        if (token) tokens.push(token);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(init);
  return tokens;
};

const maxExprTextLength = (expr: ts.Expression): number => {
  if (ts.isParenthesizedExpression(expr)) {
    return maxExprTextLength(expr.expression);
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.trim().length;
  }
  if (ts.isConditionalExpression(expr)) {
    return Math.max(
      maxExprTextLength(expr.whenTrue),
      maxExprTextLength(expr.whenFalse)
    );
  }
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  ) {
    return Math.max(
      maxExprTextLength(expr.left),
      maxExprTextLength(expr.right)
    );
  }
  return 0;
};

const getMaxRenderedTextLength = (el: ts.JsxElement): number =>
  el.children.reduce((len, child) => {
    if (ts.isJsxText(child)) return len + child.text.trim().length;
    if (ts.isJsxExpression(child) && child.expression) {
      return len + maxExprTextLength(child.expression);
    }
    return len;
  }, 0);

const isInsideConditionalGuard = (
  node: ts.Node,
  guardNames: ReadonlySet<string>
): boolean => {
  for (let cur: ts.Node | undefined = node.parent; cur; cur = cur.parent) {
    if (
      ts.isBinaryExpression(cur) &&
      cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      ts.isIdentifier(cur.left) &&
      guardNames.has(cur.left.text)
    ) {
      return true;
    }
  }
  return false;
};

const findToolsMapParentDiv = (node: ts.Node): ts.JsxElement | null => {
  let inMap = false;
  for (let cur: ts.Node | undefined = node.parent; cur; cur = cur.parent) {
    if (
      ts.isCallExpression(cur) &&
      ts.isPropertyAccessExpression(cur.expression) &&
      cur.expression.name.text === 'map' &&
      cur.expression.expression.getText() === 'tools'
    ) {
      inMap = true;
    } else if (inMap && ts.isJsxElement(cur)) {
      return cur;
    }
  }
  return null;
};

const parseMobileMetricPx = (
  tokens: readonly string[],
  baseRe: RegExp,
  maxSmRe: RegExp,
  scale: number,
  fallbackPx: number,
  zeroBase?: string,
  zeroMaxSm?: string
): number => {
  let base: number | null = null;
  let maxSm: number | null = null;
  for (const token of tokens) {
    const b = baseRe.exec(token);
    if (b) base = Number(b[1]) * scale;
    else if (zeroBase && token === zeroBase) base = 0;
    const m = maxSmRe.exec(token);
    if (m) maxSm = Number(m[1]) * scale;
    else if (zeroMaxSm && token === zeroMaxSm) maxSm = 0;
  }
  return maxSm ?? base ?? fallbackPx;
};

const parseMobileSizePx = (tokens: readonly string[], fallbackPx: number) =>
  parseMobileMetricPx(
    tokens,
    /^(?:size|w)-(\d+(?:\.\d+)?)$/u,
    /^max-sm:(?:size|w)-(\d+(?:\.\d+)?)$/u,
    4,
    fallbackPx
  );

const parseMobileHorizontalPaddingPx = (
  tokens: readonly string[],
  fallbackPx: number
) =>
  parseMobileMetricPx(
    tokens,
    /^px-(\d+(?:\.\d+)?)$/u,
    /^max-sm:px-(\d+(?:\.\d+)?)$/u,
    8,
    fallbackPx,
    'p-0',
    'max-sm:p-0'
  );

const parseMobileGapPx = (tokens: readonly string[], fallbackPx: number) =>
  parseMobileMetricPx(
    tokens,
    /^gap-(\d+(?:\.\d+)?)$/u,
    /^max-sm:gap-(\d+(?:\.\d+)?)$/u,
    4,
    fallbackPx
  );

const hasVisibleMobileIconChild = (
  el: ts.JsxElement,
  sourceFile: ts.SourceFile
): boolean => {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(sourceFile);
      if (tag !== 'span' && tag !== 'div') {
        const iconTokens = extractClassTokensWhenSendActive(opening.attributes);
        if (
          !iconTokens.includes('hidden') &&
          !iconTokens.includes('max-sm:hidden')
        ) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const child of el.children) visit(child);
  return found;
};

export const checkInkDockMobileBounds = (
  normalized: string,
  sourceFile: ts.SourceFile,
  inkDockNode: ts.Node | null,
  inkDockClass: string,
  joinedStrings: string
): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];

  const required = ['max-w-full', 'min-w-0', 'overflow-x-auto'];
  const missing = required.filter(
    (token) => !hasClassToken(inkDockClass, token)
  );
  const hasStaleClearance = hasClassToken(joinedStrings, 'max-sm:pe-16');
  if (!inkDockNode || missing.length > 0 || hasStaleClearance) {
    violations.push({
      caseId: 'ink-dock-mobile-bounds:ink-dock',
      detail: `InkDock violated 390px bounds (missing=[${missing.join(', ')}], staleMaxSmPe16=${String(hasStaleClearance)}).`,
      file: normalized,
      fix: 'Keep max-w-full min-w-0 overflow-x-auto on [data-ink-dock] and omit max-sm:pe-16 clearance.',
      law: 'INK-DOCK-MOBILE-BOUNDS',
      line: inkDockNode ? lineOf(sourceFile, inkDockNode) : 1,
    });
  }

  let expandedRow: ts.JsxElement | null = null;
  let toolsCount: number | null = null;
  const findStructure = (node: ts.Node) => {
    if (!expandedRow && ts.isJsxElement(node)) {
      const refInit = getAttrNode(
        node.openingElement.attributes,
        'ref'
      )?.initializer;
      if (
        refInit &&
        ts.isJsxExpression(refInit) &&
        refInit.expression?.getText(sourceFile) === 'expandedRowRef'
      ) {
        expandedRow = node;
      }
    }
    if (
      toolsCount === null &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'tools' &&
      node.initializer
    ) {
      let expr = node.initializer;
      while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
        expr = expr.expression;
      }
      if (ts.isArrayLiteralExpression(expr)) toolsCount = expr.elements.length;
    }
    ts.forEachChild(node, findStructure);
  };
  findStructure(sourceFile);
  if (!expandedRow) return violations;

  const rowEl: ts.JsxElement = expandedRow;
  const compactOptionalSlots = new Set([
    'ink-dim-toggle',
    'ink-approve-button',
  ]);
  const optionalGuards = new Set(['hasDigitized', 'hasApproveHandler']);

  let estimatedButtonsPx = 0;
  let visibleControlCount = 0;
  let dividerCount = 0;
  let sawRulerButton = false;
  let sawLaserMapButton = false;
  let sawDoneButton = false;

  const visitRow = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(sourceFile);
      const attrs = opening.attributes;
      const allTokens = extractAllClassTokens(attrs);
      const sendActiveTokens = extractClassTokensWhenSendActive(attrs);

      if (tag === 'div' && sendActiveTokens.includes('w-px')) dividerCount += 1;

      if (tag === 'ToolbarButton') {
        const slot = getLiteralAttr(attrs, 'data-slot');
        const tooltip = getLiteralAttr(attrs, 'tooltip');
        const groupDiv = findToolsMapParentDiv(node);

        if (groupDiv) {
          sawLaserMapButton = true;
          const attrText = attrs.getText(sourceFile);
          if (
            !attrText.includes("'max-sm:hidden'") &&
            !attrText.includes('"max-sm:hidden"')
          ) {
            violations.push({
              caseId: 'ink-dock-mobile-bounds:laser-mobile-hidden',
              detail:
                'InkToolPill tools.map ToolbarButton does not hide inactive laser on < sm (max-sm:hidden), overflowing 390px.',
              file: normalized,
              fix: "Keep `item.kind === 'laser' && activeKind !== 'laser' && 'max-sm:hidden'` on the tool button inside InkToolPill.",
              law: 'INK-DOCK-MOBILE-BOUNDS',
              line: lineOf(sourceFile, opening),
            });
          }
          const count = toolsCount ?? 5;
          const toolWidthPx = parseMobileSizePx(allTokens, 32);
          const groupTokens = extractClassTokensWhenSendActive(
            groupDiv.openingElement.attributes
          );
          estimatedButtonsPx +=
            count * toolWidthPx +
            Math.max(0, count - 1) * parseMobileGapPx(groupTokens, 0) +
            parseMobileHorizontalPaddingPx(groupTokens, 0);
          visibleControlCount += 1;
          return;
        }

        if (slot === 'ink-ruler-toggle') {
          sawRulerButton = true;
          if (!sendActiveTokens.includes('max-sm:hidden')) {
            violations.push({
              caseId: 'ink-dock-mobile-bounds:ruler-mobile-hidden',
              detail:
                'InkToolPill Ruler toggle ([data-slot="ink-ruler-toggle"]) is missing max-sm:hidden, overflowing 390px.',
              file: normalized,
              fix: 'Keep max-sm:hidden on [data-slot="ink-ruler-toggle"] and expose Ruler inside the mobile brush flyout.',
              law: 'INK-DOCK-MOBILE-BOUNDS',
              line: lineOf(sourceFile, opening),
            });
          } else {
            return;
          }
        }

        if (tooltip === 'Done') sawDoneButton = true;

        const labelSpans: Array<{
          hiddenWhenSendActive: boolean;
          maxTextLength: number;
        }> = [];
        if (ts.isJsxElement(node)) {
          const findSpans = (child: ts.Node) => {
            if (
              ts.isJsxElement(child) &&
              child.openingElement.tagName.getText(sourceFile) === 'span'
            ) {
              const spanTokens = extractClassTokensWhenSendActive(
                child.openingElement.attributes
              );
              labelSpans.push({
                hiddenWhenSendActive:
                  spanTokens.includes('max-sm:sr-only') ||
                  spanTokens.includes('max-sm:hidden') ||
                  spanTokens.includes('sr-only') ||
                  spanTokens.includes('hidden'),
                maxTextLength: getMaxRenderedTextLength(child),
              });
            }
            ts.forEachChild(child, findSpans);
          };
          for (const child of node.children) findSpans(child);
        }

        if (
          slot !== null &&
          compactOptionalSlots.has(slot) &&
          labelSpans.length > 0
        ) {
          const hasVisibleLabel = labelSpans.some(
            (s) => !s.hiddenWhenSendActive
          );
          const collapsesWidth = sendActiveTokens.some(
            (t) =>
              /^max-sm:(?:size|w)-\d/u.test(t) ||
              t === 'max-sm:p-0' ||
              /^size-\d/u.test(t)
          );
          if (hasVisibleLabel || !collapsesWidth) {
            violations.push({
              caseId: `ink-dock-mobile-bounds:compact-mobile-action:${slot}`,
              detail: `InkToolPill optional action "${slot}" stays text-labeled at 390px (labelCollapsed=${String(!hasVisibleLabel)}, buttonCollapsed=${String(collapsesWidth)}), risking 390px overflow.`,
              file: normalized,
              fix: `Keep max-sm:size-7/max-sm:size-8 max-sm:gap-0 max-sm:p-0 on [data-slot="${slot}"] and max-sm:sr-only on its label <span>.`,
              law: 'INK-DOCK-MOBILE-BOUNDS',
              line: lineOf(sourceFile, opening),
            });
          }
        }

        if (
          !isInsideConditionalGuard(node, optionalGuards) &&
          !sendActiveTokens.includes('max-sm:hidden') &&
          !allTokens.includes('hidden')
        ) {
          const visibleLabel = labelSpans.find((s) => !s.hiddenWhenSendActive);
          const collapsesToIcon = sendActiveTokens.some((t) =>
            /^max-sm:(?:size|w)-\d/u.test(t)
          );
          if (visibleLabel && !collapsesToIcon) {
            const padPx = parseMobileHorizontalPaddingPx(sendActiveTokens, 16);
            const hasIcon = ts.isJsxElement(node)
              ? hasVisibleMobileIconChild(node, sourceFile)
              : false;
            const iconGapPx = hasIcon
              ? parseMobileGapPx(sendActiveTokens, 4)
              : 0;
            const textPx = Math.max(
              28,
              Math.ceil(Math.max(4, visibleLabel.maxTextLength) * 7.5)
            );
            estimatedButtonsPx +=
              (hasIcon ? 16 : 0) + iconGapPx + padPx + textPx;
          } else {
            estimatedButtonsPx += parseMobileSizePx(sendActiveTokens, 32);
          }
          visibleControlCount += 1;
        }
        return;
      }
    }
    ts.forEachChild(node, visitRow);
  };

  visitRow(rowEl);

  if (sawRulerButton && sawLaserMapButton && sawDoneButton) {
    const rowTokens = extractClassTokensWhenSendActive(
      rowEl.openingElement.attributes
    );
    const totalItems = visibleControlCount + dividerCount;
    const estimatedRowWidthPx =
      estimatedButtonsPx +
      dividerCount +
      Math.max(0, totalItems - 1) * parseMobileGapPx(rowTokens, 2) +
      parseMobileHorizontalPaddingPx(rowTokens, 12) +
      2;

    if (estimatedRowWidthPx > INK_DOCK_MOBILE_MAX_ROW_WIDTH_PX) {
      violations.push({
        caseId: 'ink-dock-mobile-bounds:row-width-budget',
        detail: `InkToolPill worst-case 390px expanded row (activeKind='laser' + hasSendHandler=true) estimated at ${estimatedRowWidthPx}px, exceeding the ${INK_DOCK_MOBILE_MAX_ROW_WIDTH_PX}px mobile pill budget.`,
        file: normalized,
        fix: 'Compact mobile tool/button widths (size-7/w-7, hidden sm:block icon on Done, px-1) or hide secondary tools on max-sm so InkDock stays unclipped at 390px.',
        law: 'INK-DOCK-MOBILE-BOUNDS',
        line: lineOf(sourceFile, rowEl),
      });
    }
  }

  return violations;
};
