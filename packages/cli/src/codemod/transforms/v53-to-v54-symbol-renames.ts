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

const CORE_HEADLESS_RENAMES: Readonly<Record<string, V53SymbolRenameRule>> = {
  createPlateEditor: {
    targetModule: 'platejs/react',
    targetName: 'createEditor',
  },
  createSlateEditor: { targetModule: 'platejs', targetName: 'createEditor' },
  createSlatePlugin: { targetModule: 'platejs', targetName: 'definePlugin' },
  SlateEditor: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'Editor',
  },
  TDescendant: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'Descendant',
  },
  TElement: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'ElementNode',
  },
  TText: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'TextNode',
  },
};

const CORE_REACT_RENAMES: Readonly<Record<string, V53SymbolRenameRule>> = {
  ...CORE_HEADLESS_RENAMES,
  createPlatePlugin: {
    targetModule: 'platejs/react',
    targetName: 'definePlugin',
  },
  Plate: { targetModule: 'platejs/react', targetName: 'EditorRoot' },
  PlateContainer: {
    targetModule: 'platejs/react',
    targetName: 'EditorContainer',
  },
  PlateContent: { targetModule: 'platejs/react', targetName: 'EditorContent' },
  PlateContentProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorContentProps',
  },
  PlateController: {
    targetModule: 'platejs/react',
    targetName: 'EditorController',
  },
  PlateEditor: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'Editor',
  },
  PlateElement: { targetModule: 'platejs/react', targetName: 'EditorElement' },
  PlateElementProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorElementProps',
  },
  PlateLeaf: { targetModule: 'platejs/react', targetName: 'EditorLeaf' },
  PlateLeafProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorLeafProps',
  },
  PlateProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorRootProps',
  },
  PlateText: { targetModule: 'platejs/react', targetName: 'EditorText' },
  PlateTextProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorTextProps',
  },
  PlateView: { targetModule: 'platejs/react', targetName: 'EditorView' },
  toPlatePlugin: {
    diagnostic: {
      code: 'v53-to-plate-plugin',
      hint: 'Plugins are unified in v54. Pass the base plugin directly and attach React views with nodeView({ type, component }) or markView({ key, component }) from platejs/react.',
      kind: 'manual',
      message:
        'toPlatePlugin was removed in v54; use the plugin directly and attach React views via nodeView/markView.',
    },
    targetModule: 'platejs/react',
    targetName: 'nodeView',
  },
  useEditorRef: { targetModule: 'platejs/react', targetName: 'useEditor' },
  useEditorState: {
    diagnostic: {
      code: 'v53-use-editor-state',
      hint: 'useEditor() returns a stable editor reference; subscribe to derived values with useEditorSelector(editor => ...).',
      kind: 'warning',
      message:
        'Renamed useEditorState to useEditor; switch reactive reads to useEditorSelector.',
    },
    targetModule: 'platejs/react',
    targetName: 'useEditor',
  },
  useFocused: { targetModule: 'platejs/react', targetName: 'useEditorFocused' },
  usePlateEditor: {
    targetModule: 'platejs/react',
    targetName: 'useCreateEditor',
  },
  useReadOnly: {
    targetModule: 'platejs/react',
    targetName: 'useEditorReadOnly',
  },
  useSelected: {
    targetModule: 'platejs/react',
    targetName: 'useElementSelected',
  },
};

const CORE_STATIC_RENAMES: Readonly<Record<string, V53SymbolRenameRule>> = {
  PlateStatic: { targetModule: 'platejs/static', targetName: 'EditorStatic' },
  PlateStaticProps: {
    isTypeOnly: true,
    targetModule: 'platejs/static',
    targetName: 'EditorStaticProps',
  },
  serializeHtml: { targetModule: 'platejs/html', targetName: 'serializeHtml' },
  SlateElement: {
    targetModule: 'platejs/static',
    targetName: 'EditorElement',
  },
  SlateElementProps: {
    isTypeOnly: true,
    targetModule: 'platejs/static',
    targetName: 'EditorElementProps',
  },
  SlateLeaf: { targetModule: 'platejs/static', targetName: 'EditorLeaf' },
  SlateLeafProps: {
    isTypeOnly: true,
    targetModule: 'platejs/static',
    targetName: 'EditorLeafProps',
  },
};

const buildModuleKeyedRenames = (
  modules: readonly string[],
  rules: Readonly<Record<string, V53SymbolRenameRule>>
): Record<string, V53SymbolRenameRule> => {
  const result: Record<string, V53SymbolRenameRule> = {};
  for (const mod of modules) {
    for (const [symbol, rule] of Object.entries(rules)) {
      result[`${mod}#${symbol}`] = rule;
    }
  }
  return result;
};

