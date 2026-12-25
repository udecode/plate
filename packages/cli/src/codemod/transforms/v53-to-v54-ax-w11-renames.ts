export type V53SymbolRenameRule = Readonly<{
  diagnostic?: Readonly<{
    code: string;
    hint?: string;
    kind: 'manual' | 'warning';
    message: string;
  }>;
  isTypeOnly?: boolean;
  targetModule: string;
  targetName: string;
}>;

const AX_W11_BASE_PLUGIN_TARGETS: Readonly<Record<string, readonly string[]>> =
  {
    platejs: [
      'BaseBlockquotePlugin',
      'BaseBoldPlugin',
      'BaseBookmarkPlugin',
      'BaseCodeBlockPlugin',
      'BaseCodeHighlightPlugin',
      'BaseCodePlugin',
      'BaseFontBackgroundColorPlugin',
      'BaseFontColorPlugin',
      'BaseFontFamilyPlugin',
      'BaseFontSizePlugin',
      'BaseFormattingPlugin',
      'BaseHeadingPlugin',
      'BaseHighlightPlugin',
      'BaseHorizontalRulePlugin',
      'BaseIndentPlugin',
      'BaseItalicPlugin',
      'BaseKbdPlugin',
      'BaseLineHeightPlugin',
      'BaseLinkPlugin',
      'BaseListPlugin',
      'BasePageFlowPlugin',
      'BaseParagraphBorderPlugin',
      'BaseParagraphPlugin',
      'BaseParagraphShadingPlugin',
      'BaseScriptPlugin',
      'BaseStrikethroughPlugin',
      'BaseTextAlignPlugin',
      'BaseUnderlinePlugin',
    ],
    'platejs/board': [
      'BaseBoardArrowPlugin',
      'BaseBoardFramePlugin',
      'BaseBoardGeoPlugin',
      'BaseBoardImagePlugin',
      'BaseBoardNotePlugin',
      'BaseBoardPlugin',
      'BaseBoardStrokePlugin',
      'BaseBoardTextPlugin',
    ],
    'platejs/board/react': ['BaseBoardPlugin'],
    'platejs/callout': ['BaseCalloutPlugin', 'BaseCalloutPluginOptions'],
    'platejs/column': [
      'BaseColumnGroupPlugin',
      'BaseColumnItemPlugin',
      'BaseColumnPluginOptions',
    ],
    'platejs/comments': ['BaseCommentsPlugin'],
    'platejs/comments/react': ['BaseCommentsPlugin'],
    'platejs/database': [
      'BaseDatabasePlugin',
      'BaseDatabasePluginOptions',
      'BaseDatabasePluginState',
    ],
    'platejs/date': ['BaseDatePlugin', 'BaseDatePluginOptions'],
    'platejs/details': [
      'BaseDetailsPlugin',
      'BaseDetailsPluginOptions',
      'BaseDetailsSummaryPlugin',
    ],
    'platejs/dnd': ['BaseDndPlugin'],
    'platejs/field': ['BaseFieldPlugin'],
    'platejs/find': ['BaseFindPlugin', 'BaseFindPluginOptions'],
    'platejs/footnote': [
      'BaseFootnoteDefinitionPlugin',
      'BaseFootnoteDefinitionPluginOptions',
      'BaseFootnotePlugin',
      'BaseFootnotePluginOptions',
    ],
    'platejs/ink': ['BaseInkPlugin'],
    'platejs/lint': ['BaseLintOptions', 'BaseLintPlugin'],
    'platejs/lock': ['BaseLockPlugin'],
    'platejs/markdown': ['BaseLiveMarkdownPlugin'],
    'platejs/markdown/live': ['BaseLiveMarkdownPlugin'],
    'platejs/math': ['BaseEquationPlugin', 'BaseInlineEquationPlugin'],
    'platejs/media': [
      'BaseAudioPlugin',
      'BaseFilePlugin',
      'BaseImagePlugin',
      'BaseMediaEmbedPlugin',
      'BaseMediaPluginOptions',
      'BaseVideoPlugin',
    ],
    'platejs/mention': ['BaseMentionPlugin', 'BaseMentionPluginOptions'],
    'platejs/pagination': ['BasePaginationPlugin'],
    'platejs/reference': ['BaseReferencePlugin'],
    'platejs/table': [
      'BaseTableCellPlugin',
      'BaseTablePlugin',
      'BaseTableRowPlugin',
    ],
    'platejs/toc': [
      'BaseTocPlugin',
      'BaseTocPluginOptions',
      'BaseTocPluginState',
    ],
    'platejs/upload': ['BaseUploadOptions', 'BaseUploadPlugin'],
  };

