#!/usr/bin/env node
/**
 * Deterministic ts-morph codemod for AX-W11 (Pre-54.0.0 Public Surface Cleanup).
 *
 * Scope (Items 1, 2, 3 from v55-api-backlog.md):
 * 1. Drop all Base*Plugin aliases & canonical Base*Plugin names -> *Plugin
 *    (plus Base*Plugin{Options,State} type exports).
 * 2. Drop Slate-era React aliases from platejs/react:
 *    - EditorProvider / EditorProviderProps -> Plate / PlateProps
 *    - EditorController / EditorControllerProps -> EditorRoot / EditorRootProps
 *    - EditorView / EditorViewProps (from platejs/react only) -> PlateView / PlateViewProps
 *    - EditorContent / EditorContentProps -> PlateView / PlateViewProps
 *    - RenderElementProps / RenderUnknownElementProps -> EditorElementProps
 *    - RenderLeafProps -> EditorLeafProps
 *    - RenderTextProps -> EditorTextProps
 *    - RenderVoidProps -> EditorElementProps
 *    - RenderPlaceholderProps -> Parameters<NonNullable<PlateViewProps['renderPlaceholder']>>[0]
 * 3. Narrow platejs/core, platejs/dom, and root platejs barrels:
 *    - Remap legitimate HTML/History/Lens/FormatPainter/NonPrinting/Compiler/PluginPoint
 *      imports to their canonical subpaths (platejs/html, platejs/history, platejs/lens,
 *      platejs/react, platejs/non-printing/react, platejs/compiler, platejs/core).
 *    - Rewrite retired root aliases (createEditorView -> createView, Slice -> ContentSlice,
 *      DecorationSourceObject -> DecorationSource, DocxImportInline -> DocxInline,
 *      CanTransaction -> EditorCanTransaction, EditorRuntimeCarrier -> Editor,
 *      ReadElement -> ElementNode).
 *    - Report internal-only platejs/core and platejs/dom barrel imports as manual-review warnings.
 *
 * Usage:
 *   node tooling/scripts/codemods/ax-w11-public-surface.mjs --check [paths...]
 *   node tooling/scripts/codemods/ax-w11-public-surface.mjs --write [paths...]
 *   node tooling/scripts/codemods/ax-w11-public-surface.mjs --report [--json] [paths...]
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODE_FENCE_LANGS, isLegacyCodeFence } from '../doc-fence-meta.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

function loadTsMorph() {
  const candidates = [
    path.join(REPO_ROOT, 'apps/www/package.json'),
    path.join(REPO_ROOT, 'package.json'),
  ];
  for (const pkg of candidates) {
    if (!fs.existsSync(pkg)) continue;
    try {
      const req = createRequire(pkg);
      return req('ts-morph');
    } catch {
      // try next
    }
  }
  throw new Error('Could not resolve ts-morph from repo workspace.');
}

const { Project, SyntaxKind, QuoteKind } = loadTsMorph();

/**
 * Item 1: Complete inventory of all 70 Base*Plugin value exports + 16 Base*Plugin{Options,State}
 * type exports across packages/platejs/src/.
 */
export const BASE_PLUGIN_RENAMES = new Map([
  // Value plugins (70)
  ['BaseAudioPlugin', 'AudioPlugin'],
  ['BaseBlockquotePlugin', 'BlockquotePlugin'],
  ['BaseBoardArrowPlugin', 'BoardArrowPlugin'],
  ['BaseBoardFramePlugin', 'BoardFramePlugin'],
  ['BaseBoardGeoPlugin', 'BoardGeoPlugin'],
  ['BaseBoardImagePlugin', 'BoardImagePlugin'],
  ['BaseBoardNotePlugin', 'BoardNotePlugin'],
  ['BaseBoardPlugin', 'BoardPlugin'],
  ['BaseBoardStrokePlugin', 'BoardStrokePlugin'],
  ['BaseBoardTextPlugin', 'BoardTextPlugin'],
  ['BaseBoldPlugin', 'BoldPlugin'],
  ['BaseBookmarkPlugin', 'BookmarkPlugin'],
  ['BaseCalloutPlugin', 'CalloutPlugin'],
  ['BaseCodeBlockPlugin', 'CodeBlockPlugin'],
  ['BaseCodeHighlightPlugin', 'CodeHighlightPlugin'],
  ['BaseCodePlugin', 'CodePlugin'],
  ['BaseColumnGroupPlugin', 'ColumnGroupPlugin'],
  ['BaseColumnItemPlugin', 'ColumnItemPlugin'],
  ['BaseCommentsPlugin', 'CommentsPlugin'],
  ['BaseDatabasePlugin', 'DatabasePlugin'],
  ['BaseDatePlugin', 'DatePlugin'],
  ['BaseDetailsPlugin', 'DetailsPlugin'],
  ['BaseDetailsSummaryPlugin', 'DetailsSummaryPlugin'],
  ['BaseDndPlugin', 'DndPlugin'],
  ['BaseEquationPlugin', 'EquationPlugin'],
  ['BaseFieldPlugin', 'FieldPlugin'],
  ['BaseFilePlugin', 'FilePlugin'],
  ['BaseFindPlugin', 'FindPlugin'],
  ['BaseFontBackgroundColorPlugin', 'FontBackgroundColorPlugin'],
  ['BaseFontColorPlugin', 'FontColorPlugin'],
  ['BaseFontFamilyPlugin', 'FontFamilyPlugin'],
  ['BaseFontSizePlugin', 'FontSizePlugin'],
  ['BaseFootnoteDefinitionPlugin', 'FootnoteDefinitionPlugin'],
  ['BaseFootnotePlugin', 'FootnotePlugin'],
  ['BaseFormatPainterPlugin', 'FormatPainterPlugin'],
  ['BaseFormattingPlugin', 'FormattingPlugin'],
  ['BaseHeadingPlugin', 'HeadingPlugin'],
  ['BaseHighlightPlugin', 'HighlightPlugin'],
  ['BaseHorizontalRulePlugin', 'HorizontalRulePlugin'],
  ['BaseImagePlugin', 'ImagePlugin'],
  ['BaseIndentPlugin', 'IndentPlugin'],
  ['BaseInkPlugin', 'InkPlugin'],
  ['BaseInlineEquationPlugin', 'InlineEquationPlugin'],
  ['BaseItalicPlugin', 'ItalicPlugin'],
  ['BaseKbdPlugin', 'KbdPlugin'],
  ['BaseLineHeightPlugin', 'LineHeightPlugin'],
  ['BaseLinkPlugin', 'LinkPlugin'],
  ['BaseLintPlugin', 'LintPlugin'],
  ['BaseListPlugin', 'ListPlugin'],
  ['BaseLiveMarkdownPlugin', 'LiveMarkdownPlugin'],
  ['BaseLockPlugin', 'LockPlugin'],
  ['BaseMediaEmbedPlugin', 'MediaEmbedPlugin'],
  ['BaseMentionPlugin', 'MentionPlugin'],
  ['BaseNonPrintingPlugin', 'NonPrintingPlugin'],
  ['BasePageFlowPlugin', 'PageFlowPlugin'],
  ['BasePaginationPlugin', 'PaginationPlugin'],
  ['BaseParagraphBorderPlugin', 'ParagraphBorderPlugin'],
  ['BaseParagraphPlugin', 'ParagraphPlugin'],
  ['BaseParagraphShadingPlugin', 'ParagraphShadingPlugin'],
  ['BaseReferencePlugin', 'ReferencePlugin'],
  ['BaseScriptPlugin', 'ScriptPlugin'],
  ['BaseStrikethroughPlugin', 'StrikethroughPlugin'],
  ['BaseTableCellPlugin', 'TableCellPlugin'],
  ['BaseTablePlugin', 'TablePlugin'],
  ['BaseTableRowPlugin', 'TableRowPlugin'],
  ['BaseTextAlignPlugin', 'TextAlignPlugin'],
  ['BaseTocPlugin', 'TocPlugin'],
  ['BaseUnderlinePlugin', 'UnderlinePlugin'],
  ['BaseUploadPlugin', 'UploadPlugin'],
  ['BaseVideoPlugin', 'VideoPlugin'],

  // Option & state types (16)
  ['BaseCalloutPluginOptions', 'CalloutPluginOptions'],
  ['BaseColumnPluginOptions', 'ColumnPluginOptions'],
  ['BaseDatabasePluginOptions', 'DatabasePluginOptions'],
  ['BaseDatabasePluginState', 'DatabasePluginState'],
  ['BaseDatePluginOptions', 'DatePluginOptions'],
  ['BaseDetailsPluginOptions', 'DetailsPluginOptions'],
  ['BaseFindPluginOptions', 'FindPluginOptions'],
  ['BaseFootnoteDefinitionPluginOptions', 'FootnoteDefinitionPluginOptions'],
  ['BaseFootnotePluginOptions', 'FootnotePluginOptions'],
  ['BaseIndentPluginOptions', 'IndentPluginOptions'],
  ['BaseLintOptions', 'LintOptions'],
  ['BaseListPluginOptions', 'ListPluginOptions'],
  ['BaseMediaPluginOptions', 'MediaPluginOptions'],
  ['BaseMentionPluginOptions', 'MentionPluginOptions'],
  ['BaseNonPrintingPluginOptions', 'NonPrintingPluginOptions'],
  ['BaseTocPluginOptions', 'TocPluginOptions'],
  ['BaseTocPluginState', 'TocPluginState'],
  ['BaseUploadOptions', 'UploadOptions'],
]);

