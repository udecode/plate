import fs from 'node:fs';
import path from 'node:path';

import {
  BLOCK_MENU_FILES,
  COMMENT_CARD_FILES,
  COMMENT_COMPOSER_FILES,
  COMMENT_DRAFT_FILES,
  DISCUSSION_ENTRY_FILES,
  DISCUSSION_FILES,
  DISCUSSION_PANEL_FILES,
  DISCUSSION_POPOVER_FILES,
  DISCUSSION_SHARED_FILES,
  DISCUSSION_SUGGESTION_CARD_FILES,
  DND_FILES,
  DROPDOWN_DISABLED_CLOSE_FILES,
  EXTRA_SUGGESTION_THREAD_CALLER_FILES,
  FIXED_TOOLBAR_BLOCK_FILES,
  FIXED_TOOLBAR_FILES,
  FLOATING_DISCUSSION_FILES,
  FLOATING_POPOVER_FILES,
  FLOATING_RECT_HOOK_FILES,
  FLOATING_TOOLBAR_YIELD_FILES,
  HEADING_MENU_FILES,
  HTML_EXPORT_CALLER_FILES,
  LAZY_EDITOR_KITS_FILES,
  LINK_INVARIANT_FILES,
  MENU_CLOSE_FOCUS_FILES,
  RADIX_CLOSE_FOCUS_FILES,
  RADIX_MENUBAR_FILES,
  SUGGESTION_DECISION_CALLER_FILES,
  SUGGESTION_HOVER_PILL_FILES,
  SUGGESTION_REVIEW_BAR_FILES,
  SUGGESTION_REVIEW_OWNER_SUFFIX,
  SUGGESTION_REVIEW_QUEUE_FILES,
  TOOLBAR_ADAPTER_FILES,
  TOOLBAR_OVERLAY_FILES,
  TOOLTIP_NO_EXIT_FADE_FILES,
  TOOLTIP_POINTER_EVENTS_NONE_FILES,
  TW_ANIMATE_STYLESHEET_FILES,
  UI_SDK_FLOATING_POPUP_FILES,
  UI_SDK_MENU_PORTAL_FILES,
  UI_SDK_TOOLTIP_PORTAL_FILES,
  UNIFIED_PORTAL_OVERLAY_FILES,
  ZERO_PLATEJS_COMMENT_FILES,
} from './targets.mts';

const TEMPLATE_OVERRIDE_DIRS = [
  'private-apps/agent/src/registry-overrides',
  'private-apps/paper/src/registry-overrides',
  'private-apps/space/apps/web/src/registry-overrides',
];

