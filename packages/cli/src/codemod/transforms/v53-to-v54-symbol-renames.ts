import {
  AX_W11_HTML_RENAMES,
  AX_W11_REACT_ALIAS_RENAMES,
  AX_W11_ROOT_RENAMES,
  buildAxW11BasePluginRenames,
  type V53SymbolRenameRule,
} from './v53-to-v54-ax-w11-renames';

export { AX_W11_REMOVED_EXPORTS } from './v53-to-v54-ax-w11-removed';
export type { V53SymbolRenameRule } from './v53-to-v54-ax-w11-renames';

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
  TRange: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'Range',
  },
  TText: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'TextNode',
  },
};

const V53_ONLY_REACT_RENAMES: Readonly<Record<string, V53SymbolRenameRule>> = {
  Plate: { targetModule: 'platejs/react', targetName: 'EditorRoot' },
  PlateProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorRootProps',
  },
  PlateView: { targetModule: 'platejs/react', targetName: 'PlateView' },
};

const CORE_REACT_RENAMES: Readonly<Record<string, V53SymbolRenameRule>> = {
  ...CORE_HEADLESS_RENAMES,
  CreatePlateEditorOptions: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'CreateEditorOptions',
  },
  createPlatePlugin: {
    targetModule: 'platejs/react',
    targetName: 'definePlugin',
  },
  isDefined: {
    targetModule: 'platejs',
    targetName: 'isDefined',
  },
  PlateContainer: {
    targetModule: 'platejs/react',
    targetName: 'EditorContainer',
  },
  PlateContent: { targetModule: 'platejs/react', targetName: 'PlateView' },
  PlateContentProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'PlateViewProps',
  },
  PlateController: {
    targetModule: 'platejs/react',
    targetName: 'EditorRoot',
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
  PlateText: { targetModule: 'platejs/react', targetName: 'EditorText' },
  PlateTextProps: {
    isTypeOnly: true,
    targetModule: 'platejs/react',
    targetName: 'EditorTextProps',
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
  createStaticEditor: { targetModule: 'platejs', targetName: 'createEditor' },
  PlateStatic: { targetModule: 'platejs/static', targetName: 'EditorStatic' },
  PlateStaticProps: {
    isTypeOnly: true,
    targetModule: 'platejs/static',
    targetName: 'EditorStaticProps',
  },
  serializeHtml: {
    diagnostic: {
      code: 'v53-static-serialize-html',
      hint: 'Use await renderStaticHtml(editor) ({ data, diagnostics }) or sync serializeToHtml(editor) from platejs/static (use platejs/html#serializeHtml only for semantic HTML codecs).',
      kind: 'warning',
      message:
        'Renamed platejs/static serializeHtml to renderStaticHtml; check v54 arguments and return shape ({ data, diagnostics }).',
    },
    targetModule: 'platejs/static',
    targetName: 'renderStaticHtml',
  },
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
  message: 'SubscriptPlugin and SuperscriptPlugin merged into ScriptPlugin.',
};

export const V53_REACT_SIGNAL_IMPORTS: ReadonlySet<string> = new Set([
  'CreatePlateEditorOptions',
  'PlateContainer',
  'PlateContent',
  'PlateContentProps',
  'PlateController',
  'PlateEditor',
  'PlateElement',
  'PlateElementProps',
  'PlateLeaf',
  'PlateLeafProps',
  'PlateText',
  'PlateTextProps',
  'TPlateEditor',
  'createPlateEditor',
  'createPlatePlugin',
  'createSlateEditor',
  'createSlatePlugin',
  'createTPlatePlugin',
  'toPlatePlugin',
  'toTPlatePlugin',
  'useEditorMounted',
  'useEditorPlugin',
  'useEditorRef',
  'useEditorState',
  'useEditorVersion',
  'useFocused',
  'usePlateEditor',
  'usePluginOption',
  'usePluginOptions',
  'useReadOnly',
  'useSelected',
  'withHOC',
]);

export const V53_PLATE_ROOT_PROPS: ReadonlySet<string> = new Set([
  'authored',
  'decorate',
  'decorations',
  'lens',
  'nested',
  'normalizeInitialValue',
  'onChange',
  'onCommit',
  'onNodeChange',
  'onSelectionChange',
  'onTextChange',
  'onValueChange',
  'primary',
  'readOnly',
  'renderElement',
  'renderLeaf',
  'root',
  'suppressInstanceWarning',
  'unknownWidget',
]);

export const V54_PLATE_ONLY_PROPS: ReadonlySet<string> = new Set([
  'children',
  'editableRef',
  'editor',
  'key',
]);

/**
 * Verified 1:1 symbol renames across v53 -> v54 entrypoints.
 * Key format: `${sourceModule}#${importedName}`.
 */
export const V53_TO_V54_SYMBOL_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  ...buildAxW11BasePluginRenames(),
  ...buildModuleKeyedRenames(
    ['@platejs/core', '@platejs/slate', '@platejs/utils', 'platejs'],
    CORE_HEADLESS_RENAMES
  ),
  ...buildModuleKeyedRenames(['platejs'], AX_W11_ROOT_RENAMES),
  ...buildModuleKeyedRenames(['platejs/core'], AX_W11_HTML_RENAMES),
  ...buildModuleKeyedRenames(
    ['@platejs/core/react', '@platejs/utils/react'],
    V53_ONLY_REACT_RENAMES
  ),
  ...buildModuleKeyedRenames(
    ['@platejs/core/react', '@platejs/utils/react', 'platejs/react'],
    CORE_REACT_RENAMES
  ),
  ...buildModuleKeyedRenames(['platejs/react'], AX_W11_REACT_ALIAS_RENAMES),
  ...buildModuleKeyedRenames(
    ['@platejs/core/static', 'platejs/static'],
    CORE_STATIC_RENAMES
  ),
  '@platejs/basic-nodes#BaseSubscriptPlugin': {
    diagnostic: SCRIPT_DIAGNOSTIC,
    targetModule: 'platejs',
    targetName: 'ScriptPlugin',
  },
  '@platejs/basic-nodes#BaseSuperscriptPlugin': {
    diagnostic: SCRIPT_DIAGNOSTIC,
    targetModule: 'platejs',
    targetName: 'ScriptPlugin',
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
    targetName: 'CommentsPlugin',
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
  '@platejs/docx-io#exportToDocx': {
    diagnostic: {
      code: 'v53-docx-export',
      hint: 'v54 exportDocx(editor, { projection: "accepted" }) returns Promise<DocxExportResult> ({ ok, blob, diagnostics }).',
      kind: 'warning',
      message:
        'Renamed exportToDocx to exportDocx from platejs/docx; check v54 arguments and return shape.',
    },
    targetModule: 'platejs/docx',
    targetName: 'exportDocx',
  },
  '@platejs/docx-io#importDocx': {
    diagnostic: {
      code: 'v53-docx-import',
      hint: 'v54 importDocx(arrayBuffer, { plugins }) returns Promise<DocxImportResult> ({ ok, document, diagnostics }) instead of taking (editor, arrayBuffer).',
      kind: 'warning',
      message:
        'Moved importDocx from @platejs/docx-io to platejs/docx; check v54 arguments and return shape.',
    },
    targetModule: 'platejs/docx',
    targetName: 'importDocx',
  },
  'platejs/markdown#deserializeMd': {
    diagnostic: {
      code: 'v53-markdown-deserialize',
      hint: 'v54 markdownDeserialize(editor, markdown) returns Descendant[]; use markdownParse(editor, markdown) for { ok, document, diagnostics } or detached parseMarkdown(markdown, { plugins }).',
      kind: 'warning',
      message:
        'Renamed deserializeMd to markdownDeserialize from platejs/markdown; check v54 arguments and return shape.',
    },
    targetModule: 'platejs/markdown',
    targetName: 'markdownDeserialize',
  },
  'platejs/markdown#serializeMd': {
    diagnostic: {
      code: 'v53-markdown-serialize',
      hint: 'v54 serializeMarkdown(editor, options) or serializeMarkdown(document, { plugins }) returns MarkdownSerializeResult ({ ok, data, diagnostics }).',
      kind: 'warning',
      message:
        'Renamed serializeMd to serializeMarkdown from platejs/markdown; check v54 arguments and return shape.',
    },
    targetModule: 'platejs/markdown',
    targetName: 'serializeMarkdown',
  },
  '@platejs/excalidraw#BaseExcalidrawPlugin': {
    targetModule: 'platejs/board',
    targetName: 'BoardPlugin',
  },
  '@platejs/excalidraw/react#ExcalidrawPlugin': {
    targetModule: 'platejs/board/react',
    targetName: 'BoardPlugin',
  },
  '@platejs/find-replace#FindReplacePlugin': {
    targetModule: 'platejs/find',
    targetName: 'FindPlugin',
  },
  '@platejs/layout#BaseColumnPlugin': {
    targetModule: 'platejs/column',
    targetName: 'ColumnGroupPlugin',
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
  '@platejs/test-utils#jsx': {
    diagnostic: {
      code: 'v53-hyperscript-jsx',
      hint: 'Default platejs/hyperscript jsx has no v53 h* element shorthands (hp, hh1..hh6, ha, himg, htable, htr, htd, hth, hcodeblock, hcodeline, hcallout). Convert JSX fixtures to plain JSON or register tags with createHyperscript({ elements, creators }).',
      kind: 'manual',
      message:
        'Rewrote @platejs/test-utils jsx to platejs/hyperscript; v53 h* element shorthands are not built in.',
    },
    targetModule: 'platejs/hyperscript',
    targetName: 'jsx',
  },
  '@platejs/toggle#BaseTogglePlugin': {
    targetModule: 'platejs/details',
    targetName: 'DetailsPlugin',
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
