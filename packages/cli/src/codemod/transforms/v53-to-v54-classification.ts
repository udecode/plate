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

/**
 * Scoped `@platejs/*` packages that remain valid in v54 and are never
 * rewritten or removed from `package.json`.
 */
export const V54_KEPT_SCOPED_PACKAGES: ReadonlySet<string> = new Set([
  '@platejs/cli',
  '@platejs/test',
]);

/**
 * Direct module-specifier consolidation from v53 `@platejs/*` packages to
 * v54 `platejs` entrypoints.
 */
export const V53_TO_V54_MODULE_MAP: Readonly<Record<string, string>> = {
  '@platejs/ai': 'platejs/ai',
  '@platejs/ai/react': 'platejs/ai/react',
  '@platejs/basic-nodes': 'platejs',
  '@platejs/basic-nodes/react': 'platejs/react',
  '@platejs/basic-styles': 'platejs',
  '@platejs/basic-styles/react': 'platejs/react',
  '@platejs/callout': 'platejs/callout',
  '@platejs/callout/react': 'platejs/callout/react',
  '@platejs/code-block': 'platejs',
  '@platejs/code-block/react': 'platejs/react',
  '@platejs/combobox/react': 'platejs/combobox/react',
  '@platejs/comment': 'platejs/comments',
  '@platejs/comment/react': 'platejs/comments/react',
  '@platejs/core': 'platejs',
  '@platejs/core/react': 'platejs/react',
  '@platejs/core/static': 'platejs/static',
  '@platejs/date': 'platejs/date',
  '@platejs/date/react': 'platejs/date/react',
  '@platejs/diff': 'platejs/diff',
  '@platejs/docx': 'platejs/docx/paste',
  '@platejs/excalidraw': 'platejs/board',
  '@platejs/excalidraw/react': 'platejs/board/react',
  '@platejs/find-replace': 'platejs/find',
  '@platejs/footnote': 'platejs/footnote',
  '@platejs/footnote/react': 'platejs/footnote/react',
  '@platejs/indent': 'platejs',
  '@platejs/indent/react': 'platejs/react',
  '@platejs/layout': 'platejs/column',
  '@platejs/layout/react': 'platejs/column/react',
  '@platejs/link': 'platejs',
  '@platejs/link/react': 'platejs/react',
  '@platejs/list': 'platejs',
  '@platejs/list/react': 'platejs/react',
  '@platejs/markdown': 'platejs/markdown',
  '@platejs/math': 'platejs/math',
  '@platejs/math/react': 'platejs/math/react',
  '@platejs/media': 'platejs/media',
  '@platejs/media/react': 'platejs/media/react',
  '@platejs/mention': 'platejs/mention',
  '@platejs/mention/react': 'platejs/mention/react',
  '@platejs/playwright': '@platejs/test/playwright',
  '@platejs/resizable': 'platejs/resizable/react',
  '@platejs/slate': 'platejs',
  '@platejs/suggestion': 'platejs/authored',
  '@platejs/suggestion/react': 'platejs/authored/react',
  '@platejs/tabbable': 'platejs/tabbable/react',
  '@platejs/tabbable/react': 'platejs/tabbable/react',
  '@platejs/table': 'platejs/table',
  '@platejs/table/react': 'platejs/table/react',
  '@platejs/test-utils': 'platejs/testing',
  '@platejs/toc': 'platejs/toc',
  '@platejs/toc/react': 'platejs/toc/react',
  '@platejs/toggle': 'platejs/details',
  '@platejs/toggle/react': 'platejs/details/react',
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
    'Import `useCombobox` from `platejs/combobox/react` and install `@plate/combobox` for combobox UI.',
  '@platejs/csv':
    'CSV parsing is no longer a standalone package; import tabular content via `platejs/table` or your app parser.',
  '@platejs/cursor':
    'Remote cursor overlays moved to `platejs/sync/react` (`useSyncRemoteCursor*`) and `@plate/remote-cursor-overlay`.',
  '@platejs/dnd':
    'Drag and drop moved to copied UI; run `npx shadcn@latest add @plate/dnd` and install `DndKit`.',
  '@platejs/docx-io':
    'Import `importDocx` from `platejs/docx/import` and `exportDocx` from `platejs/docx/export`.',
  '@platejs/emoji':
    'Emoji moved to copied UI; run `npx shadcn@latest add @plate/emoji`.',
  '@platejs/emoji/react':
    'Emoji moved to copied UI; run `npx shadcn@latest add @plate/emoji`.',
  '@platejs/floating':
    'Floating positioning moved into copied UI kits (`@plate/floating-toolbar`, `@plate/link`).',
  '@platejs/juice':
    'HTML inlining is no longer a `@platejs/*` package; use `platejs/html` or `platejs/html/server` for HTML serialization.',
  '@platejs/list-classic':
    'Classic nested lists were replaced by the unified `BaseListPlugin` from `platejs`.',
  '@platejs/list-classic/react':
    'Classic nested lists were replaced by the unified `ListPlugin` from `platejs/react`.',
  '@platejs/selection':
    'Block selection moved to built-in `NodeSelection` in `platejs/react` and `@plate/block-menu`.',
  '@platejs/selection/react':
    'Block selection moved to built-in `NodeSelection` in `platejs/react` and `@plate/block-menu`.',
  '@platejs/slash-command':
    'Slash command moved to copied UI; run `npx shadcn@latest add @plate/slash-command` (`SlashKit`).',
  '@platejs/slash-command/react':
    'Slash command moved to copied UI; run `npx shadcn@latest add @plate/slash-command` (`SlashKit`).',
  '@platejs/tag':
    'Tag chips moved to copied UI; run `npx shadcn@latest add @plate/select-editor`.',
  '@platejs/tag/react':
    'Tag chips moved to copied UI; run `npx shadcn@latest add @plate/select-editor`.',
};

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
    targetName: 'Element',
  },
  TText: {
    isTypeOnly: true,
    targetModule: 'platejs',
    targetName: 'Text',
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
  toPlatePlugin: { targetModule: 'platejs/react', targetName: 'toReactPlugin' },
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
    targetModule: 'platejs/docx/export',
    targetName: 'exportDocx',
  },
  '@platejs/docx-io#importDocx': {
    targetModule: 'platejs/docx/import',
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
    targetModule: 'platejs/column/react',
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
    targetModule: 'platejs/details/react',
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

export const V53_TO_V54_CLASSIFICATION = {
  elementTypeRenames: V53_TO_V54_ELEMENT_TYPE_RENAMES,
  keptScopedPackages: V54_KEPT_SCOPED_PACKAGES,
  manualModules: V53_TO_V54_MANUAL_MODULES,
  moduleMap: V53_TO_V54_MODULE_MAP,
  structuralElementDiagnostics: V53_STRUCTURAL_ELEMENT_DIAGNOSTICS,
  symbolRenames: V53_TO_V54_SYMBOL_RENAMES,
} as const;