/** A template override keeps the rules of the registry file it replaces. */
export function normalizeTemplateWebPath(normalizedPath: string): string {
  return normalizedPath
    .replace(/^private-apps\/([^/]+)\/apps\/web\//u, 'private-apps/$1/')
    .replace(
      /^private-apps\/[^/]+\/src\/registry-overrides\//u,
      'apps/www/src/registry/'
    )
    .replace(
      /^apps\/www\/src\/registry\/components\/editor\/(context-menu|dropdown-menu|toolbar|tooltip)\.tsx$/u,
      'apps/www/src/registry/bases/ui-sdk/$1.tsx'
    );
}

export function isRegistryBaseAdapter(normalizedPath: string): boolean {
  const canonical = normalizeTemplateWebPath(normalizedPath);
  return (
    /^apps\/www\/src\/registry\/bases\/[^/]+\/[^/]+\.tsx$/u.test(canonical) &&
    !canonical.includes('/ui/')
  );
}

export function isRegistryEditorComponent(normalizedPath: string): boolean {
  const canonical = normalizeTemplateWebPath(normalizedPath);
  return (
    /^apps\/www\/src\/registry\/components\/editor\/[^/]+\.tsx$/u.test(
      canonical
    ) &&
    !canonical.endsWith('.spec.tsx') &&
    !canonical.endsWith('.test.tsx')
  );
}

export type FileRuleFlags = Readonly<{
  blockMenu: boolean;
  commentCard: boolean;
  commentComposer: boolean;
  commentDraft: boolean;
  discussion: boolean;
  discussionEntry: boolean;
  discussionPanel: boolean;
  discussionPopover: boolean;
  discussionShared: boolean;
  discussionSuggestionCard: boolean;
  dnd: boolean;
  dropdownDisabledClose: boolean;
  explicitTarget: boolean;
  fixedToolbar: boolean;
  fixedToolbarBlock: boolean;
  floatingDiscussion: boolean;
  floatingPopover: boolean;
  floatingRectHook: boolean;
  floatingToolbarYield: boolean;
  headingMenu: boolean;
  htmlExportCaller: boolean;
  isRadixBase: boolean;
  lazyEditorKits: boolean;
  linkInvariant: boolean;
  menuCloseFocus: boolean;
  radixCloseFocus: boolean;
  radixMenubar: boolean;
  registryBaseAdapter: boolean;
  registryEditorComponent: boolean;
  suggestionDecisionCaller: boolean;
  suggestionHoverPill: boolean;
  suggestionReviewBar: boolean;
  suggestionReviewOwner: boolean;
  suggestionReviewQueue: boolean;
  toolbarAdapter: boolean;
  toolbarOverlay: boolean;
  tooltipNoExitFade: boolean;
  tooltipPointerEventsNone: boolean;
  twAnimateStylesheet: boolean;
  uiSdkFloatingPopup: boolean;
  uiSdkMenuPortal: boolean;
  uiSdkTooltipPortal: boolean;
  unifiedPortalOverlay: boolean;
  zeroPlatejsComment: boolean;
}>;

export function getFileRuleFlags(normalized: string): FileRuleFlags {
  const registryBaseAdapter = isRegistryBaseAdapter(normalized);
  const registryEditorComponent = isRegistryEditorComponent(normalized);
  const floatingToolbarYield = FLOATING_TOOLBAR_YIELD_FILES.has(normalized);
  const uiSdkMenuPortal = UI_SDK_MENU_PORTAL_FILES.has(normalized);
  const uiSdkTooltipPortal = UI_SDK_TOOLTIP_PORTAL_FILES.has(normalized);
  const uiSdkFloatingPopup = UI_SDK_FLOATING_POPUP_FILES.has(normalized);
  const dropdownDisabledClose = DROPDOWN_DISABLED_CLOSE_FILES.has(normalized);
  const menuCloseFocus = MENU_CLOSE_FOCUS_FILES.has(normalized);
  const radixCloseFocus = RADIX_CLOSE_FOCUS_FILES.has(normalized);
  const radixMenubar = RADIX_MENUBAR_FILES.has(normalized);
  const unifiedPortalOverlay = UNIFIED_PORTAL_OVERLAY_FILES.has(normalized);
  const floatingRectHook = FLOATING_RECT_HOOK_FILES.has(normalized);
  const toolbarOverlay = TOOLBAR_OVERLAY_FILES.has(normalized);
  const fixedToolbar = FIXED_TOOLBAR_FILES.has(normalized);
  const floatingPopover = FLOATING_POPOVER_FILES.has(normalized);
  const suggestionHoverPill = SUGGESTION_HOVER_PILL_FILES.has(normalized);
  const linkInvariant = LINK_INVARIANT_FILES.has(normalized);
  const htmlExportCaller = HTML_EXPORT_CALLER_FILES.has(normalized);
  const discussion = DISCUSSION_FILES.has(normalized);
  const discussionShared = DISCUSSION_SHARED_FILES.has(normalized);
  const commentDraft = COMMENT_DRAFT_FILES.has(normalized);
  const commentComposer = COMMENT_COMPOSER_FILES.has(normalized);
  const zeroPlatejsComment = ZERO_PLATEJS_COMMENT_FILES.has(normalized);
  const commentCard = COMMENT_CARD_FILES.has(normalized);
  const discussionSuggestionCard =
    DISCUSSION_SUGGESTION_CARD_FILES.has(normalized);
  const discussionEntry = DISCUSSION_ENTRY_FILES.has(normalized);
  const discussionPopover = DISCUSSION_POPOVER_FILES.has(normalized);
  const floatingDiscussion = FLOATING_DISCUSSION_FILES.has(normalized);
  const lazyEditorKits = LAZY_EDITOR_KITS_FILES.has(normalized);
  const discussionPanel = DISCUSSION_PANEL_FILES.has(normalized);
  const toolbarAdapter = TOOLBAR_ADAPTER_FILES.has(normalized);
  const tooltipNoExitFade = TOOLTIP_NO_EXIT_FADE_FILES.has(normalized);
  const tooltipPointerEventsNone =
    TOOLTIP_POINTER_EVENTS_NONE_FILES.has(normalized);
  const blockMenu = BLOCK_MENU_FILES.has(normalized);
  const dnd = DND_FILES.has(normalized);
  const headingMenu = HEADING_MENU_FILES.has(normalized);
  const suggestionReviewBar = SUGGESTION_REVIEW_BAR_FILES.has(normalized);
  const suggestionReviewQueue = SUGGESTION_REVIEW_QUEUE_FILES.has(normalized);
  const suggestionDecisionCaller =
    SUGGESTION_DECISION_CALLER_FILES.has(normalized);
  const fixedToolbarBlock = FIXED_TOOLBAR_BLOCK_FILES.has(normalized);
  const twAnimateStylesheet = TW_ANIMATE_STYLESHEET_FILES.has(normalized);
  const suggestionReviewOwner = normalized.endsWith(
    SUGGESTION_REVIEW_OWNER_SUFFIX
  );

  const explicitTarget =
    registryBaseAdapter ||
    floatingToolbarYield ||
    uiSdkMenuPortal ||
    uiSdkTooltipPortal ||
    uiSdkFloatingPopup ||
    dropdownDisabledClose ||
    menuCloseFocus ||
    radixCloseFocus ||
    radixMenubar ||
    unifiedPortalOverlay ||
    floatingRectHook ||
    toolbarOverlay ||
    fixedToolbar ||
    floatingPopover ||
    suggestionHoverPill ||
    linkInvariant ||
    htmlExportCaller ||
    discussion ||
    discussionShared ||
    commentDraft ||
    commentComposer ||
    zeroPlatejsComment ||
    floatingDiscussion ||
    lazyEditorKits ||
    discussionPanel ||
    toolbarAdapter ||
    tooltipNoExitFade ||
    tooltipPointerEventsNone ||
    blockMenu ||
    dnd ||
    headingMenu ||
    suggestionReviewBar ||
    suggestionReviewQueue ||
    suggestionDecisionCaller ||
    fixedToolbarBlock;

  return {
    blockMenu,
    commentCard,
    commentComposer,
    commentDraft,
    discussion,
    discussionEntry,
    discussionPanel,
    discussionPopover,
    discussionShared,
    discussionSuggestionCard,
    dnd,
    dropdownDisabledClose,
    explicitTarget,
    fixedToolbar,
    fixedToolbarBlock,
    floatingDiscussion,
    floatingPopover,
    floatingRectHook,
    floatingToolbarYield,
    headingMenu,
    htmlExportCaller,
    isRadixBase: normalized.includes('/bases/radix/'),
    lazyEditorKits,
    linkInvariant,
    menuCloseFocus,
    radixCloseFocus,
    radixMenubar,
    registryBaseAdapter,
    registryEditorComponent,
    suggestionDecisionCaller,
    suggestionHoverPill,
    suggestionReviewBar,
    suggestionReviewOwner,
    suggestionReviewQueue,
    toolbarAdapter,
    toolbarOverlay,
    tooltipNoExitFade,
    tooltipPointerEventsNone,
    twAnimateStylesheet,
    uiSdkFloatingPopup,
    uiSdkMenuPortal,
    uiSdkTooltipPortal,
    unifiedPortalOverlay,
    zeroPlatejsComment,
  };
}

export function getFileRuleProfileKey(
  flags: FileRuleFlags,
  normalized: string
): string {
  const bits = Object.values(flags)
    .map((v) => (v ? '1' : '0'))
    .join('');
  return `${bits}:${path.basename(normalized)}`;
}

function resolveTemplateRelIfMonorepo(rootDir: string, rel: string): string {
  const m = rel.match(/^private-apps\/([^/]+)\/(.+)$/u);
  if (m && !m[2].startsWith('apps/web/')) {
    const webRel = `private-apps/${m[1]}/apps/web/${m[2]}`;
    if (fs.existsSync(path.join(rootDir, webRel))) return webRel;
  }
  return rel;
}

export function collectGuardedUiOverlayFiles(rootDir: string): string[] {
  const files: string[] = [];

  for (const relDir of [
    'apps/www/src/registry/components/editor',
    ...TEMPLATE_OVERRIDE_DIRS.map((dir) => `${dir}/components/editor`),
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

  const examplesDir = path.join(rootDir, 'apps/www/src/registry/examples');
  if (fs.existsSync(examplesDir)) {
    for (const entry of fs.readdirSync(examplesDir)) {
      if (
        entry.endsWith('.tsx') &&
        !entry.endsWith('.spec.tsx') &&
        !entry.endsWith('.test.tsx')
      ) {
        files.push(`apps/www/src/registry/examples/${entry}`);
      }
    }
  }

  const walkTsx = (absDir: string, relDir: string) => {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const nextAbs = path.join(absDir, entry.name);
      const nextRel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        walkTsx(nextAbs, nextRel);
      } else if (
        entry.name.endsWith('.tsx') &&
        !entry.name.endsWith('.spec.tsx') &&
        !entry.name.endsWith('.test.tsx')
      ) {
        files.push(nextRel);
      }
    }
  };

  walkTsx(
    path.join(rootDir, 'apps/www/src/registry/blocks'),
    'apps/www/src/registry/blocks'
  );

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
  pushIfExists(SUGGESTION_REVIEW_QUEUE_FILES);
  pushIfExists(UI_SDK_FLOATING_POPUP_FILES);

  return [...new Set(files)].toSorted((a, b) => a.localeCompare(b));
}
