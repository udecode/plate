import { V54_BETA_REMOVED_EXPORTS } from './v54-beta-moves';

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
  '"AIChatPlugin" was removed in v54; use createEditorAI from platejs/ai, or AIPlugin, useEditorAI, and useInlineAI from platejs/ai/react (or copied @plate/ai UI).';

const V53_AI_BATCH_MESSAGE =
  '"withAIBatch" was removed in v54; use editor.update((tx) => ...), or aiStart / aiSet / aiFinish from platejs/ai/react.';

const V53_AI_SUGGESTIONS_MESSAGE =
  'v53 AI suggestion helpers were replaced in v54 by aiAccept / aiReject from platejs/ai/react and AuthoredPlugin from platejs/authored.';

const V53_AI_STREAM_MESSAGE =
  'v53 AI streaming helpers were replaced in v54 by createEditorAI from platejs/ai, useInlineAI from platejs/ai/react, and useWorkspaceAiSession from platejs/agent/react.';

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

const V53_BASIC_BLOCKS_PLUGIN_MESSAGE =
  '"BasicBlocksPlugin" was removed in v54; import individual block plugins (ParagraphPlugin, HeadingPlugin, BlockquotePlugin, HorizontalRulePlugin) from platejs or use copied @plate/basic-blocks (BasicBlocksKit / BaseBasicBlocksKit).';

const V53_BASIC_MARKS_PLUGIN_MESSAGE =
  '"BasicMarksPlugin" was removed in v54; import individual mark plugins (BoldPlugin, ItalicPlugin, UnderlinePlugin, CodePlugin, StrikethroughPlugin, ScriptPlugin) from platejs or use copied @plate/basic-marks (BasicMarksKit / BaseBasicMarksKit).';

