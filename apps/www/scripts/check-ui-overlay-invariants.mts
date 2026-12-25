import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';
import { twMerge } from 'tailwind-merge';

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

const UI_SDK_FLOATING_POPUP_FILES = new Set([
  'apps/www/src/app/(app)/create/picker.tsx',
  'private-apps/agent/src/components/ui/context-menu.tsx',
  'private-apps/agent/src/components/ui/dropdown-menu.tsx',
  'private-apps/agent/src/components/ui/popover.tsx',
  'private-apps/agent/src/components/ui/select.tsx',
  'private-apps/agent/src/components/ui/tooltip.tsx',
  'private-apps/paper/src/components/ui/select.tsx',
  'private-apps/paper/src/registry/ui/context-menu.tsx',
  'private-apps/paper/src/registry/ui/dropdown-menu.tsx',
  'private-apps/paper/src/registry/ui/hover-card.tsx',
  'private-apps/paper/src/registry/ui/popover.tsx',
  'private-apps/paper/src/registry/ui/select.tsx',
  'private-apps/paper/src/registry/ui/tooltip.tsx',
  'private-apps/space/src/components/ui/select.tsx',
  'private-apps/space/src/registry/ui/context-menu.tsx',
  'private-apps/space/src/registry/ui/dropdown-menu.tsx',
  'private-apps/space/src/registry/ui/hover-card.tsx',
  'private-apps/space/src/registry/ui/popover.tsx',
  'private-apps/space/src/registry/ui/select.tsx',
  'private-apps/space/src/registry/ui/tooltip.tsx',
]);

const UI_SDK_FLOATING_POPUP_TAG_RE =
  /^(?:PopoverContentPrimitive|HoverCardContentPrimitive|MenuPrimitive\.Menu(?:Sub)?Content|SelectPrimitive\.SelectContent|TooltipPrimitive\.TooltipContent)$/u;
const FIXED_CLASS_TOKEN_RE = /['"`][^'"`]*\bfixed\b[^'"`]*['"`]/u;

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

const TOOLBAR_OVERLAY_FILES = new Set([
  'apps/www/src/registry/components/editor/toolbar-overlay.tsx',
  'private-apps/agent/src/registry/components/editor/toolbar-overlay.tsx',
  'private-apps/paper/src/registry/components/editor/toolbar-overlay.tsx',
  'private-apps/space/src/registry/components/editor/toolbar-overlay.tsx',
]);

const FIXED_TOOLBAR_FILES = new Set([
  'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
  'private-apps/agent/src/registry/components/editor/fixed-toolbar.tsx',
  'private-apps/paper/src/registry/components/editor/fixed-toolbar.tsx',
  'private-apps/space/src/registry/components/editor/fixed-toolbar.tsx',
]);

const FLOATING_POPOVER_FILES = new Set([
  'apps/www/src/registry/components/editor/floating-popover.tsx',
  'private-apps/agent/src/registry/components/editor/floating-popover.tsx',
  'private-apps/paper/src/registry/components/editor/floating-popover.tsx',
  'private-apps/space/src/registry/components/editor/floating-popover.tsx',
]);

const SUGGESTION_HOVER_PILL_FILES = new Set([
  'apps/www/src/registry/components/editor/suggestion.tsx',
  'private-apps/agent/src/registry/components/editor/suggestion.tsx',
  'private-apps/paper/src/registry/components/editor/suggestion.tsx',
  'private-apps/space/src/registry/components/editor/suggestion.tsx',
]);

const LINK_INVARIANT_FILES = new Set([
  'apps/www/src/registry/components/editor/link.tsx',
  'apps/www/src/registry/lib/link-anchors.ts',
  'private-apps/agent/src/registry/components/editor/link.tsx',
  'private-apps/agent/src/registry/lib/link-anchors.ts',
  'private-apps/paper/src/registry/components/editor/link.tsx',
  'private-apps/paper/src/registry/lib/link-anchors.ts',
  'private-apps/space/src/registry/components/editor/link.tsx',
  'private-apps/space/src/registry/lib/link-anchors.ts',
]);

const CORE_UI_MIRROR_MODULES: ReadonlyArray<{
  canonical: string;
  template: string;
}> = [
  {
    canonical: 'components/editor/editor.tsx',
    template: 'components/editor/editor.tsx',
  },
  {
    canonical: 'components/editor/floating-popover.tsx',
    template: 'components/editor/floating-popover.tsx',
  },
  {
    canonical: 'components/editor/floating-toolbar.tsx',
    template: 'components/editor/floating-toolbar.tsx',
  },
  {
    canonical: 'components/editor/floating-toolbar-buttons.tsx',
    template: 'components/editor/floating-toolbar-buttons.tsx',
  },
  {
    canonical: 'components/editor/inline-combobox.tsx',
    template: 'components/editor/inline-combobox.tsx',
  },
  {
    canonical: 'components/editor/link.tsx',
    template: 'components/editor/link.tsx',
  },
  {
    canonical: 'lib/edit-guard.ts',
    template: 'lib/edit-guard.ts',
  },
  {
    canonical: 'lib/link-anchors.ts',
    template: 'lib/link-anchors.ts',
  },
  {
    canonical: 'components/editor/menu-close-focus.tsx',
    template: 'components/editor/menu-close-focus.tsx',
  },
  {
    canonical: 'components/editor/suggestion.tsx',
    template: 'components/editor/suggestion.tsx',
  },
  {
    canonical: 'lib/suggestion-review.ts',
    template: 'lib/suggestion-review.ts',
  },
  {
    canonical: 'components/editor/toolbar-overlay.tsx',
    template: 'components/editor/toolbar-overlay.tsx',
  },
  {
    canonical: 'hooks/use-floating-rect.ts',
    template: 'hooks/use-floating-rect.ts',
  },
  {
    canonical: 'hooks/use-visible-anchor.ts',
    template: 'hooks/use-visible-anchor.ts',
  },
  {
    canonical: 'bases/ui-sdk/context-menu.tsx',
    template: 'components/editor/context-menu.tsx',
  },
  {
    canonical: 'bases/ui-sdk/dropdown-menu.tsx',
    template: 'components/editor/dropdown-menu.tsx',
  },
  {
    canonical: 'bases/ui-sdk/toolbar.tsx',
    template: 'components/editor/toolbar.tsx',
  },
  {
    canonical: 'bases/ui-sdk/tooltip.tsx',
    template: 'components/editor/tooltip.tsx',
  },
];