/**
 * Item 2: Slate-era React aliases retired from platejs/react.
 * Note: EditorView / EditorViewProps are ONLY rewritten when imported from platejs/react
 * (never when EditorView is imported as the core read-state type from platejs or platejs/core).
 */
export const SLATE_REACT_RENAMES = new Map([
  ['EditorContent', 'PlateView'],
  ['EditorContentProps', 'PlateViewProps'],
  ['EditorController', 'EditorRoot'],
  ['EditorControllerProps', 'EditorRootProps'],
  ['EditorProvider', 'Plate'],
  ['EditorProviderProps', 'PlateProps'],
  ['EditorView', 'PlateView'],
  ['EditorViewProps', 'PlateViewProps'],
  ['RenderElementProps', 'EditorElementProps'],
  ['RenderLeafProps', 'EditorLeafProps'],
  ['RenderTextProps', 'EditorTextProps'],
  ['RenderUnknownElementProps', 'EditorElementProps'],
  ['RenderVoidProps', 'EditorElementProps'],
]);

const PLACEHOLDER_PROPS_TYPE_EXPR =
  "Parameters<NonNullable<PlateViewProps['renderPlaceholder']>>[0]";

/**
 * Item 3a: Root `platejs` retired symbol aliases (same module, renamed).
 */
export const ROOT_ALIAS_RENAMES = new Map([
  ['CanTransaction', 'EditorCanTransaction'],
  ['createEditorView', 'createView'],
  ['DecorationSourceObject', 'DecorationSource'],
  ['DocxImportInline', 'DocxInline'],
  ['EditorRuntimeCarrier', 'Editor'],
  ['ReadElement', 'ElementNode'],
  ['Slice', 'ContentSlice'],
]);

/**
 * Item 3b: Barrel import remappings from leaky root `platejs` and `platejs/core` barrels
 * to their canonical subpaths.
 */
const HTML_PUBLIC_SYMBOLS = [
  'compileHtmlToNodes',
  'HtmlApi',
  'HtmlAuthoredProjectionDiagnostic',
  'HtmlDiagnostic',
  'HtmlDocumentParseResult',
  'HtmlEditorParseOptions',
  'HtmlEditorSerializeOptions',
  'HtmlErrorDiagnostic',
  'HtmlModelLocation',
  'HtmlParseLimits',
  'HtmlParseOptions',
  'HtmlPlugin',
  'HtmlSerializeOptions',
  'HtmlSerializeResult',
  'HtmlSliceParseResult',
  'HtmlSourceLocation',
  'HtmlWarningDiagnostic',
  'htmlDeserialize',
  'htmlParse',
  'htmlParseDocument',
  'htmlParseSlice',
  'htmlSerialize',
  'parseHtml',
  'serializeHtml',
  'serializeNodesToHtml',
];

const HISTORY_SUBPATH_SYMBOLS = [
  'CollabHistoryPlugin',
  'EditorEffectHistoryReplayContext',
  'EditorEffectHistoryReplayResult',
];

const LENS_SUBPATH_SYMBOLS = [
  'CompiledSchemaSensitivityView',
  'composeLenses',
  'computeElementStructuralSensitivity',
  'computeNodeSubtreeSensitivity',
  'createSensitivityLens',
  'DEFAULT_SENSITIVITY_LATTICE',
  'DEFAULT_SENSITIVITY_PROPERTY',
  'defineLens',
  'defineRecordLens',
  'defineSensitivityLattice',
  'DocumentSensitivitySummary',
  'dominatesSensitivity',
  'EditorLens',
  'EditorLensBlockContext',
  'EditorLensBlocksSpec',
  'EditorLensElementsSpec',
  'EditorLensError',
  'EditorLensRecordsSpec',
  'EditorLensRootsSpec',
  'EditorLensTextMask',
  'EditorLensTextSpec',
  'fnv1a64Hex',
  'joinSensitivity',
  'LensDefinition',
  'PropagateTaintDeclassifyContext',
  'PropagateTaintOptions',
  'PropagateTaintResult',
  'propagateTaint',
  'ReadDocumentSensitivityOptions',
  'readDocumentSensitivity',
  'readExplicitSensitivityLabelFailClosed',
  'readSchemaRecordFieldSensitivities',
  'RecordLensHandle',
  'RecordLensSpec',
  'SchemaRecordField',
  'SchemaRecordSet',
  'SchemaSensitivitySource',
  'SensitivityDeclassification',
  'SensitivityLabel',
  'SensitivityLattice',
  'SensitivityLatticeSpec',
  'TaintCyclePolicy',
];

const FORMAT_PAINTER_SUBPATH_SYMBOLS = [
  'BaseFormatPainterPlugin',
  'FormatPainterPlugin',
  'formatPainterArm',
  'formatPainterCapture',
  'formatPainterCopy',
  'formatPainterDisarm',
  'formatPainterPaintFromPointer',
  'formatPainterPaste',
];

const NON_PRINTING_SUBPATH_SYMBOLS = [
  'BaseNonPrintingPlugin',
  'BaseNonPrintingPluginOptions',
  'DEFAULT_NON_PRINTING_SYMBOLS',
  'NonPrintingDecoration',
  'NonPrintingMarkKind',
  'NonPrintingPlugin',
  'NonPrintingPluginOptions',
  'NonPrintingState',
  'NonPrintingSymbols',
  'NonPrintingViewState',
  'collectNonPrintingEntryDecorations',
  'collectNonPrintingTextDecorations',
  'getNonPrintingBreakElementKind',
  'getNonPrintingSessionStore',
  'getNonPrintingViewStore',
  'nonPrintingIsEnabled',
  'nonPrintingSetEnabled',
  'nonPrintingToggle',
  'resolveNonPrintingSymbols',
];

const COMPILER_SUBPATH_SYMBOLS = ['SchemaPropertyKey', 'SchemaTarget'];

const PLUGIN_POINT_SYMBOLS = [
  'authoredDirectProperties',
  'authoredVeto',
  'definePluginPoint',
  'documentAdmission',
  'documentProjection',
  'editorSlot',
  'formatting',
  'locateAt',
  'nodeWriteVeto',
  'nonWritableContent',
  'nonWritableRoot',
  'revealTarget',
  'target',
  'transferAccept',
  'transferVeto',
  'txLocate',
  'txSelection',
];

