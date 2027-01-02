export const FLOATING_TOOLBAR_YIELD_FILES = new Set([
  'apps/www/src/registry/components/editor/column.tsx',
  'apps/www/src/registry/components/editor/floating-toolbar.tsx',
  'apps/www/src/registry/components/editor/media-toolbar.tsx',
  'apps/www/src/registry/components/editor/table-menus.tsx',
]);

export const UI_SDK_MENU_PORTAL_FILES = new Set([
  'apps/www/src/registry/bases/ui-sdk/context-menu.tsx',
  'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
]);

export const UI_SDK_TOOLTIP_PORTAL_FILES = new Set([
  'apps/www/src/registry/bases/ui-sdk/tooltip.tsx',
]);

export const DROPDOWN_DISABLED_CLOSE_FILES = new Set([
  'apps/www/src/registry/bases/base/dropdown-menu.tsx',
  'apps/www/src/registry/bases/radix/dropdown-menu.tsx',
  'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
]);

export const MENU_CLOSE_FOCUS_FILES = new Set([
  'apps/www/src/registry/components/editor/menu-close-focus.tsx',
]);

export const RADIX_CLOSE_FOCUS_FILES = new Set([
  'apps/www/src/registry/bases/radix/context-menu.tsx',
  'apps/www/src/registry/bases/radix/dropdown-menu.tsx',
]);

export const RADIX_MENUBAR_FILES = new Set([
  'apps/www/src/components/ui/menubar.tsx',
]);

export const UI_SDK_PORTALED_MENU_TAGS = new Set([
  'ShadcnContextMenuContent',
  'ShadcnContextMenuSubContent',
  'ShadcnDropdownMenuContent',
  'ShadcnDropdownMenuSubContent',
]);

