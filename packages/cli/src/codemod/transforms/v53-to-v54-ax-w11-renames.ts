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

const mapSubpathRenames = (
  targetModule: string,
  valueSymbols: readonly string[],
  typeSymbols: readonly string[] = []
): Readonly<Record<string, V53SymbolRenameRule>> => ({
  ...Object.fromEntries(
    valueSymbols.map((name) => [name, { targetModule, targetName: name }])
  ),
  ...Object.fromEntries(
    typeSymbols.map((name) => [
      name,
      { isTypeOnly: true, targetModule, targetName: name },
    ])
  ),
});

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

const AX_W11_BASE_PLUGIN_TARGET_MODULES: Readonly<Record<string, string>> = {
  'platejs/board': 'platejs/labs/board',
  'platejs/board/react': 'platejs/labs/board/react',
  'platejs/callout': 'platejs',
  'platejs/column': 'platejs',
  'platejs/date': 'platejs',
  'platejs/details': 'platejs',
  'platejs/find': 'platejs',
  'platejs/footnote': 'platejs',
  'platejs/ink': 'platejs/labs/ink',
  'platejs/lint': 'platejs/labs/lint',
  'platejs/markdown/live': 'platejs/markdown',
  'platejs/math': 'platejs',
  'platejs/mention': 'platejs',
  'platejs/reference': 'platejs/labs/reference',
  'platejs/toc': 'platejs',
};

export const buildAxW11BasePluginRenames = (): Record<
  string,
  V53SymbolRenameRule
> => {
  const result: Record<string, V53SymbolRenameRule> = {};
  for (const [mod, symbols] of Object.entries(AX_W11_BASE_PLUGIN_TARGETS)) {
    const targetModule = AX_W11_BASE_PLUGIN_TARGET_MODULES[mod] ?? mod;
    for (const symbol of symbols) {
      const targetName = symbol.slice(4);
      const isTypeOnly =
        targetName.endsWith('Options') || targetName.endsWith('State');
      const rule: V53SymbolRenameRule = {
        ...(isTypeOnly && { isTypeOnly: true }),
        targetModule,
        targetName,
      };
      result[`${mod}#${symbol}`] = rule;
      if (targetModule !== mod) {
        result[`${targetModule}#${symbol}`] = rule;
      }
    }
  }
  return result;
};

export const AX_W11_HTML_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  ...mapSubpathRenames(
    'platejs/html',
    [],
    [
      'HtmlDiagnostic',
      'HtmlDocumentParseResult',
      'HtmlParseLimits',
      'HtmlSerializeResult',
      'HtmlSliceParseResult',
    ]
  ),
  htmlDeserialize: { targetModule: 'platejs/html', targetName: 'parseHtml' },
  htmlParse: { targetModule: 'platejs/html', targetName: 'parseHtml' },
  htmlParseDocument: { targetModule: 'platejs/html', targetName: 'parseHtml' },
  htmlParseSlice: { targetModule: 'platejs/html', targetName: 'parseHtml' },
  htmlSerialize: { targetModule: 'platejs/html', targetName: 'serializeHtml' },
};

const AX_W11_LENS_RENAMES = mapSubpathRenames(
  'platejs/labs/lens',
  [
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
  ],
  [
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
  ]
);

const AX_W11_NON_PRINTING_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  BaseNonPrintingPlugin: {
    targetModule: 'platejs',
    targetName: 'NonPrintingPlugin',
  },
  BaseNonPrintingPluginOptions: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'NonPrintingPluginOptions',
  },
  ...mapSubpathRenames(
    'platejs',
    [
      'DEFAULT_NON_PRINTING_SYMBOLS',
      'getNonPrintingBreakElementKind',
      'getNonPrintingSessionStore',
      'getNonPrintingViewStore',
      'nonPrintingIsEnabled',
      'nonPrintingSetEnabled',
      'nonPrintingToggle',
      'resolveNonPrintingSymbols',
    ],
    [
      'NonPrintingMarkKind',
      'NonPrintingState',
      'NonPrintingSymbols',
      'NonPrintingViewState',
    ]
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
  createEditorView: { targetModule: 'platejs/dom', targetName: 'mountEditor' },
};

export const AX_W11_ROOT_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  ...AX_W11_HTML_RENAMES,
  ...AX_W11_LENS_RENAMES,
  ...AX_W11_NON_PRINTING_RENAMES,
  ...mapSubpathRenames('platejs/history', ['HistoryPlugin']),
  ...mapSubpathRenames(
    'platejs/labs/compiler',
    [],
    ['SchemaPropertyKey', 'SchemaTarget']
  ),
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
  createEditorView: { targetModule: 'platejs/dom', targetName: 'mountEditor' },
};
