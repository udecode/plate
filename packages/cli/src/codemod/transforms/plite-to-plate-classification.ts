export const PLITE_TO_PLATE_MODULE_MAP: Readonly<Record<string, string>> = {
  plitejs: 'platejs',
  'plitejs/authored': 'platejs/authored',
  'plitejs/dom': 'platejs/dom',
  'plitejs/history': 'platejs/history',
  'plitejs/pagination': 'platejs/pagination',
  'plitejs/pagination/react': 'platejs/pagination/react',
  'plitejs/react': 'platejs/react',
  'plitejs/react/virtualized': 'platejs/react/virtualized',
  'plitejs/sync': 'platejs/sync',
  'plitejs/sync/cloudflare': 'platejs/sync/cloudflare',
  'plitejs/sync/local': 'platejs/sync/local',
  'plitejs/sync/postgres': 'platejs/sync/postgres',
  'plitejs/sync/react': 'platejs/sync/react',
  'plitejs/sync/server': 'platejs/sync/server',
};

export type SpecifierRenameRule = Readonly<{
  isTypeOnly?: boolean;
  targetModule: string;
  targetName: string;
}>;

/**
 * Direct 1:1 symbol renames across Plite -> Plate entrypoints.
 * Key format: `${sourceModule}#${importedName}`.
 */
export const PLITE_TO_PLATE_SYMBOL_RENAMES: Readonly<
  Record<string, SpecifierRenameRule>
> = {
  'plitejs#PluginSlot': {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'PluginCompartment',
  },
  'plitejs#PluginSlotLike': {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'PluginCompartment',
  },
  'plitejs#PluginSlotValue': {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'PluginCompartmentValue',
  },
  'plitejs#definePluginSlot': {
    targetModule: 'platejs',
    targetName: 'definePluginCompartment',
  },
  'plitejs/react#Editable': {
    targetModule: 'platejs/react',
    targetName: 'EditorContent',
  },
  'plitejs/react#EditableProps': {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorContentProps',
  },
  'plitejs/react#EditorSelectorOptions': {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'UseEditorSelectorOptions',
  },
  'plitejs/react#ReactPlugin': {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'RuntimeReactPlugin',
  },
  'plitejs/react#useEditorContext': {
    targetModule: 'platejs/react',
    targetName: 'useEditor',
  },
  'plitejs/react#useOptionalEditorContext': {
    targetModule: 'platejs/react',
    targetName: 'useOptionalEditor',
  },
};

/**
 * Verified 1:1 `DOMEditor.<method>(editor, ...args)` -> `editor.api.dom.<method>(...args)` allowlist.
 * Excludes `androidPendingDiffs` and `androidScheduleFlush` (not on `editor.api.dom`).
 */
export const SAFE_DOM_EDITOR_METHODS = new Set([
  'blur',
  'deselect',
  'editable',
  'focus',
  'hasDOMNode',
  'hasEditableTarget',
  'hasSelectableTarget',
  'hasTarget',
  'isComposing',
  'isFocused',
  'isTargetInsideNonReadonlyVoid',
  'resolveDOMNode',
  'resolveDOMPoint',
  'resolveDOMRange',
  'resolveDocumentOrShadowRoot',
  'resolveEventRange',
  'resolveNode',
  'resolvePoint',
  'resolveRange',
  'resolveRangeRect',
  'resolveWindow',
  'root',
  'scroll',
  'scrollIntoView',
]);

/**
 * Verified 1:1 `DOMEditor.clipboard.<method>(editor, ...args)` -> `editor.api.dom.clipboard.<method>(...args)` allowlist.
 */
export const SAFE_DOM_EDITOR_CLIPBOARD_METHODS = new Set([
  'cut',
  'insertData',
  'readSlice',
  'writeSelection',
  'writeSlice',
]);

/**
 * Symbols rewritten by AST passes (may be removed from imports once all call sites are rewritten).
 */