export const buildAxW11BasePluginRenames = (): Record<
  string,
  V53SymbolRenameRule
> => {
  const result: Record<string, V53SymbolRenameRule> = {};
  for (const [mod, symbols] of Object.entries(AX_W11_BASE_PLUGIN_TARGETS)) {
    for (const symbol of symbols) {
      const targetName = symbol.slice(4);
      const isTypeOnly =
        targetName.endsWith('Options') || targetName.endsWith('State');
      result[`${mod}#${symbol}`] = {
        ...(isTypeOnly && { isTypeOnly: true }),
        targetModule: mod,
        targetName,
      };
    }
  }
  return result;
};

export const AX_W11_HTML_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  HtmlAuthoredProjectionDiagnostic: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlAuthoredProjectionDiagnostic',
  },
  HtmlDiagnostic: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlDiagnostic',
  },
  HtmlDocumentParseResult: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlDocumentParseResult',
  },
  HtmlErrorDiagnostic: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlErrorDiagnostic',
  },
  HtmlModelLocation: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlModelLocation',
  },
  HtmlParseLimits: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlParseLimits',
  },
  HtmlSerializeResult: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlSerializeResult',
  },
  HtmlSliceParseResult: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlSliceParseResult',
  },
  HtmlSourceLocation: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlSourceLocation',
  },
  HtmlWarningDiagnostic: {
    isTypeOnly: true,
    targetModule: 'platejs/html',
    targetName: 'HtmlWarningDiagnostic',
  },
  compileHtmlToNodes: {
    targetModule: 'platejs/html',
    targetName: 'compileHtmlToNodes',
  },
  htmlDeserialize: {
    targetModule: 'platejs/html',
    targetName: 'htmlDeserialize',
  },
  htmlParse: { targetModule: 'platejs/html', targetName: 'htmlParse' },
  htmlParseDocument: {
    targetModule: 'platejs/html',
    targetName: 'htmlParseDocument',
  },
  htmlParseSlice: {
    targetModule: 'platejs/html',
    targetName: 'htmlParseSlice',
  },
  htmlSerialize: { targetModule: 'platejs/html', targetName: 'htmlSerialize' },
};

const AX_W11_LENS_VALUE_SYMBOLS = [
  'DEFAULT_SENSITIVITY_LATTICE',
  'DEFAULT_SENSITIVITY_PROPERTY',
  'EditorLensError',
  'composeLenses',
  'computeElementStructuralSensitivity',
  'computeNodeSubtreeSensitivity',
  'createSensitivityLens',
  'defineLens',
  'defineRecordLens',
  'defineSensitivityLattice',
  'dominatesSensitivity',
  'fnv1a64Hex',
  'joinSensitivity',
  'propagateTaint',
  'readDocumentSensitivity',
  'readExplicitSensitivityLabelFailClosed',
  'readSchemaRecordFieldSensitivities',
] as const;

const AX_W11_LENS_TYPE_SYMBOLS = [
  'CompiledSchemaSensitivityView',
  'DocumentSensitivitySummary',
  'EditorLens',
  'EditorLensBlockContext',
  'EditorLensBlocksSpec',
  'EditorLensElementsSpec',
  'EditorLensRecordsSpec',
  'EditorLensRootsSpec',
  'EditorLensTextMask',
  'EditorLensTextSpec',
  'LensDefinition',
  'PropagateTaintDeclassifyContext',
  'PropagateTaintOptions',
  'PropagateTaintResult',
  'ReadDocumentSensitivityOptions',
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
] as const;

