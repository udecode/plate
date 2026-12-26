const AX_W11_REMOVED_CORE_HTML_SYMBOLS = [
  'CORE_INTERNAL_EDITOR_ATTRS',
  'CompileHtmlOptions',
  'HtmlCodecDescriptor',
  'HtmlRenderSpec',
  'INLINE_CONTENT_TAGS',
  'LeafDecorationSpan',
  'ResolvedSanitizedAttrs',
  'SAFE_HTML_TAGS',
  'URL_ATTRS',
  'UnifiedRenderOptions',
  'VALID_ALIGNS',
  'VOID_TAGS',
  'applyInjectsToSpec',
  'decodeHtmlEntities',
  'defaultElementSpec',
  'escapeHtmlAttr',
  'escapeHtmlText',
  'forEachInjectProp',
  'isProtectedEditorAttr',
  'isUnsafeCssValue',
  'isUnsafeStyleAttr',
  'matchesSingleHtmlRule',
  'parseStyleDeclarations',
  'renderBasicNodeToHtml',
  'renderDecoratedRawText',
  'renderLeafToHtml',
  'renderNodeToHtml',
  'resolveHtmlApi',
  'resolveInlineReplaceWinners',
  'resolveSanitizedAttrs',
  'sanitizeHtmlFragment',
  'sanitizeSrcset',
  'sanitizeStyleString',
  'sanitizeTag',
  'sanitizeUrl',
  'serializeAttrs',
  'serializeStyle',
] as const;

const AX_W11_REMOVED_ROOT_INTERNAL_SYMBOLS = [
  ...AX_W11_REMOVED_CORE_HTML_SYMBOLS,
  'FragmentPropMode',
  'GetFragmentPropOptions',
  'NodeChunk',
  'binarySearchAdditivePrefix',
  'chunkNodes',
  'getFragmentProp',
  'getInjectMatch',
] as const;

