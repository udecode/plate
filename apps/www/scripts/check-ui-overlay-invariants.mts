import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';

export type UiOverlayViolation = {
  file: string;
  fix: string;
  invariant: string;
  line: number;
};

const FLOATING_TOOLBAR_YIELD_FILES = new Set([
  'apps/www/src/registry/components/editor/column.tsx',
  'apps/www/src/registry/components/editor/floating-toolbar.tsx',
  'apps/www/src/registry/components/editor/media-toolbar.tsx',
  'apps/www/src/registry/components/editor/table.tsx',
  'private-apps/agent/src/registry/components/editor/table.tsx',
  'private-apps/paper/src/registry/components/editor/column.tsx',
  'private-apps/paper/src/registry/components/editor/floating-toolbar.tsx',
  'private-apps/paper/src/registry/components/editor/media-toolbar.tsx',
  'private-apps/paper/src/registry/components/editor/table.tsx',
  'private-apps/space/src/registry/components/editor/column.tsx',
  'private-apps/space/src/registry/components/editor/floating-toolbar.tsx',
  'private-apps/space/src/registry/components/editor/media-toolbar.tsx',
  'private-apps/space/src/registry/components/editor/table.tsx',
]);

const UI_SDK_MENU_PORTAL_FILES = new Set([
  'apps/www/src/registry/bases/ui-sdk/context-menu.tsx',
  'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
  'private-apps/agent/src/registry/components/editor/dropdown-menu.tsx',
  'private-apps/paper/src/registry/components/editor/context-menu.tsx',
  'private-apps/paper/src/registry/components/editor/dropdown-menu.tsx',
  'private-apps/space/src/registry/components/editor/context-menu.tsx',
  'private-apps/space/src/registry/components/editor/dropdown-menu.tsx',
]);

const UI_SDK_TOOLTIP_PORTAL_FILES = new Set([
  'apps/www/src/registry/bases/ui-sdk/tooltip.tsx',
  'private-apps/agent/src/registry/components/editor/tooltip.tsx',
  'private-apps/paper/src/registry/components/editor/tooltip.tsx',
  'private-apps/space/src/registry/components/editor/tooltip.tsx',
]);

const DROPDOWN_DISABLED_CLOSE_FILES = new Set([
  'apps/www/src/registry/bases/base/dropdown-menu.tsx',
  'apps/www/src/registry/bases/radix/dropdown-menu.tsx',
  'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
  'private-apps/agent/src/registry/components/editor/dropdown-menu.tsx',
  'private-apps/paper/src/registry/components/editor/dropdown-menu.tsx',
  'private-apps/space/src/registry/components/editor/dropdown-menu.tsx',
]);

const MENU_CLOSE_FOCUS_FILES = new Set([
  'apps/www/src/registry/components/editor/menu-close-focus.tsx',
  'private-apps/agent/src/registry/components/editor/menu-close-focus.tsx',
  'private-apps/paper/src/registry/components/editor/menu-close-focus.tsx',
  'private-apps/space/src/registry/components/editor/menu-close-focus.tsx',
]);

const RADIX_CLOSE_FOCUS_FILES = new Set([
  'apps/www/src/registry/bases/radix/context-menu.tsx',
  'apps/www/src/registry/bases/radix/dropdown-menu.tsx',
]);

const RADIX_MENUBAR_FILES = new Set(['apps/www/src/components/ui/menubar.tsx']);

const UI_SDK_PORTALED_MENU_TAGS = new Set([
  'ShadcnContextMenuContent',
  'ShadcnContextMenuSubContent',
  'ShadcnDropdownMenuContent',
  'ShadcnDropdownMenuSubContent',
]);

const UNIFIED_PORTAL_OVERLAY_FILES = new Set([
  'apps/www/src/registry/components/editor/floating-popover.tsx',
  'apps/www/src/registry/components/editor/floating-toolbar.tsx',
  'apps/www/src/registry/components/editor/inline-combobox.tsx',
  'private-apps/agent/src/registry/components/editor/floating-popover.tsx',
  'private-apps/agent/src/registry/components/editor/inline-combobox.tsx',
  'private-apps/paper/src/registry/components/editor/floating-popover.tsx',
  'private-apps/paper/src/registry/components/editor/floating-toolbar.tsx',
  'private-apps/paper/src/registry/components/editor/inline-combobox.tsx',
  'private-apps/space/src/registry/components/editor/floating-popover.tsx',
  'private-apps/space/src/registry/components/editor/floating-toolbar.tsx',
  'private-apps/space/src/registry/components/editor/inline-combobox.tsx',
]);

