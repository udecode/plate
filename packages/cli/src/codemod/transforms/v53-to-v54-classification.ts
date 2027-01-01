import {
  V53_TO_V54_SYMBOL_RENAMES,
  type V53SymbolRenameRule,
} from './v53-to-v54-symbol-renames';
import { V54_BETA_MODULE_MAP } from './v54-beta-moves';

export {
  AX_W11_REMOVED_EXPORTS,
  V53_PLATE_ROOT_PROPS,
  V53_REACT_SIGNAL_IMPORTS,
  V53_TO_V54_SYMBOL_RENAMES,
  V54_PLATE_ONLY_PROPS,
  type V53SymbolRenameRule,
} from './v53-to-v54-symbol-renames';
export { V54_BETA_EXPORT_NOTES, V54_BETA_MODULE_MAP } from './v54-beta-moves';

/**
 * Scoped `@platejs/*` packages that remain valid in v54 and are never
 * rewritten or removed from `package.json`.
 */
export const V54_KEPT_SCOPED_PACKAGES: ReadonlySet<string> = new Set([
  '@platejs/cli',
  '@platejs/playwright',
]);

export const V54_PLATEJS_TEST_EXPORTS: ReadonlySet<string> = new Set([
  'BROWSER_HANDLE_KEY',
  'BrowserHandle',
  'BrowserHandleElement',
  'BrowserHandleRead',
  'CRASH_CAPSULE_CAPACITY',
  'CrashCapsuleEvent',
  'CrashCapsuleEventKind',
  'CrashCapsuleModifier',
  'CrashCapsuleOptions',
  'CrashCapsuleV1',
  'EditorArbitrary',
  'EditorArbitraryOptions',
  'EditorArbitraryPropertyContext',
  'HyperscriptAttributes',
  'HyperscriptCreators',
  'HyperscriptEditorFixture',
  'HyperscriptShorthands',
  'PHYSICS_CHECK_IDS',
  'PhysicsCaretGeometry',
  'PhysicsCheckId',
  'PhysicsCheckOptions',
  'PhysicsCheckReport',
  'PhysicsViolation',
  'TestEditorFixture',
  'browserHandle',
  'createAnchor',
  'createCursor',
  'createDataTransfer',
  'createEditorArbitrary',
  'createEditorFixture',
  'createEditorFromFixture',
  'createElement',
  'createFocus',
  'createFragment',
  'createHyperscript',
  'createSelection',
  'createText',
  'elements',
  'getMockDOMHost',
  'jsx',
  'mockDOMHost',
  'MockDOMHostApi',
  'projectTestSelectionRange',
  'redactDocumentValue',
  'redactUnicodeClasses',
  'resolveTestSelection',
  'TestPath',
  'TestPoint',
  'TestRange',
  'TestTextSelection',
  'voidChildren',
]);

