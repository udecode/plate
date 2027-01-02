import type { Peer } from './schema';

export const plateFeatures = {
  id: 'plate' as const,
  name: 'Plate',
  model: 'JSON tree with transactional edits',
  ui: 'DOM renderer and React kits you can copy',
  collaboration: 'Native rooms, offline log and workspace indexes',
};

export const peers: Peer[] = [
  {
    id: 'tiptap',
    name: 'Tiptap',
    model: 'ProseMirror schema and extensions',
    ui: 'Headless with React, Vue and vanilla bindings',
    collaboration: 'Yjs with Hocuspocus or Tiptap Cloud',
    strength:
      'Keep Hocuspocus rooms, share extensions across frameworks or let Tiptap Cloud run collaboration.',
    tradeoff:
      'Plate puts suggestions, comments and permissions on its own commit log. Your team runs the room servers.',
    migration:
      'Map extension attributes and marks to Plate elements and text leaves. Round-trip a document with custom nodes before moving active Yjs rooms.',
    source: 'https://tiptap.dev/docs',
  },
  {
    id: 'lexical',
    name: 'Lexical',
    model: 'Editor state with custom node classes',
    ui: 'Minimal core with optional React plugins',
    collaboration: 'Yjs bindings',
    strength:
      'Start with a small editing core and build your own controls. Lexical has years of production use at Meta.',
    tradeoff:
      'Plate includes React controls, pagination, DOCX and workspace search. Lexical gives you more room to choose those layers independently.',
    migration:
      'Export node JSON, map custom decorators to widgets and check selection and undo across inline nodes. Preserve unknown node data during conversion.',
    source: 'https://lexical.dev/docs/intro',
  },
  {
    id: 'prosemirror',
    name: 'ProseMirror',
    model: 'Schema, steps and transactions',
    ui: 'DOM view and custom node views',
    collaboration: 'Rebased steps through a central authority',
    strength:
      'Control schema constraints, step mappings and DOM behavior directly. Existing plugins and schemas can stay in place.',
    tradeoff:
      'Plate supplies higher-level feature kits and React widgets. ProseMirror gives direct access to the view and transaction pipeline.',
    migration:
      'Translate nodes and marks against your schema. Convert positions for comments and test nested lists, mapped selections and undo before switching writers.',
    source: 'https://prosemirror.net/docs/guide/',
  },
  {
    id: 'slate',
    name: 'Slate',
    model: 'Nested elements and text leaves',
    ui: 'Custom React elements and leaves',
    collaboration: 'Application or third-party bindings',
    strength:
      'Keep an existing Slate editor, custom normalizers and React components on their current runtime.',
    tradeoff:
      'Plate keeps a familiar JSON tree and adds transactions, multiple roots and workspace tools. Slate overrides need an explicit port.',
    migration:
      'Load representative JSON, then port normalization rules and commands one at a time. Check path references after splits, merges and undo.',
    source: 'https://docs.slatejs.org/',
  },
  {
    id: 'blocknote',
    name: 'BlockNote',
    model: 'Blocks on Tiptap and ProseMirror',
    ui: 'Ready-made React block editor and themes',
    collaboration: 'Yjs providers',
    strength:
      'Ship a themed block editor with menus and drag handles without assembling a toolbar or block controls.',
    tradeoff:
      'Plate lets you own each copied control and combine blocks with review, pagination and document export. You maintain those customizations.',
    migration:
      'Map block IDs, properties and nested children. Check links between blocks, columns and attached files after import.',
    source: 'https://www.blocknotejs.org/docs',
  },
  {
    id: 'quill',
    name: 'Quill',
    model: 'Delta operations and attributes',
    ui: 'Framework-independent toolbar and themes',
    collaboration: 'Application integration using Deltas',
    strength:
      'Add a compact formatted input to a comment box, ticket or email form with an existing toolbar.',
    tradeoff:
      'Plate adds structured blocks, review tools and multiple documents. A short formatted field may need very little of that.',
    migration:
      'Convert Delta inserts, line attributes and embeds. Test trailing newlines, lists and pasted links against the original text.',
    source: 'https://quilljs.com/docs/delta',
  },
  {
    id: 'ckeditor',
    name: 'CKEditor 5',
    model: 'Model and view linked by converters',
    ui: 'Prebuilt WYSIWYG editor and integrations',
    collaboration: 'Vendor collaboration services',
    strength:
      'Choose a mature editing suite with vendor support, long-term support releases and an enterprise procurement path.',
    tradeoff:
      'Plate gives your team the React source and a self-hosted sync engine. Your team owns integration, upgrades and operations.',
    migration:
      'Export representative HTML and review data separately. Verify table spans, comments, suggestions and Word imports survive conversion.',
    source: 'https://ckeditor.com/docs/ckeditor5/latest/',
  },
];