export const ROOT_BARREL_REMAPS = new Map([
  ...HTML_PUBLIC_SYMBOLS.map((s) => [s, 'platejs/html']),
  ...HISTORY_SUBPATH_SYMBOLS.map((s) => [s, 'platejs/history']),
  ...LENS_SUBPATH_SYMBOLS.map((s) => [s, 'platejs/lens']),
  ...FORMAT_PAINTER_SUBPATH_SYMBOLS.map((s) => [s, 'platejs/react']),
  ...NON_PRINTING_SUBPATH_SYMBOLS.map((s) => [s, 'platejs/non-printing']),
  ...COMPILER_SUBPATH_SYMBOLS.map((s) => [s, 'platejs/compiler']),
  ...PLUGIN_POINT_SYMBOLS.map((s) => [s, 'platejs/core']),
]);

export const CORE_BARREL_REMAPS = new Map([
  ...HTML_PUBLIC_SYMBOLS.map((s) => [s, 'platejs/html']),
]);

/**
 * Internal-only symbols retired from `platejs/core`, `platejs/dom`, and root `platejs`
 * that have no public subpath replacement (flagged for manual review if imported).
 */
export const CORE_INTERNAL_ONLY_SYMBOLS = new Set([
  'applyInjectsToSpec',
  'CompileHtmlOptions',
  'CORE_INTERNAL_EDITOR_ATTRS',
  'decodeHtmlEntities',
  'defaultElementSpec',
  'escapeHtmlAttr',
  'escapeHtmlText',
  'forEachInjectProp',
  'HtmlCodecDescriptor',
  'HtmlRenderSpec',
  'INLINE_CONTENT_TAGS',
  'isProtectedEditorAttr',
  'isUnsafeCssValue',
  'isUnsafeStyleAttr',
  'LeafDecorationSpan',
  'matchesSingleHtmlRule',
  'parseStyleDeclarations',
  'renderBasicNodeToHtml',
  'renderDecoratedRawText',
  'renderLeafToHtml',
  'renderNodeToHtml',
  'ResolvedSanitizedAttrs',
  'resolveHtmlApi',
  'resolveInlineReplaceWinners',
  'resolveSanitizedAttrs',
  'SAFE_HTML_TAGS',
  'sanitizeHtmlFragment',
  'sanitizeSrcset',
  'sanitizeStyleString',
  'sanitizeTag',
  'sanitizeUrl',
  'serializeAttrs',
  'serializeStyle',
  'UnifiedRenderOptions',
  'URL_ATTRS',
  'VALID_ALIGNS',
  'VOID_TAGS',
]);

export const DOM_INTERNAL_ONLY_SYMBOLS = new Set([
  // reconciler
  'collectContentDOMChildren',
  'collectDirectChildElements',
  'collectOwnLeafTextNodes',
  'computeTextDiff',
  'createDomReconcilerCore',
  'createEmptyTextSpan',
  'createLinearSlotView',
  'createSlotPinRegistry',
  'descendDomPath',
  'DomReconcilerCore',
  'ensureMixedEmptyTextSpacers',
  'findDescendantEl',
  'findWidgetParts',
  'getContentContainer',
  'initEditorDomElementSlots',
  'isEditorChrome',
  'isSelfHostWrapper',
  'kitInjectFlags',
  'reconcileCommitToDOM',
  'resolveLeafTextNode',
  'resolvePinnedKeys',
  'safeRemoveNode',
  'SlicedContentDOM',
  'SlicedContentHostEntry',
  'SlicedContentState',
  'SlotPinRegistry',
  'toDOMPoint',
  'wrapTrailingSoftBreak',
  // selection-writes
  'adjustVirtualHideSuppress',
  'clearDOMSelection',
  'collapsedRangeRect',
  'DOMSelectionPoints',
  'DOMSelectionRecord',
  'DOMSelectionRecordSource',
  'forgetDOMSelectionRecord',
  'forgetDOMSelectionRecordWithin',
  'FORM_CONTROL_TAGS',
  'getCaretViewportRect',
  'getRecordedSelectionAssoc',
  'getSelectionForEditable',
  'getTreeForEditable',
  'isOwnedBlockVoidContentNode',
  'modifyDOMSelection',
  'readDOMSelectionPoints',
  'readDOMSelectionRange',
  'readDOMSelectionRecord',
  'recordDOMSelection',
  'restoreUnlockedInlineVoids',
  'sameDOMSelectionPoints',
  'writeDOMSelectionPoints',
  'writeDOMSelectionRange',
  'writeEditableDOMSelection',
  // drag-registry
  'clearDropIndicators',
  'DOMDragPortApi',
  'DropIndicator',
  'getAllMountedViews',
  'getLastFocusedViewForEditor',
  'getMountedViewsForEditor',
  'MountedViewEntry',
  'publishDropIndicator',
  'readDropIndicator',
  'subscribeDropIndicator',
  // editing-host
  'invertNonEditableAncestor',
  'invertWidgetChromeEditable',
  'isEditableFocusedElement',
  'isNativeTextControlElement',
  'syncContentDOMEditable',
  'syncWidgetContentReadOnly',
  // foreign-surface
  'collectShadowRoots',
  'createForeignSurfaceRegistry',
  'readShadowAwareSelectionPoints',
  'ShadowAwareSelectionPoints',
  // input/controller
  'attachInputController',
  'dataTransferFormats',
  'DataTransferFormatsDescriptor',
  'DOMCoverageCopyPolicy',
  'DOMCoverageSelectionPolicy',
  'fromDOMPoint',
  'InputBackend',
  'InputControllerHandle',
  'NativeEditLease',
  // stages, child-text-index, highlight-driver, observer, scheduler, html-render, ime internals
  'CHILD_TEXT_INDEX_THRESHOLD',
  'ChildTextIndex',
  'CompositionLeaseState',
  'createBlockElementFromHtml',
  'createDOMObserver',
  'createDomScheduler',
  'createHighlightDecorationDriver',
  'DEFER_COMPOSITION_MERGE_TAG',
  'DOMObserver',
  'DomScheduler',
  'DOMSelectionState',
  'hydrateNewBlockElement',
  'InputStage',
  'inputStages',
  'MeasureRequest',
  'parseHtmlElements',
  'renderLeafHtml',
  'renderNodeHtml',
  'renderNodesBatchHtml',
  'UpdateState',
]);

export const ROOT_INTERNAL_ONLY_SYMBOLS = new Set([
  'binarySearchAdditivePrefix',
  'chunkNodes',
  'collectNonPrintingEntryDecorations',
  'collectNonPrintingTextDecorations',
  'FragmentPropMode',
  'GetFragmentPropOptions',
  'getFragmentProp',
  'getInjectMatch',
  'NodeChunk',
  'setEditorTargetRuntime',
]);

const DEFAULT_SCAN_DIRS = [
  'packages',
  'apps',
  'private-apps',
  'business',
  'api',
  'plate-verify',
  'benchmarks',
  'tooling',
  'content/docs',
  'skills/plate',
];

const SKIP_REL_PREFIXES = [
  'tooling/scripts/codemods/',
  'tooling/oxlint/',
  'tooling/scripts/doc-contracts/',
  'packages/cli/src/codemod/',
  'content/docs/changelog/',
  'content/docs/releases/',
];

const SKIP_REL_FILES = new Set([
  'packages/cli/test/codemod.test.ts',
  'packages/cli/test/v53-to-v54-codemod.test.ts',
  'tooling/scripts/check-plate-doc-code-contracts.test.mjs',
  'tooling/scripts/check-retired-api-teaching.mjs',
  'tooling/scripts/check-retired-api-teaching.test.mjs',
  'tooling/scripts/check-removed-api-teaching.mjs',
  'tooling/scripts/check-removed-api-teaching.test.mjs',
]);

const SKIP_DIRS = new Set([
  '.generated',
  '.git',
  '.git-private',
  '.next',
  '.plate-ui-sync',
  '.registry-build',
  '.source',
  '.source-dev',
  '.tmp',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'public',
  'test-results',
  'tmp',
]);

const CODE_EXTS = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
]);
const DOC_EXTS = new Set(['.md', '.mdx']);