const AX_W11_LENS_RENAMES: Readonly<Record<string, V53SymbolRenameRule>> = {
  ...Object.fromEntries(
    AX_W11_LENS_VALUE_SYMBOLS.map((name) => [
      name,
      { targetModule: 'platejs/lens', targetName: name },
    ])
  ),
  ...Object.fromEntries(
    AX_W11_LENS_TYPE_SYMBOLS.map((name) => [
      name,
      { isTypeOnly: true, targetModule: 'platejs/lens', targetName: name },
    ])
  ),
};

const AX_W11_NON_PRINTING_VALUE_SYMBOLS = [
  'DEFAULT_NON_PRINTING_SYMBOLS',
  'collectNonPrintingEntryDecorations',
  'collectNonPrintingTextDecorations',
  'getNonPrintingBreakElementKind',
  'getNonPrintingSessionStore',
  'getNonPrintingViewStore',
  'nonPrintingIsEnabled',
  'nonPrintingSetEnabled',
  'nonPrintingToggle',
  'resolveNonPrintingSymbols',
] as const;

const AX_W11_NON_PRINTING_TYPE_SYMBOLS = [
  'NonPrintingDecoration',
  'NonPrintingMarkKind',
  'NonPrintingState',
  'NonPrintingSymbols',
  'NonPrintingViewState',
] as const;

const AX_W11_NON_PRINTING_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  BaseNonPrintingPlugin: {
    targetModule: 'platejs/non-printing',
    targetName: 'NonPrintingPlugin',
  },
  BaseNonPrintingPluginOptions: {
    isTypeOnly: true,
    targetModule: 'platejs/non-printing',
    targetName: 'NonPrintingPluginOptions',
  },
  ...Object.fromEntries(
    AX_W11_NON_PRINTING_VALUE_SYMBOLS.map((name) => [
      name,
      { targetModule: 'platejs/non-printing', targetName: name },
    ])
  ),
  ...Object.fromEntries(
    AX_W11_NON_PRINTING_TYPE_SYMBOLS.map((name) => [
      name,
      {
        isTypeOnly: true,
        targetModule: 'platejs/non-printing',
        targetName: name,
      },
    ])
  ),
};

export const AX_W11_REACT_ALIAS_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  EditorContent: { targetModule: 'platejs/react', targetName: 'PlateView' },
  EditorContentProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'PlateViewProps',
  },
  EditorController: { targetModule: 'platejs/react', targetName: 'EditorRoot' },
  EditorControllerProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorRootProps',
  },
  EditorProvider: { targetModule: 'platejs/react', targetName: 'Plate' },
  EditorProviderProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'PlateProps',
  },
  EditorView: { targetModule: 'platejs/react', targetName: 'PlateView' },
  EditorViewProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'PlateViewProps',
  },
  RenderElementProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorElementProps',
  },
  RenderLeafProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorLeafProps',
  },
  RenderTextProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorTextProps',
  },
  RenderUnknownElementProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorElementProps',
  },
  RenderVoidProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorElementProps',
  },
  createEditorView: { targetModule: 'platejs', targetName: 'createView' },
};

