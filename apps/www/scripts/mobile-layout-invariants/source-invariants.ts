import fs from 'node:fs';
import path from 'node:path';

import {
  hasClassToken,
  lineOf,
  scanMobileSourceFacts,
} from './source-invariants-ast';
import {
  INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS,
  INLINE_PREVIEW_MAX_HEIGHT_PX,
  type MobileLayoutViolation,
  PURE_PAGINATION_WRAPPER_FILES,
} from './types';

export const checkMobileSourceInvariants = (
  filePath: string,
  sourceText: string
): MobileLayoutViolation[] => {
  const facts = scanMobileSourceFacts(filePath, sourceText);
  const { normalized, sourceFile, joinedStrings } = facts;
  const violations: MobileLayoutViolation[] = [];

  if (
    facts.mountsPagedSurface &&
    !PURE_PAGINATION_WRAPPER_FILES.has(normalized) &&
    normalized !==
      'private-apps/paper/src/components/editor/plate-provider.tsx' &&
    !facts.hasFitWiring &&
    facts.firstPagedNode
  ) {
    const isDemoOrRegistry =
      normalized.startsWith('apps/www/src/registry/') ||
      normalized.startsWith('private-apps/paper/src/');
    if (isDemoOrRegistry) {
      violations.push({
        caseId: `paged-surface-fit:${normalized}`,
        detail: `Paged surface mounts PaginationPlugin/PaginationContent without narrow-viewport fit-to-width scaling.`,
        file: normalized,
        fix: 'Wrap the Paged editor surface with fit-to-width scaling (PaperPagedCanvas / resolvePagedFitLayout / resolveZoomStyles) exposing data-page-zoom or data-editor-zoom.',
        law: 'PAGED-SURFACE-FIT-REQUIRED',
        line: lineOf(sourceFile, facts.firstPagedNode),
      });
    }
  }

  if (normalized === 'apps/www/src/components/ui/alert.tsx') {
    const required = [
      'min-w-0',
      'grid-cols-[minmax(0,1fr)]',
      '*:max-w-full',
      '[&>div]:justify-self-stretch',
    ];
    const missing = required.filter(
      (token) => !hasClassToken(facts.alertDescClass, token)
    );
    if (!facts.alertDescNode || missing.length > 0) {
      violations.push({
        caseId: 'callout-command-clamp:alert-description',
        detail: `AlertDescription is missing narrow-viewport grid clamp classes: ${missing.join(', ') || 'missing alert-description slot'}.`,
        file: normalized,
        fix: 'Keep min-w-0 grid-cols-[minmax(0,1fr)] *:max-w-full [&>div]:justify-self-stretch on AlertDescription so rehype-pretty-code command blocks stay clamped at 390px.',
        law: 'CALLOUT-COMMAND-NARROW-CLAMP',
        line: facts.alertDescNode ? lineOf(sourceFile, facts.alertDescNode) : 1,
      });
    }
  }

  if (normalized === 'apps/www/src/components/code-block-command.tsx') {
    const hasRightClearance =
      hasClassToken(joinedStrings, 'pr-10') ||
      hasClassToken(joinedStrings, 'pe-10');
    const hasScroll =
      hasClassToken(joinedStrings, 'min-w-0') &&
      hasClassToken(joinedStrings, 'overflow-x-auto');
    if (!hasRightClearance || !hasScroll) {
      violations.push({
        caseId: 'callout-command-clamp:code-block-command',
        detail: `CodeBlockCommand is missing mobile clearance or internal horizontal scroll (rightClearance=${String(hasRightClearance)}, scroll=${String(hasScroll)}).`,
        file: normalized,
        fix: 'Keep pr-10/pe-10 copy-button clearance and min-w-0 overflow-x-auto on CodeBlockCommand tabs and code scroller.',
        law: 'CALLOUT-COMMAND-NARROW-CLAMP',
        line: 1,
      });
    }
  }

  if (normalized === 'apps/www/src/registry/components/editor/ink-dock.tsx') {
    const required = ['max-w-full', 'min-w-0', 'overflow-x-auto'];
    const missing = required.filter(
      (token) => !hasClassToken(facts.inkDockClass, token)
    );
    const hasStaleClearance = hasClassToken(joinedStrings, 'max-sm:pe-16');
    if (!facts.inkDockNode || missing.length > 0 || hasStaleClearance) {
      violations.push({
        caseId: 'ink-dock-mobile-bounds:ink-dock',
        detail: `InkDock violated 390px bounds (missing=[${missing.join(', ')}], staleMaxSmPe16=${String(hasStaleClearance)}).`,
        file: normalized,
        fix: 'Keep max-w-full min-w-0 overflow-x-auto on [data-ink-dock] and omit max-sm:pe-16 clearance.',
        law: 'INK-DOCK-MOBILE-BOUNDS',
        line: facts.inkDockNode ? lineOf(sourceFile, facts.inkDockNode) : 1,
      });
    }
  }

  if (
    (normalized ===
      'apps/www/src/registry/examples/markdown-streaming-demo.tsx' ||
      normalized === 'apps/www/src/registry/examples/pagination-demo.tsx' ||
      normalized ===
        'apps/www/src/components/demo-hosts/pagination-host.tsx') &&
    (!facts.hasWrapOrScrollToolbar || facts.hasForbiddenP20)
  ) {
    violations.push({
      caseId: `demo-toolbar-narrow-fit:${path.basename(normalized)}`,
      detail: `Demo workspace lacks wrapping/scrollable toolbar or uses wide fixed p-20 padding (wrapOrScroll=${String(facts.hasWrapOrScrollToolbar)}, hasP20=${String(facts.hasForbiddenP20)}).`,
      file: normalized,
      fix: 'Keep demo toolbars wrapping (flex-wrap) or internally scrollable (overflow-x-auto) and avoid fixed p-20 outer padding.',
      law: 'DEMO-TOOLBAR-NARROW-FIT',
      line: facts.forbiddenP20Node
        ? lineOf(sourceFile, facts.forbiddenP20Node)
        : 1,
    });
  }

  const oversizedPreviewHeight = facts.oversizedPreviewHeights[0];
  if (
    oversizedPreviewHeight &&
    (INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS.has(normalized) ||
      facts.mountsPagedSurface)
  ) {
    violations.push({
      caseId: `docs-preview-height-fit:${path.basename(normalized)}`,
      detail: `Demo declares ${oversizedPreviewHeight.token} (${oversizedPreviewHeight.px}px), exceeding InlineBlockViewerView's ${INLINE_PREVIEW_MAX_HEIGHT_PX}px cap and creating a nested scrollbar that scrolls its toolbar out of view.`,
      file: normalized,
      fix: `Keep workspace demo root height <= h-[${INLINE_PREVIEW_MAX_HEIGHT_PX}px] (with max-h-full for shorter explicit ComponentPreview heights) so the demo toolbar stays pinned.`,
      law: 'DOCS-PREVIEW-HEIGHT-FIT',
      line: lineOf(sourceFile, oversizedPreviewHeight.node),
    });
  }

  if (
    normalized ===
      'private-apps/paper/src/components/status-bar/docs-status-bar.tsx' &&
    !facts.callsResolveEffectiveDomZoom
  ) {
    violations.push({
      caseId: 'paper-status-bar-effective-zoom:docs-status-bar',
      detail:
        'DocsStatusBar computes page offsets from raw app zoom instead of reading fitted DOM page geometry via usePageBox or resolveEffectiveDomZoom.',
      file: normalized,
      fix: 'Read visible page geometry via usePageBox or resolve effective zoom from [data-editor-zoom] with resolveEffectiveDomZoom so 390px fitted Paged sheets report accurate page numbers.',
      law: 'PAPER-STATUS-BAR-EFFECTIVE-ZOOM',
      line: 1,
    });
  }

  if (normalized.endsWith('/floating-toolbar.tsx')) {
    const hasTouchPanX = hasClassToken(
      facts.keyboardToolbarClass,
      'touch-pan-x'
    );
    const hasOverscrollIsolation =
      hasClassToken(facts.keyboardToolbarClass, 'overscroll-none') ||
      hasClassToken(facts.keyboardToolbarClass, 'overscroll-contain');
    if (
      !facts.keyboardToolbarNode ||
      !hasTouchPanX ||
      !hasOverscrollIsolation
    ) {
      violations.push({
        caseId: `keyboard-toolbar-touch-isolation:${normalized}`,
        detail: `KeyboardToolbar lacks horizontal touch/overscroll isolation (touch-pan-x=${String(hasTouchPanX)}, overscroll=${String(hasOverscrollIsolation)}).`,
        file: normalized,
        fix: 'Add `touch-pan-x overscroll-none` to <Toolbar data-slot="keyboard-toolbar"> so horizontal swipes cannot scroll-chain vertically into the page (plate-private#407).',
        law: 'KEYBOARD-TOOLBAR-TOUCH-ISOLATION',
        line: facts.keyboardToolbarNode
          ? lineOf(sourceFile, facts.keyboardToolbarNode)
          : 1,
      });
    }
  }

  if (normalized.endsWith('/floating-toolbar-buttons.tsx')) {
    const hasTouchPanX = hasClassToken(
      facts.mobileToolbarScrollerClass,
      'touch-pan-x'
    );
    const hasOverscrollIsolation =
      hasClassToken(facts.mobileToolbarScrollerClass, 'overscroll-none') ||
      hasClassToken(facts.mobileToolbarScrollerClass, 'overscroll-contain') ||
      hasClassToken(facts.mobileToolbarScrollerClass, 'overscroll-x-contain');
    if (
      !facts.mobileToolbarScrollerNode ||
      !hasTouchPanX ||
      !hasOverscrollIsolation
    ) {
      violations.push({
        caseId: `keyboard-toolbar-touch-isolation:${normalized}`,
        detail: `MobileKeyboardToolbarButtons horizontal scroller lacks touch/overscroll isolation (touch-pan-x=${String(hasTouchPanX)}, overscroll=${String(hasOverscrollIsolation)}).`,
        file: normalized,
        fix: 'Add `touch-pan-x overscroll-none` to the horizontal scroll container in MobileKeyboardToolbarButtons (plate-private#407).',
        law: 'KEYBOARD-TOOLBAR-TOUCH-ISOLATION',
        line: facts.mobileToolbarScrollerNode
          ? lineOf(sourceFile, facts.mobileToolbarScrollerNode)
          : 1,
      });
    }
    if (!facts.moreMenuHasKeyboardShortcutGuard) {
      violations.push({
        caseId: `keyboard-menu-mobile-fit:more-menu:${normalized}`,
        detail:
          'FloatingMoreToolbarButton renders desktop shortcut labels unconditionally inside KeyboardToolbar.',
        file: normalized,
        fix: 'Read useIsKeyboardToolbar() in FloatingMoreToolbarButton and hide desktop DropdownMenuShortcut labels on touch keyboard toolbars (plate-private#507).',
        law: 'KEYBOARD-MENU-MOBILE-FIT',
        line: 1,
      });
    }
  }

  if (normalized.endsWith('/turn-into-toolbar-button.tsx')) {
    const hasNarrowFixedWidth = hasClassToken(
      facts.turnIntoContentClass,
      'w-[204px]'
    );
    const hasNowrap =
      joinedStrings.includes('whitespace-nowrap') ||
      facts.turnIntoContentClass.includes('whitespace-nowrap');
    if (
      !facts.turnIntoContentNode ||
      hasNarrowFixedWidth ||
      !hasNowrap ||
      !facts.hasTurnIntoKeyboardHook ||
      !facts.hasTurnIntoShortcutGuard
    ) {
      violations.push({
        caseId: `keyboard-menu-mobile-fit:turn-into:${normalized}`,
        detail: `TurnIntoToolbarButton violates single-line/mobile shortcut fit (fixed204=${String(hasNarrowFixedWidth)}, nowrap=${String(hasNowrap)}, hook=${String(facts.hasTurnIntoKeyboardHook)}, shortcutGuard=${String(facts.hasTurnIntoShortcutGuard)}).`,
        file: normalized,
        fix: 'Replace fixed w-[204px] with min-w-[204px] w-max max-w-[calc(100vw-16px)], add whitespace-nowrap to items/shortcuts, and hide desktop DropdownMenuShortcut when useIsKeyboardToolbar() is true (plate-private#507).',
        law: 'KEYBOARD-MENU-MOBILE-FIT',
        line: facts.turnIntoContentNode
          ? lineOf(sourceFile, facts.turnIntoContentNode)
          : 1,
      });
    }
  }

  if (
    normalized.endsWith('/font-color-toolbar-button.tsx') &&
    (!facts.textColorContentNode ||
      !facts.textColorHasKeyboardSide ||
      !facts.textColorHasMaxHeight)
  ) {
    violations.push({
      caseId: `keyboard-menu-mobile-fit:text-color:${normalized}`,
      detail: `TextColorToolbarButton lacks keyboard-toolbar upward side/max-height clamping (side=${String(facts.textColorHasKeyboardSide)}, maxHeight=${String(facts.textColorHasMaxHeight)}).`,
      file: normalized,
      fix: 'Resolve side="top" when useIsKeyboardToolbar() is true and clamp max-height to --keyboard-toolbar-menu-max-height with overflow-y-auto (plate-private#518).',
      law: 'KEYBOARD-MENU-MOBILE-FIT',
      line: facts.textColorContentNode
        ? lineOf(sourceFile, facts.textColorContentNode)
        : 1,
    });
  }

  if (
    normalized.endsWith('/bases/ui-sdk/dropdown-menu.tsx') ||
    normalized.endsWith('/components/editor/dropdown-menu.tsx')
  ) {
    const hasNoFlipAttr =
      joinedStrings.includes('data-no-flip') ||
      sourceFile.getText().includes('data-no-flip');
    const hasKeyboardSide =
      sourceFile.getText().includes('useIsKeyboardToolbar') &&
      sourceFile.getText().includes('useKeyboardToolbarMenuSide');
    if (!hasNoFlipAttr || !hasKeyboardSide) {
      violations.push({
        caseId: `keyboard-menu-mobile-fit:dropdown-no-flip:${normalized}`,
        detail: `Editor DropdownMenuContent lacks KeyboardToolbar upward anti-flip lock (hasNoFlipAttr=${String(hasNoFlipAttr)}, hasKeyboardSide=${String(hasKeyboardSide)}).`,
        file: normalized,
        fix: 'Lock side="top" menus inside KeyboardToolbar with data-no-flip in editor DropdownMenuContent so menus never flip behind the soft keyboard (plate-private#661).',
        law: 'KEYBOARD-MENU-MOBILE-FIT',
        line: 1,
      });
    }
  }

  if (
    normalized.endsWith('/row-peek.tsx') &&
    (!facts.rowPeekBlursActiveEditable || !facts.rowPeekClearsSelection)
  ) {
    violations.push({
      caseId: `row-peek-blur-on-open:${normalized}`,
      detail: `RowPeekProvider.open() does not synchronously blur active editable focus and clear stale selection (blur=${String(facts.rowPeekBlursActiveEditable)}, clearSelection=${String(facts.rowPeekClearsSelection)}).`,
      file: normalized,
      fix: 'Before navigating to ?p=rowId in RowPeekProvider.open(), blur document.activeElement if editable/focused and call window.getSelection()?.removeAllRanges() so mobile row drawers open in a non-editing reading state (plate-private#508).',
      law: 'ROW-PEEK-BLUR-ON-OPEN',
      line: 1,
    });
  }

  return violations;
};