const FLOATING_RECT_HOOK_FILES = new Set([
  'apps/www/src/registry/hooks/use-floating-rect.ts',
  'private-apps/agent/src/registry/hooks/use-floating-rect.ts',
  'private-apps/paper/src/registry/hooks/use-floating-rect.ts',
  'private-apps/space/src/registry/hooks/use-floating-rect.ts',
]);

const HTML_EXPORT_CALLER_FILES = new Set([
  'apps/www/src/registry/blocks/html-export/page.tsx',
  'apps/www/src/registry/components/editor/export-toolbar-button.tsx',
  'private-apps/paper/src/components/navbar/export-dialog.tsx',
  'private-apps/space/src/components/navbar/export-dialog.tsx',
]);

const DISCUSSION_ROOTS = [
  'apps/www/src/registry/components/editor',
  'private-apps/agent/src/registry/components/editor',
  'private-apps/paper/src/registry/components/editor',
  'private-apps/space/src/registry/components/editor',
] as const;

const DISCUSSION_MODULE_NAMES = [
  'discussion.tsx',
  'discussion-panel-model.tsx',
  'discussion-popover.tsx',
  'discussion-shared.ts',
  'discussion-store.tsx',
  'discussion-suggestion-card.tsx',
] as const;

const DISCUSSION_FILES = new Set(
  DISCUSSION_ROOTS.flatMap((root) =>
    DISCUSSION_MODULE_NAMES.map((file) => `${root}/${file}`)
  )
);

const DISCUSSION_SHARED_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/discussion-shared.ts`)
);

const COMMENT_DRAFT_FILES = new Set([
  'apps/www/src/registry/components/editor/comment.tsx',
  'private-apps/paper/src/registry/components/editor/comment.tsx',
  'private-apps/space/src/registry/components/editor/comment.tsx',
]);

const FLOATING_DISCUSSION_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/floating-discussion.tsx`)
);

const DISCUSSION_PANEL_FILES = new Set([
  'private-apps/paper/src/components/context-panel/discussion-panel.tsx',
  'private-apps/space/src/components/context-panel/discussion-panel.tsx',
]);

const FLOATING_DISCUSSION_LAYOUT_MIT =
  'apps/www/src/registry/components/editor/floating-discussion-layout.ts';
const FLOATING_DISCUSSION_LAYOUT_TEMPLATE_MIRRORS = [
  'private-apps/agent/src/registry/components/editor/floating-discussion-layout.ts',
  'private-apps/paper/src/registry/components/editor/floating-discussion-layout.ts',
  'private-apps/space/src/registry/components/editor/floating-discussion-layout.ts',
];
const FLOATING_DISCUSSION_LAYOUT_PRO =
  'api/pro/registry/floating-discussion/floating-discussion-layout.ts';

const TW_ANIMATE_STYLESHEET_FILES = new Set([
  'apps/www/src/app/globals.css',
  'private-apps/agent/src/app/globals.css',
  'private-apps/paper/src/styles/globals.css',
  'private-apps/space/src/styles/globals.css',
]);

const TOOLBAR_ADAPTER_FILES = new Set([
  'apps/www/src/registry/bases/base/toolbar.tsx',
  'apps/www/src/registry/bases/radix/toolbar.tsx',
  'apps/www/src/registry/bases/ui-sdk/toolbar.tsx',
  'private-apps/agent/src/registry/components/editor/toolbar.tsx',
  'private-apps/paper/src/registry/components/editor/toolbar.tsx',
  'private-apps/space/src/registry/components/editor/toolbar.tsx',
]);

const TOOLTIP_NO_EXIT_FADE_FILES = new Set([
  'apps/www/src/registry/bases/base/tooltip.tsx',
  'apps/www/src/registry/bases/radix/tooltip.tsx',
  'apps/www/src/registry/bases/ui-sdk/tooltip.tsx',
  'private-apps/agent/src/registry/components/editor/tooltip.tsx',
  'private-apps/paper/src/components/ui/tooltip.tsx',
  'private-apps/paper/src/registry/components/editor/tooltip.tsx',
  'private-apps/space/src/components/ui/tooltip.tsx',
  'private-apps/space/src/registry/components/editor/tooltip.tsx',
]);