const CORE_UI_TEMPLATE_ROOTS = [
  'private-apps/agent/src/registry',
  'private-apps/paper/src/registry',
  'private-apps/space/apps/web/src/registry',
] as const;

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
  'private-apps/space/apps/web/src/registry/components/editor',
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

const COMMENT_DRAFT_FILES = new Set(
  DISCUSSION_ROOTS.flatMap((root) => [
    `${root}/comment.tsx`,
    `${root}/comment-composer.tsx`,
  ])
);

const COMMENT_COMPOSER_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/comment-composer.tsx`)
);

const ZERO_PLATEJS_COMMENT_FILES = new Set([
  'apps/www/src/registry/components/editor/comment-thread.tsx',
  ...DISCUSSION_ROOTS.map((root) => `${root}/comment-reactions.tsx`),
]);

const COMMENT_DISCUSSION_MIRROR_MODULES = [
  'comment.tsx',
  'comment-composer.tsx',
  'comment-reactions.tsx',
  'comment-toolbar-button.tsx',
  'discussion.tsx',
  'discussion-panel-model.tsx',
  'discussion-popover.tsx',
  'discussion-shared.ts',
  'discussion-store.tsx',
  'discussion-suggestion-card.tsx',
  'floating-discussion.tsx',
  'floating-discussion-layout.ts',
] as const;

const COMMENT_DISCUSSION_CANONICAL_ROOT =
  'apps/www/src/registry/components/editor';

const COMMENT_DISCUSSION_TEMPLATE_ROOTS = [
  'private-apps/agent/src/registry/components/editor',
  'private-apps/paper/src/registry/components/editor',
  'private-apps/space/src/registry/components/editor',
  'private-apps/space/apps/web/src/registry/components/editor',
] as const;

const COMMENT_CARD_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/comment.tsx`)
);

const DISCUSSION_SUGGESTION_CARD_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/discussion-suggestion-card.tsx`)
);

const DISCUSSION_ENTRY_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/discussion.tsx`)
);

const LAZY_EDITOR_KITS_FILES = new Set([
  'apps/www/src/registry/components/editor/lazy-editor-kits.tsx',
  'private-apps/paper/src/registry/components/editor/lazy-editor-kits.tsx',
  'private-apps/space/src/registry/components/editor/lazy-editor-kits.tsx',
  'private-apps/space/apps/web/src/registry/components/editor/lazy-editor-kits.tsx',
]);