export const UI_SDK_FLOATING_POPUP_FILES = new Set([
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

export const UNIFIED_PORTAL_OVERLAY_FILES = new Set([
  'apps/www/src/registry/components/editor/floating-popover.tsx',
  'apps/www/src/registry/components/editor/floating-toolbar.tsx',
  'apps/www/src/registry/components/editor/inline-combobox.tsx',
]);

export const FLOATING_RECT_HOOK_FILES = new Set([
  'apps/www/src/registry/hooks/use-floating-rect.ts',
]);

export const TOOLBAR_OVERLAY_FILES = new Set([
  'apps/www/src/registry/components/editor/toolbar-overlay.tsx',
]);

export const FIXED_TOOLBAR_FILES = new Set([
  'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
]);

export const FLOATING_POPOVER_FILES = new Set([
  'apps/www/src/registry/components/editor/floating-popover.tsx',
]);

export const SUGGESTION_HOVER_PILL_FILES = new Set([
  'apps/www/src/registry/components/editor/suggestion.tsx',
]);

export const LINK_INVARIANT_FILES = new Set([
  'apps/www/src/registry/components/editor/link-commands.ts',
  'apps/www/src/registry/components/editor/link.tsx',
  'apps/www/src/registry/lib/link-anchors.ts',
]);

export const HTML_EXPORT_CALLER_FILES = new Set([
  'apps/www/src/registry/blocks/html-export/page.tsx',
  'apps/www/src/registry/components/editor/document-export.ts',
  'private-apps/paper/src/components/navbar/export-dialog.tsx',
  'private-apps/space/src/components/navbar/export-dialog.tsx',
]);

const DISCUSSION_ROOT = 'apps/www/src/registry/components/editor';

const DISCUSSION_MODULE_NAMES = [
  'discussion.tsx',
  'discussion-panel-model.tsx',
  'discussion-popover.tsx',
  'discussion-sheet.tsx',
  'discussion-shared.ts',
  'discussion-store.tsx',
  'discussion-suggestion-card.tsx',
] as const;

export const DISCUSSION_FILES = new Set(
  DISCUSSION_MODULE_NAMES.map((file) => `${DISCUSSION_ROOT}/${file}`)
);

export const DISCUSSION_SHARED_FILES = new Set([
  `${DISCUSSION_ROOT}/discussion-shared.ts`,
]);

export const COMMENT_DRAFT_FILES = new Set([
  `${DISCUSSION_ROOT}/comment.tsx`,
  `${DISCUSSION_ROOT}/comment-composer.tsx`,
]);

export const COMMENT_COMPOSER_FILES = new Set([
  `${DISCUSSION_ROOT}/comment-composer.tsx`,
]);

export const ZERO_PLATEJS_COMMENT_FILES = new Set([
  'apps/www/src/registry/components/editor/comment-thread.tsx',
  `${DISCUSSION_ROOT}/comment-reactions.tsx`,
]);

export const COMMENT_CARD_FILES = new Set([`${DISCUSSION_ROOT}/comment.tsx`]);

export const DISCUSSION_SUGGESTION_CARD_FILES = new Set([
  `${DISCUSSION_ROOT}/discussion-suggestion-card.tsx`,
]);

export const DISCUSSION_ENTRY_FILES = new Set([
  `${DISCUSSION_ROOT}/discussion.tsx`,
]);

export const LAZY_EDITOR_KITS_FILES = new Set([
  'apps/www/src/registry/components/editor/lazy-editor-kits.tsx',
]);

export const DISCUSSION_POPOVER_FILES = new Set([
  `${DISCUSSION_ROOT}/discussion-popover.tsx`,
]);

export const FLOATING_DISCUSSION_FILES = new Set([
  `${DISCUSSION_ROOT}/floating-discussion.tsx`,
]);

export const DISCUSSION_PANEL_FILES = new Set([
  'private-apps/paper/src/components/context-panel/discussion-panel.tsx',
  'private-apps/space/src/components/context-panel/discussion-panel.tsx',
]);

export const TW_ANIMATE_STYLESHEET_FILES = new Set([
  'apps/www/src/app/globals.css',
  'private-apps/agent/src/app/globals.css',
  'private-apps/paper/src/styles/globals.css',
  'private-apps/space/src/styles/globals.css',
]);

export const TOOLBAR_ADAPTER_FILES = new Set([
  'apps/www/src/registry/bases/base/toolbar.tsx',
  'apps/www/src/registry/bases/radix/toolbar.tsx',
  'apps/www/src/registry/bases/ui-sdk/toolbar.tsx',
]);

export const TOOLTIP_NO_EXIT_FADE_FILES = new Set([
  'apps/www/src/registry/bases/base/tooltip.tsx',
  'apps/www/src/registry/bases/radix/tooltip.tsx',
  'apps/www/src/registry/bases/ui-sdk/tooltip.tsx',
  'private-apps/paper/src/components/ui/tooltip.tsx',
  'private-apps/space/src/components/ui/tooltip.tsx',
]);

export const BLOCK_MENU_FILES = new Set([
  'apps/www/src/registry/components/editor/block-menu.tsx',
]);

export const DND_FILES = new Set([
  'apps/www/src/registry/components/editor/dnd.tsx',
]);

export const HEADING_MENU_FILES = new Set([
  'apps/www/src/registry/components/editor/block-commands.tsx',
  'apps/www/src/registry/components/editor/insert-toolbar-button.tsx',
  'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
]);

export const SUGGESTION_REVIEW_OWNER_SUFFIX =
  '/src/registry/lib/suggestion-review.ts';

export const SUGGESTION_REVIEW_SHARED_NAMES = new Set([
  'areRelatedSuggestionsOwnedByEditor',
  'classifySuggestionRefusal',
  'decideSuggestionBatch',
  'decideSuggestionGroup',
  'firstSuggestionGroupRange',
  'formatSuggestionOutcomeMessage',
  'watchSuggestionThreads',
]);

export const SUGGESTION_REVIEW_BAR_FILES = new Set([
  'apps/www/src/registry/components/editor/suggestion-review-bar.tsx',
]);

export const SUGGESTION_REVIEW_QUEUE_FILES = new Set([
  'apps/www/src/registry/components/editor/suggestion-review-queue.ts',
]);

export const SUGGESTION_DECISION_CALLER_FILES = new Set([
  ...SUGGESTION_REVIEW_BAR_FILES,
  ...SUGGESTION_REVIEW_QUEUE_FILES,
  'apps/www/src/registry/components/editor/discussion-suggestion-card.tsx',
  'apps/www/src/registry/components/editor/mode-toolbar-button.tsx',
  'apps/www/src/registry/components/editor/suggestion.tsx',
]);

export const EXTRA_SUGGESTION_THREAD_CALLER_FILES = new Set<string>();

export const FIXED_TOOLBAR_BLOCK_FILES = new Set([
  'apps/www/src/registry/blocks/editor-ai/components/editor/rich-text-editor.tsx',
  'apps/www/src/registry/blocks/editor-basic/components/editor/rich-text-editor.tsx',
  'apps/www/src/registry/blocks/editor-markdown/components/editor/markdown-editor.tsx',
  'apps/www/src/registry/blocks/editor-paged/components/editor/paged-editor.tsx',
]);

export const TOOLTIP_POINTER_EVENTS_NONE_FILES = new Set([
  ...TOOLTIP_NO_EXIT_FADE_FILES,
  'apps/www/src/components/ui/tooltip.tsx',
]);

export const GENERIC_EDITOR_QUICK_TRIGGER_RE =
  /\b(?:watchSuggestionThreads|areRelatedSuggestionsOwnedByEditor|classifySuggestionRefusal|decideSuggestionBatch|decideSuggestionGroup|firstSuggestionGroupRange|formatSuggestionOutcomeMessage|FixedToolbar|useOwnerBodyContainer|useFloatingRect|readCanvasBoundary|findEditorCanvas)\b|\bdata-(?:closed|\[state=closed\]):hidden\b|\bdata-(?:closed|instant|open|\[state=(?:closed|open)\]):animate-none(?![!\w-])|(?:placeholder|data-(?:editor-)?placeholder|data-\[(?:editor-)?placeholder\]|before|after):(?:text-muted-foreground\/\d|opacity-(?!0\b|100\b)\d)|has-\[\+input:not\(:placeholder-shown\)\]/u;