const SCRIPT_DIAGNOSTIC = {
  code: 'v53-script-plugin',
  hint: 'Subscript and superscript share ScriptPlugin with `script: "sub" | "sup"` text marks.',
  kind: 'warning' as const,
  message:
    'SubscriptPlugin and SuperscriptPlugin merged into ScriptPlugin (or BaseScriptPlugin).',
};

/**
 * Verified 1:1 symbol renames across v53 -> v54 entrypoints.
 * Key format: `${sourceModule}#${importedName}`.
 */
export const V53_TO_V54_SYMBOL_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  ...buildModuleKeyedRenames(
    ['@platejs/core', '@platejs/slate', '@platejs/utils', 'platejs'],
    CORE_HEADLESS_RENAMES
  ),
  ...buildModuleKeyedRenames(
    ['@platejs/core/react', '@platejs/utils/react', 'platejs/react'],
    CORE_REACT_RENAMES
  ),
  ...buildModuleKeyedRenames(
    ['@platejs/core/static', 'platejs/static'],
    CORE_STATIC_RENAMES
  ),
  '@platejs/basic-nodes#BaseSubscriptPlugin': {
    diagnostic: SCRIPT_DIAGNOSTIC,
    targetModule: 'platejs',
    targetName: 'BaseScriptPlugin',
  },
  '@platejs/basic-nodes#BaseSuperscriptPlugin': {
    diagnostic: SCRIPT_DIAGNOSTIC,
    targetModule: 'platejs',
    targetName: 'BaseScriptPlugin',
  },
  '@platejs/basic-nodes/react#SubscriptPlugin': {
    diagnostic: SCRIPT_DIAGNOSTIC,
    targetModule: 'platejs/react',
    targetName: 'ScriptPlugin',
  },
  '@platejs/basic-nodes/react#SuperscriptPlugin': {
    diagnostic: SCRIPT_DIAGNOSTIC,
    targetModule: 'platejs/react',
    targetName: 'ScriptPlugin',
  },
  '@platejs/comment#BaseCommentPlugin': {
    targetModule: 'platejs/comments',
    targetName: 'BaseCommentsPlugin',
  },
  '@platejs/comment/react#CommentPlugin': {
    targetModule: 'platejs/comments/react',
    targetName: 'CommentsPlugin',
  },
  '@platejs/docx#DocxPlugin': {
    targetModule: 'platejs/docx/paste',
    targetName: 'WordPastePlugin',
  },
  '@platejs/docx-io#exportDocx': {
    targetModule: 'platejs/docx',
    targetName: 'exportDocx',
  },
  '@platejs/docx-io#importDocx': {
    targetModule: 'platejs/docx',
    targetName: 'importDocx',
  },
  '@platejs/excalidraw#BaseExcalidrawPlugin': {
    targetModule: 'platejs/board',
    targetName: 'BaseBoardPlugin',
  },
  '@platejs/excalidraw/react#ExcalidrawPlugin': {
    targetModule: 'platejs/board/react',
    targetName: 'BoardPlugin',
  },
  '@platejs/find-replace#FindReplacePlugin': {
    targetModule: 'platejs/find',
    targetName: 'BaseFindPlugin',
  },
  '@platejs/layout#BaseColumnPlugin': {
    targetModule: 'platejs/column',
    targetName: 'BaseColumnGroupPlugin',
  },
  '@platejs/layout/react#ColumnPlugin': {
    targetModule: 'platejs/column',
    targetName: 'ColumnGroupPlugin',
  },
  '@platejs/suggestion#BaseSuggestionPlugin': {
    targetModule: 'platejs/authored',
    targetName: 'AuthoredPlugin',
  },
  '@platejs/suggestion/react#SuggestionPlugin': {
    targetModule: 'platejs/authored/react',
    targetName: 'AuthoredReactPlugin',
  },
  '@platejs/toggle#BaseTogglePlugin': {
    targetModule: 'platejs/details',
    targetName: 'BaseDetailsPlugin',
  },
  '@platejs/toggle/react#TogglePlugin': {
    targetModule: 'platejs/details',
    targetName: 'DetailsPlugin',
  },
  '@platejs/yjs#BaseYjsPlugin': {
    targetModule: 'platejs/sync',
    targetName: 'SyncPlugin',
  },
  '@platejs/yjs/react#YjsPlugin': {
    targetModule: 'platejs/sync/react',
    targetName: 'SyncReactPlugin',
  },
};
