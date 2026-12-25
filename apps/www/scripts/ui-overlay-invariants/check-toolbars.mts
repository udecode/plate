import ts from '@typescript/typescript6';

import {
  clauseHasDisabledExclusions,
  getSelectorStrings,
  hasResizeListenerOnOwnerView,
  lineOf,
  type NamedFunctionBody,
  type UiOverlayViolation,
} from './ast-helpers.mts';
import type { FileRuleFlags } from './file-flags.mts';

const INNER_HORIZONTAL_SCROLL_RE = /\boverflow-x-(?:auto|scroll)\b/u;

export function createToolbarChecks(
  normalized: string,
  flags: FileRuleFlags,
  sourceFile: ts.SourceFile,
  sourceText: string,
  violations: UiOverlayViolation[]
) {
  let fixedToolbarListensViewResize = false;
  let hasFixedToolbarFn = false;
  const topLevelStringConsts = new Map<string, string>();
  let fixedToolbarCompactTokens = new Set<string>();
  let fixedToolbarOverflowTrayCompactTokens = new Set<string>();
  let hasFixedToolbarOverflowTray = false;
  let importsEditorTooltipInToolbar = false;

  const hasFixedToolbarTag = sourceText.includes('FixedToolbar');
  const active =
    flags.fixedToolbar ||
    flags.toolbarOverlay ||
    flags.toolbarAdapter ||
    hasFixedToolbarTag;

  const visitNode = (
    node: ts.Node,
    namedFnBody: NamedFunctionBody | null,
    fixedToolbarDepth: number
  ) => {
    if (!active) return;

    if (
      flags.fixedToolbar &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isStringLiteral(node.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(node.initializer))
    ) {
      topLevelStringConsts.set(node.name.text, node.initializer.text);
    }

    if (
      flags.toolbarOverlay &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (
        spec.startsWith('platejs/') &&
        spec !== 'platejs/react' &&
        spec !== 'platejs/dom'
      ) {
        violations.push({
          file: normalized,
          fix: `Do not import feature plugin subpath '${spec}' inside toolbar-overlay.tsx; keep feature-specific selection helpers in their owning component so toolbar-overlay stays feature-agnostic.`,
          invariant: 'toolbar-overlay-no-feature-plugins',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      flags.fixedToolbar &&
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'ResizeObserver' ||
        node.expression.text === 'MutationObserver')
    ) {
      violations.push({
        file: normalized,
        fix: `Resolve ${node.expression.text} from getOwnerWindow(toolbar) (view?.${node.expression.text} ?? ${node.expression.text}) instead of constructing host-realm new ${node.expression.text} directly.`,
        invariant: 'fixed-toolbar-owner-window-observers',
        line: lineOf(sourceFile, node),
      });
    }

    if (flags.toolbarAdapter && namedFnBody) {
      const fnName = namedFnBody.name;
      if (
        fnName === 'ToolbarButton' ||
        fnName === 'ToolbarSplitButtonPrimary' ||
        fnName === 'ToolbarSplitButtonSecondary' ||
        fnName === 'ToolbarInput'
      ) {
        const bodyText = namedFnBody.body.getText(sourceFile);
        if (
          /(?:<ToolbarPrimitive\w*|<input\b)/u.test(bodyText) &&
          !bodyText.includes('TOOLBAR_DISABLED_CLASS')
        ) {
          violations.push({
            file: normalized,
            fix: `Apply TOOLBAR_DISABLED_CLASS from toolbar-overlay.tsx in ${fnName} so aria-disabled and data-disabled dimming stays unified across all toolbar bases and templates.`,
            invariant: 'toolbar-disabled-state-contract',
            line: lineOf(sourceFile, node),
          });
        }
      }

      if (fnName === 'Toolbar') {
        for (const selector of getSelectorStrings(namedFnBody.body)) {
          const clauses = selector.split(',').map((part) => part.trim());
          const badButtonClause = clauses.some(
            (clause) =>
              /^(?:button|\[role="button"\])/u.test(clause) &&
              !clauseHasDisabledExclusions(clause)
          );

          if (badButtonClause) {
            violations.push({
              file: normalized,
              fix: 'Exclude :not([aria-disabled="true"]) and :not([data-disabled]) on every button and [role="button"] clause in Toolbar Home/End selectors so disabled toolbar controls are skipped.',
              invariant: 'toolbar-disabled-state-contract',
              line: lineOf(sourceFile, node),
            });
          }
        }
      }
    }

    if (flags.fixedToolbar && namedFnBody?.name === 'FixedToolbar') {
      hasFixedToolbarFn = true;

      if (
        hasResizeListenerOnOwnerView(
          sourceFile,
          namedFnBody.body,
          'addEventListener'
        ) &&
        hasResizeListenerOnOwnerView(
          sourceFile,
          namedFnBody.body,
          'removeEventListener'
        )
      ) {
        fixedToolbarListensViewResize = true;
      }

      const collectClassTokens = (expr: ts.Node): string[] => {
        const tokens: string[] = [];
        const walkExpr = (e: ts.Node) => {
          if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
            tokens.push(...e.text.split(/\s+/u).filter(Boolean));
          } else if (ts.isIdentifier(e)) {
            const value = topLevelStringConsts.get(e.text);
            if (value) {
              tokens.push(...value.split(/\s+/u).filter(Boolean));
            }
          } else {
            ts.forEachChild(e, walkExpr);
          }
        };
        walkExpr(expr);
        return tokens;
      };

      const extractGroupToggleTokens = (
        el: ts.JsxOpeningElement | ts.JsxSelfClosingElement
      ) => {
        const result = new Set<string>();
        for (const prop of el.attributes.properties) {
          if (
            ts.isJsxAttribute(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === 'className' &&
            prop.initializer
          ) {
            for (const token of collectClassTokens(prop.initializer)) {
              if (
                token.includes("group/toggle']") ||
                token.includes('group/toggle"]')
              ) {
                result.add(token);
              }
            }
          }
        }
        return result;
      };

      const readDataSlot = (
        el: ts.JsxOpeningElement | ts.JsxSelfClosingElement
      ): string | null => {
        for (const prop of el.attributes.properties) {
          if (
            ts.isJsxAttribute(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === 'data-slot' &&
            prop.initializer &&
            ts.isStringLiteral(prop.initializer)
          ) {
            return prop.initializer.text;
          }
        }
        return null;
      };

      const walkJsx = (n: ts.Node) => {
        if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
          const slot = readDataSlot(n);
          if (slot === 'fixed-toolbar') {
            fixedToolbarCompactTokens = extractGroupToggleTokens(n);
          } else if (slot === 'fixed-toolbar-overflow-tray') {
            hasFixedToolbarOverflowTray = true;
            fixedToolbarOverflowTrayCompactTokens = extractGroupToggleTokens(n);
          }
        }
        ts.forEachChild(n, walkJsx);
      };
      walkJsx(namedFnBody.body);
    }

    if (
      flags.toolbarOverlay &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'TOOLBAR_DISABLED_CLASS'
    ) {
      const value =
        node.initializer &&
        (ts.isStringLiteral(node.initializer) ||
          ts.isNoSubstitutionTemplateLiteral(node.initializer))
          ? node.initializer.text
          : '';

      if (
        !value.includes('aria-disabled:pointer-events-none') ||
        !value.includes('aria-disabled:opacity-50') ||
        !value.includes('data-disabled:pointer-events-none') ||
        !value.includes('data-disabled:opacity-50')
      ) {
        violations.push({
          file: normalized,
          fix: 'Keep aria-disabled:pointer-events-none aria-disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 in TOOLBAR_DISABLED_CLASS.',
          invariant: 'toolbar-disabled-state-contract',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      flags.toolbarOverlay &&
      namedFnBody?.name === 'findFirstFocusableToolbarControl'
    ) {
      const selectors = getSelectorStrings(namedFnBody.body);
      const clauses = selectors.flatMap((selector) =>
        selector.split(',').map((part) => part.trim())
      );
      const buttonClauses = clauses.filter((clause) =>
        /^(?:button|\[role="button"\])/u.test(clause)
      );
      const inputClauses = clauses.filter((clause) => /^input\b/u.test(clause));

      if (
        buttonClauses.length === 0 ||
        inputClauses.length === 0 ||
        !buttonClauses.every(clauseHasDisabledExclusions) ||
        !inputClauses.every(clauseHasDisabledExclusions)
      ) {
        violations.push({
          file: normalized,
          fix: 'Exclude :not([aria-disabled="true"]) and :not([data-disabled]) on every button, [role="button"], and input selector clause in findFirstFocusableToolbarControl so Alt+F10 skips aria-disabled toolbar controls.',
          invariant: 'toolbar-disabled-state-contract',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      flags.toolbarAdapter &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (spec === './tooltip') {
        importsEditorTooltipInToolbar = true;
      } else if (spec.endsWith('/ui/tooltip')) {
        violations.push({
          file: normalized,
          fix: "Import Tooltip, TooltipContent, and TooltipTrigger from './tooltip' (@plate/editor-tooltip) instead of raw ui/tooltip so editor-tooltip stays the single owner of tooltip pointer-events, exit-fade suppression, and portal containment.",
          invariant: 'toolbar-uses-editor-tooltip',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      fixedToolbarDepth > 0 &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
    ) {
      const classNameAttr = node.attributes.properties.find(
        (attr) =>
          ts.isJsxAttribute(attr) &&
          ts.isIdentifier(attr.name) &&
          attr.name.text === 'className'
      );

      if (
        classNameAttr &&
        INNER_HORIZONTAL_SCROLL_RE.test(classNameAttr.getText(sourceFile))
      ) {
        violations.push({
          file: normalized,
          fix: 'Do not nest an overflow-x-auto/overflow-x-scroll wrapper inside <FixedToolbar>; put <FixedToolbar> directly on the scrollable track beside sibling end controls so built-in fade/steppers and ToolbarOverlayProvider scroll-dismiss stay active.',
          invariant: 'fixed-toolbar-no-inner-scroller',
          line: lineOf(sourceFile, classNameAttr),
        });
      }
    }
  };

  const finalize = () => {
    if (flags.toolbarAdapter && !importsEditorTooltipInToolbar) {
      violations.push({
        file: normalized,
        fix: "Import Tooltip, TooltipContent, and TooltipTrigger from './tooltip' (@plate/editor-tooltip) so toolbar tooltips inherit Plate's tooltip contract from one owner.",
        invariant: 'toolbar-uses-editor-tooltip',
        line: 1,
      });
    }

    if (
      flags.fixedToolbar &&
      hasFixedToolbarFn &&
      !fixedToolbarListensViewResize
    ) {
      violations.push({
        file: normalized,
        fix: "Subscribe to owner-window resize (view?.addEventListener('resize', measure) with matching removeEventListener cleanup) in FixedToolbar so trayBudget and compact-touch overflow layout recompute when viewport width changes.",
        invariant: 'fixed-toolbar-resizes-with-view',
        line: 1,
      });
    }

    if (
      flags.fixedToolbar &&
      hasFixedToolbarFn &&
      hasFixedToolbarOverflowTray &&
      fixedToolbarCompactTokens.size > 0
    ) {
      const missingDensityTokens = [...fixedToolbarCompactTokens].filter(
        (token) => !fixedToolbarOverflowTrayCompactTokens.has(token)
      );
      if (missingDensityTokens.length > 0) {
        violations.push({
          file: normalized,
          fix: `Share FixedToolbar compact toggle density classes (${missingDensityTokens.join(' ')}) on data-slot="fixed-toolbar-overflow-tray" so portaled overflow items render at the same width measured in group/fixed-toolbar and never wrap onto unplanned orphan rows.`,
          invariant: 'fixed-toolbar-overflow-tray-matches-density',
          line: 1,
        });
      }
    }
  };

  return { finalize, hasFixedToolbarTag, visitNode };
}
