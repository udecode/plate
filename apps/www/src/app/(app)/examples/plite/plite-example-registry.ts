export type ExampleDefinition = readonly [name: string, path: string];

export const UPSTREAM_PLITE_EXAMPLE_PATHS = [
  'android-tests',
  'check-lists',
  'code-highlighting',
  'custom-placeholder',
  'editable-voids',
  'embeds',
  'forced-layout',
  'hovering-toolbar',
  'huge-document',
  'images',
  'inlines',
  'markdown-preview',
  'markdown-shortcuts',
  'mentions',
  'paste-html',
  'plaintext',
  'read-only',
  'iframe',
  'richtext',
  'search-highlighting',
  'shadow-dom',
  'styling',
  'tables',
] as const;

export const EXAMPLE_NAMES_AND_PATHS = [
  ['Android Tests', 'android-tests'],
  ['Async Decorations', 'decorations-async'],
  ['Authored Changes', 'authored-changes'],
  ['Checklists', 'check-lists'],
  ['Code Highlighting', 'code-highlighting'],
  ['Collaboration Demo', 'collaboration-demo'],
  ['Comment Mode', 'comment-mode'],
  ['Content Completion', 'content-completion'],
  ['Cross-editor Drag', 'cross-editor-drag'],
  ['Custom Placeholder', 'custom-placeholder'],
  ['Document State', 'document-state'],
  ['DOM Coverage Boundaries', 'dom-coverage-boundaries'],
  ['Editable Voids', 'editable-voids'],
  ['Embeds', 'embeds'],
  ['External Text', 'external-text'],
  ['Focus Render', 'focus-render'],
  ['Forced Layout', 'forced-layout'],
  ['Hidden Content Blocks', 'hidden-content-blocks'],
  ['Hovering Toolbar', 'hovering-toolbar'],
  ['Huge Document', 'huge-document'],
  ['Images', 'images'],
  ['Inline Void Drag', 'inline-void-drag'],
  ['Inlines', 'inlines'],
  ['Linting', 'linting'],
  ['Markdown Preview', 'markdown-preview'],
  ['Markdown Shortcuts', 'markdown-shortcuts'],
  ['Mentions', 'mentions'],
  ['Multi-root Document', 'multi-root-document'],
  ['Persistent Annotation Anchors', 'persistent-annotation-anchors'],
  ['Pagination', 'pagination'],
  ['Paste HTML', 'paste-html'],
  ['Plate DnD Cross-editor', 'plate-dnd-cross-editor'],
  ['Plate Schema Descriptors', 'plate-schema-descriptors'],
  ['Plain Text', 'plaintext'],
  ['Read-only', 'read-only'],
  ['Render Contract', 'render-contract'],
  ['Rendering in iframes', 'iframe'],
  ['Rich Text', 'richtext'],
  ['Schema Reconfiguration', 'schema-reconfiguration'],
  ['Search Highlighting', 'search-highlighting'],
  ['Shadow DOM', 'shadow-dom'],
  ['Styling', 'styling'],
  ['Sync Collaboration', 'sync-collaboration'],
  ['Synced Blocks', 'synced-blocks'],
  ['Tables', 'tables'],
  ['Widget Replace Decorations', 'widget-replace-decorations'],
] as const satisfies readonly ExampleDefinition[];

export const HIDDEN_EXAMPLES = [
  'android-tests',
  'collaboration-demo',
  'content-completion',
  'cross-editor-drag',
  'decorations-async',
  'dom-coverage-boundaries',
  'focus-render',
  'inline-void-drag',
  'plate-dnd-cross-editor',
  'plate-schema-descriptors',
  'persistent-annotation-anchors',
  'render-contract',
  'schema-reconfiguration',
  'widget-replace-decorations',
] as const;

export const EXPERIMENTAL_EXAMPLES = ['pagination'] as const;

const hiddenExamplePaths: readonly string[] = HIDDEN_EXAMPLES;
const experimentalExamplePaths: readonly string[] = EXPERIMENTAL_EXAMPLES;
const upstreamPliteExamplePaths: readonly string[] =
  UPSTREAM_PLITE_EXAMPLE_PATHS;

export const getPliteExampleStatus = (
  path: string
): 'experimental' | 'new' | undefined => {
  if (experimentalExamplePaths.includes(path)) return 'experimental';
  if (!upstreamPliteExamplePaths.includes(path)) return 'new';

  return undefined;
};

export const NON_HIDDEN_EXAMPLES = EXAMPLE_NAMES_AND_PATHS.filter(
  ([, path]) => !hiddenExamplePaths.includes(path)
);

const exampleDefinitionsByPath = new Map<string, ExampleDefinition>(
  EXAMPLE_NAMES_AND_PATHS.map((definition) => [definition[1], definition])
);

export const getExampleDefinition = (
  path: string
): ExampleDefinition | undefined => exampleDefinitionsByPath.get(path);