export const AST_REWRITTEN_SYMBOLS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  'plitejs/authored': {
    authored: 'Rewritten to AuthoredPlugin + userId when options are static.',
    authoredRecords:
      'Dropped when the same editor installs AuthoredPlugin (which depends on authoredRecords).',
  },
  'plitejs/dom': {
    DOMEditor:
      'Safe 1:1 calls rewritten to editor.api.dom.<method>(...); unsupported or unbound uses diagnosed.',
    dom: 'Hoisted to clipboardFormatKey on plitejs/react constructors when options are static.',
  },
  'plitejs/history': {
    HistoryOptions: 'Rewritten to Partial<HistoryPluginState> from platejs.',
    history:
      'Bare history() dropped (Plate installs HistoryPlugin by default); static options rewritten to HistoryPlugin.configure(...).',
  },
};

/**
 * Plite exports that have no 1:1 Plate export and stay on `plitejs/*` with a manual diagnostic.
 * Key format: `${sourceModule}#${importedName}`.
 */
export const PLITE_ONLY_DIAGNOSTICS: Readonly<Record<string, string>> = {
  'plitejs/authored#AuthoredPlugin':
    'AuthoredPlugin in platejs/authored is a runtime plugin value; use typeof AuthoredPlugin for its type.',
  'plitejs/dom#DOMCoverageBoundary':
    'DOMCoverage types are Plite-only; use EditableDOMCoverageBoundaryProps from platejs/react.',
  'plitejs/dom#DOMCoverageBoundaryAnchor':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageBoundaryState':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageCopyPolicy':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageMaterializeRangeRole':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageMaterializeReason':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoveragePathRange':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageReason':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageRuntimeRange':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMCoverageSelectionPolicy':
    'DOMCoverage types are Plite-only and not re-exported by platejs/dom.',
  'plitejs/dom#DOMEditorOptions':
    'Pass clipboardFormatKey directly on platejs/react createEditor/useCreateEditor options.',
  'plitejs/dom#DOMClipboardInsertDataHandler':
    'DOMClipboardInsertDataHandler was removed from plitejs/dom and has no platejs/dom export.',
  'plitejs/dom#DOMEditorClipboardCapability':
    'DOMEditorClipboardCapability was merged into DOMClipboardApi; import DOMClipboardApi instead.',
  'plitejs/dom#DOMFragmentDataHtml':
    'DOMFragmentDataHtml is internal to plitejs/dom and has no platejs/dom export.',
  'plitejs/dom#DOMFragmentDataPayload':
    'DOMFragmentDataPayload is internal to plitejs/dom and has no platejs/dom export.',
  'plitejs/dom#DataTransferFormatPhase':
    'DataTransferFormatPhase was removed from plitejs/dom and has no platejs/dom export.',
  'plitejs/dom#getDOMClipboardFormatKey':
    'getDOMClipboardFormatKey is internal to plitejs/dom and has no platejs/dom export.',
  'plitejs/dom#isPlainTextOnlyPaste':
    'isPlainTextOnlyPaste is internal to plitejs/dom and has no platejs/dom export.',
  'plitejs/dom#writeDOMFragmentData':
    'writeDOMFragmentData is internal to plitejs/dom; use editor.api.dom.clipboard.writeSlice or writeDataTransferFragment.',
  'plitejs/dom#writeDOMRangeData':
    'writeDOMRangeData is internal to plitejs/dom; use editor.api.dom.clipboard.writeSelection.',
  'plitejs/dom#DOMPlugin':
    'Plate installs DOM support automatically in platejs/react; remove DOMPlugin references.',
  'plitejs/dom#DOMPluginTypes':
    'Plate installs DOM support automatically in platejs/react; remove DOMPluginTypes references.',
  'plitejs/dom#DOMSelectionPoints':
    'DOMSelectionPoints is a low-level Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#Hotkeys':
    'Use isHotkey from platejs/dom or plugin shortcuts instead of Hotkeys.',
  'plitejs/dom#cleanDOMClipboardContents':
    'cleanDOMClipboardContents is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#containsShadowAware':
    'containsShadowAware is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#getDefaultView':
    'getDefaultView is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#getSelection':
    'getSelection is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#isDOMElement':
    'isDOMElement is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#isDOMNode':
    'isDOMNode is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#isDOMText':
    'isDOMText is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/pagination/react#PaginationSurface':
    'Install PaginationPlugin from platejs/pagination/react (or customize via PaginationContent in slots.wrapContent) on standard <EditorContent /> instead of wrapping with Plite PaginationSurface.',
  'plitejs/pagination/react#PaginationSurfaceProps':
    'Use PaginationContentProps or PaginationPlugin.configure(...) from platejs/pagination/react instead of Plite PaginationSurfaceProps.',
  'plitejs/pagination/react#PliteUsePageBoxOptions':
    'PliteUsePageBoxOptions is Plite-only (for host-keyed usePageBox(editableRef, options?)); use UsePageBoxOptions with usePageBox(options?) from platejs/pagination/react.',
  'plitejs/dom#readDOMSelectionRange':
    'readDOMSelectionRange is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#captureDOMSelection':
    'captureDOMSelection is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#clearEditableDOMSelection':
    'clearEditableDOMSelection is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#isElementFocused':
    'isElementFocused is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#isNestedEditableOrInput':
    'isNestedEditableOrInput is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#subscribeEditorDOMScope':
    'subscribeEditorDOMScope is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#writeEditableDOMSelection':
    'writeEditableDOMSelection is a Plite DOM helper not re-exported by platejs/dom.',
  'plitejs/dom#DOMSelectionSnapshot':
    'DOMSelectionSnapshot is a Plite DOM type not re-exported by platejs/dom.',
  'plitejs/dom#EditableDOMSelectionClearPolicy':
    'EditableDOMSelectionClearPolicy is a Plite DOM type not re-exported by platejs/dom.',
  'plitejs/dom#EditableDOMSelectionWritePolicy':
    'EditableDOMSelectionWritePolicy is a Plite DOM type not re-exported by platejs/dom.',
  'plitejs/dom#ClearEditableDOMSelectionOptions':
    'ClearEditableDOMSelectionOptions is a Plite DOM type not re-exported by platejs/dom.',
  'plitejs/dom#WriteEditableDOMSelectionOptions':
    'WriteEditableDOMSelectionOptions is a Plite DOM type not re-exported by platejs/dom.',
  'plitejs/dom#DOMElementSpec':
    'Zero-React mountEditor DOM specs are Plite-only; use Plate React renderers and plugins.',
  'plitejs/dom#DOMElementWrapperSpec':
    'Zero-React mountEditor DOM specs are Plite-only; use Plate React renderers and plugins.',
  'plitejs/dom#DOMLeafSpec':
    'Zero-React mountEditor DOM specs are Plite-only; use Plate React renderers and plugins.',
  'plitejs/dom#DOMLeafTagSpec':
    'Zero-React mountEditor DOM specs are Plite-only; use Plate React renderers and plugins.',
  'plitejs/dom#DOMSpec':
    'Zero-React mountEditor DOM specs are Plite-only; use Plate React renderers and plugins.',
  'plitejs/dom#DOMStyleRecord':
    'Zero-React mountEditor DOM specs are Plite-only; use Plate React renderers and plugins.',
  'plitejs/dom#DecorationRange':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#DecorationSourceFn':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#DecorationVisibleRange':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#FenwickHeights':
    'Zero-React toroidal slot virtualization helpers are Plite-only; use <EditorContent virtualized /> in platejs/react.',
  'plitejs/dom#HighlightDecorationDriver':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#HighlightDecorationDriverOptions':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#MountEditorOptions':
    'Zero-React mountEditor is Plite-only; use <EditorRoot> and <EditorContent> from platejs/react.',
  'plitejs/dom#MountedBlockSlotView':
    'Zero-React mountEditor slot views are Plite-only; use Plate React renderers.',
  'plitejs/dom#MountedBlockSlotViewFactory':
    'Zero-React mountEditor slot views are Plite-only; use Plate React renderers.',
  'plitejs/dom#MountedDecorationDriver':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#MountedEditorHandle':
    'Zero-React mountEditor handles are Plite-only; use Plate editor instances from platejs/react.',
  'plitejs/dom#MountedWidgetHoleHooks':
    'Zero-React mountEditor widget hooks are Plite-only; use Plate React renderers.',
  'plitejs/dom#MountedWidgetSlotDescriptor':
    'Zero-React mountEditor widget hooks are Plite-only; use Plate React renderers.',
  'plitejs/dom#SLOT_DIRTY_ALL':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SLOT_DIRTY_ATTRS':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SLOT_DIRTY_LAYOUT':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SLOT_DIRTY_MARKS':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SLOT_DIRTY_NONE':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SLOT_DIRTY_TEXT':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SLOT_DIRTY_WIDGET':
    'Zero-React mountEditor slot bitmasks are Plite-only.',
  'plitejs/dom#SlotPinReason':
    'Zero-React toroidal slot virtualization helpers are Plite-only.',
  'plitejs/dom#ToroidalBlockSlotView':
    'Zero-React toroidal slot virtualization helpers are Plite-only; use <EditorContent virtualized /> in platejs/react.',
  'plitejs/dom#ToroidalSlotViewOptions':
    'Zero-React toroidal slot virtualization helpers are Plite-only; use <EditorContent virtualized /> in platejs/react.',
  'plitejs/dom#WrapOracle': 'Zero-React wrap oracle helpers are Plite-only.',
  'plitejs/dom#WrapOracleMetrics':
    'Zero-React wrap oracle helpers are Plite-only.',
  'plitejs/dom#createHighlightDecorationDriver':
    'Zero-React mountEditor decoration drivers are Plite-only; use Plate decorations in platejs/react.',
  'plitejs/dom#createToroidalSlotView':
    'Zero-React toroidal slot virtualization helpers are Plite-only; use <EditorContent virtualized /> in platejs/react.',
  'plitejs/dom#createWrapOracle':
    'Zero-React wrap oracle helpers are Plite-only.',
  'plitejs/dom#domClipboard':
    'Composable Plite DOM capabilities are Plite-only; Plate installs DOM support automatically in platejs/react.',
  'plitejs/dom#domCoverage':
    'Composable Plite DOM capabilities are Plite-only; Plate installs DOM support automatically in platejs/react.',
  'plitejs/dom#domDrag':
    'Composable Plite DOM capabilities are Plite-only; Plate installs DOM support automatically in platejs/react.',
  'plitejs/dom#domFull':
    'Composable Plite DOM capabilities are Plite-only; Plate installs DOM support automatically in platejs/react.',
  'plitejs/dom#domGeometry':
    'Composable Plite DOM capabilities are Plite-only; Plate installs DOM support automatically in platejs/react.',
  'plitejs/dom#mountEditor':
    'Zero-React mountEditor is Plite-only; use <EditorRoot> and <EditorContent> from platejs/react.',
  'plitejs/history#HistoryPlugin':
    'HistoryPlugin in platejs is a plugin value (not Plite HistoryPlugin type); use typeof HistoryPlugin from platejs.',
  'plitejs/history#HistoryPluginTypeProvider':
    'HistoryPluginTypeProvider is Plite-only; Plate installs HistoryPlugin by default.',
  'plitejs/history#HistoryPluginTypes':
    'HistoryPluginTypes is Plite-only; use HistoryApi or HistoryPluginState from platejs.',
  'plitejs/history#LinearHistoryApi':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#LinearHistoryBatch':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#LinearHistoryOptions':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#LinearHistoryPlugin':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#LinearHistoryPluginTypes':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#LinearHistoryReplayOptions':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#LinearHistoryResult':
    'LinearHistory is a Plite-only raw history substrate; use HistoryPlugin from platejs.',
  'plitejs/history#linearHistory':
    'linearHistory() is a Plite-only raw history substrate; Plate installs HistoryPlugin by default.',
  'plitejs/react#CommandDispatcher':
    'CommandDispatcher is Plite-only; call editor.update or editor.tf directly in Plate.',
  'plitejs/react#CommandFocusPolicy':
    'CommandFocusPolicy is Plite-only; manage focus explicitly with editor.api.dom.focus() in Plate.',
  'plitejs/react#EditorDOMSpec':
    'EditorDOMSpec is Plite-only; declare declarative DOM specs on Plate plugin render.domSpec, Component.domSpec, or wrapNodeChildren.domSpec instead of passing domSpec on EditorContent.',
  'plitejs/react#EditorPlaceholder':
    'EditorPlaceholder is Plite-only; pass placeholder prop to EditorContent or render custom placeholder JSX.',
  'plitejs/react#EditorReadOnlyProvider':
    'EditorReadOnlyProvider is Plite-only; pass readOnly to EditorRoot or EditorContent.',
  'plitejs/react#EditorReadOnlyProviderProps':
    'EditorReadOnlyProviderProps is Plite-only; pass readOnly to EditorRoot or EditorContent.',
  'plitejs/react#EditorRuntimeSelectorOptions':
    'EditorRuntimeSelectorOptions is Plite-only; use UseEditorSelectorOptions from platejs/react.',
  'plitejs/react#UseCommandOptions':
    'UseCommandOptions is Plite-only; call editor.update or editor.tf directly in Plate.',
  'plitejs/react#useClaimEditableDOMCommit':
    'useClaimEditableDOMCommit is Plite-only low-level DOM API.',
  'plitejs/react#useCommand':
    'useCommand is Plite-only (binds focus policy + command dispatch); migrate to editor.update / editor.tf.',
  'plitejs/react#usePath':
    'plitejs/react usePath returns null outside a rendered element, whereas platejs/react usePath throws; migrate to platejs/react usePath only inside element components.',
  'plitejs/sync#SyncPlugin':
    'SyncPlugin in platejs/sync is a runtime plugin value (not Plite SyncPlugin type); use typeof SyncPlugin from platejs/sync.',
  'plitejs/sync#sync':
    'sync() was replaced by SyncPlugin.create(...) from platejs/sync (actor is derived from editor userId).',
  'plitejs/sync/local#LocalSyncPlugin':
    'LocalSyncPlugin in platejs/sync/local is a runtime plugin factory (not Plite LocalSyncPlugin type); use typeof LocalSyncPlugin from platejs/sync/local.',
  'plitejs/sync/local#localSync':
    'localSync() was replaced by LocalSyncPlugin.create(...) from platejs/sync/local.',
  'plitejs/sync/react#remoteCursorDecoration':
    'remoteCursorDecoration is Plite-only low-level decoration API; use useSyncRemoteCursorGeometry or the copied RemoteCursorOverlay component in Plate.',
};

