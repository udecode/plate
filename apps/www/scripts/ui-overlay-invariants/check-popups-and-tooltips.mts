import ts from '@typescript/typescript6';

import {
  hasKeepSelectionVisibleBeforeSpread,
  isDocumentBodyAccess,
  lineOf,
  type NamedFunctionBody,
  type UiOverlayViolation,
} from './ast-helpers.mts';
import type { FileRuleFlags } from './file-flags.mts';
import { UI_SDK_PORTALED_MENU_TAGS } from './targets.mts';

const UI_SDK_FLOATING_POPUP_TAG_RE =
  /^(?:PopoverContentPrimitive|HoverCardContentPrimitive|MenuPrimitive\.Menu(?:Sub)?Content|SelectPrimitive\.SelectContent|TooltipPrimitive\.TooltipContent)$/u;
const FIXED_CLASS_TOKEN_RE = /['"`][^'"`]*\bfixed\b[^'"`]*['"`]/u;
const TOOLTIP_CONTENT_TAG_RE =
  /(?:TooltipContent|^TooltipPrimitive\.Content)$/u;
const DATA_CLOSED_HIDDEN_RE = /\bdata-(?:closed|\[state=closed\]):hidden\b/u;
const UNBANGED_ANIMATE_NONE_RE =
  /\bdata-(?:closed|instant|open|\[state=(?:closed|open)\]):animate-none(?![!\w-])/u;
const DILUTED_DIRECT_PLACEHOLDER_RE =
  /(?:placeholder|data-(?:editor-)?placeholder|data-\[(?:editor-)?placeholder\]):(?:text-muted-foreground\/\d|opacity-(?!0\b|100\b)\d)/u;
const DILUTED_PSEUDO_PLACEHOLDER_RE =
  /(?:before|after):(?:text-muted-foreground\/\d|opacity-(?!0\b|100\b)\d)/u;