export const V54_PLAYWRIGHT_PUBLIC_EXPORTS: ReadonlySet<string> = new Set([
  'BROWSER_HANDLE_KEY',
  'BrowserClipboardTransport',
  'BrowserDOMPathOptions',
  'BrowserDisplayedSelectionSnapshot',
  'BrowserDoubleClickDragTextRangeOptions',
  'BrowserDragTextRangeOptions',
  'BrowserEditorHarness',
  'BrowserIllegalKernelTransition',
  'BrowserKernelCommand',
  'BrowserKernelCommandDefinition',
  'BrowserKernelEventFamily',
  'BrowserKernelEventFrame',
  'BrowserKernelInputIntent',
  'BrowserKernelMovementOwnershipTrace',
  'BrowserKernelOwnership',
  'BrowserKernelRepairPolicy',
  'BrowserKernelRepairRequest',
  'BrowserKernelSelectionChangeOrigin',
  'BrowserKernelSelectionPolicy',
  'BrowserKernelSelectionSource',
  'BrowserKernelSelectionSourceTransition',
  'BrowserKernelState',
  'BrowserKernelTargetOwner',
  'BrowserKernelTraceEntry',
  'BrowserKernelTraceExpectation',
  'BrowserKernelTransition',
  'BrowserNativeEventTraceAnomaly',
  'BrowserNativeEventTraceDOMDelta',
  'BrowserNativeEventTraceEntry',
  'BrowserNativeEventTraceNodeSnapshot',
  'BrowserNativeEventTraceOptions',
  'BrowserNativeEventTraceRect',
  'BrowserNativeEventTraceSelectionSnapshot',
  'BrowserNativeEventTraceSnapshot',
  'BrowserNativeEventTraceTargetRangeSnapshot',
  'BrowserNativeEventTraceTextNodeDelta',
  'BrowserNativeEventTraceTextNodeSnapshot',
  'BrowserNativeEventTraceType',
  'BrowserNativeSelectionSummary',
  'BrowserNumberBudget',
  'BrowserPageScreenshotOptions',
  'BrowserRawViewSelectionOwner',
  'BrowserRawViewSelectionPoint',
  'BrowserRawViewSelectionSnapshot',
  'BrowserRuntimeErrorRecorder',
  'BrowserSelectedShellSnapshot',
  'BrowserSelectionContractExpectation',
  'BrowserSelectionShellsSnapshot',
  'BrowserShellSummary',
  'BrowserTestOptions',
  'BrowserTextOffsetClickOptions',
  'BrowserTextPathRangeClickOptions',
  'BrowserTraceEntry',
  'BrowserViewSelectionSnapshot',
  'BrowserZeroWidthNodeShape',
  'CaretVisibilitySnapshot',
  'ClipboardPayloadSnapshot',
  'CollapsedModelDOMSelectionExpectation',
  'DEFAULT_RUNTIME_ERROR_PATTERNS',
  'DOMSelectionLocationSnapshot',
  'DOMSelectionSnapshot',
  'DOMSelectionSnapshotExpectation',
  'EditorSnapshot',
  'EditorSurfaceOptions',
  'FocusOwnerSnapshot',
  'HtmlNormalizationOptions',
  'OffsetExpectation',
  'PlaceholderShape',
  'RangeAnchorAssociation',
  'ReadyOptions',
  'RenderedBlockDOMShapeSnapshot',
  'RenderedDOMShapeExpectation',
  'SelectionAnchorHandle',
  'SelectionCaptureOptions',
  'SelectionPoint',
  'SelectionRectSnapshot',
  'SelectionSnapshot',
  'SelectionSnapshotExpectation',
  'assertBrowserCaretVisibleInScrollableParent',
  'assertBrowserKernelTraceEntry',
  'assertBrowserSelectionContract',
  'assertNoIllegalKernelTransitions',
  'attachBrowserJsonArtifact',
  'attachBrowserSelectionScreenshot',
  'attachPageScreenshot',
  'createBrowserEditorHarness',
  'expect',
  'findBrowserKernelTraceEntry',
  'getBrowserEditable',
  'getIllegalKernelTransitions',
  'locateBrowserBlock',
  'locateBrowserText',
  'matchesBrowserKernelTrace',
  'recordBrowserRuntimeErrors',
  'resetBrowserNativeEventTrace',
  'startBrowserNativeEventTrace',
  'stopBrowserNativeEventTrace',
  'takeBrowserNativeEventTrace',
  'takeDOMSelectionSnapshot',
  'takeDisplayedSelectionSnapshotForRoot',
  'takeSelectionSnapshot',
  'test',
  'withExclusiveClipboardAccess',
]);

/**
 * Direct module-specifier consolidation from v53 `@platejs/*` packages and
 * moved v54 beta paths to v54 `platejs` entrypoints.
 */
