import {
  type PlateRegistryBase,
  PLATE_REGISTRY_BASES,
} from './plate-registry-styles.ts';

export const PLATE_CREATE_EDITORS = [
  {
    description:
      'Lossless CommonMark and GFM editor with a Rich/Source toggle.',
    name: 'editor-markdown',
    shortTitle: 'Markdown',
    title: 'Markdown editor',
  },
  {
    description:
      'Full block editor with AI, Copilot, comments, and suggestions.',
    name: 'editor-ai',
    shortTitle: 'AI',
    title: 'AI editor',
  },
  {
    description:
      'Paginated document editor with ruler, headers, footers, and export.',
    name: 'editor-paged',
    shortTitle: 'Paged',
    title: 'Paged editor',
  },
  {
    description:
      'AI chat and agent composer with @ context, / commands, and queue.',
    name: 'editor-prompt',
    shortTitle: 'Prompt',
    title: 'Prompt editor',
  },
  {
    description:
      'Compact comment box with @mentions, :emoji:, links, and attachments.',
    name: 'editor-comment',
    shortTitle: 'Comment',
    title: 'Comment editor',
  },
  {
    description: 'Classic fixed-toolbar rich-text field inside a shadcn card.',
    name: 'editor-basic',
    shortTitle: 'Basic',
    title: 'Basic editor',
  },
] as const;

export type PlateCreateEditor = (typeof PLATE_CREATE_EDITORS)[number]['name'];

export const PLATE_DEFAULT_CREATE_EDITOR: PlateCreateEditor = 'editor-markdown';

export const PLATE_CREATE_PRO_TEMPLATES = [
  {
    description: 'Multi-page workspace with databases and real-time sync.',
    href: 'https://space.platejs.org',
    name: 'space',
    pricingHref: '/pricing#pro-deliverables',
    title: 'Space',
  },
  {
    description: 'Collaborative redlines, multi-tab dossiers, and DOCX/PDF.',
    href: 'https://paper.platejs.org',
    name: 'paper',
    pricingHref: '/pricing#pro-deliverables',
    title: 'Paper',
  },
  {
    description: 'Persistent AI threads, Live Blocks, and MCP Apps.',
    href: 'https://agent.platejs.org',
    name: 'agent',
    pricingHref: '/pricing#pro-deliverables',
    title: 'Agent',
  },
] as const;

export const PLATE_CREATE_ADDON_KITS = [
  { kitExport: 'TableKit', label: 'Table', name: 'table' },
  { kitExport: 'MathKit', label: 'Math', name: 'math' },
  { kitExport: 'CodeBlockKit', label: 'Code Block', name: 'code-block' },
  { kitExport: 'MediaKit', label: 'Media', name: 'media' },
  { kitExport: 'MentionKit', label: 'Mention', name: 'mention' },
  { kitExport: 'CalloutKit', label: 'Callout', name: 'callout' },
  { kitExport: 'FootnoteKit', label: 'Footnote', name: 'footnote' },
  { kitExport: 'DndKit', label: 'Drag & Drop', name: 'dnd' },
  { kitExport: 'TocKit', label: 'TOC', name: 'toc' },
  { kitExport: 'DocxKit', label: 'DOCX', name: 'docx' },
] as const;

export type PlateCreateAddonKit =
  (typeof PLATE_CREATE_ADDON_KITS)[number]['name'];

const STARTER_INCLUDED_ADDON_KITS: Record<
  PlateCreateEditor,
  ReadonlySet<PlateCreateAddonKit>
> = {
  'editor-ai': new Set([
    'table',
    'math',
    'code-block',
    'media',
    'mention',
    'callout',
    'footnote',
    'dnd',
    'toc',
  ]),
  'editor-basic': new Set(),
  'editor-comment': new Set(['mention']),
  'editor-markdown': new Set(['table', 'code-block', 'media']),
  'editor-paged': new Set(['table', 'toc', 'docx']),
  'editor-prompt': new Set(['mention']),
};

export function getAvailablePlateCreateAddonKits(editor: PlateCreateEditor) {
  const included = STARTER_INCLUDED_ADDON_KITS[editor];

  return PLATE_CREATE_ADDON_KITS.filter((kit) => !included.has(kit.name));
}

export const PLATE_CREATE_TEMPLATES = [
  { label: 'Next.js', value: 'next' },
  { label: 'Vite', value: 'vite' },
  { label: 'TanStack Start', value: 'start' },
  { label: 'React Router', value: 'react-router' },
  { label: 'Astro', value: 'astro' },
] as const;

export type PlateCreateTemplate =
  (typeof PLATE_CREATE_TEMPLATES)[number]['value'];

export const PLATE_CREATE_PACKAGE_MANAGERS = [
  'pnpm',
  'npm',
  'yarn',
  'bun',
] as const;

export type PlateCreatePackageManager =
  (typeof PLATE_CREATE_PACKAGE_MANAGERS)[number];

export function isPlateCreateEditor(value: string): value is PlateCreateEditor {
  return PLATE_CREATE_EDITORS.some((editor) => editor.name === value);
}

export function isPlateCreateBase(value: string): value is PlateRegistryBase {
  return PLATE_REGISTRY_BASES.includes(value as PlateRegistryBase);
}