const PLACEHOLDER_PSEUDO_CONTEXT_RE =
  /placeholder|content-\[(?:attr\(|['"][^'"]*[A-Za-z][^'"]*['"])/u;
const DILUTED_FLOATING_PLACEHOLDER_LABEL_RE = /\btext-muted-foreground\/\d/u;
const TW_ANIMATE_IMPORT_RE = /@import\s+['"]tw-animate-css['"]\s*;/u;
const ANIMATE_OUT_DECL_RE = /--animate-out\s*:\s*([^;]+);/gu;

export function checkTwAnimateStylesheet(
  normalized: string,
  sourceText: string
): UiOverlayViolation[] {
  const violations: UiOverlayViolation[] = [];

  if (TW_ANIMATE_IMPORT_RE.test(sourceText)) {
    let hasForwardsOverride = false;

    for (const match of sourceText.matchAll(ANIMATE_OUT_DECL_RE)) {
      const value = match[1] ?? '';

      if (
        /\bforwards\b/u.test(value) &&
        !value.includes('--tw-animation-fill-mode')
      ) {
        hasForwardsOverride = true;
        break;
      }
    }

    if (!hasForwardsOverride) {
      violations.push({
        file: normalized,
        fix: 'Override --animate-out inside @theme inline with explicit forwards fill-mode (not var(--tw-animation-fill-mode, forwards), whose @property initial-value is none) so closing overlays never flash back to opacity 1 before unmounting.',
        invariant: 'animate-out-fill-mode-forwards',
        line: 1,
      });
    }
  }

  return violations;
}

export function createPopupAndTooltipChecks(
  normalized: string,
  flags: FileRuleFlags,
  sourceFile: ts.SourceFile,
  sourceText: string,
  violations: UiOverlayViolation[]
) {
  let callsUseMenuTriggerDisabled = false;
  let callsHandleRadixMenuCloseAutoFocus = false;
  let resolvesDialogPortalInTooltip = false;
  let guardsRadixMenubarRoot = false;
  let guardsRadixMenubarContent = false;

  const hasClosedOrAnimateNone =
    DATA_CLOSED_HIDDEN_RE.test(sourceText) ||
    UNBANGED_ANIMATE_NONE_RE.test(sourceText);
  const hasDilutedPlaceholderCandidate =
    DILUTED_DIRECT_PLACEHOLDER_RE.test(sourceText) ||
    (DILUTED_PSEUDO_PLACEHOLDER_RE.test(sourceText) &&
      PLACEHOLDER_PSEUDO_CONTEXT_RE.test(sourceText)) ||
    (sourceText.includes('has-[+input:not(:placeholder-shown)]') &&
      DILUTED_FLOATING_PLACEHOLDER_LABEL_RE.test(sourceText));
  const reportedPlaceholderLines = new Set<number>();

  const pushDilutedPlaceholder = (node: ts.Node) => {
    const line = lineOf(sourceFile, node);
    if (reportedPlaceholderLines.has(line)) return;
    reportedPlaceholderLines.add(line);
    violations.push({
      file: normalized,
      fix: 'Use full-strength text-muted-foreground without alpha dilution (/60, /70, /80) or sub-100 opacity on editor/input placeholder and floating-label classes so placeholder text stays >=4.5:1 WCAG AA in light and dark themes.',
      invariant: 'no-diluted-placeholder-contrast',
      line,
    });
  };

  const collectStringFragments = (rootNode: ts.Node): string[] => {
    const parts: string[] = [];
    const walk = (n: ts.Node) => {
      if (
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateHead(n) ||
        ts.isTemplateMiddle(n) ||
        ts.isTemplateTail(n)
      ) {
        parts.push(n.text);
      } else {
        ts.forEachChild(n, walk);
      }
    };
    walk(rootNode);
    return parts;
  };

  const active =
    hasClosedOrAnimateNone ||
    hasDilutedPlaceholderCandidate ||
    flags.dropdownDisabledClose ||
    flags.uiSdkMenuPortal ||
    flags.uiSdkTooltipPortal ||
    flags.uiSdkFloatingPopup ||
    flags.menuCloseFocus ||
    flags.radixCloseFocus ||
    flags.radixMenubar ||
    flags.tooltipPointerEventsNone ||
    flags.tooltipNoExitFade ||
    flags.registryBaseAdapter;

  const visitNode = (node: ts.Node, namedFnBody: NamedFunctionBody | null) => {
    if (!active) return;

    if (
      flags.dropdownDisabledClose &&
      namedFnBody &&
      (namedFnBody.name === 'DropdownMenuContent' ||
        namedFnBody.name === 'DropdownMenuSubContent') &&
      !hasKeepSelectionVisibleBeforeSpread(
        sourceFile,
        namedFnBody.body,
        /^root\?\.toolbar$/u
      )
    ) {
      violations.push({
        file: normalized,
        fix: `Derive data-editor-keep-selection-visible={root?.toolbar ? '' : undefined} inside ${namedFnBody.name} (before {...props}) so every portaled toolbar dropdown and submenu inherits inactive-selection visibility from one owner.`,
        invariant: 'toolbar-overlay-keeps-selection-visible',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      (hasClosedOrAnimateNone || hasDilutedPlaceholderCandidate) &&
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node))
    ) {
      if (hasClosedOrAnimateNone && DATA_CLOSED_HIDDEN_RE.test(node.text)) {
        violations.push({
          file: normalized,
          fix: 'Replace data-closed:hidden / data-[state=closed]:hidden with data-closed:invisible data-closed:animate-none! so @ui-sdk/core initial placement never measures a 0x0 display:none box and crawls near viewport edges.',
          invariant: 'no-data-closed-display-none',
          line: lineOf(sourceFile, node),
        });
      }

      if (hasClosedOrAnimateNone && UNBANGED_ANIMATE_NONE_RE.test(node.text)) {
        violations.push({
          file: normalized,
          fix: 'Add the Tailwind v4 ! suffix (data-closed:animate-none! / data-instant:animate-none!) because tailwind-merge keeps tw-animate-css animate-in/animate-out and alphabetical CSS order overrides un-banged animate-none.',
          invariant: 'animate-none-requires-important',
          line: lineOf(sourceFile, node),
        });
      }

      if (
        hasDilutedPlaceholderCandidate &&
        (DILUTED_DIRECT_PLACEHOLDER_RE.test(node.text) ||
          (DILUTED_PSEUDO_PLACEHOLDER_RE.test(node.text) &&
            PLACEHOLDER_PSEUDO_CONTEXT_RE.test(node.text)) ||
          (node.text.includes('has-[+input:not(:placeholder-shown)]') &&
            DILUTED_FLOATING_PLACEHOLDER_LABEL_RE.test(node.text)))
      ) {
        pushDilutedPlaceholder(node);
      }
    }

    if (
      hasDilutedPlaceholderCandidate &&
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'className' &&
      node.initializer
    ) {
      const joined = collectStringFragments(node.initializer).join(' ');
      if (
        (DILUTED_PSEUDO_PLACEHOLDER_RE.test(joined) &&
          PLACEHOLDER_PSEUDO_CONTEXT_RE.test(joined)) ||
        (joined.includes('has-[+input:not(:placeholder-shown)]') &&
          DILUTED_FLOATING_PLACEHOLDER_LABEL_RE.test(joined))
      ) {
        pushDilutedPlaceholder(node);
      }
    }

    if (
      flags.uiSdkTooltipPortal &&
      ts.isStringLiteral(node) &&
      node.text.includes('dialog[open]')
    ) {
      resolvesDialogPortalInTooltip = true;
    }

    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        if (
          flags.dropdownDisabledClose &&
          node.expression.text === 'useMenuTriggerDisabled'
        ) {
          callsUseMenuTriggerDisabled = true;
        } else if (
          flags.radixCloseFocus &&
          node.expression.text === 'handleRadixMenuCloseAutoFocus'
        ) {
          callsHandleRadixMenuCloseAutoFocus = true;
        }
      } else if (
        flags.menuCloseFocus &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'contains'
      ) {
        violations.push({
          file: normalized,
          fix: 'Use shadow-aware containsInTree(...) instead of raw DOM .contains(...) so Shadow DOM portaled menus never misread focus containment.',
          invariant: 'menu-close-focus-shadow-safe-containment',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (flags.radixMenubar) {
        const tagText = node.tagName.getText(sourceFile);
        const hasAttr = (name: string) =>
          node.attributes.properties.some(
            (attr) =>
              ts.isJsxAttribute(attr) &&
              ts.isIdentifier(attr.name) &&
              attr.name.text === name
          );

        if (tagText === 'MenubarPrimitive.Root' && hasAttr('onValueChange')) {
          guardsRadixMenubarRoot = true;
        }
        if (
          tagText === 'MenubarPrimitive.Content' &&
          hasAttr('onCloseAutoFocus') &&
          hasAttr('onInteractOutside')
        ) {
          guardsRadixMenubarContent = true;
        }
      }

      if (
        flags.uiSdkMenuPortal &&
        ts.isIdentifier(node.tagName) &&
        UI_SDK_PORTALED_MENU_TAGS.has(node.tagName.text)
      ) {
        const hasContainerProp = node.attributes.properties.some(
          (attr) =>
            ts.isJsxAttribute(attr) &&
            ts.isIdentifier(attr.name) &&
            attr.name.text === 'container'
        );

        if (!hasContainerProp) {
          violations.push({
            file: normalized,
            fix: `Pass container={resolvedContainer} from useMenuPortalContainer on <${node.tagName.text}> so menus and submenus portal into open <dialog> modals and ShadowRoot hosts.`,
            invariant: 'unified-menu-portal-container',
            line: lineOf(sourceFile, node),
          });
        }
      }

      if (flags.uiSdkFloatingPopup) {
        const tagText = node.tagName.getText(sourceFile);
        if (UI_SDK_FLOATING_POPUP_TAG_RE.test(tagText)) {
          const classNameAttr = node.attributes.properties.find(
            (attr) =>
              ts.isJsxAttribute(attr) &&
              ts.isIdentifier(attr.name) &&
              attr.name.text === 'className'
          );
          const classNameText = classNameAttr?.getText(sourceFile) ?? '';
          const resolvesFixedConst =
            classNameText.includes('contentClassName') &&
            /const\s+contentClassName\s*=\s*['"`][^'"`]*\bfixed\b/u.test(
              sourceText
            );

          if (
            !FIXED_CLASS_TOKEN_RE.test(classNameText) &&
            !resolvesFixedConst
          ) {
            violations.push({
              file: normalized,
              fix: `Include fixed in <${tagText}> className (or !inline && 'fixed' when inline is supported) so inline top-layer @ui-sdk popups stay out of flex flow before showPopover() and never trigger WebKit's cached preferred-width collapse [plate-private#525].`,
              invariant: 'ui-sdk-floating-popup-fixed',
              line: lineOf(sourceFile, node),
            });
          }
        }
      }

      if (flags.tooltipPointerEventsNone) {
        const tagText = node.tagName.getText(sourceFile);
        if (TOOLTIP_CONTENT_TAG_RE.test(tagText)) {
          const classNameAttr = node.attributes.properties.find(
            (attr) =>
              ts.isJsxAttribute(attr) &&
              ts.isIdentifier(attr.name) &&
              attr.name.text === 'className'
          );

          if (
            !classNameAttr?.getText(sourceFile).includes('pointer-events-none')
          ) {
            violations.push({
              file: normalized,
              fix: `Add pointer-events-none to the <${tagText}> className so an open tooltip never intercepts clicks on the controls it covers.`,
              invariant: 'tooltip-pointer-events-none',
              line: lineOf(sourceFile, node),
            });
          }
        }
      }
    }

    if (
      flags.registryBaseAdapter &&
      ts.isArrowFunction(node) &&
      isDocumentBodyAccess(node.body)
    ) {
      violations.push({
        file: normalized,
        fix: 'Resolve modal dialog, ShadowRoot, or ownerDocument.body via useOverlayPortalContainer or a trigger-anchored ref instead of bare () => document.body.',
        invariant: 'cross-realm-base-portal-container',
        line: lineOf(sourceFile, node),
      });
    }
  };

  const finalize = () => {
    if (flags.uiSdkTooltipPortal && !resolvesDialogPortalInTooltip) {
      violations.push({
        file: normalized,
        fix: 'Resolve dialog[open] and ShadowRoot portal containers in ui-sdk tooltip.tsx instead of falling back directly to ownerDocument.body.',
        invariant: 'unified-menu-portal-container',
        line: 1,
      });
    }

    if (flags.dropdownDisabledClose && !callsUseMenuTriggerDisabled) {
      violations.push({
        file: normalized,
        fix: 'Call useMenuTriggerDisabled(root, resolvedDisabled) inside DropdownMenuTrigger so open toolbar menus auto-close when read-only or disabled state activates.',
        invariant: 'dropdown-trigger-disabled-close',
        line: 1,
      });
    }

    if (flags.radixCloseFocus && !callsHandleRadixMenuCloseAutoFocus) {
      violations.push({
        file: normalized,
        fix: 'Route Radix onCloseAutoFocus through handleRadixMenuCloseAutoFocus from menu-close-focus.tsx instead of duplicating takeFinalFocus and focusClaimed inline.',
        invariant: 'unified-radix-menu-close-focus',
        line: 1,
      });
    }

    if (
      flags.radixMenubar &&
      (!guardsRadixMenubarRoot || !guardsRadixMenubarContent)
    ) {
      violations.push({
        file: normalized,
        fix: 'Track open state in MenubarPrimitive.Root (onValueChange) and guard onCloseAutoFocus + onInteractOutside on MenubarPrimitive.Content so switching menus or clicking outside never runs stale consumer close-focus handlers.',
        invariant: 'radix-menubar-close-focus-guard',
        line: 1,
      });
    }

    if (flags.tooltipNoExitFade) {
      const hasInvisible = flags.isRadixBase
        ? sourceText.includes('data-[state=closed]:invisible')
        : sourceText.includes('data-closed:invisible');
      const hasAnimateNone = flags.isRadixBase
        ? sourceText.includes('data-[state=closed]:animate-none!')
        : sourceText.includes('data-closed:animate-none!') &&
          sourceText.includes('data-instant:animate-none!');

      if (!hasInvisible || !hasAnimateNone) {
        violations.push({
          file: normalized,
          fix: flags.isRadixBase
            ? 'Add data-[state=closed]:invisible data-[state=closed]:animate-none! to TooltipContent so tooltips hide without exit fade or 0x0 display:none placement glitches.'
            : 'Add data-closed:invisible data-closed:animate-none! data-instant:animate-none! to TooltipContent so tooltips measure full width on open and suppress closed/instant animations cleanly.',
          invariant: 'tooltip-no-exit-fade',
          line: 1,
        });
      }
    }
  };

  return { finalize, visitNode };
}