const BROWSER_EVAL_METHODS = new Set([
  '$eval',
  '$$eval',
  'addInitScript',
  'evaluate',
  'evaluateAll',
  'evaluateHandle',
]);

const SHARED_PROJECT = new Project({
  compilerOptions: { allowJs: true, jsx: 1 },
  manipulationSettings: { quoteKind: QuoteKind.Single },
  useInMemoryFileSystem: true,
});

function isPlateModule(spec, isInsidePlatejsSrc = false) {
  if (spec === 'platejs' || spec.startsWith('platejs/')) return true;
  if (!isInsidePlatejsSrc) return false;
  return spec.startsWith('./') || spec.startsWith('../');
}

function isPlateReactModule(spec, isInsidePlatejsSrc = false) {
  if (spec === 'platejs/react') return true;
  if (!isInsidePlatejsSrc) return false;
  return /(?:^|\/)(?:subpaths\/)?react(?:\/(?:index|provider|controller|content|elements))?$/.test(
    spec
  );
}

function isInsideBrowserEvaluate(node) {
  let cur = node.getParent();
  while (cur) {
    if (
      cur.isKind(SyntaxKind.ArrowFunction) ||
      cur.isKind(SyntaxKind.FunctionExpression)
    ) {
      const parent = cur.getParent();
      if (parent?.isKind(SyntaxKind.CallExpression)) {
        const expr = parent.getExpression();
        if (
          expr.isKind(SyntaxKind.PropertyAccessExpression) &&
          BROWSER_EVAL_METHODS.has(expr.getName()) &&
          parent.getArguments()[0] === cur
        ) {
          return true;
        }
      }
    }
    cur = cur.getParent();
  }
  return false;
}

const ALL_EXACT_CANDIDATE_TOKENS = [
  ...BASE_PLUGIN_RENAMES.keys(),
  ...SLATE_REACT_RENAMES.keys(),
  'RenderPlaceholderProps',
  ...ROOT_ALIAS_RENAMES.keys(),
  ...ROOT_BARREL_REMAPS.keys(),
  ...CORE_BARREL_REMAPS.keys(),
  ...CORE_INTERNAL_ONLY_SYMBOLS,
  ...DOM_INTERNAL_ONLY_SYMBOLS,
  ...ROOT_INTERNAL_ONLY_SYMBOLS,
];

const FAST_CANDIDATE_RE = new RegExp(
  `\\b(?:${[...new Set(ALL_EXACT_CANDIDATE_TOKENS)].join('|')})\\b`
);

const HAS_PLATE_SPECIFIER_RE = /['"]platejs(?:\/[^'"]*)?['"]/;

function collectTopLevelDeclaredNames(sf) {
  const names = new Set();
  for (const decl of sf.getImportDeclarations()) {
    const def = decl.getDefaultImport();
    if (def) names.add(def.getText());
    const ns = decl.getNamespaceImport();
    if (ns) names.add(ns.getText());
    for (const named of decl.getNamedImports()) {
      names.add(named.getAliasNode()?.getText() ?? named.getName());
    }
  }
  for (const stmt of sf.getStatements()) {
    if (stmt.isKind(SyntaxKind.VariableStatement)) {
      for (const d of stmt.getDeclarations()) {
        const nameNode = d.getNameNode();
        if (nameNode.isKind(SyntaxKind.Identifier)) {
          names.add(nameNode.getText());
        }
      }
    } else if (
      stmt.isKind(SyntaxKind.FunctionDeclaration) ||
      stmt.isKind(SyntaxKind.ClassDeclaration) ||
      stmt.isKind(SyntaxKind.InterfaceDeclaration) ||
      stmt.isKind(SyntaxKind.TypeAliasDeclaration) ||
      stmt.isKind(SyntaxKind.EnumDeclaration)
    ) {
      const name = stmt.getName();
      if (name) names.add(name);
    }
  }
  return names;
}