const AX_W11_REMOVED_DOM_INTERNAL_SYMBOLS = [
  'CHILD_TEXT_INDEX_THRESHOLD',
  'ChildTextIndex',
  'CompositionLeaseState',
  'DEFER_COMPOSITION_MERGE_TAG',
  'DOMCoverageCopyPolicy',
  'DOMCoverageSelectionPolicy',
  'DOMDragPortApi',
  'DOMObserver',
  'DOMSelectionPoints',
  'DOMSelectionRecord',
  'DOMSelectionRecordSource',
  'DOMSelectionState',
  'DOMSyncTrack',
  'DataTransferFormatsDescriptor',
  'DomReconcilerCore',
  'DomScheduler',
  'DropIndicator',
  'EditorDomElement',
  'FORM_CONTROL_TAGS',
  'ForeignSurfaceEntry',
  'ForeignSurfaceKind',
  'ForeignSurfaceRegistry',
  'InputBackend',
  'InputControllerHandle',
  'InputStage',
  'MeasureRequest',
  'MountedBlockSlotView',
  'MountedViewEntry',
  'NativeEditLease',
  'SLOT_DIRTY_ALL',
  'SLOT_DIRTY_ATTRS',
  'SLOT_DIRTY_LAYOUT',
  'SLOT_DIRTY_MARKS',
  'SLOT_DIRTY_NONE',
  'SLOT_DIRTY_TEXT',
  'SLOT_DIRTY_WIDGET',
  'ShadowAwareSelectionPoints',
  'SlicedContentDOM',
  'SlicedContentHostEntry',
  'SlicedContentState',
  'SlotPinReason',
  'SlotPinRegistry',
  'UpdateState',
  'WidgetHoleHooks',
  'WidgetHoleInfo',
  'WidgetHoleTracker',
  'adjustVirtualHideSuppress',
  'applyHighlightRange',
  'applyNodeWrappersToElement',
  'attachInputController',
  'clearDOMSelection',
  'clearDropIndicators',
  'collapsedRangeRect',
  'collectContentDOMChildren',
  'collectDirectChildElements',
  'collectOwnLeafTextNodes',
  'collectShadowRoots',
  'computeTextDiff',
  'createBlockElement',
  'createBlockElementFromHtml',
  'createDOMObserver',
  'createDomReconcilerCore',
  'createDomScheduler',
  'createEmptyTextSpan',
  'createForeignSurfaceRegistry',
  'createHighlightDecorationDriver',
  'createLinearSlotView',
  'createSlotPinRegistry',
  'dataTransferFormats',
  'defaultElementSpec',
  'descendDomPath',
  'ensureMixedEmptyTextSpacers',
  'escapeHtmlAttr',
  'escapeHtmlText',
  'findDescendantEl',
  'findWidgetParts',
  'forgetDOMSelectionRecord',
  'forgetDOMSelectionRecordWithin',
  'fromDOMPoint',
  'getAllMountedViews',
  'getCaretViewportRect',
  'getContentContainer',
  'getLastFocusedViewForEditor',
  'getMountedViewsForEditor',
  'getRecordedSelectionAssoc',
  'getSelectionForEditable',
  'getTreeForEditable',
  'hydrateNewBlockElement',
  'initEditorDomElementSlots',
  'inputStages',
  'invertNonEditableAncestor',
  'invertWidgetChromeEditable',
  'isEditableFocusedElement',
  'isEditorChrome',
  'isNativeTextControlElement',
  'isOwnedBlockVoidContentNode',
  'isSelfHostWrapper',
  'isUnsafeCssValue',
  'kitInjectFlags',
  'modifyDOMSelection',
  'parseHtmlElements',
  'publishDropIndicator',
  'readDOMSelectionPoints',
  'readDOMSelectionRange',
  'readDOMSelectionRecord',
  'readDropIndicator',
  'readShadowAwareSelectionPoints',
  'reconcileCommitToDOM',
  'recordDOMSelection',
  'renderLeafHtml',
  'renderNodeHtml',
  'renderNodesBatchHtml',
  'resolveLeafTextNode',
  'resolvePinnedKeys',
  'restoreUnlockedInlineVoids',
  'safeRemoveNode',
  'sameDOMSelectionPoints',
  'sanitizeSrcset',
  'sanitizeStyleString',
  'sanitizeTag',
  'sanitizeUrl',
  'serializeAttrs',
  'serializeStyle',
  'subscribeDropIndicator',
  'syncContentDOMEditable',
  'syncWidgetContentReadOnly',
  'toDOMPoint',
  'wrapTrailingSoftBreak',
  'writeDOMSelectionPoints',
  'writeDOMSelectionRange',
  'writeEditableDOMSelection',
] as const;

const V53_HEADING_PLUGIN_MESSAGE =
  'Separate H1..H6 plugins merged into HeadingPlugin in v54; import HeadingPlugin from platejs (or platejs/react) and configure levels or attach a nodeView for "heading".';

const V53_CODE_SUBPLUGIN_MESSAGE =
  'CodeLinePlugin and CodeSyntaxPlugin were removed in v54; codeBlock stores code in a single newline-delimited text child using CodeBlockPlugin and CodeHighlightPlugin.';

const V53_TABLE_HEADER_PLUGIN_MESSAGE =
  'TableCellHeaderPlugin was removed in v54; header cells are "tableCell" elements with `header: true` handled by TableCellPlugin.';

const V53_AI_CHAT_PLUGIN_MESSAGE =
  '"AIChatPlugin" was removed in v54; use AIPlugin, createEditorAgent, or useEditorAgent from platejs/ai and platejs/ai/react (or copied @plate/ai UI).';

const V53_AI_BATCH_MESSAGE =
  '"withAIBatch" was removed in v54; use editor.update((tx) => ...) or aiStart / aiPush / aiApply from platejs/ai.';

const V53_AI_SUGGESTIONS_MESSAGE =
  'v53 AI suggestion helpers were replaced in v54 by createAIDraftSession / aiApply / aiReject from platejs/ai and AuthoredPlugin from platejs/authored.';

const V53_AI_STREAM_MESSAGE =
  'v53 AI streaming helpers were replaced in v54 by createAIDraftSession, useEditorAgent, and useWorkspaceAiSession from platejs/ai and platejs/ai/react.';