/**
 * Legacy pre-v2 Plite exports that were removed from `plitejs/react`.
 */
export const LEGACY_PLITE_SHELL_EXPORTS = new Set([
  'EditorElement',
  'EditorLeaf',
  'EditorText',
]);

/**
 * Removed `plitejs/react` annotation and unused `ViewSource*` exports that no longer exist in `plitejs/react` or `platejs/react`.
 */
export const REMOVED_PLITE_REACT_DIAGNOSTICS: Readonly<Record<string, string>> =
  {
    Annotation:
      'Annotation was removed with plitejs/annotations; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    AnnotationAnchor:
      'AnnotationAnchor was removed with plitejs/annotations; use Anchor<Range> directly.',
    AnnotationChange:
      'AnnotationChange was removed with plitejs/annotations; use CommentAttachmentChange from platejs/comments for CommentsPlugin.api.subscribeAttachments, or define a feature-local change type.',
    AnnotationRefreshOptions:
      'AnnotationRefreshOptions was removed with plitejs/annotations; use DecorationRefresh on DecorationSource.',
    AnnotationSnapshot:
      'AnnotationSnapshot was removed with plitejs/annotations; manage feature-local snapshots with editor.anchor and commit.changed.anchors().',
    AnnotationStore:
      'AnnotationStore was removed with plitejs/annotations; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    AnnotationStoreOptions:
      'AnnotationStoreOptions was removed with plitejs/annotations; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    OwnedAnnotationStore:
      'OwnedAnnotationStore was removed with plitejs/annotations; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    ResolvedAnnotation:
      'ResolvedAnnotation was removed with plitejs/annotations; resolve Anchor<Range> handles directly against the view.',
    UseAnnotationStoreOptions:
      'UseAnnotationStoreOptions was removed with useAnnotationStore; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    ViewSourceError:
      'ViewSourceError was removed from plitejs/react and platejs/react because DecorationSource has no public error callback.',
    ViewSourceErrorSink:
      'ViewSourceErrorSink was removed from plitejs/react and platejs/react because DecorationSource has no public error callback.',
    ViewSourceOptions:
      'ViewSourceOptions was removed from plitejs/react and platejs/react as unused.',
    ViewSourcePhase:
      'ViewSourcePhase was removed from plitejs/react and platejs/react as unused.',
    ViewSourceStatus:
      'ViewSourceStatus was removed from plitejs/react and platejs/react as unused.',
    ContentRootController:
      'ContentRootController was removed with useContentRoot; use slots.contentRoot, useChildRoot, and useRootChrome.',
    DOMTextSyncRendererCapabilityContext:
      'DOMTextSyncRendererCapabilityContext moved out of public plitejs/react; Plate renderers wire text sync automatically.',
    EditorNodeSelectorContext:
      'EditorNodeSelectorContext was removed from plitejs/react; use useElementSelector or useEditorSelector with { nodeKey } in platejs/react.',
    EditorTextSelectorContext:
      'EditorTextSelectorContext was removed from plitejs/react; use useEditorSelector with { nodeKey } in platejs/react.',
    UseContentRootOptions:
      'UseContentRootOptions was removed with useContentRoot; use slots.contentRoot, useChildRoot, and useRootChrome.',
    setDOMTextSyncRendererCapability:
      'setDOMTextSyncRendererCapability moved out of public plitejs/react; Plate renderers wire text sync automatically.',
    setRetainedTextFlowRendererCapability:
      'setRetainedTextFlowRendererCapability moved out of public plitejs/react; Plate renderers wire text flow automatically.',
    useAnnotation:
      'useAnnotation was removed from plitejs/react and platejs/react; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    useAnnotations:
      'useAnnotations was removed from plitejs/react and platejs/react; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    useAnnotationStore:
      'useAnnotationStore was removed from plitejs/react and platejs/react; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.',
    useContentRoot:
      'useContentRoot was removed from plitejs/react and platejs/react; use slots.contentRoot, useChildRoot, and useRootChrome.',
    useEditorSelection:
      'useEditorSelection was removed from plitejs/react and platejs/react; use useEditorSelector((editor) => editor.read.selection(), { dependsOn: "selection" }).',
    useElementPath:
      'useElementPath was renamed to usePath in plitejs/react (nullable outside a rendered element); platejs/react usePath throws outside an element component.',
    useNodeSelector:
      'useNodeSelector was removed from plitejs/react; migrate to useElementSelector or useEditorSelector with { nodeKey } in platejs/react.',
    useOptionalEditorReadOnly:
      'useOptionalEditorReadOnly was removed from plitejs/react; use useEditorReadOnly from platejs/react (returns false outside providers, or true under an empty controller).',
    useOptionalElement:
      'useOptionalElement was removed from plitejs/react; use useElement inside element components.',
    useTextSelector:
      'useTextSelector was removed from plitejs/react; migrate to useEditorSelector with { nodeKey } in platejs/react.',
  };