function pickUniqueLocalAlias(baseTarget, usedNames) {
  for (const prefix of ['Core', 'Headless', 'Plate']) {
    const candidate = `${prefix}${baseTarget}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
  let idx = 2;
  while (usedNames.has(`Core${baseTarget}${idx}`)) idx += 1;
  const candidate = `Core${baseTarget}${idx}`;
  usedNames.add(candidate);
  return candidate;
}

function isLocalIdentifierShadowed(idNode, targetName) {
  let cur = idNode.getParent();
  while (cur && !cur.isKind(SyntaxKind.SourceFile)) {
    if (
      cur.isKind(SyntaxKind.FunctionDeclaration) ||
      cur.isKind(SyntaxKind.FunctionExpression) ||
      cur.isKind(SyntaxKind.ArrowFunction) ||
      cur.isKind(SyntaxKind.MethodDeclaration)
    ) {
      for (const param of cur.getParameters()) {
        const pn = param.getNameNode();
        if (pn.isKind(SyntaxKind.Identifier) && pn.getText() === targetName) {
          return true;
        }
      }
    }
    if (cur.isKind(SyntaxKind.Block)) {
      for (const stmt of cur.getStatements()) {
        if (stmt.getStart() >= idNode.getStart()) break;
        if (stmt.isKind(SyntaxKind.VariableStatement)) {
          for (const d of stmt.getDeclarations()) {
            const dn = d.getNameNode();
            if (
              dn.isKind(SyntaxKind.Identifier) &&
              dn.getText() === targetName &&
              dn !== idNode
            ) {
              return true;
            }
          }
        }
      }
    }
    cur = cur.getParent();
  }
  return false;
}

function shouldRenameIdentifier(idNode) {
  if (idNode.wasForgotten()) return false;
  if (isInsideBrowserEvaluate(idNode)) return false;
  const parent = idNode.getParent();
  if (!parent) return false;
  if (
    parent.isKind(SyntaxKind.ImportSpecifier) ||
    parent.isKind(SyntaxKind.ImportClause) ||
    parent.isKind(SyntaxKind.NamespaceImport) ||
    parent.isKind(SyntaxKind.ExportSpecifier)
  ) {
    return false;
  }
  if (
    parent.isKind(SyntaxKind.PropertyAccessExpression) &&
    parent.getNameNode() === idNode
  ) {
    return false;
  }
  if (
    parent.isKind(SyntaxKind.PropertyAssignment) &&
    parent.getNameNode() === idNode
  ) {
    return false;
  }
  if (
    (parent.isKind(SyntaxKind.PropertySignature) ||
      parent.isKind(SyntaxKind.MethodSignature) ||
      parent.isKind(SyntaxKind.MethodDeclaration) ||
      parent.isKind(SyntaxKind.JsxAttribute)) &&
    parent.getNameNode() === idNode
  ) {
    return false;
  }
  if (parent.isKind(SyntaxKind.QualifiedName) && parent.getRight() === idNode) {
    return false;
  }
  if (
    (parent.isKind(SyntaxKind.VariableDeclaration) ||
      parent.isKind(SyntaxKind.Parameter) ||
      parent.isKind(SyntaxKind.FunctionDeclaration) ||
      parent.isKind(SyntaxKind.ClassDeclaration) ||
      parent.isKind(SyntaxKind.InterfaceDeclaration) ||
      parent.isKind(SyntaxKind.TypeAliasDeclaration)) &&
    parent.getNameNode() === idNode
  ) {
    return false;
  }
  if (isLocalIdentifierShadowed(idNode, idNode.getText())) {
    return false;
  }
  return true;
}

function addOrMergeNamedImport(
  sf,
  moduleSpec,
  { alias, isTypeOnly, name },
  preferTypeDecl = false
) {
  const decls = sf
    .getImportDeclarations()
    .filter(
      (d) =>
        d.getModuleSpecifierValue() === moduleSpec &&
        !d.getNamespaceImport() &&
        Boolean(d.getImportClause())
    );

  const localName = alias ?? name;
  for (const d of decls) {
    for (const existing of d.getNamedImports()) {
      const existingLocal =
        existing.getAliasNode()?.getText() ?? existing.getName();
      if (existing.getName() === name && existingLocal === localName) {
        // Upgrade type-only import to value import if needed
        if (!isTypeOnly && d.isTypeOnly()) {
          d.setIsTypeOnly(false);
          for (const other of d.getNamedImports()) {
            if (other !== existing && !other.isTypeOnly()) {
              other.setIsTypeOnly(true);
            }
          }
        } else if (!isTypeOnly && existing.isTypeOnly()) {
          existing.setIsTypeOnly(false);
        }
        return;
      }
    }
  }

  let targetDecl = isTypeOnly
    ? (decls.find((d) => d.isTypeOnly()) ?? decls.find((d) => !d.isTypeOnly()))
    : decls.find((d) => !d.isTypeOnly());

  if (!targetDecl && !isTypeOnly && decls.length > 0 && decls[0].isTypeOnly()) {
    targetDecl = decls[0];
    targetDecl.setIsTypeOnly(false);
    for (const existing of targetDecl.getNamedImports()) {
      if (!existing.isTypeOnly()) existing.setIsTypeOnly(true);
    }
  }

  if (targetDecl) {
    const useInlineType = isTypeOnly && !targetDecl.isTypeOnly();
    targetDecl.addNamedImport({
      alias: alias && alias !== name ? alias : undefined,
      isTypeOnly: useInlineType,
      name,
    });
    return;
  }

  sf.addImportDeclaration({
    isTypeOnly: isTypeOnly && preferTypeDecl,
    moduleSpecifier: moduleSpec,
    namedImports: [
      {
        alias: alias && alias !== name ? alias : undefined,
        isTypeOnly: isTypeOnly && !preferTypeDecl,
        name,
      },
    ],
  });
}

function addOrMergeNamedExport(sf, moduleSpec, { alias, isTypeOnly, name }) {
  const decls = sf
    .getExportDeclarations()
    .filter(
      (d) =>
        d.getModuleSpecifierValue() === moduleSpec && !d.isNamespaceExport()
    );
  const exportedName = alias ?? name;
  for (const d of decls) {
    for (const existing of d.getNamedExports()) {
      const existingOut =
        existing.getAliasNode()?.getText() ?? existing.getName();
      if (existing.getName() === name && existingOut === exportedName) {
        return;
      }
    }
  }
  const targetDecl = isTypeOnly
    ? (decls.find((d) => d.isTypeOnly()) ?? decls.find((d) => !d.isTypeOnly()))
    : decls.find((d) => !d.isTypeOnly());
  if (targetDecl) {
    const useInlineType = isTypeOnly && !targetDecl.isTypeOnly();
    targetDecl.addNamedExport({
      alias: alias && alias !== name ? alias : undefined,
      isTypeOnly: useInlineType,
      name,
    });
    return;
  }
  sf.addExportDeclaration({
    isTypeOnly,
    moduleSpecifier: moduleSpec,
    namedExports: [
      {
        alias: alias && alias !== name ? alias : undefined,
        name,
      },
    ],
  });
}

function emptyStats() {
  return {
    item1BasePlugins: 0,
    item2SlateReactAliases: 0,
    item3BarrelRemaps: 0,
    manualReview: 0,
  };
}

export function transformCode(code, filePath = 'file.tsx') {
  const normalizedPath = filePath.split(path.sep).join('/');
  const isInsidePlatejsSrc =
    normalizedPath.includes('packages/platejs/src/') &&
    !normalizedPath.includes('.spec.') &&
    !normalizedPath.includes('.test.');

  if (!isInsidePlatejsSrc && !HAS_PLATE_SPECIFIER_RE.test(code)) {
    return { changed: false, code, stats: emptyStats(), warnings: [] };
  }
  if (!FAST_CANDIDATE_RE.test(code)) {
    return { changed: false, code, stats: emptyStats(), warnings: [] };
  }

  const isBarrelDefinitionFile =
    normalizedPath.endsWith('packages/platejs/src/core/index.ts') ||
    normalizedPath.endsWith('packages/platejs/src/dom/index.ts') ||
    normalizedPath.endsWith('packages/platejs/src/subpaths/root/index.ts') ||
    normalizedPath.endsWith('packages/platejs/src/subpaths/root/plugins.ts') ||
    normalizedPath.endsWith('packages/platejs/src/subpaths/react/index.ts') ||
    normalizedPath.endsWith('packages/platejs/src/react/index.ts');

  const virtualPath = /\.(?:tsx|jsx)$/i.test(normalizedPath)
    ? '/__ax_w11_virtual__.tsx'
    : '/__ax_w11_virtual__.ts';
  const sf = SHARED_PROJECT.createSourceFile(virtualPath, code, {
    overwrite: true,
  });

  try {
    const stats = emptyStats();
    const warnings = [];
    const addWarning = (msg) => {
      if (!warnings.includes(msg)) {
        warnings.push(msg);
        stats.manualReview += 1;
      }
    };

    let changed = false;

    // Track local identifier renames: oldLocalName -> newLocalName
    const localRenames = new Map();
    // Track RenderPlaceholderProps local names (special inline type expression)
    const placeholderPropLocalNames = new Set();
    // Track RenderVoidProps local names to warn on .selected / .focused access
    const renderVoidLocalNames = new Set();
    // Track EditorController local names to warn if <EditorController> has no `editor` prop
    const editorControllerLocalNames = new Set();

    const declaredNames = collectTopLevelDeclaredNames(sf);
    const pendingImports = [];
    const pendingExports = [];

    // 1. Process ImportDeclarations
    const importDecls = [...sf.getImportDeclarations()];
    for (const decl of importDecls) {
      if (decl.wasForgotten()) continue;
      const spec = decl.getModuleSpecifierValue();
      const declIsTypeOnly = decl.isTypeOnly();
      const plateMod = isPlateModule(spec, isInsidePlatejsSrc);
      const reactMod = isPlateReactModule(spec, isInsidePlatejsSrc);
      if (!plateMod && !reactMod) continue;

      const namedImports = [...decl.getNamedImports()];
      for (const named of namedImports) {
        if (named.wasForgotten()) continue;
        const origName = named.getName();
        const aliasNode = named.getAliasNode();
        const origAlias = aliasNode?.getText();
        const localName = origAlias ?? origName;
        const symIsTypeOnly = declIsTypeOnly || named.isTypeOnly();

        // Check internal-only barrel warnings (Item 3)
        if (!isInsidePlatejsSrc) {
          if (
            spec === 'platejs/dom' &&
            DOM_INTERNAL_ONLY_SYMBOLS.has(origName)
          ) {
            addWarning(
              `internal-dom-barrel: '${origName}' is internal-only and removed from 'platejs/dom'`
            );
          } else if (
            spec === 'platejs/core' &&
            CORE_INTERNAL_ONLY_SYMBOLS.has(origName)
          ) {
            addWarning(
              `internal-core-barrel: '${origName}' is internal-only and removed from 'platejs/core'`
            );
          } else if (
            spec === 'platejs' &&
            (ROOT_INTERNAL_ONLY_SYMBOLS.has(origName) ||
              CORE_INTERNAL_ONLY_SYMBOLS.has(origName))
          ) {
            addWarning(
              `internal-root-barrel: '${origName}' is internal-only and removed from 'platejs'`
            );
          }
        }

        // Special Item 2 case: RenderPlaceholderProps from platejs/react
        if (reactMod && origName === 'RenderPlaceholderProps') {
          placeholderPropLocalNames.add(localName);
          named.remove();
          pendingImports.push({
            alias: undefined,
            isTypeOnly: true,
            moduleSpec: spec,
            name: 'PlateViewProps',
            preferTypeDecl: false,
          });
          stats.item2SlateReactAliases += 1;
          changed = true;
          continue;
        }

        // Determine target name & target module
        let targetName = origName;
        let targetModule = spec;
        let category = null;

        // Item 1: Base*Plugin rename
        if (BASE_PLUGIN_RENAMES.has(origName)) {
          targetName = BASE_PLUGIN_RENAMES.get(origName);
          category = 'item1';
          if (origName === 'BaseUploadPlugin') {
            addWarning(
              `behavioral-collision: BaseUploadPlugin -> UploadPlugin (UploadPlugin includes drag-and-drop facets; verify headless drag-drop expectations)`
            );
          }
        }

        // Item 2: Slate-era React alias rename (only on platejs/react)
        if (reactMod && SLATE_REACT_RENAMES.has(origName)) {
          targetName = SLATE_REACT_RENAMES.get(origName);
          category = 'item2';
          if (origName === 'RenderVoidProps') {
            renderVoidLocalNames.add(localName);
          } else if (origName === 'EditorController') {
            editorControllerLocalNames.add(localName);
          }
        }

        // Item 3a: Root alias rename
        if (spec === 'platejs' && ROOT_ALIAS_RENAMES.has(origName)) {
          targetName = ROOT_ALIAS_RENAMES.get(origName);
          category = 'item3';
        }

        // Item 3b: Barrel subpath remapping (external / test / doc / package-specifier imports)
        if (!isBarrelDefinitionFile) {
          if (spec === 'platejs' && ROOT_BARREL_REMAPS.has(origName)) {
            targetModule = ROOT_BARREL_REMAPS.get(origName);
            if (!category) category = 'item3';
            else stats.item3BarrelRemaps += 1;
          } else if (
            spec === 'platejs/core' &&
            CORE_BARREL_REMAPS.has(origName)
          ) {
            targetModule = CORE_BARREL_REMAPS.get(origName);
            if (!category) category = 'item3';
            else stats.item3BarrelRemaps += 1;
          }
        }

        if (targetName === origName && targetModule === spec) continue;

        if (category === 'item1') stats.item1BasePlugins += 1;
        else if (category === 'item2') stats.item2SlateReactAliases += 1;
        else if (category === 'item3') stats.item3BarrelRemaps += 1;

        // Compute new local binding name cleanly (collision-aware!)
        let newAlias = origAlias;
        if (!origAlias && targetName !== origName) {
          // Check if targetName is ALREADY imported in the SAME targetModule (deduplicate!)
          const sameModHasTarget = sf
            .getImportDeclarations()
            .some(
              (d) =>
                d.getModuleSpecifierValue() === targetModule &&
                d
                  .getNamedImports()
                  .some(
                    (other) =>
                      other !== named &&
                      other.getName() === targetName &&
                      !other.getAliasNode()
                  )
            );
          if (sameModHasTarget) {
            // Same module already imports targetName unaliased -> deduplicate & rewrite refs
            named.remove();
            localRenames.set(localName, targetName);
            changed = true;
            continue;
          }

          // Check if targetName collides with another binding in file scope
          if (declaredNames.has(targetName)) {
            const safeLocal = pickUniqueLocalAlias(targetName, declaredNames);
            newAlias = safeLocal;
            localRenames.set(localName, safeLocal);
          } else {
            declaredNames.add(targetName);
            localRenames.set(localName, targetName);
          }
        } else if (origAlias && origAlias === targetName) {
          // Collapse redundant `BaseBoldPlugin as BoldPlugin` -> `BoldPlugin`
          newAlias = undefined;
        }

        if (targetModule !== spec) {
          named.remove();
          pendingImports.push({
            alias: newAlias,
            isTypeOnly: symIsTypeOnly,
            moduleSpec: targetModule,
            name: targetName,
            preferTypeDecl: declIsTypeOnly,
          });
        } else {
          const existingSame = decl
            .getNamedImports()
            .find(
              (other) =>
                other !== named &&
                other.getName() === targetName &&
                (other.getAliasNode()?.getText() ?? undefined) === newAlias
            );
          if (existingSame) {
            if (!symIsTypeOnly && existingSame.isTypeOnly()) {
              existingSame.setIsTypeOnly(false);
            }
            named.remove();
          } else {
            named.setName(targetName);
            if (newAlias) {
              named.setAlias(newAlias);
            } else if (named.getAliasNode()) {
              named.removeAlias();
            }
          }
        }
        changed = true;
      }

      // Remove now-empty named import declarations (ts-morph removes importClause when the last named import is removed)
      if (
        !decl.wasForgotten() &&
        namedImports.length > 0 &&
        !decl.getDefaultImport() &&
        !decl.getNamespaceImport() &&
        decl.getNamedImports().length === 0
      ) {
        decl.remove();
      }
    }

    // Apply pending moved imports
    for (const item of pendingImports) {
      addOrMergeNamedImport(sf, item.moduleSpec, item, item.preferTypeDecl);
    }

    // 2. Process ExportDeclarations (re-exports)
    if (!isBarrelDefinitionFile) {
      const exportDecls = [...sf.getExportDeclarations()];
      for (const decl of exportDecls) {
        if (decl.wasForgotten() || decl.isNamespaceExport()) continue;
        const spec = decl.getModuleSpecifierValue();
        if (!spec) continue;
        const declIsTypeOnly = decl.isTypeOnly();
        const plateMod = isPlateModule(spec, isInsidePlatejsSrc);
        const reactMod = isPlateReactModule(spec, isInsidePlatejsSrc);
        if (!plateMod && !reactMod) continue;

        for (const named of [...decl.getNamedExports()]) {
          if (named.wasForgotten()) continue;
          const origName = named.getName();
          const origAlias = named.getAliasNode()?.getText();
          const symIsTypeOnly = declIsTypeOnly || named.isTypeOnly();

          let targetName = origName;
          let targetModule = spec;
          let category = null;

          if (BASE_PLUGIN_RENAMES.has(origName)) {
            targetName = BASE_PLUGIN_RENAMES.get(origName);
            category = 'item1';
          }
          if (reactMod && SLATE_REACT_RENAMES.has(origName)) {
            targetName = SLATE_REACT_RENAMES.get(origName);
            category = 'item2';
          }
          if (spec === 'platejs' && ROOT_ALIAS_RENAMES.has(origName)) {
            targetName = ROOT_ALIAS_RENAMES.get(origName);
            category = 'item3';
          }
          if (spec === 'platejs' && ROOT_BARREL_REMAPS.has(origName)) {
            targetModule = ROOT_BARREL_REMAPS.get(origName);
            if (!category) category = 'item3';
            else stats.item3BarrelRemaps += 1;
          } else if (
            spec === 'platejs/core' &&
            CORE_BARREL_REMAPS.has(origName)
          ) {
            targetModule = CORE_BARREL_REMAPS.get(origName);
            if (!category) category = 'item3';
            else stats.item3BarrelRemaps += 1;
          }

          if (targetName === origName && targetModule === spec) continue;

          if (category === 'item1') stats.item1BasePlugins += 1;
          else if (category === 'item2') stats.item2SlateReactAliases += 1;
          else if (category === 'item3') stats.item3BarrelRemaps += 1;

          const newAlias = origAlias === targetName ? undefined : origAlias;

          if (targetModule !== spec) {
            named.remove();
            pendingExports.push({
              alias: newAlias,
              isTypeOnly: symIsTypeOnly,
              moduleSpec: targetModule,
              name: targetName,
            });
          } else {
            const dup = decl
              .getNamedExports()
              .find(
                (other) =>
                  other !== named &&
                  other.getName() === targetName &&
                  (other.getAliasNode()?.getText() ?? undefined) === newAlias
              );
            if (dup) {
              named.remove();
            } else {
              named.setName(targetName);
              if (newAlias) {
                named.setAlias(newAlias);
              } else if (named.getAliasNode()) {
                named.removeAlias();
              }
            }
          }
          changed = true;
        }

        if (!decl.wasForgotten() && decl.getNamedExports().length === 0) {
          decl.remove();
        }
      }

      for (const item of pendingExports) {
        addOrMergeNamedExport(sf, item.moduleSpec, item);
      }
    }

    // 3. Inspect EditorController JSX tags before rewriting identifiers
    if (editorControllerLocalNames.size > 0) {
      for (const jsx of [
        ...sf.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
        ...sf.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
      ]) {
        if (jsx.wasForgotten() || isInsideBrowserEvaluate(jsx)) continue;
        const tag = jsx.getTagNameNode().getText();
        if (!editorControllerLocalNames.has(tag)) continue;
        const hasEditorProp = jsx
          .getAttributes()
          .some(
            (a) =>
              a.isKind(SyntaxKind.JsxAttribute) &&
              a.getNameNode().getText() === 'editor'
          );
        if (!hasEditorProp) {
          addWarning(
            `manual-review: <${tag}> without an editor prop was rewritten to <EditorRoot>; verify multi-root coordination`
          );
        }
      }
    }

    // 4. Inspect RenderVoidProps parameter usages for .selected / .focused
    if (renderVoidLocalNames.size > 0) {
      for (const param of sf.getDescendantsOfKind(SyntaxKind.Parameter)) {
        if (param.wasForgotten() || isInsideBrowserEvaluate(param)) continue;
        const typeNode = param.getTypeNode();
        if (!typeNode) continue;
        const typeText = typeNode.getText();
        if (
          ![...renderVoidLocalNames].some((n) =>
            new RegExp(`\\b${n}\\b`).test(typeText)
          )
        ) {
          continue;
        }
        const nameNode = param.getNameNode();
        if (nameNode.isKind(SyntaxKind.ObjectBindingPattern)) {
          for (const el of nameNode.getElements()) {
            const prop = el.getPropertyNameNode()?.getText() ?? el.getName();
            if (prop === 'selected' || prop === 'focused') {
              addWarning(
                `manual-review: RenderVoidProps destructures '${prop}'; migrate to useElementSelected() on EditorElementProps`
              );
            }
          }
        }
      }
    }

    // 5 & 6. Rewrite RenderPlaceholderProps type references & local identifier references
    // in one O(n) string splice pass (avoids O(edits * fileSize) ts-morph reparses).
    const textEdits = [];
    const seenStarts = new Set();
    const queueEdit = (start, end, text) => {
      if (seenStarts.has(start)) return;
      seenStarts.add(start);
      textEdits.push({ end, start, text });
    };

    if (placeholderPropLocalNames.size > 0) {
      for (const typeRef of sf.getDescendantsOfKind(SyntaxKind.TypeReference)) {
        if (typeRef.wasForgotten() || isInsideBrowserEvaluate(typeRef)) {
          continue;
        }
        const typeName = typeRef.getTypeName();
        if (
          typeName.isKind(SyntaxKind.Identifier) &&
          placeholderPropLocalNames.has(typeName.getText())
        ) {
          queueEdit(
            typeRef.getStart(),
            typeRef.getEnd(),
            PLACEHOLDER_PROPS_TYPE_EXPR
          );
        }
      }
    }

    if (localRenames.size > 0) {
      // Handle local `export { BaseBoldPlugin }` (without module specifier)
      for (const expDecl of sf.getExportDeclarations()) {
        if (expDecl.wasForgotten() || expDecl.getModuleSpecifierValue()) {
          continue;
        }
        for (const ne of expDecl.getNamedExports()) {
          const name = ne.getName();
          const target = localRenames.get(name);
          if (!target) continue;
          const nameNode = ne.getNameNode();
          queueEdit(nameNode.getStart(), nameNode.getEnd(), target);
        }
      }

      // Handle ShorthandPropertyAssignment `{ BaseBoldPlugin }` -> `{ BaseBoldPlugin: BoldPlugin }`
      for (const shortProp of sf.getDescendantsOfKind(
        SyntaxKind.ShorthandPropertyAssignment
      )) {
        if (shortProp.wasForgotten() || isInsideBrowserEvaluate(shortProp)) {
          continue;
        }
        const name = shortProp.getName();
        const target = localRenames.get(name);
        if (
          !target ||
          isLocalIdentifierShadowed(shortProp.getNameNode(), name)
        ) {
          continue;
        }
        queueEdit(
          shortProp.getStart(),
          shortProp.getEnd(),
          `${name}: ${target}`
        );
      }

      // Rewrite all remaining identifier references in one pass
      for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
        if (id.wasForgotten()) continue;
        const name = id.getText();
        const target = localRenames.get(name);
        if (!target) continue;
        if (seenStarts.has(id.getStart())) continue;
        if (!shouldRenameIdentifier(id)) continue;
        queueEdit(id.getStart(), id.getEnd(), target);
      }
    }

    // Scan embedded generated TS/JS template/string literals containing
    // `import { ... } from 'platejs...'` so harnesses in api/, benchmarks/,
    // and tooling/scripts/ceo/ cannot slip past --check.
    const EMBEDDED_IMPORT_RE =
      /\bimport\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"](platejs(?:\/[^'"]+)?)['"]/gu;
    const scanEmbeddedText = (rawText) => {
      if (!rawText.includes('platejs')) return;
      for (const m of rawText.matchAll(EMBEDDED_IMPORT_RE)) {
        const specBody = m[1];
        const mod = m[2];
        for (const part of specBody.split(',')) {
          const cleaned = part
            .trim()
            .replace(/^type\s+/u, '')
            .split(/\s+as\s+/u)[0]
            ?.trim();
          if (!cleaned) continue;
          if (BASE_PLUGIN_RENAMES.has(cleaned)) {
            stats.manualReview += 1;
            warnings.push(
              `embedded-retired-import: "${cleaned}" from "${mod}" -> "${BASE_PLUGIN_RENAMES.get(cleaned)}"`
            );
          } else if (
            mod === 'platejs/react' &&
            (SLATE_REACT_RENAMES.has(cleaned) ||
              cleaned === 'RenderPlaceholderProps')
          ) {
            stats.manualReview += 1;
            warnings.push(
              `embedded-retired-import: "${cleaned}" from "platejs/react"`
            );
          } else if (
            mod === 'platejs' &&
            (ROOT_BARREL_REMAPS.has(cleaned) || ROOT_ALIAS_RENAMES.has(cleaned))
          ) {
            stats.manualReview += 1;
            warnings.push(
              `embedded-retired-import: "${cleaned}" from "platejs"`
            );
          }
        }
      }
    };
    for (const lit of [
      ...sf.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
      ...sf.getDescendantsOfKind(SyntaxKind.StringLiteral),
    ]) {
      if (lit.wasForgotten()) continue;
      scanEmbeddedText(lit.getLiteralText());
    }
    for (const tpl of sf.getDescendantsOfKind(SyntaxKind.TemplateExpression)) {
      if (tpl.wasForgotten()) continue;
      let joined = tpl.getHead().getLiteralText();
      for (const span of tpl.getTemplateSpans()) {
        joined += `, ${span.getLiteral().getLiteralText()}`;
      }
      scanEmbeddedText(joined);
    }

    let outCode = changed || textEdits.length > 0 ? sf.getFullText() : code;
    if (textEdits.length > 0) {
      textEdits.sort((a, b) => b.start - a.start);
      for (const edit of textEdits) {
        outCode =
          outCode.slice(0, edit.start) + edit.text + outCode.slice(edit.end);
      }
      changed = true;
    }

    return {
      changed,
      code: changed ? outCode : code,
      stats,
      warnings,
    };
  } finally {
    SHARED_PROJECT.removeSourceFile(sf);
  }
}

/**
 * Splits Markdown/MDX into fenced code blocks using the exact same fence rules
 * as check-retired-api-teaching.mjs: skips `diff`, `v53`, and `legacy` fences.
 */
export function transformMarkdown(markdown, filePath = 'doc.mdx') {
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n';
  const lines = markdown.split(/\r?\n/u);
  const stats = emptyStats();
  const warnings = [];
  let changed = false;

  let startIndex = 0;
  if (lines[0] === '---') {
    const closeIdx = lines.indexOf('---', 1);
    if (closeIdx !== -1) startIndex = closeIdx + 1;
  }

  const outLines = lines.slice(0, startIndex);
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    const openMatch = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/u.exec(line);
    if (
      openMatch &&
      (!openMatch[2].startsWith('`') || !openMatch[3].includes('`'))
    ) {
      const indent = openMatch[1];
      const fenceChars = openMatch[2];
      const info = openMatch[3].trim();
      const firstSpace = info.search(/\s/u);
      const lang = (
        firstSpace === -1 ? info : info.slice(0, firstSpace)
      ).toLowerCase();
      const meta = firstSpace === -1 ? '' : info.slice(firstSpace + 1).trim();

      const bodyLines = [];
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(lines[j]);
        if (
          closeMatch &&
          closeMatch[1].startsWith(fenceChars[0]) &&
          closeMatch[1].length >= fenceChars.length
        ) {
          closeIdx = j;
          break;
        }
        bodyLines.push(lines[j]);
      }

      if (closeIdx === -1) {
        // Unclosed fence: preserve verbatim
        outLines.push(...lines.slice(i));
        break;
      }

      const rawBody = bodyLines.join('\n');
      const isDiff = lang === 'diff';
      const isCodeLang = CODE_FENCE_LANGS.has(lang);
      const isLegacy = isCodeLang && isLegacyCodeFence(meta, rawBody);

      if (!isDiff && isCodeLang && !isLegacy) {
        const ext = lang === 'tsx' || lang === 'jsx' ? '.tsx' : '.ts';
        try {
          const res = transformCode(rawBody, `${filePath}.L${i + 2}${ext}`);
          warnings.push(...res.warnings);
          stats.item1BasePlugins += res.stats.item1BasePlugins;
          stats.item2SlateReactAliases += res.stats.item2SlateReactAliases;
          stats.item3BarrelRemaps += res.stats.item3BarrelRemaps;
          stats.manualReview += res.stats.manualReview;
          if (res.changed && res.code !== rawBody) {
            changed = true;
            const nextBody = res.code.endsWith('\n')
              ? res.code.slice(0, -1)
              : res.code;
            outLines.push(`${indent}${fenceChars}${openMatch[3]}`);
            outLines.push(...nextBody.split('\n'));
            outLines.push(lines[closeIdx]);
            i = closeIdx + 1;
            continue;
          }
        } catch {
          // Ignore non-parseable prose/pseudo fences
        }
      }

      outLines.push(...lines.slice(i, closeIdx + 1));
      i = closeIdx + 1;
      continue;
    }

    outLines.push(line);
    i += 1;
  }

  return {
    changed,
    code: changed ? outLines.join(newline) : markdown,
    stats,
    warnings,
  };
}

function collectFiles(roots) {
  const files = [];
  const walk = (p) => {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    if (st.isFile()) {
      const ext = path.extname(p);
      if (CODE_EXTS.has(ext) || DOC_EXTS.has(ext)) files.push(p);
      return;
    }
    if (!st.isDirectory()) return;
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.next')) continue;
      walk(path.join(p, entry.name));
    }
  };
  for (const r of roots) walk(path.resolve(REPO_ROOT, r));
  return files.sort((a, b) => a.localeCompare(b));
}

export function runCli(argv = process.argv.slice(2)) {
  const modeWrite = argv.includes('--write');
  const modeReport = argv.includes('--report');
  const modeJson = argv.includes('--json');
  const rawTargets = argv.filter((a) => !a.startsWith('--'));
  const targets = rawTargets.length ? rawTargets : DEFAULT_SCAN_DIRS;
  const files = collectFiles(targets);

  const dirty = [];
  const allWarnings = [];
  const totals = emptyStats();
  const byCategoryFiles = {
    item1BasePlugins: 0,
    item2SlateReactAliases: 0,
    item3BarrelRemaps: 0,
  };
  const byArea = {
    docs: { dirty: 0, scanned: 0 },
    privateApps: { dirty: 0, scanned: 0 },
    publicCode: { dirty: 0, scanned: 0 },
  };

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    if (SKIP_REL_FILES.has(rel) || path.basename(file) === 'CHANGELOG.md') {
      continue;
    }
    if (SKIP_REL_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;

    const ext = path.extname(file);
    const isDoc = DOC_EXTS.has(ext);
    const area = isDoc
      ? byArea.docs
      : rel.startsWith('private-apps/')
        ? byArea.privateApps
        : byArea.publicCode;
    area.scanned += 1;

    const src = fs.readFileSync(file, 'utf-8');
    const res = isDoc ? transformMarkdown(src, file) : transformCode(src, file);

    totals.item1BasePlugins += res.stats.item1BasePlugins;
    totals.item2SlateReactAliases += res.stats.item2SlateReactAliases;
    totals.item3BarrelRemaps += res.stats.item3BarrelRemaps;
    totals.manualReview += res.stats.manualReview;

    if (res.stats.item1BasePlugins > 0) byCategoryFiles.item1BasePlugins += 1;
    if (res.stats.item2SlateReactAliases > 0) {
      byCategoryFiles.item2SlateReactAliases += 1;
    }
    if (res.stats.item3BarrelRemaps > 0) byCategoryFiles.item3BarrelRemaps += 1;

    for (const w of res.warnings) allWarnings.push(`${rel}: ${w}`);

    if (res.changed && res.code !== src) {
      dirty.push(rel);
      area.dirty += 1;
      if (modeWrite) {
        fs.writeFileSync(file, res.code, 'utf-8');
      }
    }
  }

  if (modeReport) {
    const report = {
      byArea,
      byCategoryFiles,
      dirtyFiles: dirty.length,
      manualReviewWarnings: allWarnings.length,
      rewrites: totals,
      scannedFiles:
        byArea.publicCode.scanned +
        byArea.privateApps.scanned +
        byArea.docs.scanned,
      warningSample: allWarnings.slice(0, 30),
    };
    if (modeJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('AX-W11 Public Surface Cleanup Report');
      console.log('------------------------------------');
      console.log(
        `Scanned: ${report.scannedFiles} files (public code: ${byArea.publicCode.scanned}, private-apps: ${byArea.privateApps.scanned}, docs: ${byArea.docs.scanned})`
      );
      console.log(
        `Dirty:   ${report.dirtyFiles} files (public code: ${byArea.publicCode.dirty}, private-apps: ${byArea.privateApps.dirty}, docs: ${byArea.docs.dirty})`
      );
      console.log('Rewrites by category:');
      console.log(
        `  Item 1 (Base*Plugin):         ${totals.item1BasePlugins} symbol rewrites across ${byCategoryFiles.item1BasePlugins} files`
      );
      console.log(
        `  Item 2 (Slate React aliases): ${totals.item2SlateReactAliases} symbol rewrites across ${byCategoryFiles.item2SlateReactAliases} files`
      );
      console.log(
        `  Item 3 (Barrel remaps):       ${totals.item3BarrelRemaps} symbol rewrites across ${byCategoryFiles.item3BarrelRemaps} files`
      );
      console.log(`Manual-review warnings:         ${allWarnings.length}`);
      if (allWarnings.length > 0) {
        for (const w of allWarnings.slice(0, 25)) console.log(`  - ${w}`);
        if (allWarnings.length > 25) {
          console.log(`  ... and ${allWarnings.length - 25} more`);
        }
      }
    }
    return 0;
  }

  if (modeWrite) {
    if (allWarnings.length) {
      console.warn(`Manual-review items (${allWarnings.length}):`);
      for (const w of allWarnings.slice(0, 50)) console.warn(`  ${w}`);
    }
    console.log(
      `Rewrote ${dirty.length} file(s) across ${files.length} scanned.`
    );
    return 0;
  }

  if (dirty.length || allWarnings.length) {
    if (dirty.length) {
      console.error(
        `ax-w11-public-surface --check failed: ${dirty.length} file(s) need migration:`
      );
      for (const f of dirty.slice(0, 50)) console.error(`  ${f}`);
    }
    if (allWarnings.length) {
      console.error(
        `ax-w11-public-surface --check failed: ${allWarnings.length} manual-review warning(s):`
      );
      for (const w of allWarnings.slice(0, 50)) console.error(`  ${w}`);
    }
    return 1;
  }

  console.log(
    `ax-w11-public-surface --check passed (${files.length} files clean).`
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  process.exit(runCli());
}