export const AX_W11_ROOT_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  ...AX_W11_HTML_RENAMES,
  ...AX_W11_LENS_RENAMES,
  ...AX_W11_NON_PRINTING_RENAMES,
  BaseFormatPainterPlugin: {
    diagnostic: {
      code: 'v54-format-painter-react-only',
      hint: 'FormatPainterPlugin relies on browser pointer/DOM events and lives in platejs/react.',
      kind: 'warning',
      message:
        'BaseFormatPainterPlugin moved to FormatPainterPlugin in platejs/react (browser/DOM-only).',
    },
    targetModule: 'platejs/react',
    targetName: 'FormatPainterPlugin',
  },
  CanTransaction: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'EditorCanTransaction',
  },
  CollabHistoryPlugin: {
    targetModule: 'platejs/history',
    targetName: 'CollabHistoryPlugin',
  },
  DecorationSourceObject: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'DecorationSource',
  },
  DocxImportInline: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'DocxInline',
  },
  EditorEffectHistoryReplayContext: {
    isTypeOnly: true,
    targetModule: 'platejs/history',
    targetName: 'EditorEffectHistoryReplayContext',
  },
  EditorEffectHistoryReplayResult: {
    isTypeOnly: true,
    targetModule: 'platejs/history',
    targetName: 'EditorEffectHistoryReplayResult',
  },
  EditorRuntimeCarrier: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'Editor',
  },
  HtmlPlugin: { targetModule: 'platejs/html', targetName: 'HtmlPlugin' },
  ReadElement: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'ElementNode',
  },
  SchemaPropertyKey: {
    isTypeOnly: true,
    targetModule: 'platejs/compiler',
    targetName: 'SchemaPropertyKey',
  },
  SchemaTarget: {
    isTypeOnly: true,
    targetModule: 'platejs/compiler',
    targetName: 'SchemaTarget',
  },
  Slice: { targetModule: 'platejs', targetName: 'ContentSlice' },
  authoredDirectProperties: {
    targetModule: 'platejs/core',
    targetName: 'authoredDirectProperties',
  },
  authoredVeto: { targetModule: 'platejs/core', targetName: 'authoredVeto' },
  createEditorView: { targetModule: 'platejs', targetName: 'createView' },
  definePluginPoint: {
    targetModule: 'platejs/core',
    targetName: 'definePluginPoint',
  },
  documentAdmission: {
    targetModule: 'platejs/core',
    targetName: 'documentAdmission',
  },
  documentProjection: {
    targetModule: 'platejs/core',
    targetName: 'documentProjection',
  },
  editorSlot: { targetModule: 'platejs/core', targetName: 'editorSlot' },
  formatPainterArm: {
    targetModule: 'platejs/react',
    targetName: 'formatPainterArm',
  },
  formatPainterCapture: {
    targetModule: 'platejs/react',
    targetName: 'formatPainterCapture',
  },
  formatPainterCopy: {
    targetModule: 'platejs/react',
    targetName: 'formatPainterCopy',
  },
  formatPainterDisarm: {
    targetModule: 'platejs/react',
    targetName: 'formatPainterDisarm',
  },
  formatPainterPaintFromPointer: {
    targetModule: 'platejs/react',
    targetName: 'formatPainterPaintFromPointer',
  },
  formatPainterPaste: {
    targetModule: 'platejs/react',
    targetName: 'formatPainterPaste',
  },
  formatting: { targetModule: 'platejs/core', targetName: 'formatting' },
  locateAt: { targetModule: 'platejs/core', targetName: 'locateAt' },
  nodeWriteVeto: { targetModule: 'platejs/core', targetName: 'nodeWriteVeto' },
  nonWritableContent: {
    targetModule: 'platejs/core',
    targetName: 'nonWritableContent',
  },
  nonWritableRoot: {
    targetModule: 'platejs/core',
    targetName: 'nonWritableRoot',
  },
  revealTarget: { targetModule: 'platejs/core', targetName: 'revealTarget' },
  setEditorTargetRuntime: {
    targetModule: 'platejs/core',
    targetName: 'setEditorTargetRuntime',
  },
  target: { targetModule: 'platejs/core', targetName: 'target' },
  transferAccept: {
    targetModule: 'platejs/core',
    targetName: 'transferAccept',
  },
  transferVeto: { targetModule: 'platejs/core', targetName: 'transferVeto' },
  txLocate: { targetModule: 'platejs/core', targetName: 'txLocate' },
  txSelection: { targetModule: 'platejs/core', targetName: 'txSelection' },
};