export const V53_TO_V54_MODULE_MAP: Readonly<Record<string, string>> = {
  ...V54_BETA_MODULE_MAP,
  '@platejs/ai': 'platejs/ai',
  '@platejs/ai/react': 'platejs/ai/react',
  '@platejs/basic-nodes': 'platejs',
  '@platejs/basic-nodes/react': 'platejs/react',
  '@platejs/basic-styles': 'platejs',
  '@platejs/basic-styles/react': 'platejs/react',
  '@platejs/callout': 'platejs',
  '@platejs/callout/react': 'platejs',
  '@platejs/code-block': 'platejs',
  '@platejs/code-block/react': 'platejs/react',
  '@platejs/combobox/react': 'platejs/react',
  '@platejs/comment': 'platejs/comments',
  '@platejs/comment/react': 'platejs/comments/react',
  '@platejs/core': 'platejs',
  '@platejs/core/react': 'platejs/react',
  '@platejs/core/static': 'platejs/static',
  '@platejs/date': 'platejs',
  '@platejs/date/react': 'platejs',
  '@platejs/diff': 'platejs/diff',
  '@platejs/docx': 'platejs/docx/paste',
  '@platejs/excalidraw': 'platejs/board',
  '@platejs/excalidraw/react': 'platejs/board/react',
  '@platejs/find-replace': 'platejs',
  '@platejs/footnote': 'platejs',
  '@platejs/footnote/react': 'platejs/react',
  '@platejs/indent': 'platejs',
  '@platejs/indent/react': 'platejs/react',
  '@platejs/layout': 'platejs',
  '@platejs/layout/react': 'platejs',
  '@platejs/link': 'platejs',
  '@platejs/link/react': 'platejs/react',
  '@platejs/list': 'platejs',
  '@platejs/list/react': 'platejs/react',
  '@platejs/markdown': 'platejs/markdown',
  '@platejs/math': 'platejs',
  '@platejs/math/react': 'platejs',
  '@platejs/media': 'platejs/media',
  '@platejs/media/react': 'platejs/media',
  '@platejs/mention': 'platejs',
  '@platejs/mention/react': 'platejs',
  '@platejs/resizable': 'platejs/react',
  '@platejs/slate': 'platejs',
  '@platejs/suggestion': 'platejs/authored',
  '@platejs/suggestion/react': 'platejs/authored/react',
  '@platejs/tabbable': 'platejs/react',
  '@platejs/tabbable/react': 'platejs/react',
  '@platejs/table': 'platejs/table',
  '@platejs/table/react': 'platejs/table/react',
  '@platejs/test-utils': 'platejs/test',
  '@platejs/toc': 'platejs',
  '@platejs/toc/react': 'platejs/react',
  '@platejs/toggle': 'platejs',
  '@platejs/toggle/react': 'platejs',
  '@platejs/utils': 'platejs',
  '@platejs/utils/react': 'platejs/react',
  '@platejs/yjs': 'platejs/sync',
  '@platejs/yjs/react': 'platejs/sync/react',
};

/**
 * Legacy v53 packages that moved to copied Plate UI registry kits or built-in
 * runtime capabilities and require manual migration instead of silent import
 * rewriting.
 */
export const V53_TO_V54_MANUAL_MODULES: Readonly<Record<string, string>> = {
  '@platejs/autoformat':
    'Replaced by built-in plugin inputRules and the copied @plate/autoformat kit (`npx shadcn@latest add @plate/autoformat`).',
  '@platejs/caption':
    'Media elements now store caption inline content in `children` directly; install `@plate/caption` for caption UI.',
  '@platejs/caption/react':
    'Media elements now store caption inline content in `children` directly; install `@plate/caption` for caption UI.',
  '@platejs/code-drawing':
    'Replaced by `platejs/code-block/codemirror` or copied `@plate/code-block` UI.',
  '@platejs/code-drawing/react':
    'Replaced by `platejs/code-block/codemirror` or copied `@plate/code-block` UI.',
  '@platejs/combobox':
    'Import `useCombobox` from `platejs/react` and install `@plate/inline-combobox` for combobox UI.',
  '@platejs/csv':
    'CSV parsing is no longer a standalone package; import tabular content via `platejs/table` or your app parser.',
  '@platejs/cursor':
    'Remote cursor overlays moved to `platejs/sync/react` (`useSyncRemoteCursor*`) and `@plate/remote-cursor-overlay`.',
  '@platejs/dnd':
    'Import `DndPlugin` from `platejs/dnd` (or `platejs/dnd/react`) and install `@plate/dnd` (`npx shadcn@latest add @plate/dnd`) for drag handles and `DndKit`.',
  '@platejs/docx-io':
    'Import `importDocx` and `exportDocx` from `platejs/docx` (and install `@plate/docx-export` for UI export helpers); `DocxExportPlugin` was removed.',
  '@platejs/emoji':
    'Emoji moved to copied UI; run `npx shadcn@latest add @plate/emoji`.',
  '@platejs/emoji/react':
    'Emoji moved to copied UI; run `npx shadcn@latest add @plate/emoji`.',
  '@platejs/floating':
    'Floating positioning moved into copied UI kits (`@plate/floating-toolbar`, `@plate/link`).',
  '@platejs/juice':
    'HTML inlining is no longer a `@platejs/*` package; use `platejs/html` for HTML serialization.',
  '@platejs/list-classic':
    'Classic nested lists were replaced by the unified `ListPlugin` from `platejs`.',
  '@platejs/list-classic/react':
    'Classic nested lists were replaced by the unified `ListPlugin` from `platejs/react`.',
  '@platejs/selection':
    'Block selection moved to built-in `NodeSelection` in `platejs/react` and `@plate/block-menu`.',
  '@platejs/selection/react':
    'Block selection moved to built-in `NodeSelection` in `platejs/react` and `@plate/block-menu`.',
  '@platejs/slash-command':
    'Slash command moved to copied UI; run `npx shadcn@latest add @plate/slash` (`SlashKit`).',
  '@platejs/slash-command/react':
    'Slash command moved to copied UI; run `npx shadcn@latest add @plate/slash` (`SlashKit`).',
  '@platejs/tag':
    'Tag chips moved to copied UI; run `npx shadcn@latest add @plate/select-editor`.',
  '@platejs/tag/react':
    'Tag chips moved to copied UI; run `npx shadcn@latest add @plate/select-editor`.',
};

