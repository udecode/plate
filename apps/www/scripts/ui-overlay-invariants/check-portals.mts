import path from 'node:path';

import ts from '@typescript/typescript6';

import {
  getPropertyName,
  hasKeepSelectionVisibleBeforeSpread,
  lineOf,
  type NamedFunctionBody,
  type UiOverlayViolation,
} from './ast-helpers.mts';
import type { FileRuleFlags } from './file-flags.mts';

export function createPortalChecks(
  normalized: string,
  flags: FileRuleFlags,
  sourceFile: ts.SourceFile,
  sourceText: string,
  violations: UiOverlayViolation[]
) {
  let callsUseFloatingRect = false;
  let firstUseFloatingRectNode: ts.Node | null = null;
  let usesPortal = false;
  let callsUseFloatingToolbarYielded = false;
  let callsResolveOverlayPortalContainer = false;
  let callsWatchViewport = false;
  let refsSoftKeyboardUp = false;
  let wrapsCanvasFlipDynamically = false;

  const hasOwnerBodyIdent = sourceText.includes('useOwnerBodyContainer');
  const hasCanvasBoundaryImport =
    flags.registryEditorComponent && sourceText.includes('use-floating-rect');
  const hasFloatingRectOrPortal =
    sourceText.includes('useFloatingRect') ||
    sourceText.includes('createPortal') ||
    sourceText.includes('FloatingPortal');
  const fileBasename = path.basename(normalized);

  const visitNode = (node: ts.Node, namedFnBody: NamedFunctionBody | null) => {
    if (
      hasCanvasBoundaryImport &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text.endsWith('/use-floating-rect') ||
        node.moduleSpecifier.text === './use-floating-rect') &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const spec of node.importClause.namedBindings.elements) {
        const importedName = spec.propertyName?.text ?? spec.name.text;
        if (
          importedName === 'readCanvasBoundary' ||
          importedName === 'findEditorCanvas'
        ) {
          violations.push({
            file: normalized,
            fix: `Remove '${importedName}' from ${fileBasename}; pass boundary: 'canvas' to useFloatingRect and let use-floating-rect.ts bind both flip() and shift() to readCanvasBoundary centrally.`,
            invariant: 'canvas-overlay-bounded-flip',
            line: lineOf(sourceFile, spec),
          });
        }
      }
    }

    if (
      flags.floatingPopover &&
      ts.isIdentifier(node) &&
      node.text === 'softKeyboardUp'
    ) {
      refsSoftKeyboardUp = true;
    }

    if (namedFnBody) {
      if (
        flags.floatingPopover &&
        namedFnBody.name === 'FloatingPopoverContent' &&
        !hasKeepSelectionVisibleBeforeSpread(
          sourceFile,
          namedFnBody.body,
          /^inToolbar$/u
        )
      ) {
        violations.push({
          file: normalized,
          fix: "Derive data-editor-keep-selection-visible={inToolbar ? '' : undefined} inside FloatingPopoverContent (before {...props}) so toolbar popovers and FixedToolbar overflow trays inherit inactive-selection visibility automatically.",
          invariant: 'toolbar-overlay-keeps-selection-visible',
          line: lineOf(sourceFile, node),
        });
      }

      if (flags.floatingRectHook && namedFnBody.name === 'readCanvasBoundary') {
        let hasEditorContainerMatch = false;
        let hasNonContainerVerticalClipTernary = false;

        const walkBoundary = (n: ts.Node) => {
          if (
            ts.isCallExpression(n) &&
            ts.isPropertyAccessExpression(n.expression) &&
            n.expression.name.text === 'matches' &&
            n.arguments[0] &&
            (ts.isStringLiteral(n.arguments[0]) ||
              ts.isNoSubstitutionTemplateLiteral(n.arguments[0])) &&
            n.arguments[0].text === '[data-slot="editor-container"]'
          ) {
            hasEditorContainerMatch = true;
          }
          if (ts.isConditionalExpression(n)) {
            const condText = n.condition.getText(sourceFile);
            const trueText = n.whenTrue.getText(sourceFile);
            if (
              /!\s*isEditorContainer\b/u.test(condText) &&
              trueText.includes('findVerticalClipAncestor')
            ) {
              hasNonContainerVerticalClipTernary = true;
            }
          }
          ts.forEachChild(n, walkBoundary);
        };
        walkBoundary(namedFnBody.body);

        if (!hasEditorContainerMatch || !hasNonContainerVerticalClipTernary) {
          violations.push({
            file: normalized,
            fix: 'Check canvas.matches(\'[data-slot="editor-container"]\') inside readCanvasBoundary and branch on !isEditorContainer to call findVerticalClipAncestor for compact composers so top-placed menus do not flip downward out of view.',
            invariant: 'compact-composer-vertical-clip-boundary',
            line: lineOf(sourceFile, node),
          });
        }
      }
    }

    if (
      hasOwnerBodyIdent &&
      ts.isIdentifier(node) &&
      node.text === 'useOwnerBodyContainer'
    ) {
      violations.push({
        file: normalized,
        fix: 'Use useOverlayPortalContainer (backed by resolveOverlayPortalContainer) instead of the removed body-only useOwnerBodyContainer helper.',
        invariant: 'no-split-owner-body-container',
        line: lineOf(sourceFile, node),
      });
    }

    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const callee = node.expression.text;

      if (hasFloatingRectOrPortal && callee === 'useFloatingRect') {
        callsUseFloatingRect = true;
        if (!firstUseFloatingRectNode) firstUseFloatingRectNode = node;

        const optionsArg = node.arguments[1];
        if (optionsArg && ts.isObjectLiteralExpression(optionsArg)) {
          for (const prop of optionsArg.properties) {
            if (
              ts.isPropertyAssignment(prop) &&
              getPropertyName(prop.name) === 'strategy' &&
              ts.isStringLiteral(prop.initializer) &&
              prop.initializer.text === 'absolute'
            ) {
              violations.push({
                file: normalized,
                fix: "Remove strategy: 'absolute' so useFloatingRect uses fixed viewport positioning and escapes scrolling editor containers.",
                invariant: 'range-overlay-fixed-strategy',
                line: lineOf(sourceFile, prop),
              });
            }
          }
        }
      } else if (hasFloatingRectOrPortal && callee === 'createPortal') {
        usesPortal = true;
      } else if (
        flags.floatingToolbarYield &&
        (callee === 'useFloatingToolbarYielded' ||
          callee === 'useFloatingToolbarVisibility')
      ) {
        callsUseFloatingToolbarYielded = true;
      } else if (
        (flags.unifiedPortalOverlay || flags.suggestionHoverPill) &&
        (callee === 'resolveOverlayPortalContainer' ||
          callee === 'useOverlayPortalContainer')
      ) {
        callsResolveOverlayPortalContainer = true;
      } else if (flags.floatingPopover && callee === 'watchViewport') {
        callsWatchViewport = true;
      } else if (flags.floatingRectHook && callee === 'flip') {
        const firstArg = node.arguments[0];
        if (
          firstArg &&
          (ts.isArrowFunction(firstArg) || ts.isFunctionExpression(firstArg)) &&
          firstArg.getText(sourceFile).includes('readCanvasBoundary')
        ) {
          wrapsCanvasFlipDynamically = true;
        } else if (
          firstArg &&
          ts.isObjectLiteralExpression(firstArg) &&
          firstArg.properties.some(
            (prop) =>
              ts.isPropertyAssignment(prop) &&
              getPropertyName(prop.name) === 'boundary' &&
              prop.initializer
                .getText(sourceFile)
                .includes('readCanvasBoundary')
          )
        ) {
          violations.push({
            file: normalized,
            fix: 'Pass a dynamic deriver function flip((state) => ({ ...resolved, boundary: readCanvasBoundary(...) })) so sidebar toggles and FixedToolbar height changes recompute flip bounds.',
            invariant: 'canvas-overlay-bounded-flip',
            line: lineOf(sourceFile, node),
          });
        }
      } else if (
        flags.floatingRectHook &&
        callee === 'shift' &&
        node.arguments[0] &&
        ts.isObjectLiteralExpression(node.arguments[0])
      ) {
        const hasStaticCanvasBoundary = node.arguments[0].properties.some(
          (prop) =>
            ts.isPropertyAssignment(prop) &&
            getPropertyName(prop.name) === 'boundary' &&
            prop.initializer.getText(sourceFile).includes('readCanvasBoundary')
        );

        if (hasStaticCanvasBoundary) {
          violations.push({
            file: normalized,
            fix: 'Pass a dynamic deriver function shift(() => ({ boundary: readCanvasBoundary(...) })) so sidebar toggles and window resizes recompute the canvas clamp.',
            invariant: 'dynamic-canvas-shift-boundary',
            line: lineOf(sourceFile, node),
          });
        }
      }
    }

    if (
      hasFloatingRectOrPortal &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'FloatingPortal'
    ) {
      usesPortal = true;

      if (flags.suggestionHoverPill) {
        const rootAttr = node.attributes.properties.find(
          (attr) =>
            ts.isJsxAttribute(attr) &&
            ts.isIdentifier(attr.name) &&
            attr.name.text === 'root'
        );

        if (rootAttr?.getText(sourceFile).includes('.body')) {
          violations.push({
            file: normalized,
            fix: 'Portal SuggestionHoverPill via resolveOverlayPortalContainer(target.span) instead of a body-only FloatingPortal root.',
            invariant: 'suggestion-hover-pill-portal-container',
            line: lineOf(sourceFile, rootAttr),
          });
        }
      }
    }
  };

  const finalize = () => {
    if (
      flags.registryEditorComponent &&
      callsUseFloatingRect &&
      !usesPortal &&
      firstUseFloatingRectNode
    ) {
      violations.push({
        file: normalized,
        fix: 'Portal range-anchored overlays through floating.portalRoot (createPortal or FloatingPortal) so scrolling editor containers cannot clip them.',
        invariant: 'range-overlay-portaled',
        line: lineOf(sourceFile, firstUseFloatingRectNode),
      });
    }

    if (flags.floatingToolbarYield && !callsUseFloatingToolbarYielded) {
      violations.push({
        file: normalized,
        fix: 'Subscribe to useFloatingToolbarYielded so competing floating toolbars yield cleanly to active overlays.',
        invariant: 'floating-toolbar-yield-subscription',
        line: 1,
      });
    }

    if (flags.unifiedPortalOverlay && !callsResolveOverlayPortalContainer) {
      violations.push({
        file: normalized,
        fix: 'Resolve overlay portal targets via resolveOverlayPortalContainer from toolbar-overlay.tsx so overlays render inside open <dialog> modals and ShadowRoot hosts.',
        invariant: 'unified-overlay-portal-container',
        line: 1,
      });
    }

    if (flags.suggestionHoverPill && !callsResolveOverlayPortalContainer) {
      violations.push({
        file: normalized,
        fix: 'Portal SuggestionHoverPill via resolveOverlayPortalContainer(target.span) instead of target.span.ownerDocument.body so it stays interactive inside modal <dialog> and ShadowRoot hosts.',
        invariant: 'suggestion-hover-pill-portal-container',
        line: 1,
      });
    }

    if (flags.floatingRectHook && !wrapsCanvasFlipDynamically) {
      violations.push({
        file: normalized,
        fix: "Bind caller flip middleware dynamically to readCanvasBoundary inside useFloatingRect when boundary === 'canvas' so FloatingToolbar, LinkFloatingToolbar, and future range overlays all flip clear of FixedToolbar automatically.",
        invariant: 'canvas-overlay-bounded-flip',
        line: 1,
      });
    }

    if (flags.floatingPopover && refsSoftKeyboardUp && !callsWatchViewport) {
      violations.push({
        file: normalized,
        fix: 'Subscribe via watchViewport(doc) inside FloatingPopoverContent so softKeyboardUp(doc) tracks visualViewport height even when FloatingPopover mounts outside ToolbarOverlayProvider.',
        invariant: 'floating-popover-watches-viewport',
        line: 1,
      });
    }
  };

  return { finalize, visitNode };
}