const V53_REMOVED_EXPORTS: Readonly<Record<string, string>> = {
  'platejs#BaseBasicBlocksPlugin': V53_BASIC_BLOCKS_PLUGIN_MESSAGE,
  'platejs#BaseBasicMarksPlugin': V53_BASIC_MARKS_PLUGIN_MESSAGE,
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
  'platejs#Value':
    '"Value" was removed in v54; use NodeJSON[] for initialValue or DocumentJSON from valueOf(editor) in platejs.',
  'platejs#composeRefs': V53_COMPOSE_REFS_MESSAGE,
  'platejs#getEditorDOMFromHtmlString':
    '"getEditorDOMFromHtmlString" was removed in v54; use parseHtml(html, { plugins }) or htmlParse(editor, html) from platejs/html.',
  'platejs#getLinkAttributes':
    '"getLinkAttributes" was removed in v54; sanitize link URLs with link options or pass href/target/rel on EditorElement.',
  'platejs#getPluginByType':
    '"getPluginByType" was removed in v54; inspect plugins or use canonical element type strings directly.',
  'platejs#getPluginType':
    '"getPluginType" was removed in v54; use pluginElementType(editor, plugin) or canonical string literals / PLUGINS from platejs.',
  'platejs#getPluginTypes':
    '"getPluginTypes" was removed in v54; use canonical string literals or PLUGINS from platejs.',
  'platejs#insertCodeBlock':
    '"insertCodeBlock" was removed in v54; use codeBlockToggle(editor) or codeBlockInsert(tx, opts) from platejs.',
  'platejs#isHotkey':
    '"isHotkey" moved from root platejs to platejs/dom in v54; import isHotkey from "platejs/dom".',
  'platejs#isSlateEditor':
    '"isSlateEditor" was removed in v54; check editor instances directly instead of Slate duck-typing.',
  'platejs#isSlateElement':
    '"isSlateElement" checked DOM nodes in v53; query [data-editor-node="element"] or resolveNode(editor, domNode) from platejs (use isElementNode only for JSON AST nodes).',
  'platejs#isSlateString':
    '"isSlateString" checked DOM nodes in v53; query [data-editor-string] or resolveNode(editor, domNode) from platejs (use isTextNode only for JSON AST nodes).',
  'platejs/react#isSlateElement':
    '"isSlateElement" checked DOM nodes in v53; query [data-editor-node="element"] or resolveNode(editor, domNode) from platejs (use isElementNode only for JSON AST nodes).',
  'platejs/react#isSlateString':
    '"isSlateString" checked DOM nodes in v53; query [data-editor-string] or resolveNode(editor, domNode) from platejs (use isTextNode only for JSON AST nodes).',
  'platejs#isUndefined': V53_IS_UNDEFINED_MESSAGE,
  'platejs#nanoid':
    '"nanoid" is no longer re-exported from platejs in v54; import nanoid directly from the "nanoid" package (or use crypto.randomUUID()).',
  'platejs#unwrapLink':
    '"unwrapLink" was renamed to linkUnwrap(editor | tx, options?) from platejs in v54.',
  'platejs#upsertLink':
    '"upsertLink" was renamed to linkUpsert(editor | tx, options) from platejs in v54.',
  'platejs#validateUrl':
    '"validateUrl" was removed from root platejs in v54; validate URLs against allowedSchemes or use LinkPlugin schema validation.',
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
  'platejs/authored#acceptSuggestion':
    '"acceptSuggestion" was removed in v54; use authoredDecide(editor, { decision: "accept", ... }) from platejs/authored.',
  'platejs/authored#getSuggestionKey':
    '"getSuggestionKey" was removed in v54; suggestions are native AuthoredPlugin entries (use useAuthoredGroups from platejs/authored/react).',
  'platejs/authored#getTransientSuggestionKey':
    '"getTransientSuggestionKey" was removed in v54; suggestions are native AuthoredPlugin entries.',
  'platejs/authored#keyId2SuggestionId':
    '"keyId2SuggestionId" was removed in v54; read authored entry IDs from useAuthoredGroups / AuthoredPlugin.',
  'platejs/authored#rejectSuggestion':
    '"rejectSuggestion" was removed in v54; use authoredDecide(editor, { decision: "reject", ... }) from platejs/authored.',
  'platejs/authored/react#BaseSuggestionConfig': V53_SUGGESTION_CONFIG_MESSAGE,
  'platejs/comments#getCommentCount':
    '"getCommentCount" was removed in v54; read threads via commentsGetThreads(editor) from platejs/comments or useCommentThreadIndex from platejs/comments/react.',
  'platejs/comments#getCommentKey':
    '"getCommentKey" was removed in v54; comments use range anchors on CommentsPlugin (commentsBegin / commentsGetThreads), not text mark keys.',
  'platejs/comments#getDraftCommentKey':
    '"getDraftCommentKey" was removed in v54; use CommentsPlugin draft/anchor APIs from platejs/comments.',
  'platejs/comments#getTransientCommentKey':
    '"getTransientCommentKey" was removed in v54; use CommentsPlugin APIs from platejs/comments.',
  'platejs/diff#computeDiff':
    '"computeDiff" was removed in v54; use compare, prepareDiff, applyDiff, merge, or diffDocumentBlocks from platejs/diff.',
  'platejs/media#PlaceholderPlugin':
    '"PlaceholderPlugin" was removed from platejs/media in v54; use UploadPlugin from platejs/upload and copied @plate/media UI.',
  'platejs/media#PlaceholderProvider':
    '"PlaceholderProvider" was removed in v54; use UploadPlugin from platejs/upload and copied @plate/media UI.',
  'platejs/media#setMediaNode':
    '"setMediaNode" was removed in v54; update media properties via editor.update((tx) => nodesSet(tx, patch, { at })) from platejs.',
  'platejs/media#useMediaState':
    '"useMediaState" was removed in v54; read media node state with useElement / useElementSelected({ mode: "object" }) from platejs/react.',
  'platejs#MentionInputPlugin':
    '"MentionInputPlugin" was removed in v54; use MentionPlugin from platejs with useCombobox from platejs/react and copied @plate/mention UI.',
  'platejs/mention#MentionInputPlugin':
    '"MentionInputPlugin" was removed in v54; use MentionPlugin from platejs with useCombobox from platejs/react and copied @plate/mention UI.',
  'platejs/react#BasicBlocksPlugin': V53_BASIC_BLOCKS_PLUGIN_MESSAGE,
  'platejs/react#BasicMarksPlugin': V53_BASIC_MARKS_PLUGIN_MESSAGE,
  'platejs/react#CodeLinePlugin': V53_CODE_SUBPLUGIN_MESSAGE,
  'platejs/react#CodeSyntaxPlugin': V53_CODE_SUBPLUGIN_MESSAGE,
  'platejs/react#ExtendConfig': V53_EXTEND_CONFIG_MESSAGE,
  'platejs/react#H1Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H2Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H3Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H4Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H5Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#H6Plugin': V53_HEADING_PLUGIN_MESSAGE,
  'platejs/react#Key':
    '"Key" was removed from platejs/react in v54; use keyboard event key strings or keymap() combos ("mod+b", "escape").',
  'platejs/react#ResizableProvider':
    '"ResizableProvider" was removed in v54; use Resizable and ResizeHandle from platejs/react or copied @plate/resize-handle UI.',
  'platejs/react#TPlateEditor':
    '"TPlateEditor" was removed in v54; use Editor from platejs (without v53 generic parameters).',
  'platejs/react#composeRefs': V53_COMPOSE_REFS_MESSAGE,
  'platejs/react#createTPlatePlugin':
    '"createTPlatePlugin" was removed in v54; use definePlugin from platejs and attach React views via nodeView/markView from platejs/react.',
  'platejs/react#isUndefined': V53_IS_UNDEFINED_MESSAGE,
  'platejs/react#toPlatePlugin':
    '"toPlatePlugin" was removed in v54; plugins are unified—pass the plugin directly or attach React views via withReactExtensions(BasePlugin, () => [nodeView(...), markView(...)]) from platejs/react.',
  'platejs/react#toTPlatePlugin':
    '"toTPlatePlugin" was removed in v54; plugins are unified in v54 and accept React views via withReactExtensions + nodeView/markView from platejs/react.',
  'platejs/react#useEditorId':
    '"useEditorId" was removed in v54; read useEditor().id from platejs/react.',
  'platejs/react#useEditorMounted':
    '"useEditorMounted" was removed in v54; read mounted state via useEditorEditableElement() !== null or useEditableRef() from platejs/react.',
  'platejs/react#useEditorScrollRef':
    '"useEditorScrollRef" was removed in v54; use useEditorScrollElementRef from platejs/react or scrollEditor(editor) from platejs.',
  'platejs/react#useEditorSelection':
    '"useEditorSelection" was removed in v54; use useEditorSelector((ed) => selectionGet(ed), { dependsOn: ["selection", "document"] }) from platejs/react.',
  'platejs/react#useEditorVersion':
    '"useEditorVersion" was removed in v54; subscribe to derived state with useEditorSelector(editor => ..., { dependsOn }) from platejs/react.',
  'platejs/react#useEventEditorValue':
    '"useEventEditorValue" was removed in v54; coordinate multi-editor focus via <EditorRoot> controller context or explicit editor refs.',
  'platejs/react#useHotkeys':
    '"useHotkeys" is no longer re-exported from platejs/react in v54; register plugin shortcuts via keymap() from platejs or use a dedicated hotkey hook.',
  'platejs/react#useLinkToolbarButton':
    '"useLinkToolbarButton" was removed in v54; use linkUpsert/linkUnwrap from platejs + useEditorSelector(..., { dependsOn: ["selection", "structure"] }) or copied @plate/link UI.',
  'platejs/react#useLinkToolbarButtonState':
    '"useLinkToolbarButtonState" was removed in v54; use useEditorSelector((ed) => Boolean(nodesAbove(ed, { type: "link" })), { dependsOn: ["selection", "structure"] }).',
  'platejs/react#useMarkToolbarButton':
    '"useMarkToolbarButton" was removed in v54; use boldToggle/toggleMark from platejs + useEditorSelector(..., { dependsOn: ["selection", "marks"] }) or copied @plate/basic-marks UI.',
  'platejs/react#useMarkToolbarButtonState':
    '"useMarkToolbarButtonState" was removed in v54; use useEditorSelector((ed) => Boolean(marksGet(ed)?.[mark]), { dependsOn: ["selection", "marks"] }).',
  'platejs/react#useResizableValue':
    '"useResizableValue" was removed in v54; use Resizable and ResizeHandle from platejs/react or copied @plate/resize-handle UI.',
  'platejs/react#useScrollRef':
    '"useScrollRef" was removed in v54; use useEditorScrollElementRef from platejs/react or scrollEditor(editor) from platejs.',
  'platejs/react#useValueVersion':
    '"useValueVersion" was removed in v54; subscribe to derived state with useEditorSelector(editor => ..., { dependsOn }) from platejs/react.',
  'platejs/react#withHOC':
    '"withHOC" was removed in v54; use slotView("wrapRoot", Component) from platejs/react or wrap JSX explicitly.',
  'platejs/static#getEditorDOMFromHtmlString':
    '"getEditorDOMFromHtmlString" was removed in v54; use parseHtml(html, { plugins }) or htmlParse(editor, html) from platejs/html.',
  'platejs/sync#YjsConfig': V53_YJS_CONFIG_MESSAGE,
  'platejs/sync/react#YjsConfig': V53_YJS_CONFIG_MESSAGE,
  'platejs/table#BaseTableCellHeaderPlugin': V53_TABLE_HEADER_PLUGIN_MESSAGE,
  'platejs/table#getTableGridAbove':
    '"getTableGridAbove" was removed in v54; use tableSelection(editor)?.cells from platejs/table.',
  'platejs/table/react#TableCellHeaderPlugin': V53_TABLE_HEADER_PLUGIN_MESSAGE,
  'platejs/table/react#TableProvider':
    '"TableProvider" was removed in v54; TablePlugin owns table state via useTableSurface / useTableToolbarState from platejs/table/react.',
};