const V53_AI_GET_MARKDOWN_MESSAGE =
  '"getMarkdown" was removed from platejs/ai in v54; use serializeMarkdown from platejs/markdown instead.';

const V53_YJS_CONFIG_MESSAGE =
  '"YjsConfig" was removed in v54; use SyncPlugin / SyncReactPlugin and their typed options from platejs/sync and platejs/sync/react.';

const V53_SUGGESTION_CONFIG_MESSAGE =
  '"BaseSuggestionConfig" was removed in v54; use AuthoredPlugin / AuthoredReactPlugin from platejs/authored and platejs/authored/react.';

const V53_EXTEND_CONFIG_MESSAGE =
  '"ExtendConfig" was removed in v54; define plugin options directly in definePlugin({ key, options, build }) from platejs.';

const V53_IS_UNDEFINED_MESSAGE =
  '"isUndefined" is no longer exported in v54; use `value === undefined` directly.';

const V53_COMPOSE_REFS_MESSAGE =
  '"composeRefs" was removed in v54; use useComposedRef from copied @plate/editor UI or combine refs in a callback ref.';

const V53_REMOVED_EXPORTS: Readonly<Record<string, string>> = {
  'platejs#BaseCodeLinePlugin': V53_CODE_SUBPLUGIN_MESSAGE,
  'platejs#BaseCodeSyntaxPlugin': V53_CODE_SUBPLUGIN_MESSAGE,
  'platejs#BaseH1Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs#BaseH2Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs#BaseH3Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs#BaseH4Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs#BaseH5Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs#BaseH6Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs#ElementApi':
    '"ElementApi" was removed in v54; use standalone helpers from platejs (isElementNode, isElementList, isElementType, elementMatches).',
  'platejs#ExitBreakPlugin':
    '"ExitBreakPlugin" was removed in v54; exit-break behavior is handled by built-in block commands (breakExit) and plugin input rules.',
  'platejs#ExtendConfig': V53_EXTEND_CONFIG_MESSAGE,
  'platejs#KEYS':
    '"KEYS" was removed in v54; use canonical string literals ("paragraph", "heading", "image", "codeBlock", "tableCell", etc.) or PLUGINS from platejs.',
  'platejs#NodeApi':
    '"NodeApi" was removed in v54; use standalone tree helpers from platejs (nodeText, nodeAt, nodeNodes, nodeTexts, nodeElements, nodeFirst, nodeLast, nodeParent, nodeAncestor, nodeCommon, nodeHas, nodeMatches).',
  'platejs#NodeIdPlugin':
    '"NodeIdPlugin" was removed in v54; element IDs are built into the v54 editor runtime.',
  'platejs#PathApi':
    '"PathApi" was removed in v54; use standalone path helpers from platejs (pathEquals, pathNext, pathPrevious, pathParent, pathAncestors, pathCommon, pathCompare, pathIsChild, pathIsAncestor, pathIsDescendant, pathIsParent, pathIsPath, pathIsSibling).',
  'platejs#PointApi':
    '"PointApi" was removed in v54; use standalone point helpers from platejs (isPoint, pointCompare, pointEquals, pointIsAfter, pointIsBefore).',
  'platejs#RangeApi':
    '"RangeApi" was removed in v54; use standalone range helpers from platejs (isRange, rangeEdges, rangeStart, rangeEnd, rangeEquals, rangeIsCollapsed, rangeIsExpanded, rangeIsBackward, rangeIsForward, rangeIncludes, rangeIntersection).',
  'platejs#TNode':
    '"TNode" was removed in v54; use Descendant (ElementNode | TextNode) or NodeRoot from platejs.',
  'platejs#TextApi':
    '"TextApi" was removed in v54; use standalone helpers from platejs (isTextNode, isTextList, textEquals, textMatches).',
  'platejs#composeRefs': V53_COMPOSE_REFS_MESSAGE,
  'platejs#getEditorDOMFromHtmlString':
    '"getEditorDOMFromHtmlString" was removed in v54; use parseHtml(html, { plugins }) or htmlParse(editor, html) from platejs/html.',
  'platejs#getPluginByType':
    '"getPluginByType" was removed in v54; inspect plugins or use canonical element type strings directly.',
  'platejs#getPluginType':
    '"getPluginType" was removed in v54; use pluginElementType(editor, plugin) or canonical string literals / PLUGINS from platejs.',
  'platejs#getPluginTypes':
    '"getPluginTypes" was removed in v54; use canonical string literals or PLUGINS from platejs.',
  'platejs#isHotkey':
    '"isHotkey" is no longer re-exported from platejs in v54; import isHotkey from "is-hotkey" or match KeyboardEvent fields directly.',
  'platejs#isSlateEditor':
    '"isSlateEditor" was removed in v54; check editor instances directly instead of Slate duck-typing.',
  'platejs#isSlateElement':
    '"isSlateElement" was removed in v54; use isElementNode from platejs.',
  'platejs#isSlateString':
    '"isSlateString" was removed in v54; use isTextNode from platejs.',
  'platejs#isUndefined': V53_IS_UNDEFINED_MESSAGE,
  'platejs#nanoid':
    '"nanoid" is no longer re-exported from platejs in v54; import nanoid directly from the "nanoid" package (or use crypto.randomUUID()).',
  'platejs/ai#AIChatPlugin': V53_AI_CHAT_PLUGIN_MESSAGE,
  'platejs/ai#applyAISuggestions': V53_AI_SUGGESTIONS_MESSAGE,
  'platejs/ai#getMarkdown': V53_AI_GET_MARKDOWN_MESSAGE,
  'platejs/ai#rejectAISuggestions': V53_AI_SUGGESTIONS_MESSAGE,
  'platejs/ai#streamInsertChunk': V53_AI_STREAM_MESSAGE,
  'platejs/ai#useChatChunk': V53_AI_STREAM_MESSAGE,
  'platejs/ai#withAIBatch': V53_AI_BATCH_MESSAGE,
  'platejs/ai/react#AIChatPlugin': V53_AI_CHAT_PLUGIN_MESSAGE,
  'platejs/ai/react#applyAISuggestions': V53_AI_SUGGESTIONS_MESSAGE,
  'platejs/ai/react#getMarkdown': V53_AI_GET_MARKDOWN_MESSAGE,
  'platejs/ai/react#rejectAISuggestions': V53_AI_SUGGESTIONS_MESSAGE,
  'platejs/ai/react#streamInsertChunk': V53_AI_STREAM_MESSAGE,
  'platejs/ai/react#useChatChunk': V53_AI_STREAM_MESSAGE,
  'platejs/ai/react#withAIBatch': V53_AI_BATCH_MESSAGE,
  'platejs/authored#BaseSuggestionConfig': V53_SUGGESTION_CONFIG_MESSAGE,
  'platejs/authored/react#BaseSuggestionConfig': V53_SUGGESTION_CONFIG_MESSAGE,
  'platejs/diff#computeDiff':
    '"computeDiff" was removed in v54; use compare, prepareDiff, applyDiff, merge, or diffDocumentBlocks from platejs/diff.',
  'platejs/media#PlaceholderPlugin':
    '"PlaceholderPlugin" was removed from platejs/media in v54; use UploadPlugin from platejs/upload and copied @plate/media UI.',
  'platejs/mention#MentionInputPlugin':
    '"MentionInputPlugin" was removed in v54; use MentionPlugin from platejs/mention with useCombobox from platejs/react and copied @plate/mention UI.',
  'platejs/react#CodeLinePlugin': V53_CODE_SUBPLUGIN_MESSAGE,
  'platejs/react#CodeSyntaxPlugin': V53_CODE_SUBPLUGIN_MESSAGE,
  'platejs/react#ExtendConfig': V53_EXTEND_CONFIG_MESSAGE,
  'platejs/react#H1Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H2Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H3Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H4Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H5Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H6Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#ResizableProvider':
    '"ResizableProvider" was removed in v54; use Resizable and ResizeHandle from platejs/react or copied @plate/resize-handle UI.',
  'platejs/react#TPlateEditor':
    '"TPlateEditor" was removed in v54; use Editor from platejs (without v53 generic parameters) or EditorWithPlugins.',
  'platejs/react#composeRefs': V53_COMPOSE_REFS_MESSAGE,
  'platejs/react#createTPlatePlugin':
    '"createTPlatePlugin" was removed in v54; use definePlugin from platejs and attach React views via nodeView/markView from platejs/react.',
  'platejs/react#isUndefined': V53_IS_UNDEFINED_MESSAGE,
  'platejs/react#toTPlatePlugin':
    '"toTPlatePlugin" was removed in v54; plugins are unified in v54 and accept React views via nodeView/markView from platejs/react.',
  'platejs/react#useEditorMounted':
    '"useEditorMounted" was removed in v54; read mounted state via useEditableRef() !== null or React effects.',
  'platejs/react#useEditorScrollRef':
    '"useEditorScrollRef" was removed in v54; pass a container ref or use EditorScrollElementRef / DOM scrolling helpers from platejs.',
  'platejs/react#useEditorVersion':
    '"useEditorVersion" was removed in v54; subscribe to derived state with useEditorSelector(editor => ...) from platejs/react.',
  'platejs/react#useHotkeys':
    '"useHotkeys" is no longer re-exported from platejs/react in v54; use plugin shortcuts or a dedicated hotkey hook.',
  'platejs/react#useResizableValue':
    '"useResizableValue" was removed in v54; use Resizable and ResizeHandle from platejs/react or copied @plate/resize-handle UI.',
  'platejs/react#useScrollRef':
    '"useScrollRef" was removed in v54; pass a container ref or use EditorScrollElementRef / DOM scrolling helpers from platejs.',
  'platejs/react#useValueVersion':
    '"useValueVersion" was removed in v54; subscribe to derived state with useEditorSelector(editor => ...) from platejs/react.',
  'platejs/react#withHOC':
    '"withHOC" was removed in v54; wrap components explicitly in JSX or provide React context from a wrapper component instead.',
  'platejs/static#getEditorDOMFromHtmlString':
    '"getEditorDOMFromHtmlString" was removed in v54; use parseHtml(html, { plugins }) or htmlParse(editor, html) from platejs/html.',
  'platejs/sync#YjsConfig': V53_YJS_CONFIG_MESSAGE,
  'platejs/sync/react#YjsConfig': V53_YJS_CONFIG_MESSAGE,
  'platejs/table#BaseTableCellHeaderPlugin': V53_TABLE_HEADER_PLUGIN_MESSAGE,
  'platejs/table/react#TableCellHeaderPlugin': V53_TABLE_HEADER_PLUGIN_MESSAGE,
};