const walkTsxFiles = (rootDir: string, relDir: string, out: string[]): void => {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return;

  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walkTsxFiles(rootDir, rel, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.tsx') &&
      !entry.name.endsWith('.spec.tsx') &&
      !entry.name.endsWith('.test.tsx')
    ) {
      out.push(rel);
    }
  }
};

export const collectGuardedMobileFiles = (rootDir: string): string[] => {
  const files = new Set<string>([
    'apps/www/src/components/ui/alert.tsx',
    'apps/www/src/components/code-block-command.tsx',
    'apps/www/src/components/demo-hosts/pagination-host.tsx',
    'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
    'apps/www/src/registry/components/editor/editor-static.tsx',
    'apps/www/src/registry/components/editor/floating-toolbar.tsx',
    'apps/www/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/ink-dock.tsx',
    'apps/www/src/registry/components/editor/page-chrome.tsx',
    'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'apps/www/src/registry/examples/agent-skills-tasks-demo.tsx',
    'apps/www/src/registry/examples/document-tabs-demo.tsx',
    'apps/www/src/registry/examples/docx-demo.tsx',
    'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
    'apps/www/src/registry/examples/pagination-demo.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/dropdown-menu.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/floating-toolbar.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/font-color-toolbar-button.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'private-apps/space/apps/web/src/components/row-peek/row-peek.tsx',
    'private-apps/paper/src/registry/components/editor/dropdown-menu.tsx',
    'private-apps/paper/src/registry/components/editor/floating-toolbar.tsx',
    'private-apps/paper/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'private-apps/paper/src/registry/components/editor/font-color-toolbar-button.tsx',
    'private-apps/paper/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'private-apps/agent/src/registry/components/editor/dropdown-menu.tsx',
    'private-apps/agent/src/registry/components/editor/floating-toolbar.tsx',
    'private-apps/agent/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'private-apps/agent/src/registry/components/editor/font-color-toolbar-button.tsx',
    'private-apps/agent/src/registry/components/editor/turn-into-toolbar-button.tsx',
  ]);

  const scanned: string[] = [];
  walkTsxFiles(rootDir, 'apps/www/src/registry', scanned);
  walkTsxFiles(rootDir, 'private-apps/paper/src', scanned);

  for (const rel of scanned) {
    if (files.has(rel)) continue;
    const text = fs.readFileSync(path.join(rootDir, rel), 'utf-8');
    if (
      text.includes('PaginationContent') ||
      text.includes('PaginationSurface') ||
      text.includes('PaginationPlugin.configure')
    ) {
      files.add(rel);
    }
  }

  const paperStatusBar =
    'private-apps/paper/src/components/status-bar/docs-status-bar.tsx';
  if (fs.existsSync(path.join(rootDir, paperStatusBar))) {
    files.add(paperStatusBar);
  }

  return [...files]
    .filter((rel) => fs.existsSync(path.join(rootDir, rel)))
    .toSorted((a, b) => a.localeCompare(b));
};