/**
 * Removed `plitejs/dom` internal helper exports that no longer exist on public `plitejs/dom` or `platejs/dom`.
 */
export const REMOVED_PLITE_DOM_DIAGNOSTICS: Readonly<Record<string, string>> = {
  CAN_USE_DOM:
    'CAN_USE_DOM was removed from public plitejs/dom; check typeof window !== "undefined" directly.',
  StringDiff:
    'StringDiff was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  TRIPLE_CLICK:
    'TRIPLE_CLICK was removed from public plitejs/dom; check event.detail === 3 directly.',
  TextDiff:
    'TextDiff was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  applyStringDiff:
    'applyStringDiff was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  closestShadowAware:
    'closestShadowAware was removed from public plitejs/dom; use standard DOM traversal APIs.',
  createCompiledHotkeyMatcher:
    'createCompiledHotkeyMatcher was removed from public plitejs/dom; use isHotkey from platejs/dom or plugin shortcuts.',
  getActiveElement:
    'getActiveElement was removed from public plitejs/dom; read document.activeElement or shadowRoot.activeElement directly.',
  getElements:
    'getElements was removed from public plitejs/dom; query DOM elements directly.',
  getNodeDataAttributeKeys:
    'getNodeDataAttributeKeys was removed from public plitejs/dom; read Plite DOM attributes directly if needed.',
  hasShadowRoot:
    'hasShadowRoot was removed from public plitejs/dom; inspect getRootNode() instanceof ShadowRoot directly.',
  isAfter:
    'isAfter was removed from public plitejs/dom; use compareDocumentPosition directly.',
  isBefore:
    'isBefore was removed from public plitejs/dom; use compareDocumentPosition directly.',
  isDOMSelection:
    'isDOMSelection was removed from public plitejs/dom; check Selection instances directly.',
  isEditor:
    'Do not replace plitejs/dom isEditor with core isEditor from platejs: plitejs/dom isEditor was a removed DOM node marker check, not an editor instance check.',
  isElement:
    'isElement was removed from public plitejs/dom (it checked a DOM marker attribute, not ElementApi.isElement); check data-editor-node directly or use ElementApi.isElement for model nodes.',
  isGeckoDOMHost:
    'isGeckoDOMHost was removed from public plitejs/dom; rely on browser behavior or inspect navigator.userAgent directly.',
  isLeaf:
    'isLeaf was removed from public plitejs/dom; check data-editor-leaf directly if needed.',
  isNode:
    'isNode was removed from public plitejs/dom (it checked Plite DOM marker attributes, not NodeApi.isNode); check data-editor-node, data-editor-leaf, data-editor-string, or data-editor-void directly, or use NodeApi.isNode for model nodes.',
  isString:
    'isString was removed from public plitejs/dom; check data-editor-string directly if needed.',
  isText:
    'isText was removed from public plitejs/dom (it checked a DOM marker attribute, not TextApi.isText); check data-editor-node="text" directly or use TextApi.isText for model nodes.',
  isVoid:
    'isVoid was removed from public plitejs/dom; check data-editor-void directly if needed.',
  keyToDataAttribute:
    'keyToDataAttribute was removed from public plitejs/dom; format data-* attributes directly.',
  mergeStringDiffs:
    'mergeStringDiffs was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  normalizeDOMPoint:
    'normalizeDOMPoint was removed from public plitejs/dom; normalize DOM text offsets directly.',
  normalizePoint:
    'normalizePoint was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  normalizeRange:
    'normalizeRange was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  normalizeStringDiff:
    'normalizeStringDiff was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  targetRange:
    'targetRange was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
  verifyDiffState:
    'verifyDiffState was removed from public plitejs/dom; Android text-diff helpers are internal to EditorContent.',
};