/**
 * Removed v53 and v54 pre-GA exports that have no 1:1 automatic import
 * replacement; emit an explicit manual-migration diagnostic when referenced.
 */
export const AX_W11_REMOVED_EXPORTS: Readonly<Record<string, string>> = {
  ...V53_REMOVED_EXPORTS,
  ...V54_BETA_REMOVED_EXPORTS,
  'platejs/database#BaseDatabasePluginState':
    '"BaseDatabasePluginState" was removed in v54; pass a DatabaseHost and exportTable to DatabasePlugin.configure(...) instead of plugin state.',
  'platejs/database#DatabasePluginState':
    '"DatabasePluginState" was removed in v54; pass a DatabaseHost and exportTable to DatabasePlugin.configure(...) instead of plugin state.',
  'platejs/react#PlateContainer':
    '"PlateContainer" was removed in v54; use slotView("wrapRoot", ...) or wrap <PlateView /> in your own container element.',
  'platejs/react#PlateLeaf':
    '"PlateLeaf" was removed in v54; style marks via domLeafSpecFacet in definePlugin or copied UI components.',
  'platejs/react#PlateLeafProps':
    '"PlateLeafProps" was removed in v54; style marks via domLeafSpecFacet in definePlugin.',
  'platejs/react#PlateText':
    '"PlateText" was removed in v54; style text marks via domLeafSpecFacet in definePlugin.',
  'platejs/react#PlateTextProps':
    '"PlateTextProps" was removed in v54; style text marks via domLeafSpecFacet in definePlugin.',
  'platejs/react#RenderLeafProps':
    '"RenderLeafProps" was removed in v54; style marks via domLeafSpecFacet in definePlugin.',
  'platejs/react#RenderTextProps':
    '"RenderTextProps" was removed in v54; style text marks via domLeafSpecFacet in definePlugin.',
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