const HEADING_MENU_FILES = new Set([
  'apps/www/src/registry/components/editor/block-menu.tsx',
  'apps/www/src/registry/components/editor/insert-toolbar-button.tsx',
  'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
  'private-apps/agent/src/registry/components/editor/block-menu.tsx',
  'private-apps/agent/src/registry/components/editor/turn-into-toolbar-button.tsx',
  'private-apps/paper/src/registry/components/editor/block-menu.tsx',
  'private-apps/paper/src/registry/components/editor/insert-toolbar-button.tsx',
  'private-apps/paper/src/registry/components/editor/turn-into-toolbar-button.tsx',
  'private-apps/space/src/registry/components/editor/block-menu.tsx',
  'private-apps/space/src/registry/components/editor/insert-toolbar-button.tsx',
  'private-apps/space/src/registry/components/editor/turn-into-toolbar-button.tsx',
]);

const SUGGESTION_THREAD_OWNER_SUFFIX =
  '/src/registry/lib/suggestion-threads.ts';

const EXTRA_SUGGESTION_THREAD_CALLER_FILES = new Set([
  'apps/www/src/previews/mobile-diff/mobile-diff-engine.ts',
]);

const FIXED_TOOLBAR_BLOCK_FILES = new Set([
  'apps/www/src/registry/blocks/editor-ai/components/editor/rich-text-editor.tsx',
  'apps/www/src/registry/blocks/editor-basic/components/editor/rich-text-editor.tsx',
  'apps/www/src/registry/blocks/editor-markdown/components/editor/markdown-editor.tsx',
  'apps/www/src/registry/blocks/editor-paged/components/editor/paged-editor.tsx',
]);

const INNER_HORIZONTAL_SCROLL_RE = /\boverflow-x-(?:auto|scroll)\b/u;

const TOOLTIP_POINTER_EVENTS_NONE_FILES = new Set([
  ...TOOLTIP_NO_EXIT_FADE_FILES,
  'apps/www/src/components/ui/tooltip.tsx',
]);

const TOOLTIP_CONTENT_TAG_RE =
  /(?:TooltipContent|^TooltipPrimitive\.Content)$/u;

const DATA_CLOSED_HIDDEN_RE = /\bdata-(?:closed|\[state=closed\]):hidden\b/u;
const UNBANGED_ANIMATE_NONE_RE =
  /\bdata-(?:closed|instant|open|\[state=(?:closed|open)\]):animate-none(?![!\w-])/u;

const EXPORT_PADDING_CALC_RE = /calc\(\s*50%\s*-\s*350px\s*\)/u;
const TW_ANIMATE_IMPORT_RE = /@import\s+['"]tw-animate-css['"]\s*;/u;
const ANIMATE_OUT_DECL_RE = /--animate-out\s*:\s*([^;]+);/gu;

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}

function isDocumentBodyAccess(node: ts.Node): boolean {
  if (!ts.isPropertyAccessExpression(node)) return false;

  return (
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'document' &&
    node.name.text === 'body'
  );
}

function isRegistryBaseAdapter(normalizedPath: string): boolean {
  return (
    (/^apps\/www\/src\/registry\/bases\/[^/]+\/[^/]+\.tsx$/u.test(
      normalizedPath
    ) &&
      !normalizedPath.includes('/ui/')) ||
    /^private-apps\/(?:agent|paper|space)\/src\/registry\/components\/editor\/(?:context-menu|dropdown-menu|toolbar|tooltip)\.tsx$/u.test(
      normalizedPath
    )
  );
}

function isRegistryEditorComponent(normalizedPath: string): boolean {
  return (
    /^(?:apps\/www|private-apps\/(?:agent|paper|space))\/src\/registry\/components\/editor\/[^/]+\.tsx$/u.test(
      normalizedPath
    ) &&
    !normalizedPath.endsWith('.spec.tsx') &&
    !normalizedPath.endsWith('.test.tsx')
  );
}

function getPropertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;

  return null;
}