/**
 * Direct 1:1 v53 -> v54 element `type` renames rewritten on element literals
 * (`{ type: 'p', children: [...] }`).
 */
export const V53_TO_V54_ELEMENT_TYPE_RENAMES: Readonly<Record<string, string>> =
  {
    a: 'link',
    code_block: 'codeBlock',
    column_group: 'columnGroup',
    hr: 'horizontalRule',
    inline_equation: 'inlineEquation',
    p: 'paragraph',
    td: 'tableCell',
    tr: 'tableRow',
  };

/**
 * Structural element types that cannot be renamed in place without changing
 * child shape or properties; emit actionable diagnostics pointing to
 * `migrateV54` from `platejs/migrations`.
 */
export const V53_STRUCTURAL_ELEMENT_DIAGNOSTICS: Readonly<
  Record<string, string>
> = {
  code_line:
    'v54 codeBlock stores code in one newline-delimited text child instead of code_line elements; migrate stored documents with migrateV54 from platejs/migrations.',
  img: 'v54 renamed element type "img" to "image" and stores caption inline nodes in children; update the literal or run migrateV54 from platejs/migrations.',
  media_embed:
    'v54 renamed element type "media_embed" to "mediaEmbed" and stores caption inline nodes in children; update the literal or run migrateV54 from platejs/migrations.',
};

export const resolveSymbolRename = (
  mod: string,
  importedName: string
): V53SymbolRenameRule | undefined => {
  const mappedModule = V53_TO_V54_MODULE_MAP[mod];
  let rule =
    V53_TO_V54_SYMBOL_RENAMES[`${mod}#${importedName}`] ??
    (mappedModule
      ? V53_TO_V54_SYMBOL_RENAMES[`${mappedModule}#${importedName}`]
      : undefined);
  if (rule) {
    const chained =
      V53_TO_V54_SYMBOL_RENAMES[`${rule.targetModule}#${rule.targetName}`];
    if (
      chained &&
      (chained.targetModule !== rule.targetModule ||
        chained.targetName !== rule.targetName)
    ) {
      rule = {
        ...chained,
        diagnostic: rule.diagnostic ?? chained.diagnostic,
        isTypeOnly: rule.isTypeOnly || chained.isTypeOnly,
      };
    }
  }
  return rule;
};

export const V53_TO_V54_CLASSIFICATION = {
  elementTypeRenames: V53_TO_V54_ELEMENT_TYPE_RENAMES,
  keptScopedPackages: V54_KEPT_SCOPED_PACKAGES,
  manualModules: V53_TO_V54_MANUAL_MODULES,
  moduleMap: V53_TO_V54_MODULE_MAP,
  structuralElementDiagnostics: V53_STRUCTURAL_ELEMENT_DIAGNOSTICS,
  symbolRenames: V53_TO_V54_SYMBOL_RENAMES,
} as const;