/**
 * Removed `plitejs/history` internal type re-exports that no longer exist on public `plitejs/history` or `platejs/history`.
 */
export const REMOVED_PLITE_VIRTUALIZED_DIAGNOSTICS: Readonly<
  Record<string, string>
> = {
  VirtualizedEditable:
    'VirtualizedEditable was retired from plitejs/react/virtualized; render <EditorContent virtualized /> from platejs/react.',
  VirtualizedEditableProps:
    'VirtualizedEditableProps was retired from plitejs/react/virtualized; use EditorContentProps and EditorVirtualizationOptions from platejs/react.',
  VirtualizedEditorContent:
    'VirtualizedEditorContent was retired from plitejs/react/virtualized; render <EditorContent virtualized /> from platejs/react.',
  VirtualizedEditorContentProps:
    'VirtualizedEditorContentProps was retired from plitejs/react/virtualized; use EditorContentProps and EditorVirtualizationOptions from platejs/react.',
};

export const REMOVED_PLITE_HISTORY_DIAGNOSTICS: Readonly<
  Record<string, string>
> = {
  CarriedRun:
    'CarriedRun was removed from public plitejs/history and platejs/history; batch carry metadata is internal to History.',
  HistoryBatchJSON:
    'HistoryBatchJSON was removed from public plitejs/history and platejs/history; treat History.toJSON(editor) as opaque HistoryJSON.',
  HistoryControlTx:
    'HistoryControlTx was removed from public plitejs/history and platejs/history; use HistoryTxApi method types directly.',
  SerializedEditorSelection:
    'SerializedEditorSelection is no longer re-exported from plitejs/history or platejs/history; import it from platejs instead.',
};

export const PLITE_TO_PLATE_CLASSIFICATION = Object.freeze({
  astRewrittenSymbols: AST_REWRITTEN_SYMBOLS,
  legacyShellExports: LEGACY_PLITE_SHELL_EXPORTS,
  moduleMap: PLITE_TO_PLATE_MODULE_MAP,
  pliteOnlyDiagnostics: PLITE_ONLY_DIAGNOSTICS,
  removedDomDiagnostics: REMOVED_PLITE_DOM_DIAGNOSTICS,
  removedHistoryDiagnostics: REMOVED_PLITE_HISTORY_DIAGNOSTICS,
  removedReactDiagnostics: REMOVED_PLITE_REACT_DIAGNOSTICS,
  safeDomClipboardMethods: SAFE_DOM_EDITOR_CLIPBOARD_METHODS,
  safeDomEditorMethods: SAFE_DOM_EDITOR_METHODS,
  symbolRenames: PLITE_TO_PLATE_SYMBOL_RENAMES,
});
