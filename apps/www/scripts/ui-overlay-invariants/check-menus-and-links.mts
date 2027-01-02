import ts from '@typescript/typescript6';

import {
  getPropertyName,
  hasOpenBlockMenuShortcutBinding,
  hasSearchFlattenBranch,
  lineOf,
  type NamedFunctionBody,
  type UiOverlayViolation,
} from './ast-helpers.mts';
import type { FileRuleFlags } from './file-flags.mts';

const EXPORT_PADDING_CALC_RE = /calc\(\s*50%\s*-\s*350px\s*\)/u;

const isNodeKeyCall = (expr: ts.Expression): boolean =>
  ts.isCallExpression(expr) &&
  ts.isPropertyAccessExpression(expr.expression) &&
  expr.expression.name.text === 'key';

export function createMenuAndLinkChecks(
  normalized: string,
  flags: FileRuleFlags,
  sourceFile: ts.SourceFile,
  violations: UiOverlayViolation[]
) {
  let readsConfiguredHeadingLevels = false;
  let turnIntoFlattensSearch = false;
  let colorItemsFlattensSearch = false;
  let dndBindsOpenBlockMenu = false;
  const linkNodeKeyVars = new Set<string>();

  const active =
    flags.blockMenu ||
    flags.dnd ||
    flags.linkInvariant ||
    flags.headingMenu ||
    flags.htmlExportCaller;

  const visitNode = (node: ts.Node, namedFnBody: NamedFunctionBody | null) => {
    if (!active) return;

    if (flags.blockMenu && namedFnBody) {
      const fnName = namedFnBody.name;
      if (
        (fnName === 'TurnIntoItems' || fnName === 'ColorItems') &&
        hasSearchFlattenBranch(namedFnBody.body)
      ) {
        if (fnName === 'TurnIntoItems') turnIntoFlattensSearch = true;
        else colorItemsFlattensSearch = true;
      }
    }

    if (
      flags.dnd &&
      ((ts.isPropertyAssignment(node) &&
        getPropertyName(node.name) === 'shortcuts' &&
        hasOpenBlockMenuShortcutBinding(node.initializer)) ||
        (ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'keymap' &&
          node.arguments.length >= 2 &&
          hasOpenBlockMenuShortcutBinding(node.arguments[1])))
    ) {
      dndBindsOpenBlockMenu = true;
    }

    if (flags.linkInvariant) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        if (node.name.text === 'FLOOR_SCHEMES') {
          violations.push({
            file: normalized,
            fix: 'Remove duplicated FLOOR_SCHEMES from copied link code and delegate draft URL parsing to BaseLinkPlugin.api.parseDraft.',
            invariant: 'link-no-duplicated-floor-schemes',
            line: lineOf(sourceFile, node),
          });
        }
        if (node.initializer && isNodeKeyCall(node.initializer)) {
          linkNodeKeyVars.add(node.name.text);
        }
      }

      if (
        ts.isTemplateExpression(node) &&
        (node.head.text === '#' || node.head.text.startsWith('#heading-'))
      ) {
        for (const span of node.templateSpans) {
          if (
            isNodeKeyCall(span.expression) ||
            (ts.isIdentifier(span.expression) &&
              linkNodeKeyVars.has(span.expression.text))
          ) {
            violations.push({
              file: normalized,
              fix: 'Never persist ephemeral editor NodeKey values in # anchor URLs; use a persisted bookmark slug or durable non-fill element id.',
              invariant: 'link-no-ephemeral-nodekey-url',
              line: lineOf(sourceFile, span.expression),
            });
          }
        }
      }

      if (ts.isCallExpression(node)) {
        if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'requestAnimationFrame'
        ) {
          violations.push({
            file: normalized,
            fix: 'Resolve requestAnimationFrame via resolveWindow(editor) instead of calling bare requestAnimationFrame.',
            invariant: 'link-owner-window-apis',
            line: lineOf(sourceFile, node),
          });
        } else if (
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'window' &&
          node.expression.name.text === 'open'
        ) {
          violations.push({
            file: normalized,
            fix: 'Resolve window.open via resolveWindow(editor) instead of calling bare window.open.',
            invariant: 'link-owner-window-apis',
            line: lineOf(sourceFile, node),
          });
        }
      }
    }

    if (flags.headingMenu && ts.isIdentifier(node)) {
      if (node.text === 'getConfiguredHeadingLevels') {
        readsConfiguredHeadingLevels = true;
      } else if (node.text === 'HEADING_LEAF_FORMATS') {
        violations.push({
          file: normalized,
          fix: 'Use getHeadingLeafFormats(getConfiguredHeadingLevels(editor), ...) from lib/turn-into-block.ts instead of iterating raw HEADING_LEAF_FORMATS.',
          invariant: 'heading-formats-respect-configured-levels',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      flags.htmlExportCaller &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'renderStaticHtml' ||
        node.expression.text === 'renderHtml')
    ) {
      const checkCalcLiteral = (child: ts.Node) => {
        if (
          (ts.isStringLiteral(child) ||
            ts.isNoSubstitutionTemplateLiteral(child)) &&
          EXPORT_PADDING_CALC_RE.test(child.text)
        ) {
          violations.push({
            file: normalized,
            fix: "Pass variant: 'export' on EditorStatic instead of duplicating calc(50% - 350px) inline padding.",
            invariant: 'single-html-export-padding-owner',
            line: lineOf(sourceFile, child),
          });
        }
        ts.forEachChild(child, checkCalcLiteral);
      };

      for (const arg of node.arguments) {
        checkCalcLiteral(arg);
      }
    }
  };

  const finalize = () => {
    if (flags.headingMenu && !readsConfiguredHeadingLevels) {
      violations.push({
        file: normalized,
        fix: 'Filter heading items through getConfiguredHeadingLevels from lib/turn-into-block.ts so unconfigured BaseHeadingPlugin levels stay hidden.',
        invariant: 'heading-formats-respect-configured-levels',
        line: 1,
      });
    }

    if (
      flags.blockMenu &&
      (!turnIntoFlattensSearch || !colorItemsFlattensSearch)
    ) {
      violations.push({
        file: normalized,
        fix: 'Flatten TurnIntoItems and ColorItems into direct menu items when useBlockMenuQuery() is non-empty so block-menu search + Enter never dead-ends on submenu triggers.',
        invariant: 'block-menu-search-flattens-submenus',
        line: 1,
      });
    }

    if (flags.dnd && !dndBindsOpenBlockMenu) {
      violations.push({
        file: normalized,
        fix: "Bind openBlockMenu ('mod+/') in DndPlugin.shortcuts so desktop keyboard users can open the block action menu without touching the gutter handle.",
        invariant: 'dnd-binds-open-block-menu-shortcut',
        line: 1,
      });
    }
  };

  return { finalize, visitNode };
}