/**
 * Removed v53 and v54 pre-GA exports that have no 1:1 automatic import
 * replacement; emit an explicit manual-migration diagnostic when referenced.
 */
export const AX_W11_REMOVED_EXPORTS: Readonly<Record<string, string>> = {
  ...V53_REMOVED_EXPORTS,
  'platejs/react#RenderPlaceholderProps':
    "RenderPlaceholderProps was removed from platejs/react; use Parameters<NonNullable<PlateViewProps['renderPlaceholder']>>[0] or type your renderPlaceholder callback inline.",
  ...Object.fromEntries(
    AX_W11_REMOVED_ROOT_INTERNAL_SYMBOLS.map((s) => [
      `platejs#${s}`,
      `"${s}" is an internal helper no longer exported from root platejs; use public platejs/html or platejs/core APIs instead.`,
    ])
  ),
  ...Object.fromEntries(
    AX_W11_REMOVED_CORE_HTML_SYMBOLS.map((s) => [
      `platejs/core#${s}`,
      `"${s}" is an internal HTML helper no longer exported from platejs/core; use platejs/html instead.`,
    ])
  ),
  ...Object.fromEntries(
    AX_W11_REMOVED_DOM_INTERNAL_SYMBOLS.map((s) => [
      `platejs/dom#${s}`,
      `"${s}" is an internal DOM helper no longer exported from platejs/dom; use mountEditor, drawCursor, or public platejs/dom exports instead.`,
    ])
  ),
};