export function checkUiOverlaySource(
  filePath: string,
  sourceText: string
): UiOverlayViolation[] {
  const normalized = filePath.replaceAll('\\', '/');

  if (TW_ANIMATE_STYLESHEET_FILES.has(normalized)) {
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

  const sourceFile = ts.createSourceFile(
    normalized,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const violations: UiOverlayViolation[] = [];

  let callsUseFloatingRect = false;
  let firstUseFloatingRectNode: ts.Node | null = null;
  let usesPortal = false;
  let callsUseFloatingToolbarYielded = false;
  let callsResolveOverlayPortalContainer = false;
  let callsUseMenuTriggerDisabled = false;
  let callsHandleRadixMenuCloseAutoFocus = false;
  let resolvesDialogPortalInTooltip = false;
  let guardsRadixMenubarRoot = false;
  let guardsRadixMenubarContent = false;
  let importsEditorTooltipInToolbar = false;
  let readsConfiguredHeadingLevels = false;
  let callsBuildDiscussionMarginStyle = false;
  let foundSharedMarginExcludedVariants = false;
  let fixedToolbarDepth = 0;

  const visit = (node: ts.Node) => {
    if (
      TOOLBAR_ADAPTER_FILES.has(normalized) &&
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
      !normalized.endsWith(SUGGESTION_THREAD_OWNER_SUFFIX) &&
      ((ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'watchSuggestionThreads') ||
        (ts.isFunctionDeclaration(node) &&
          node.name?.text === 'watchSuggestionThreads'))
    ) {
      violations.push({
        file: normalized,
        fix: "Import watchSuggestionThreads from '@/registry/lib/suggestion-threads' instead of duplicating it inline.",
        invariant: 'no-duplicated-watch-suggestion-threads',
        line: lineOf(sourceFile, node),
      });
    }

    if (HEADING_MENU_FILES.has(normalized)) {
      if (ts.isIdentifier(node) && node.text === 'getConfiguredHeadingLevels') {
        readsConfiguredHeadingLevels = true;
      }

      if (ts.isIdentifier(node) && node.text === 'HEADING_LEAF_FORMATS') {
        violations.push({
          file: normalized,
          fix: 'Use getHeadingLeafFormats(getConfiguredHeadingLevels(editor), ...) from lib/turn-into-block.ts instead of iterating raw HEADING_LEAF_FORMATS.',
          invariant: 'heading-formats-respect-configured-levels',
          line: lineOf(sourceFile, node),
        });
      }
    }

    const isFixedToolbarElement =
      ts.isJsxElement(node) &&
      ts.isIdentifier(node.openingElement.tagName) &&
      node.openingElement.tagName.text === 'FixedToolbar';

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
    if (
      DISCUSSION_FILES.has(normalized) &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === 'platejs/table' ||
        node.moduleSpecifier.text.startsWith('platejs/table/'))
    ) {
      violations.push({
        file: normalized,
        fix: "Remove platejs/table imports from discussion.tsx and consume neutral kind: 'grid' parts from AuthoredPlugin.read.groupDetails.",
        invariant: 'discussion-no-table-import',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      COMMENT_DRAFT_FILES.has(normalized) &&
      ts.isIdentifier(node) &&
      node.text === 'structuredClone'
    ) {
      violations.push({
        file: normalized,
        fix: 'Remove raw structuredClone from comment.tsx; Plate Value snapshots are immutable and fitCommentBody constructs fresh nodes.',
        invariant: 'comment-no-structured-clone',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      (DISCUSSION_FILES.has(normalized) ||
        DISCUSSION_PANEL_FILES.has(normalized)) &&
      ts.isIdentifier(node) &&
      (node.text === 'pendingMountIds' || node.text === 'getPendingMountId')
    ) {
      violations.push({
        file: normalized,
        fix: 'Use PendingComment.id directly instead of synthesizing pendingMountIds WeakMaps.',
        invariant: 'discussion-no-pending-mount-weakmap',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      DISCUSSION_FILES.has(normalized) &&
      ts.isIdentifier(node) &&
      (node.text === 'resolveDiscussionAnchorTop' ||
        node.text === 'layoutDiscussionMarginCards')
    ) {
      violations.push({
        file: normalized,
        fix: 'Remove superseded margin-layout helpers from discussion.tsx; floating-discussion-layout.ts owns margin anchor measurement and positioning.',
        invariant: 'discussion-no-dead-margin-helpers',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      DISCUSSION_SHARED_FILES.has(normalized) &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'DISCUSSION_MARGIN_EXCLUDED_VARIANTS' &&
      node.initializer &&
      (ts.isNoSubstitutionTemplateLiteral(node.initializer) ||
        ts.isStringLiteral(node.initializer))
    ) {
      foundSharedMarginExcludedVariants = true;
      const css = node.initializer.text;
      for (const variant of ['select', 'ai', 'aiChat', 'none']) {
        if (!css.includes(`:not([data-variant="${variant}"])`)) {
          violations.push({
            file: normalized,
            fix: `Exclude [data-variant="${variant}"] in DISCUSSION_MARGIN_EXCLUDED_VARIANTS inside discussion-shared.ts so both DiscussionPopover and FloatingDiscussion keep variant exclusions intact.`,
            invariant: 'floating-discussion-reserve-margin-variants',
            line: lineOf(sourceFile, node),
          });
        }
      }
    }

    if (
      FLOATING_DISCUSSION_FILES.has(normalized) &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'RESERVE_MARGIN' &&
      node.initializer
    ) {
      if (
        ts.isCallExpression(node.initializer) &&
        ts.isIdentifier(node.initializer.expression) &&
        node.initializer.expression.text === 'buildDiscussionMarginStyle'
      ) {
        callsBuildDiscussionMarginStyle = true;
      } else if (
        ts.isNoSubstitutionTemplateLiteral(node.initializer) ||
        ts.isStringLiteral(node.initializer)
      ) {
        const css = node.initializer.text;
        for (const variant of ['select', 'ai', 'aiChat', 'none']) {
          if (!css.includes(`:not([data-variant="${variant}"])`)) {
            violations.push({
              file: normalized,
              fix: `Build RESERVE_MARGIN via buildDiscussionMarginStyle from discussion-shared.ts and exclude [data-variant="${variant}"].`,
              invariant: 'floating-discussion-reserve-margin-variants',
              line: lineOf(sourceFile, node),
            });
          }
        }
      }
    }

    if (
      (FLOATING_DISCUSSION_FILES.has(normalized) ||
        DISCUSSION_FILES.has(normalized)) &&
      (((ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
        node.text.includes('data-comments-panel-')) ||
        (ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'observe' &&
          node.arguments.length > 0 &&
          ts.isPropertyAccessExpression(node.arguments[0]) &&
          node.arguments[0].name.text === 'body'))
    ) {
      violations.push({
        file: normalized,
        fix: 'Use runtime-owner-scoped useRegisterCommentsPanel instead of document.body MutationObserver or data-comments-panel-* DOM polling.',
        invariant: 'floating-discussion-no-body-panel-observer',
        line: lineOf(sourceFile, node),
      });
    }

    if (ts.isIdentifier(node) && node.text === 'useOwnerBodyContainer') {
      violations.push({
        file: normalized,
        fix: 'Use useOverlayPortalContainer (backed by resolveOverlayPortalContainer) instead of the removed body-only useOwnerBodyContainer helper.',
        invariant: 'no-split-owner-body-container',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (DATA_CLOSED_HIDDEN_RE.test(node.text)) {
        violations.push({
          file: normalized,
          fix: 'Replace data-closed:hidden / data-[state=closed]:hidden with data-closed:invisible data-closed:animate-none! so @ui-sdk/core initial placement never measures a 0x0 display:none box and crawls near viewport edges.',
          invariant: 'no-data-closed-display-none',
          line: lineOf(sourceFile, node),
        });
      }

      if (UNBANGED_ANIMATE_NONE_RE.test(node.text)) {
        violations.push({
          file: normalized,
          fix: 'Add the Tailwind v4 ! suffix (data-closed:animate-none! / data-instant:animate-none!) because tailwind-merge keeps tw-animate-css animate-in/animate-out and alphabetical CSS order overrides un-banged animate-none.',
          invariant: 'animate-none-requires-important',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      UI_SDK_TOOLTIP_PORTAL_FILES.has(normalized) &&
      ts.isStringLiteral(node) &&
      node.text.includes('dialog[open]')
    ) {
      resolvesDialogPortalInTooltip = true;
    }

    if (ts.isCallExpression(node)) {
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'useFloatingRect'
      ) {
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
      }

      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'createPortal'
      ) {
        usesPortal = true;
      }

      if (
        ts.isIdentifier(node.expression) &&
        (node.expression.text === 'useFloatingToolbarYielded' ||
          node.expression.text === 'useFloatingToolbarVisibility')
      ) {
        callsUseFloatingToolbarYielded = true;
      }

      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'useMenuTriggerDisabled'
      ) {
        callsUseMenuTriggerDisabled = true;
      }

      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'handleRadixMenuCloseAutoFocus'
      ) {
        callsHandleRadixMenuCloseAutoFocus = true;
      }

      if (
        MENU_CLOSE_FOCUS_FILES.has(normalized) &&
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

      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'resolveOverlayPortalContainer'
      ) {
        callsResolveOverlayPortalContainer = true;
      }

      if (
        FLOATING_RECT_HOOK_FILES.has(normalized) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'shift' &&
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

      if (
        HTML_EXPORT_CALLER_FILES.has(normalized) &&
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
    }

    if (
      RADIX_MENUBAR_FILES.has(normalized) &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
    ) {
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
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName)
    ) {
      if (node.tagName.text === 'FloatingPortal') {
        usesPortal = true;
      }

      if (
        UI_SDK_MENU_PORTAL_FILES.has(normalized) &&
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
    }

    if (
      TOOLTIP_POINTER_EVENTS_NONE_FILES.has(normalized) &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      TOOLTIP_CONTENT_TAG_RE.test(node.tagName.getText(sourceFile))
    ) {
      const classNameAttr = node.attributes.properties.find(
        (attr) =>
          ts.isJsxAttribute(attr) &&
          ts.isIdentifier(attr.name) &&
          attr.name.text === 'className'
      );

      if (!classNameAttr?.getText(sourceFile).includes('pointer-events-none')) {
        violations.push({
          file: normalized,
          fix: `Add pointer-events-none to the <${node.tagName.getText(sourceFile)}> className so an open tooltip never intercepts clicks on the controls it covers.`,
          invariant: 'tooltip-pointer-events-none',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      isRegistryBaseAdapter(normalized) &&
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

    if (isFixedToolbarElement) {
      fixedToolbarDepth += 1;
      for (const child of node.children) {
        visit(child);
      }
      fixedToolbarDepth -= 1;
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (
    isRegistryEditorComponent(normalized) &&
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

  if (
    FLOATING_TOOLBAR_YIELD_FILES.has(normalized) &&
    !callsUseFloatingToolbarYielded
  ) {
    violations.push({
      file: normalized,
      fix: 'Subscribe to useFloatingToolbarYielded so competing floating toolbars yield cleanly to active overlays.',
      invariant: 'floating-toolbar-yield-subscription',
      line: 1,
    });
  }

  if (
    UNIFIED_PORTAL_OVERLAY_FILES.has(normalized) &&
    !callsResolveOverlayPortalContainer
  ) {
    violations.push({
      file: normalized,
      fix: 'Resolve overlay portal targets via resolveOverlayPortalContainer from toolbar-overlay.tsx so overlays render inside open <dialog> modals and ShadowRoot hosts.',
      invariant: 'unified-overlay-portal-container',
      line: 1,
    });
  }

  if (
    UI_SDK_TOOLTIP_PORTAL_FILES.has(normalized) &&
    !resolvesDialogPortalInTooltip
  ) {
    violations.push({
      file: normalized,
      fix: 'Resolve dialog[open] and ShadowRoot portal containers in ui-sdk tooltip.tsx instead of falling back directly to ownerDocument.body.',
      invariant: 'unified-menu-portal-container',
      line: 1,
    });
  }

  if (
    DROPDOWN_DISABLED_CLOSE_FILES.has(normalized) &&
    !callsUseMenuTriggerDisabled
  ) {
    violations.push({
      file: normalized,
      fix: 'Call useMenuTriggerDisabled(root, resolvedDisabled) inside DropdownMenuTrigger so open toolbar menus auto-close when read-only or disabled state activates.',
      invariant: 'dropdown-trigger-disabled-close',
      line: 1,
    });
  }

  if (
    RADIX_CLOSE_FOCUS_FILES.has(normalized) &&
    !callsHandleRadixMenuCloseAutoFocus
  ) {
    violations.push({
      file: normalized,
      fix: 'Route Radix onCloseAutoFocus through handleRadixMenuCloseAutoFocus from menu-close-focus.tsx instead of duplicating takeFinalFocus and focusClaimed inline.',
      invariant: 'unified-radix-menu-close-focus',
      line: 1,
    });
  }

  if (
    RADIX_MENUBAR_FILES.has(normalized) &&
    (!guardsRadixMenubarRoot || !guardsRadixMenubarContent)
  ) {
    violations.push({
      file: normalized,
      fix: 'Track open state in MenubarPrimitive.Root (onValueChange) and guard onCloseAutoFocus + onInteractOutside on MenubarPrimitive.Content so switching menus or clicking outside never runs stale consumer close-focus handlers.',
      invariant: 'radix-menubar-close-focus-guard',
      line: 1,
    });
  }

  if (TOOLTIP_NO_EXIT_FADE_FILES.has(normalized)) {
    const isRadix = normalized.includes('/bases/radix/');
    const hasInvisible = isRadix
      ? sourceText.includes('data-[state=closed]:invisible')
      : sourceText.includes('data-closed:invisible');
    const hasAnimateNone = isRadix
      ? sourceText.includes('data-[state=closed]:animate-none!')
      : sourceText.includes('data-closed:animate-none!') &&
        sourceText.includes('data-instant:animate-none!');

    if (!hasInvisible || !hasAnimateNone) {
      violations.push({
        file: normalized,
        fix: isRadix
          ? 'Add data-[state=closed]:invisible data-[state=closed]:animate-none! to TooltipContent so tooltips hide without exit fade or 0x0 display:none placement glitches.'
          : 'Add data-closed:invisible data-closed:animate-none! data-instant:animate-none! to TooltipContent so tooltips measure full width on open and suppress closed/instant animations cleanly.',
        invariant: 'tooltip-no-exit-fade',
        line: 1,
      });
    }
  }

  if (TOOLBAR_ADAPTER_FILES.has(normalized) && !importsEditorTooltipInToolbar) {
    violations.push({
      file: normalized,
      fix: "Import Tooltip, TooltipContent, and TooltipTrigger from './tooltip' (@plate/editor-tooltip) so toolbar tooltips inherit Plate's tooltip contract from one owner.",
      invariant: 'toolbar-uses-editor-tooltip',
      line: 1,
    });
  }

  if (
    DISCUSSION_SHARED_FILES.has(normalized) &&
    !foundSharedMarginExcludedVariants
  ) {
    violations.push({
      file: normalized,
      fix: 'Define DISCUSSION_MARGIN_EXCLUDED_VARIANTS in discussion-shared.ts with :not([data-variant="select|ai|aiChat|none"]) exclusions.',
      invariant: 'floating-discussion-reserve-margin-variants',
      line: 1,
    });
  }

  if (
    FLOATING_DISCUSSION_FILES.has(normalized) &&
    !callsBuildDiscussionMarginStyle
  ) {
    violations.push({
      file: normalized,
      fix: 'Build RESERVE_MARGIN via buildDiscussionMarginStyle from discussion-shared.ts so FloatingDiscussion shares margin variant exclusions and [data-document-column-align] with DiscussionPopover.',
      invariant: 'floating-discussion-reserve-margin-variants',
      line: 1,
    });
  }

  if (HEADING_MENU_FILES.has(normalized) && !readsConfiguredHeadingLevels) {
    violations.push({
      file: normalized,
      fix: 'Filter heading items through getConfiguredHeadingLevels from lib/turn-into-block.ts so unconfigured BaseHeadingPlugin levels stay hidden.',
      invariant: 'heading-formats-respect-configured-levels',
      line: 1,
    });
  }

  return violations;
}

function collectGuardedUiOverlayFiles(rootDir: string): string[] {
  const files: string[] = [];

  for (const relDir of [
    'apps/www/src/registry/components/editor',
    'private-apps/agent/src/registry/components/editor',
    'private-apps/paper/src/registry/components/editor',
    'private-apps/space/src/registry/components/editor',
  ]) {
    const editorDir = path.join(rootDir, relDir);
    if (!fs.existsSync(editorDir)) continue;

    for (const entry of fs.readdirSync(editorDir)) {
      const rel = `${relDir}/${entry}`;

      if (isRegistryEditorComponent(rel)) files.push(rel);
    }
  }

  const basesDir = path.join(rootDir, 'apps/www/src/registry/bases');
  if (fs.existsSync(basesDir)) {
    for (const base of fs.readdirSync(basesDir)) {
      const basePath = path.join(basesDir, base);

      if (!fs.statSync(basePath).isDirectory()) continue;

      for (const entry of fs.readdirSync(basePath)) {
        const rel = `apps/www/src/registry/bases/${base}/${entry}`;

        if (isRegistryBaseAdapter(rel)) files.push(rel);
      }
    }
  }

  for (const rel of HTML_EXPORT_CALLER_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of DISCUSSION_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of DISCUSSION_PANEL_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of UNIFIED_PORTAL_OVERLAY_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of FLOATING_RECT_HOOK_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of TW_ANIMATE_STYLESHEET_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of TOOLTIP_POINTER_EVENTS_NONE_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of RADIX_MENUBAR_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of EXTRA_SUGGESTION_THREAD_CALLER_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  for (const rel of FIXED_TOOLBAR_BLOCK_FILES) {
    if (fs.existsSync(path.join(rootDir, rel))) {
      files.push(rel);
    }
  }

  return [...new Set(files)].toSorted((a, b) => a.localeCompare(b));
}

export function checkUiOverlayInvariants(
  rootDir: string
): UiOverlayViolation[] {
  const violations: UiOverlayViolation[] = [];

  for (const rel of collectGuardedUiOverlayFiles(rootDir)) {
    const abs = path.join(rootDir, rel);
    const sourceText = fs.readFileSync(abs, 'utf-8');

    violations.push(...checkUiOverlaySource(rel, sourceText));
  }

  const mitLayoutAbs = path.join(rootDir, FLOATING_DISCUSSION_LAYOUT_MIT);
  if (fs.existsSync(mitLayoutAbs)) {
    const mitLayout = fs.readFileSync(mitLayoutAbs, 'utf-8');
    for (const mirror of FLOATING_DISCUSSION_LAYOUT_TEMPLATE_MIRRORS) {
      const mirrorAbs = path.join(rootDir, mirror);
      if (!fs.existsSync(mirrorAbs)) continue;
      if (fs.readFileSync(mirrorAbs, 'utf-8') !== mitLayout) {
        violations.push({
          file: mirror,
          fix: `Sync ${mirror} with ${FLOATING_DISCUSSION_LAYOUT_MIT}.`,
          invariant: 'floating-discussion-layout-parity',
          line: 1,
        });
      }
    }
  }

  const proLayoutAbs = path.join(rootDir, FLOATING_DISCUSSION_LAYOUT_PRO);
  if (fs.existsSync(proLayoutAbs)) {
    const proSource = fs.readFileSync(proLayoutAbs, 'utf-8');
    const proSf = ts.createSourceFile(
      FLOATING_DISCUSSION_LAYOUT_PRO,
      proSource,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    for (const stmt of proSf.statements) {
      if (
        !ts.isImportDeclaration(stmt) ||
        !ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        continue;
      }
      const spec = stmt.moduleSpecifier.text;
      const isReactModule =
        spec === 'react' ||
        spec === 'react-dom' ||
        spec === 'platejs/react' ||
        (spec.startsWith('platejs/') && spec.endsWith('/react'));
      if (!isReactModule) continue;
      const clause = stmt.importClause;
      const isTypeOnlyClause =
        clause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
      const namedBindings = clause?.namedBindings;
      const allNamedTypeOnly =
        Boolean(clause) &&
        !clause?.name &&
        Boolean(namedBindings) &&
        namedBindings !== undefined &&
        ts.isNamedImports(namedBindings) &&
        namedBindings.elements.every((el) => el.isTypeOnly);
      if (!isTypeOnlyClause && !allNamedTypeOnly) {
        violations.push({
          file: FLOATING_DISCUSSION_LAYOUT_PRO,
          fix: `Keep api/pro/registry/floating-discussion/floating-discussion-layout.ts free of runtime React imports (found '${spec}').`,
          invariant: 'floating-discussion-layout-pro-react-free',
          line: lineOf(proSf, stmt),
        });
      }
    }
    if (!proSource.includes('preserveOrder')) {
      violations.push({
        file: FLOATING_DISCUSSION_LAYOUT_PRO,
        fix: 'Sync pure positioning options (preserveOrder) from apps/www/src/registry/components/editor/floating-discussion-layout.ts.',
        invariant: 'floating-discussion-layout-parity',
        line: 1,
      });
    }
  }

  return violations;
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..'
  );
  const violations = checkUiOverlayInvariants(rootDir);

  if (violations.length > 0) {
    for (const v of violations) {
      console.error(
        `[ui-overlay-invariants:${v.invariant}] ${v.file}:${v.line}\n  Fix: ${v.fix}`
      );
    }
    process.exit(1);
  }

  const checkedCount = collectGuardedUiOverlayFiles(rootDir).length;
  console.log(
    `ui-overlay-invariants: ok (${checkedCount} guarded files verified)`
  );
}