const DISCUSSION_POPOVER_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/discussion-popover.tsx`)
);

const FLOATING_DISCUSSION_FILES = new Set(
  DISCUSSION_ROOTS.map((root) => `${root}/floating-discussion.tsx`)
);

const DISCUSSION_PANEL_FILES = new Set([
  'private-apps/paper/src/components/context-panel/discussion-panel.tsx',
  'private-apps/space/src/components/context-panel/discussion-panel.tsx',
]);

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

const BLOCK_MENU_FILES = new Set([
  'apps/www/src/registry/components/editor/block-menu.tsx',
  'private-apps/agent/src/registry/components/editor/block-menu.tsx',
  'private-apps/paper/src/registry/components/editor/block-menu.tsx',
  'private-apps/space/src/registry/components/editor/block-menu.tsx',
]);

const DND_FILES = new Set([
  'apps/www/src/registry/components/editor/dnd.tsx',
  'private-apps/agent/src/registry/components/editor/dnd.tsx',
  'private-apps/paper/src/registry/components/editor/dnd.tsx',
  'private-apps/space/src/registry/components/editor/dnd.tsx',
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

const SUGGESTION_REVIEW_OWNER_SUFFIX = '/src/registry/lib/suggestion-review.ts';

const SUGGESTION_REVIEW_SHARED_NAMES = new Set([
  'areRelatedSuggestionsOwnedByEditor',
  'classifySuggestionRefusal',
  'decideSuggestionBatch',
  'decideSuggestionGroup',
  'firstSuggestionGroupRange',
  'formatSuggestionOutcomeMessage',
  'watchSuggestionThreads',
]);

const SUGGESTION_REVIEW_BAR_FILES = new Set([
  'apps/www/src/registry/components/editor/suggestion-review-bar.tsx',
  'private-apps/agent/src/registry/components/editor/suggestion-review-bar.tsx',
  'private-apps/paper/src/registry/components/editor/suggestion-review-bar.tsx',
  'private-apps/space/src/registry/components/editor/suggestion-review-bar.tsx',
]);

const SUGGESTION_DECISION_CALLER_FILES = new Set([
  ...SUGGESTION_REVIEW_BAR_FILES,
  'apps/www/src/registry/components/editor/discussion-suggestion-card.tsx',
  'apps/www/src/registry/components/editor/mode-toolbar-button.tsx',
  'apps/www/src/registry/components/editor/suggestion.tsx',
  'private-apps/agent/src/registry/components/editor/discussion-suggestion-card.tsx',
  'private-apps/agent/src/registry/components/editor/suggestion.tsx',
  'private-apps/paper/src/registry/components/editor/discussion-suggestion-card.tsx',
  'private-apps/paper/src/registry/components/editor/mode-toolbar-button.tsx',
  'private-apps/paper/src/registry/components/editor/suggestion.tsx',
  'private-apps/space/src/registry/components/editor/discussion-suggestion-card.tsx',
  'private-apps/space/src/registry/components/editor/suggestion.tsx',
]);

const EXTRA_SUGGESTION_THREAD_CALLER_FILES = new Set<string>();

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
const GENERIC_EDITOR_QUICK_TRIGGER_RE =
  /\b(?:watchSuggestionThreads|areRelatedSuggestionsOwnedByEditor|classifySuggestionRefusal|decideSuggestionBatch|decideSuggestionGroup|firstSuggestionGroupRange|formatSuggestionOutcomeMessage|FixedToolbar|useOwnerBodyContainer|useFloatingRect|readCanvasBoundary|findEditorCanvas)\b|\bdata-(?:closed|\[state=closed\]):hidden\b|\bdata-(?:closed|instant|open|\[state=(?:closed|open)\]):animate-none(?![!\w-])/u;

function isExplicitlyTargetedFile(normalized: string): boolean {
  return (
    isRegistryBaseAdapter(normalized) ||
    FLOATING_TOOLBAR_YIELD_FILES.has(normalized) ||
    UI_SDK_MENU_PORTAL_FILES.has(normalized) ||
    UI_SDK_TOOLTIP_PORTAL_FILES.has(normalized) ||
    UI_SDK_FLOATING_POPUP_FILES.has(normalized) ||
    DROPDOWN_DISABLED_CLOSE_FILES.has(normalized) ||
    MENU_CLOSE_FOCUS_FILES.has(normalized) ||
    RADIX_CLOSE_FOCUS_FILES.has(normalized) ||
    RADIX_MENUBAR_FILES.has(normalized) ||
    UNIFIED_PORTAL_OVERLAY_FILES.has(normalized) ||
    FLOATING_RECT_HOOK_FILES.has(normalized) ||
    TOOLBAR_OVERLAY_FILES.has(normalized) ||
    FIXED_TOOLBAR_FILES.has(normalized) ||
    FLOATING_POPOVER_FILES.has(normalized) ||
    SUGGESTION_HOVER_PILL_FILES.has(normalized) ||
    LINK_INVARIANT_FILES.has(normalized) ||
    HTML_EXPORT_CALLER_FILES.has(normalized) ||
    DISCUSSION_FILES.has(normalized) ||
    DISCUSSION_SHARED_FILES.has(normalized) ||
    COMMENT_DRAFT_FILES.has(normalized) ||
    COMMENT_COMPOSER_FILES.has(normalized) ||
    ZERO_PLATEJS_COMMENT_FILES.has(normalized) ||
    FLOATING_DISCUSSION_FILES.has(normalized) ||
    LAZY_EDITOR_KITS_FILES.has(normalized) ||
    DISCUSSION_PANEL_FILES.has(normalized) ||
    TOOLBAR_ADAPTER_FILES.has(normalized) ||
    TOOLTIP_NO_EXIT_FADE_FILES.has(normalized) ||
    TOOLTIP_POINTER_EVENTS_NONE_FILES.has(normalized) ||
    BLOCK_MENU_FILES.has(normalized) ||
    DND_FILES.has(normalized) ||
    HEADING_MENU_FILES.has(normalized) ||
    SUGGESTION_REVIEW_BAR_FILES.has(normalized) ||
    SUGGESTION_DECISION_CALLER_FILES.has(normalized) ||
    FIXED_TOOLBAR_BLOCK_FILES.has(normalized)
  );
}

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

function normalizeTemplateWebPath(normalizedPath: string): string {
  return normalizedPath.replace(
    /^private-apps\/([^/]+)\/apps\/web\//u,
    'private-apps/$1/'
  );
}

function isRegistryBaseAdapter(normalizedPath: string): boolean {
  const canonical = normalizeTemplateWebPath(normalizedPath);
  return (
    (/^apps\/www\/src\/registry\/bases\/[^/]+\/[^/]+\.tsx$/u.test(canonical) &&
      !canonical.includes('/ui/')) ||
    /^private-apps\/(?:agent|paper|space)\/src\/registry\/components\/editor\/(?:context-menu|dropdown-menu|toolbar|tooltip)\.tsx$/u.test(
      canonical
    )
  );
}

function isRegistryEditorComponent(normalizedPath: string): boolean {
  const canonical = normalizeTemplateWebPath(normalizedPath);
  return (
    /^(?:apps\/www|private-apps\/(?:agent|paper|space))\/src\/registry\/components\/editor\/[^/]+\.tsx$/u.test(
      canonical
    ) &&
    !canonical.endsWith('.spec.tsx') &&
    !canonical.endsWith('.test.tsx')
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
  const normalized = normalizeTemplateWebPath(filePath.replaceAll('\\', '/'));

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

  if (
    !isExplicitlyTargetedFile(normalized) &&
    !GENERIC_EDITOR_QUICK_TRIGGER_RE.test(sourceText)
  ) {
    return [];
  }

  const sourceFile = ts.createSourceFile(
    normalized,
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX
  );
  const violations: UiOverlayViolation[] = [];

  let callsUseFloatingRect = false;
  let firstUseFloatingRectNode: ts.Node | null = null;
  let usesPortal = false;
  let callsUseFloatingToolbarYielded = false;
  let callsResolveOverlayPortalContainer = false;
  let callsWatchViewport = false;
  let refsSoftKeyboardUp = false;
  let wrapsCanvasFlipDynamically = false;
  let callsUseMenuTriggerDisabled = false;
  let callsHandleRadixMenuCloseAutoFocus = false;
  let fixedToolbarListensViewResize = false;
  let hasFixedToolbarFn = false;
  const topLevelStringConsts = new Map<string, string>();
  let fixedToolbarCompactTokens = new Set<string>();
  let fixedToolbarOverflowTrayCompactTokens = new Set<string>();
  let hasFixedToolbarOverflowTray = false;
  let resolvesDialogPortalInTooltip = false;
  let guardsRadixMenubarRoot = false;
  let guardsRadixMenubarContent = false;
  let importsEditorTooltipInToolbar = false;
  let readsConfiguredHeadingLevels = false;
  let turnIntoFlattensSearch = false;
  let colorItemsFlattensSearch = false;
  let dndBindsOpenBlockMenu = false;
  let callsBuildDiscussionMarginStyle = false;
  let foundSharedMarginExcludedVariants = false;
  let commentCardHeaderSource = '';
  let rendersCommentCardHeader = false;
  let resolveBlockBadgeSource = '';
  let discussionBlockClassSource = '';
  let discussionBlockSlotClassSource = '';
  let callsResolveBlockBadge = false;
  let usesDiscussionBlockClass = false;
  let usesDiscussionBlockSlotClass = false;
  let usesMessagesSquareIcon = false;
  let callsUsePendingCommentHandoff = false;
  let hasLegacySubmitHandoffRef = false;
  let fixedToolbarDepth = 0;
  let reviewBarHasSyncOpening = false;
  let reviewBarChecksRelatedOwnership = false;
  let reviewBarSelectContentCount = 0;
  let reviewBarAcceptAllTextCount = 0;
  const linkNodeKeyVars = new Set<string>();

  const isNodeKeyCall = (expr: ts.Expression): boolean =>
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === 'key';

  const hasSearchFlattenBranch = (body: ts.Node): boolean => {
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
  };

  const hasOpenBlockMenuShortcutBinding = (shortcutsInit: ts.Node): boolean => {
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
  };

  const visit = (node: ts.Node) => {
    if (
      FIXED_TOOLBAR_FILES.has(normalized) &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isStringLiteral(node.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(node.initializer))
    ) {
      topLevelStringConsts.set(node.name.text, node.initializer.text);
    }

    if (BLOCK_MENU_FILES.has(normalized)) {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        const fnName = node.name.text;
        if (
          (fnName === 'TurnIntoItems' || fnName === 'ColorItems') &&
          hasSearchFlattenBranch(node.body)
        ) {
          if (fnName === 'TurnIntoItems') turnIntoFlattensSearch = true;
          else colorItemsFlattensSearch = true;
        }
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer))
      ) {
        const fnName = node.name.text;
        if (
          (fnName === 'TurnIntoItems' || fnName === 'ColorItems') &&
          hasSearchFlattenBranch(node.initializer.body)
        ) {
          if (fnName === 'TurnIntoItems') turnIntoFlattensSearch = true;
          else colorItemsFlattensSearch = true;
        }
      }
    }

    if (
      DND_FILES.has(normalized) &&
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

    if (LINK_INVARIANT_FILES.has(normalized)) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'FLOOR_SCHEMES'
      ) {
        violations.push({
          file: normalized,
          fix: 'Remove duplicated FLOOR_SCHEMES from copied link code and delegate draft URL parsing to BaseLinkPlugin.api.parseDraft.',
          invariant: 'link-no-duplicated-floor-schemes',
          line: lineOf(sourceFile, node),
        });
      }

      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        isNodeKeyCall(node.initializer)
      ) {
        linkNodeKeyVars.add(node.name.text);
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
              fix: 'Never persist ephemeral Plite NodeKey values in # anchor URLs; use a persisted bookmark slug or durable non-fill element id.',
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

    if (
      TOOLBAR_OVERLAY_FILES.has(normalized) &&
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
      isRegistryEditorComponent(normalized) &&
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
            fix: `Remove '${importedName}' from ${path.basename(normalized)}; pass boundary: 'canvas' to useFloatingRect and let use-floating-rect.ts bind both flip() and shift() to readCanvasBoundary centrally.`,
            invariant: 'canvas-overlay-bounded-flip',
            line: lineOf(sourceFile, spec),
          });
        }
      }
    }

    if (
      FIXED_TOOLBAR_FILES.has(normalized) &&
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

    if (
      FLOATING_POPOVER_FILES.has(normalized) &&
      ts.isIdentifier(node) &&
      node.text === 'softKeyboardUp'
    ) {
      refsSoftKeyboardUp = true;
    }

    const namedFnBody =
      ts.isFunctionDeclaration(node) && node.name && node.body
        ? { body: node.body, name: node.name.text }
        : ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer &&
            (ts.isArrowFunction(node.initializer) ||
              ts.isFunctionExpression(node.initializer))
          ? { body: node.initializer.body, name: node.name.text }
          : null;

    const getSelectorStrings = (scope: ts.Node): string[] => {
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
    };

    const clauseHasDisabledExclusions = (clause: string): boolean =>
      clause.includes(':not([aria-disabled="true"])') &&
      clause.includes(':not([data-disabled])');

    if (TOOLBAR_ADAPTER_FILES.has(normalized) && namedFnBody) {
      const fnName = namedFnBody.name;
      const bodyText = namedFnBody.body.getText(sourceFile);

      if (
        (fnName === 'ToolbarButton' ||
          fnName === 'ToolbarSplitButtonPrimary' ||
          fnName === 'ToolbarSplitButtonSecondary' ||
          fnName === 'ToolbarInput') &&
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

    if (namedFnBody) {
      const fnName = namedFnBody.name;

      const hasResizeListenerOnOwnerView = (
        scope: ts.Node,
        methodName: 'addEventListener' | 'removeEventListener'
      ): boolean => {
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
      };

      const hasKeepSelectionVisibleBeforeSpread = (
        scope: ts.Node,
        conditionPattern: RegExp
      ): boolean => {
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
                const { whenTrue } = cond;
                const { whenFalse } = cond;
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

            if (
              keepIndex !== -1 &&
              (spreadIndex === -1 || keepIndex < spreadIndex)
            ) {
              found = true;
              return;
            }
          }
          ts.forEachChild(n, walk);
        };
        walk(scope);
        return found;
      };

      if (fnName === 'FixedToolbar' && FIXED_TOOLBAR_FILES.has(normalized)) {
        hasFixedToolbarFn = true;

        if (
          hasResizeListenerOnOwnerView(namedFnBody.body, 'addEventListener') &&
          hasResizeListenerOnOwnerView(namedFnBody.body, 'removeEventListener')
        ) {
          fixedToolbarListensViewResize = true;
        }

        const collectClassTokens = (expr: ts.Node): string[] => {
          const tokens: string[] = [];
          const walkExpr = (e: ts.Node) => {
            if (
              ts.isStringLiteral(e) ||
              ts.isNoSubstitutionTemplateLiteral(e)
            ) {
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
              fixedToolbarOverflowTrayCompactTokens =
                extractGroupToggleTokens(n);
            }
          }
          ts.forEachChild(n, walkJsx);
        };
        walkJsx(namedFnBody.body);
      }

      if (
        DROPDOWN_DISABLED_CLOSE_FILES.has(normalized) &&
        (fnName === 'DropdownMenuContent' ||
          fnName === 'DropdownMenuSubContent') &&
        !hasKeepSelectionVisibleBeforeSpread(
          namedFnBody.body,
          /^root\?\.toolbar$/u
        )
      ) {
        violations.push({
          file: normalized,
          fix: `Derive data-editor-keep-selection-visible={root?.toolbar ? '' : undefined} inside ${fnName} (before {...props}) so every portaled toolbar dropdown and submenu inherits inactive-selection visibility from one owner.`,
          invariant: 'toolbar-overlay-keeps-selection-visible',
          line: lineOf(sourceFile, node),
        });
      }

      if (
        FLOATING_POPOVER_FILES.has(normalized) &&
        fnName === 'FloatingPopoverContent' &&
        !hasKeepSelectionVisibleBeforeSpread(namedFnBody.body, /^inToolbar$/u)
      ) {
        violations.push({
          file: normalized,
          fix: "Derive data-editor-keep-selection-visible={inToolbar ? '' : undefined} inside FloatingPopoverContent (before {...props}) so toolbar popovers and FixedToolbar overflow trays inherit inactive-selection visibility automatically.",
          invariant: 'toolbar-overlay-keeps-selection-visible',
          line: lineOf(sourceFile, node),
        });
      }
    }

    if (
      TOOLBAR_OVERLAY_FILES.has(normalized) &&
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
      TOOLBAR_OVERLAY_FILES.has(normalized) &&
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
      FLOATING_RECT_HOOK_FILES.has(normalized) &&
      namedFnBody?.name === 'readCanvasBoundary'
    ) {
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

    if (!normalized.endsWith(SUGGESTION_REVIEW_OWNER_SUFFIX)) {
      const declaredName =
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
          ? node.name.text
          : ts.isFunctionDeclaration(node)
            ? node.name?.text
            : undefined;

      if (declaredName === 'watchSuggestionThreads') {
        violations.push({
          file: normalized,
          fix: "Import watchSuggestionThreads from '@/registry/lib/suggestion-review' instead of duplicating it inline.",
          invariant: 'no-duplicated-watch-suggestion-threads',
          line: lineOf(sourceFile, node),
        });
      } else if (
        declaredName &&
        SUGGESTION_REVIEW_SHARED_NAMES.has(declaredName)
      ) {
        violations.push({
          file: normalized,
          fix: `Import ${declaredName} from '@/registry/lib/suggestion-review' instead of duplicating it inline.`,
          invariant: 'single-suggestion-decision-owner',
          line: lineOf(sourceFile, node),
        });
      } else if (
        SUGGESTION_DECISION_CALLER_FILES.has(normalized) &&
        declaredName === 'shouldWithdrawOwn'
      ) {
        violations.push({
          file: normalized,
          fix: "Route group suggestion decisions through decideSuggestionGroup from '@/registry/lib/suggestion-review' instead of duplicating own-change withdraw logic inline.",
          invariant: 'single-suggestion-decision-owner',
          line: lineOf(sourceFile, node),
        });
      }

      if (
        SUGGESTION_DECISION_CALLER_FILES.has(normalized) &&
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'withdraw'
      ) {
        violations.push({
          file: normalized,
          fix: "Route own-change withdrawals through decideSuggestionGroup from '@/registry/lib/suggestion-review' instead of calling withdraw() inline.",
          invariant: 'single-suggestion-decision-owner',
          line: lineOf(sourceFile, node),
        });
      }

      if (
        SUGGESTION_DECISION_CALLER_FILES.has(normalized) &&
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          node.operatorToken.kind ===
            ts.SyntaxKind.ExclamationEqualsEqualsToken)
      ) {
        const leftText = node.left.getText(sourceFile);
        const rightText = node.right.getText(sourceFile);
        const isRawReasonCheck =
          (rightText === "'sync-decide-denied'" ||
            rightText === '"sync-decide-denied"') &&
          (leftText.endsWith('.reason') || leftText === 'refusalReason');

        if (isRawReasonCheck) {
          violations.push({
            file: normalized,
            fix: "Classify suggestion decision refusals through classifySuggestionRefusal / decideSuggestionGroup / decideSuggestionBatch from '@/registry/lib/suggestion-review' instead of hand-inspecting refusal.reason.",
            invariant: 'single-suggestion-decision-owner',
            line: lineOf(sourceFile, node),
          });
        }
      }
    }

    if (SUGGESTION_REVIEW_BAR_FILES.has(normalized)) {
      if (ts.isIdentifier(node)) {
        if (node.text === 'syncOpening') reviewBarHasSyncOpening = true;
        if (node.text === 'areRelatedSuggestionsOwnedByEditor') {
          reviewBarChecksRelatedOwnership = true;
        }
      }
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        node.tagName.text === 'SelectContent'
      ) {
        reviewBarSelectContentCount += 1;
      }
      if (ts.isJsxText(node) && node.text.trim() === 'Accept all') {
        reviewBarAcceptAllTextCount += 1;
      }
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
        fix: 'Remove raw structuredClone from comment draft modules; Plate Value snapshots are immutable and fitCommentBody constructs fresh nodes.',
        invariant: 'comment-no-structured-clone',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      ZERO_PLATEJS_COMMENT_FILES.has(normalized) &&
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === 'platejs' ||
        node.moduleSpecifier.text.startsWith('platejs/') ||
        node.moduleSpecifier.text.startsWith('@platejs/'))
    ) {
      violations.push({
        file: normalized,
        fix: `Keep ${path.basename(normalized)} free of platejs imports (found '${node.moduleSpecifier.text}').`,
        invariant: 'comment-leaf-no-platejs',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      COMMENT_COMPOSER_FILES.has(normalized) &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === './comment' ||
        node.moduleSpecifier.text === '@/registry/components/editor/comment')
    ) {
      violations.push({
        file: normalized,
        fix: 'Keep comment-composer.tsx strictly acyclic with no imports from comment.tsx.',
        invariant: 'comment-composer-acyclic',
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
      COMMENT_CARD_FILES.has(normalized) &&
      ((ts.isFunctionDeclaration(node) &&
        node.name?.text === 'CommentCardHeader') ||
        (ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'CommentCardHeader'))
    ) {
      commentCardHeaderSource = node.getText(sourceFile);
    }

    if (
      (COMMENT_CARD_FILES.has(normalized) ||
        DISCUSSION_SUGGESTION_CARD_FILES.has(normalized)) &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'CommentCardHeader'
    ) {
      rendersCommentCardHeader = true;
    }

    if (
      DISCUSSION_SHARED_FILES.has(normalized) &&
      ((ts.isFunctionDeclaration(node) &&
        node.name?.text === 'resolveDiscussionBlockBadge') ||
        (ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'resolveDiscussionBlockBadge'))
    ) {
      resolveBlockBadgeSource = node.getText(sourceFile);
    }

    if (
      DISCUSSION_SHARED_FILES.has(normalized) &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isStringLiteral(node.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(node.initializer))
    ) {
      if (node.name.text === 'DISCUSSION_BLOCK_CLASS') {
        discussionBlockClassSource = node.initializer.text;
      } else if (node.name.text === 'DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS') {
        discussionBlockSlotClassSource = node.initializer.text;
      }
    }

    if (
      DISCUSSION_ENTRY_FILES.has(normalized) &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'resolveDiscussionBlockBadge'
    ) {
      callsResolveBlockBadge = true;
    }

    if (
      DISCUSSION_ENTRY_FILES.has(normalized) &&
      ts.isIdentifier(node) &&
      node.text === 'MessagesSquareIcon'
    ) {
      usesMessagesSquareIcon = true;
    }

    if (
      (DISCUSSION_ENTRY_FILES.has(normalized) ||
        LAZY_EDITOR_KITS_FILES.has(normalized)) &&
      ts.isIdentifier(node)
    ) {
      if (node.text === 'DISCUSSION_BLOCK_CLASS') {
        usesDiscussionBlockClass = true;
      } else if (node.text === 'DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS') {
        usesDiscussionBlockSlotClass = true;
      }
    }

    if (
      (DISCUSSION_POPOVER_FILES.has(normalized) ||
        FLOATING_DISCUSSION_FILES.has(normalized)) &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'usePendingCommentHandoff'
    ) {
      callsUsePendingCommentHandoff = true;
    }

    if (
      (DISCUSSION_POPOVER_FILES.has(normalized) ||
        FLOATING_DISCUSSION_FILES.has(normalized)) &&
      ts.isIdentifier(node) &&
      (node.text === 'submittingPendingRef' || node.text === 'setSubmitHandoff')
    ) {
      hasLegacySubmitHandoffRef = true;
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
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'watchViewport'
      ) {
        callsWatchViewport = true;
      }

      if (
        FLOATING_RECT_HOOK_FILES.has(normalized) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'flip'
      ) {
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

        if (SUGGESTION_HOVER_PILL_FILES.has(normalized)) {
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
      UI_SDK_FLOATING_POPUP_FILES.has(normalized) &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      UI_SDK_FLOATING_POPUP_TAG_RE.test(node.tagName.getText(sourceFile))
    ) {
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

      if (!FIXED_CLASS_TOKEN_RE.test(classNameText) && !resolvesFixedConst) {
        violations.push({
          file: normalized,
          fix: `Include fixed in <${node.tagName.getText(sourceFile)}> className (or !inline && 'fixed' when inline is supported) so inline top-layer @ui-sdk popups stay out of flex flow before showPopover() and never trigger WebKit's cached preferred-width collapse [plate-private#525].`,
          invariant: 'ui-sdk-floating-popup-fixed',
          line: lineOf(sourceFile, node),
        });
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
    SUGGESTION_HOVER_PILL_FILES.has(normalized) &&
    !callsResolveOverlayPortalContainer
  ) {
    violations.push({
      file: normalized,
      fix: 'Portal SuggestionHoverPill via resolveOverlayPortalContainer(target.span) instead of target.span.ownerDocument.body so it stays interactive inside modal <dialog> and ShadowRoot hosts.',
      invariant: 'suggestion-hover-pill-portal-container',
      line: 1,
    });
  }

  if (FLOATING_RECT_HOOK_FILES.has(normalized) && !wrapsCanvasFlipDynamically) {
    violations.push({
      file: normalized,
      fix: "Bind caller flip middleware dynamically to readCanvasBoundary inside useFloatingRect when boundary === 'canvas' so FloatingToolbar, LinkFloatingToolbar, and future range overlays all flip clear of FixedToolbar automatically.",
      invariant: 'canvas-overlay-bounded-flip',
      line: 1,
    });
  }

  if (
    FLOATING_POPOVER_FILES.has(normalized) &&
    refsSoftKeyboardUp &&
    !callsWatchViewport
  ) {
    violations.push({
      file: normalized,
      fix: 'Subscribe via watchViewport(doc) inside FloatingPopoverContent so softKeyboardUp(doc) tracks visualViewport height even when FloatingPopover mounts outside ToolbarOverlayProvider.',
      invariant: 'floating-popover-watches-viewport',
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
    SUGGESTION_REVIEW_BAR_FILES.has(normalized) &&
    (!reviewBarHasSyncOpening || !reviewBarChecksRelatedOwnership)
  ) {
    violations.push({
      file: normalized,
      fix: "Guard SuggestionReviewBar actions with syncOpening (when syncStatus.connection === 'opening') and gate foreign Reject related with areRelatedSuggestionsOwnedByEditor from '@/registry/lib/suggestion-review'.",
      invariant: 'suggestion-review-bar-sync-guards',
      line: 1,
    });
  }

  if (
    SUGGESTION_REVIEW_BAR_FILES.has(normalized) &&
    (reviewBarSelectContentCount > 1 || reviewBarAcceptAllTextCount > 1)
  ) {
    violations.push({
      file: normalized,
      fix: 'Share single AuthorFilterSelect and BulkDecisionButtons subcomponents across the wide SuggestionReviewBar row and the narrow Review options popover instead of duplicating SelectContent or Accept all JSX.',
      invariant: 'suggestion-review-bar-no-duplicated-controls',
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

  if (
    COMMENT_CARD_FILES.has(normalized) &&
    (!commentCardHeaderSource ||
      !rendersCommentCardHeader ||
      !commentCardHeaderSource.includes('flex-nowrap') ||
      !commentCardHeaderSource.includes('items-baseline') ||
      !commentCardHeaderSource.includes('min-w-0') ||
      !commentCardHeaderSource.includes('truncate') ||
      !commentCardHeaderSource.includes('data-slot="discussion-card-header"'))
  ) {
    violations.push({
      file: normalized,
      fix: 'Keep CommentCardHeader in comment.tsx with single-line flex-nowrap, items-baseline, min-w-0, truncate, and data-slot="discussion-card-header", and render it in CommentMessageRow.',
      invariant: 'discussion-shared-card-header',
      line: 1,
    });
  }

  if (
    DISCUSSION_SUGGESTION_CARD_FILES.has(normalized) &&
    !rendersCommentCardHeader
  ) {
    violations.push({
      file: normalized,
      fix: 'Render CommentCardHeader from comment.tsx inside SuggestionDiscussionCard instead of duplicating card header markup.',
      invariant: 'discussion-shared-card-header',
      line: 1,
    });
  }

  if (
    DISCUSSION_SHARED_FILES.has(normalized) &&
    (!resolveBlockBadgeSource ||
      !resolveBlockBadgeSource.includes('visibleComments + cards') ||
      !resolveBlockBadgeSource.includes("'comment'") ||
      !resolveBlockBadgeSource.includes("'suggestion'") ||
      !resolveBlockBadgeSource.includes('changes shown inline') ||
      !discussionBlockClassSource.includes('block') ||
      /\bflex\b/.test(discussionBlockClassSource) ||
      !discussionBlockSlotClassSource.includes('sm:absolute') ||
      !discussionBlockSlotClassSource.includes('sm:@max-[36rem]:relative') ||
      !discussionBlockSlotClassSource.includes('sm:@max-[36rem]:h-px'))
  ) {
    violations.push({
      file: normalized,
      fix: 'Keep resolveDiscussionBlockBadge (counting visibleComments + cards with comment/suggestion icon and Edit/Diff tooltip), keep DISCUSSION_BLOCK_CLASS non-flex block flow (so floated wrapped images are never trapped by a flex BFC), and keep DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS using sm:absolute with sm:@max-[36rem] mobile collapse in discussion-shared.ts.',
      invariant: 'discussion-block-badge-contract',
      line: 1,
    });
  }

  if (
    DISCUSSION_ENTRY_FILES.has(normalized) &&
    (!callsResolveBlockBadge ||
      usesMessagesSquareIcon ||
      !usesDiscussionBlockClass ||
      !usesDiscussionBlockSlotClass ||
      !sourceText.includes('data-count={badge.totalCount}') ||
      !sourceText.includes('extend-touch-target'))
  ) {
    violations.push({
      file: normalized,
      fix: 'Delegate block discussion badge derivation to resolveDiscussionBlockBadge (never re-introducing MessagesSquareIcon) and share DISCUSSION_BLOCK_CLASS / DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS from discussion-shared.ts while keeping data-count={badge.totalCount} and extend-touch-target.',
      invariant: 'discussion-block-badge-contract',
      line: 1,
    });
  }

  if (
    LAZY_EDITOR_KITS_FILES.has(normalized) &&
    (!usesDiscussionBlockClass || !usesDiscussionBlockSlotClass)
  ) {
    violations.push({
      file: normalized,
      fix: 'Share DISCUSSION_BLOCK_CLASS and DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS from discussion-shared.ts in lazy-editor-kits.tsx so narrow-container @max-[36rem] block badge collapse never drifts from discussion.tsx.',
      invariant: 'discussion-block-badge-contract',
      line: 1,
    });
  }

  if (
    (DISCUSSION_POPOVER_FILES.has(normalized) ||
      FLOATING_DISCUSSION_FILES.has(normalized)) &&
    (!callsUsePendingCommentHandoff || hasLegacySubmitHandoffRef)
  ) {
    violations.push({
      file: normalized,
      fix: 'Use usePendingCommentHandoff from discussion-store.tsx across both DiscussionPopover and FloatingColumn instead of duplicating submit handoff state.',
      invariant: 'discussion-shared-submit-handoff',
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

  if (
    BLOCK_MENU_FILES.has(normalized) &&
    (!turnIntoFlattensSearch || !colorItemsFlattensSearch)
  ) {
    violations.push({
      file: normalized,
      fix: 'Flatten TurnIntoItems and ColorItems into direct menu items when useBlockMenuQuery() is non-empty so block-menu search + Enter never dead-ends on submenu triggers.',
      invariant: 'block-menu-search-flattens-submenus',
      line: 1,
    });
  }

  if (DND_FILES.has(normalized) && !dndBindsOpenBlockMenu) {
    violations.push({
      file: normalized,
      fix: "Bind openBlockMenu ('mod+/') in DndPlugin.shortcuts so desktop keyboard users can open the block action menu without touching the gutter handle.",
      invariant: 'dnd-binds-open-block-menu-shortcut',
      line: 1,
    });
  }

  if (
    FIXED_TOOLBAR_FILES.has(normalized) &&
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
    FIXED_TOOLBAR_FILES.has(normalized) &&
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

  return violations;
}

function resolveTemplateRelIfMonorepo(rootDir: string, rel: string): string {
  const m = rel.match(/^private-apps\/([^/]+)\/(.+)$/u);
  if (m && !m[2].startsWith('apps/web/')) {
    const webRel = `private-apps/${m[1]}/apps/web/${m[2]}`;
    if (fs.existsSync(path.join(rootDir, webRel))) return webRel;
  }
  return rel;
}

function collectGuardedUiOverlayFiles(rootDir: string): string[] {
  const files: string[] = [];

  for (const relDir of [
    'apps/www/src/registry/components/editor',
    'private-apps/agent/src/registry/components/editor',
    'private-apps/paper/src/registry/components/editor',
    'private-apps/space/src/registry/components/editor',
    'private-apps/space/apps/web/src/registry/components/editor',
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

  const pushIfExists = (set: Iterable<string>) => {
    for (const rawRel of set) {
      const rel = resolveTemplateRelIfMonorepo(rootDir, rawRel);
      if (fs.existsSync(path.join(rootDir, rel))) {
        files.push(rel);
      }
    }
  };

  pushIfExists(HTML_EXPORT_CALLER_FILES);
  pushIfExists(COMMENT_DRAFT_FILES);
  pushIfExists(ZERO_PLATEJS_COMMENT_FILES);
  pushIfExists(DISCUSSION_FILES);
  pushIfExists(DISCUSSION_PANEL_FILES);
  pushIfExists(UNIFIED_PORTAL_OVERLAY_FILES);
  pushIfExists(FLOATING_RECT_HOOK_FILES);
  pushIfExists(TW_ANIMATE_STYLESHEET_FILES);
  pushIfExists(TOOLTIP_POINTER_EVENTS_NONE_FILES);
  pushIfExists(RADIX_MENUBAR_FILES);
  pushIfExists(EXTRA_SUGGESTION_THREAD_CALLER_FILES);
  pushIfExists(FIXED_TOOLBAR_BLOCK_FILES);
  pushIfExists(LINK_INVARIANT_FILES);
  pushIfExists(UI_SDK_FLOATING_POPUP_FILES);

  return [...new Set(files)].toSorted((a, b) => a.localeCompare(b));
}

const CN_POPOVER_CONTENT_NOVA =
  'bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 flex flex-col gap-2.5 rounded-lg p-2.5 text-sm shadow-md ring-1 duration-100';

function sortTailwindTokens(raw: string): string {
  const expanded = /\bcn-popover-content\b/.test(raw)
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

/**
 * Normalizes a mirrored registry module across the mechanical `sync:plate`
 * transforms so template parity checks stay green after sync while catching
 * any real semantic or style-token drift:
 * 1. `@/registry/bases/ui-sdk/ui/` and `@/registry/ui/` -> `@/components/ui/`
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
  const printer = ts.createPrinter({
    newLine: ts.NewLineKind.LineFeed,
    removeComments: false,
  });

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
        const specText = node.moduleSpecifier.text
          .replace(/^@\/registry\/bases\/ui-sdk\/ui\//, '@/components/ui/')
          .replace(/^@\/registry\/ui\//, '@/components/ui/');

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
        const specText = node.moduleSpecifier.text
          .replace(/^@\/registry\/bases\/ui-sdk\/ui\//, '@/components/ui/')
          .replace(/^@\/registry\/ui\//, '@/components/ui/');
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
          const outerPropsWithoutRender = props.filter(
            (_, idx) => idx !== renderIdx
          );
          const nextOuterProps = [
            ...outerPropsWithoutRender,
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
            key: `${ts.isStringLiteral(imp.moduleSpecifier) ? imp.moduleSpecifier.text : ''}\0${printer.printNode(ts.EmitHint.Unspecified, imp, visited)}`,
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
  const printed = printer.printFile(transformed);
  result.dispose();

  return printed;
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

  const normalizedByRaw = new Map<string, string>();
  const getNormalizedParity = (rel: string, raw: string): string => {
    const key = `${rel.endsWith('.tsx') ? 'tsx' : 'ts'}\0${raw}`;
    let cached = normalizedByRaw.get(key);
    if (cached === undefined) {
      cached = normalizeCommentDiscussionParitySource(rel, raw);
      normalizedByRaw.set(key, cached);
    }
    return cached;
  };

  const canonicalRaw = new Map<string, string>();
  for (const moduleName of COMMENT_DISCUSSION_MIRROR_MODULES) {
    const canonicalRel = `${COMMENT_DISCUSSION_CANONICAL_ROOT}/${moduleName}`;
    const canonicalAbs = path.join(rootDir, canonicalRel);
    if (!fs.existsSync(canonicalAbs)) {
      violations.push({
        file: canonicalRel,
        fix: `Restore missing canonical comment/discussion module ${canonicalRel}.`,
        invariant: 'comment-discussion-module-completeness',
        line: 1,
      });
      continue;
    }
    canonicalRaw.set(moduleName, fs.readFileSync(canonicalAbs, 'utf-8'));
  }

  for (const templateRoot of COMMENT_DISCUSSION_TEMPLATE_ROOTS) {
    if (!fs.existsSync(path.join(rootDir, templateRoot))) continue;

    for (const moduleName of COMMENT_DISCUSSION_MIRROR_MODULES) {
      const mirrorRel = `${templateRoot}/${moduleName}`;
      const mirrorAbs = path.join(rootDir, mirrorRel);
      if (!fs.existsSync(mirrorAbs)) {
        violations.push({
          file: mirrorRel,
          fix: `Sync missing comment/discussion module ${moduleName} into ${templateRoot}.`,
          invariant: 'comment-discussion-module-completeness',
          line: 1,
        });
        continue;
      }

      const rawCanonical = canonicalRaw.get(moduleName);
      if (rawCanonical === undefined) continue;
      const rawMirror = fs.readFileSync(mirrorAbs, 'utf-8');
      if (rawMirror === rawCanonical) continue;

      const expected = getNormalizedParity(
        `${COMMENT_DISCUSSION_CANONICAL_ROOT}/${moduleName}`,
        rawCanonical
      );
      const actual = getNormalizedParity(mirrorRel, rawMirror);
      if (actual !== expected) {
        violations.push({
          file: mirrorRel,
          fix: `Sync ${mirrorRel} with ${COMMENT_DISCUSSION_CANONICAL_ROOT}/${moduleName} (semantic drift detected beyond mechanical sync:plate transforms).`,
          invariant: 'comment-discussion-template-parity',
          line: 1,
        });
      }
    }
  }

  const coreUiCanonicalRaw = new Map<string, string>();
  for (const mod of CORE_UI_MIRROR_MODULES) {
    const canonicalRel = `apps/www/src/registry/${mod.canonical}`;
    const canonicalAbs = path.join(rootDir, canonicalRel);
    if (!fs.existsSync(canonicalAbs)) continue;
    coreUiCanonicalRaw.set(
      mod.template,
      fs.readFileSync(canonicalAbs, 'utf-8')
    );
  }

  for (const templateRoot of CORE_UI_TEMPLATE_ROOTS) {
    if (!fs.existsSync(path.join(rootDir, templateRoot))) continue;

    for (const mod of CORE_UI_MIRROR_MODULES) {
      const mirrorRel = `${templateRoot}/${mod.template}`;
      const mirrorAbs = path.join(rootDir, mirrorRel);
      if (!fs.existsSync(mirrorAbs)) continue;

      const rawCanonical = coreUiCanonicalRaw.get(mod.template);
      if (rawCanonical === undefined) continue;
      const rawMirror = fs.readFileSync(mirrorAbs, 'utf-8');
      if (rawMirror === rawCanonical) continue;

      const expected = getNormalizedParity(
        `apps/www/src/registry/${mod.canonical}`,
        rawCanonical
      );
      const actual = getNormalizedParity(mirrorRel, rawMirror);
      if (actual !== expected) {
        violations.push({
          file: mirrorRel,
          fix: `Sync ${mirrorRel} with apps/www/src/registry/${mod.canonical} (semantic drift detected beyond mechanical sync:plate transforms).`,
          invariant: 'core-ui-template-parity',
          line: 1,
        });
      }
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
