import type { Registry } from 'shadcn/schema';

import { registryAgentVerticals } from './registry-verticals-agent';

const component = 'registry:component';
const lib = 'registry:lib';

/**
 * Workbenches, workspaces and document products built on the Core MIT editor.
 * Core items never import these, and the preflight gate checks it.
 */
export const registryVerticals: Registry['items'] = [
  ...registryAgentVerticals,
  {
    description:
      'Document comparison: DocumentDiff renders inline suggestion marks with change navigation, Diff lists filterable change groups, and inlineDiffClassName styles the marks.',
    files: [
      { path: 'components/editor/diff.tsx', type: component },
      { path: 'components/editor/diff-sanitize.ts', type: component },
      { path: 'components/editor/diff-widget-block.tsx', type: component },
    ],
    meta: {
      examples: ['version-history-demo'],
    },
    name: 'diff',
    title: 'Diff',
    type: component,
  },
  {
    description:
      'Three-way merge workspace: MergeView previews merged output, lists conflicts with keep-current, take-incoming, keep-both, and custom controls, and commits directly without suggestions.',
    files: [{ path: 'components/editor/merge-view.tsx', type: component }],
    meta: {
      examples: ['merge-demo'],
    },
    name: 'merge-view',
    title: 'Merge View',
    type: component,
  },
  {
    description:
      'A toolbar button that turns the ink Draw tool on or off with the last tool used, and the brush preferences each tool remembers per editor.',
    files: [
      { path: 'components/editor/draw-toolbar-button.tsx', type: component },
    ],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['ink-demo'] },
    name: 'draw-toolbar-button',
    title: 'Draw Toolbar Button',
    type: component,
  },
  {
    description:
      'Ink visibility dropdown menu to hide ink, preview digitized ink faded, and permanently drop saved digitized ink after confirmation.',
    files: [
      {
        path: 'components/editor/ink-switch-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['ink-demo'] },
    name: 'ink-switch-toolbar-button',
    title: 'Ink Switch Toolbar Button',
    type: component,
  },
  {
    description:
      'Floating ink dock with Pen, Highlighter, Eraser and Lasso, color swatches, width flyout, dimmed ink toggle, lasso actions, and 1-tap Send to the document agent.',
    files: [{ path: 'components/editor/ink-dock.tsx', type: component }],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['ink-demo'] },
    name: 'ink-dock',
    title: 'Ink Dock',
    type: component,
  },
  {
    description:
      'CSP-safe Generative UI Live Blocks and Data-Bound Explainers rendered from sanitized json-render specs over copied shadcn components, with two-way Records bindings, Slider/Chart/Diagram/Formula primitives, Collaborative vs Personal CRDT state, SpecStream streaming, and zero-JS RSC static export.',
    files: [
      { path: 'components/editor/live-block-schema.ts', type: component },
      { path: 'components/editor/live-block-shared.ts', type: component },
      { path: 'components/editor/live-block-store.ts', type: component },
      { path: 'components/editor/live-block-widgets.tsx', type: component },
      { path: 'components/editor/live-block-registry.tsx', type: component },
      { path: 'components/editor/records-workbook.ts', type: lib },
      { path: 'components/editor/live-block.tsx', type: component },
      { path: 'components/editor/live-block-shell.tsx', type: component },
    ],
    registryDependencies: ['@plate/records-static'],
    meta: {
      docs: [
        { route: '/docs/live-block', title: 'Live Blocks' },
        { route: '/docs/ai', title: 'AI' },
      ],
      examples: ['live-explainer-demo'],
    },
    name: 'live-block',
    title: 'Live Block',
    type: component,
  },
  {
    description:
      'Live editable, flippable book studio of over 600 pages in one Plate PaginationPlugin document: both pages of a verso/recto spread are editable, with 3D corner-drag page turns, physical page-stack scrubber across 61 chapters, full-book search, inline tracked-diff rewrites with live cross-book reflow, and continuous scroll toggle.',
    files: [
      { path: 'components/editor/book-studio-model.ts', type: lib },
      { path: 'components/editor/book-studio-mirror.tsx', type: component },
      { path: 'components/editor/book-studio.tsx', type: component },
    ],
    meta: {
      docs: [
        { route: '/docs/pagination', title: 'Pagination' },
        { route: '/docs/suggestion', title: 'Suggestion' },
      ],
      examples: ['book-demo'],
    },
    name: 'book-studio',
    title: 'Live Book Studio',
    type: component,
  },
  {
    description: 'A toolbar menu that inserts a field of each kind.',
    files: [
      { path: 'components/editor/field-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
      examples: ['field-demo'],
    },
    name: 'field-toolbar-button',
    title: 'Field Toolbar Button',
    type: component,
  },
  {
    description:
      'Review panel for kept sync edits and stopped sessions with Apply, Suggest, Diff preview, Copy, Export JSON, Discard, and Recover actions.',
    files: [{ path: 'components/editor/sync-review.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'sync-review',
    title: 'Sync Review',
    type: component,
  },
  {
    description:
      'Live status bar for LocalSyncPlugin showing hydration, saved and offline state, E2EE key epoch, flush and compact controls, and cold-merge conflict resolution.',
    files: [
      { path: 'components/editor/local-sync-status.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'local-sync-status',
    title: 'Local Sync Status Bar',
    type: component,
  },
  {
    description:
      'Split Plate and raw Markdown workbench over a local vault: wikilinks and embeds with backlinks, a CloudSafe badge that tells private notes from the ones allowed to leave the device, a folder authority lock, coding-agent proposals staged as tracked suggestions, and Keep Plate, Keep Disk or Keep Both resolution for .conflict files.',
    files: [
      {
        path: 'components/editor/vault-bridge-workbench.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [
        { route: '/docs/workspace', title: 'Workspace' },
        { route: '/docs/markdown', title: 'Markdown' },
      ],
      examples: ['vault-bridge-workbench-demo'],
    },
    name: 'vault-bridge-workbench',
    title: 'Vault Bridge Workbench',
    type: component,
  },
  {
    description:
      'Inline and full-page structured databases with table, board, gallery, list, calendar, timeline, and chart views, grouping, column calculations, status, person, file, and timestamp properties, row templates, linked views, AI autofill columns, filtering, sorting, clipboard grid, and pluggable persistence adapters.',
    files: [
      { path: 'components/editor/database.tsx', type: component },
      { path: 'components/editor/database-shell.tsx', type: component },
      { path: 'components/editor/database-table.tsx', type: component },
      { path: 'components/editor/database-table-parts.tsx', type: component },
      { path: 'components/editor/database-toolbar.tsx', type: component },
      {
        path: 'components/editor/database-toolbar-filters.tsx',
        type: component,
      },
      { path: 'components/editor/database-board.tsx', type: component },
      { path: 'components/editor/database-board-dnd.ts', type: component },
      { path: 'components/editor/database-cell.tsx', type: component },
      { path: 'components/editor/database-pickers.tsx', type: component },
      {
        path: 'components/editor/database-row-properties.tsx',
        type: component,
      },
      { path: 'components/editor/database-views.tsx', type: component },
      { path: 'components/editor/database-autofill.tsx', type: component },
      { path: 'components/editor/database-gallery.tsx', type: component },
      { path: 'components/editor/database-list.tsx', type: component },
      { path: 'components/editor/database-calendar.tsx', type: component },
      { path: 'components/editor/database-timeline.tsx', type: component },
      { path: 'components/editor/database-chart.tsx', type: component },
    ],
    name: 'database',
    title: 'Database',
    type: component,
  },
  {
    dependencies: ['use-file-picker@2.1.2'],
    files: [
      { path: 'components/editor/board.tsx', type: component },
      { path: 'components/editor/board-shell.tsx', type: component },
      { path: 'components/editor/board-styles.tsx', type: component },
    ],
    name: 'board',
    type: component,
    description:
      'A whiteboard block whose notes, free text, shapes, pictures, arrows, frames and pen lines are document blocks.',
    title: 'Board',
    meta: {
      docs: [{ route: '/docs/board' }],
      examples: ['board-demo'],
    },
  },
  {
    description:
      'Pen markup on document text and media, drawn over the Editable with blended highlighters, stylus eraser support, and 1-tap Send to the document agent.',
    files: [{ path: 'components/editor/ink.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/ink' }],
      examples: ['ink-demo'],
    },
    name: 'ink',
    registryDependencies: ['@plate/ink-switch-toolbar-button'],
    title: 'Ink',
    type: component,
  },
  {
    description:
      'Compiles Markdown outlines and AI replies into slide blocks, with design tokens, density and readability checks, and reviewable layout proposals. Installs without the presenter or the workbench.',
    files: [
      { path: 'components/editor/deck-design.ts', type: component },
      { path: 'components/editor/deck.tsx', type: component },
    ],
    meta: { docs: [{ route: '/docs/deck' }], examples: ['deck-demo'] },
    name: 'deck-outline',
    title: 'Deck Outline',
    type: component,
  },
  {
    description:
      'Turn any structured Plate document or whiteboard frames into a Slide Studio workbench and live presentation deck with persisted design tokens, spatial comment pins, Ink markup, embeddable player, speaker console, BroadcastChannel sync, and 16:9 slide print.',
    files: [
      { path: 'components/editor/deck-lenses.ts', type: component },
      { path: 'components/editor/export-document-shell.ts', type: component },
      { path: 'components/editor/deck-presenter.tsx', type: component },
      { path: 'components/editor/deck-workbench.tsx', type: component },
      { path: 'components/editor/deck-toolbar-button.tsx', type: component },
    ],
    meta: { docs: [{ route: '/docs/deck' }], examples: ['deck-demo'] },
    name: 'deck',
    title: 'Deck',
    type: component,
  },
  {
    description:
      'Section CODEOWNERS approvals, auto-lock on sign-off, expiring Verified badges, revision-pinned read confirmations, and spec-to-code gate panel.',
    files: [{ path: 'components/editor/approval-panel.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/lock' }],
      examples: ['approvals-demo'],
    },
    name: 'approvals',
    title: 'Approvals',
    type: component,
  },
  {
    files: [
      { path: 'components/editor/procedure-runner.tsx', type: component },
    ],
    name: 'procedure-runner',
    type: component,
    description:
      'Run read-only procedure templates with stop steps, fields, and audit logs.',
    title: 'Procedure Runner',
    meta: {
      docs: [{ route: '/docs/callout' }],
      examples: ['procedure-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/lint.tsx', type: component }],
    name: 'lint',
    type: component,
    description:
      'Lint rules with severity underlines, a caret popover with fixes, and F8 to move between findings.',
    title: 'Lint',
    meta: {
      docs: [{ route: '/docs/lint' }],
      examples: ['guardrails-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/guardrails.tsx', type: component }],
    name: 'guardrails',
    type: component,
    description:
      'Evasion-resistant terminology, banned-claim, and DLP guardrails over platejs/labs/lint with DiagnosticStore, resilient anchors, lazy quick-fixes, AI draft preview gating, and a live compliance panel.',
    title: 'Compliance Guardrails',
    meta: {
      docs: [{ route: '/docs/lint' }],
      examples: ['guardrails-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/gitsync.tsx', type: component }],
    name: 'gitsync',
    type: component,
    description:
      'Diff-minimal Markdown and MDX source-span patcher, frontmatter editor, and pre-PR diff and link/secret checks over Plate.',
    title: 'Git/MDX Sync',
    meta: {
      docs: [{ route: '/docs/markdown' }],
      examples: ['gitsync-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/field.tsx', type: component },
      { path: 'components/editor/word-field-format.ts', type: lib },
    ],
    name: 'field',
    registryDependencies: ['@plate/field-toolbar-button'],
    type: component,
    description:
      'A form field chip that one role fills, with a settings popover for its kind, options, counts and condition.',
    title: 'Field',
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
      examples: ['field-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/pins.tsx', type: component }],
    name: 'pins',
    type: component,
    description:
      'Out-of-band reading highlights, saved inline quotes, agent citation pins, and ?pin=<id> deep-link jump with inline arrival flash.',
    title: 'Pins',
    meta: {
      docs: [
        { route: '/docs/navigation-feedback', title: 'Navigation Feedback' },
      ],
      examples: ['pins-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/reference.tsx', type: component }],
    name: 'reference',
    type: component,
    description:
      'Rename-safe bidirectional wikilinks, hover transclusion cards, version-pinned citation drift badges, and a Backlinks panel.',
    title: 'Reference',
    meta: {
      docs: [{ route: '/docs/reference' }],
      examples: ['reference-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/records-plugin.ts', type: lib },
      { path: 'components/editor/records-workbook.ts', type: lib },
      { path: 'components/editor/records.tsx', type: component },
      { path: 'components/editor/records-query.tsx', type: component },
      { path: 'components/editor/records-dataviz.tsx', type: component },
      { path: 'components/editor/records-shell.tsx', type: component },
    ],
    name: 'records',
    type: component,
    description:
      'Build ledger tables with exact-decimal formulas and cross-sheet refs.',
    title: 'Records & Ledger',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/records-plugin.ts', type: lib },
      { path: 'components/editor/records-shell.tsx', type: component },
    ],
    name: 'records-static',
    type: component,
    description:
      'Static server renderers for calculated ledger tables with cross-sheet formulas, relational workspace tables, and workspace frontmatter query blocks.',
    title: 'Records & Ledger Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/records-portal.tsx', type: component }],
    name: 'records-portal',
    type: component,
    description:
      'Role-scoped database portals over a relational workspace: View as persona switching, row owner scoping, column and cell access rules, approval actions, conditional intake forms, and a wire payload inspector.',
    title: 'Database Portals',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/records-portal-shell.tsx', type: component },
    ],
    name: 'records-portal-static',
    type: component,
    description:
      'Static server renderer that previews what one person sees through a database portal, with schema lock state.',
    title: 'Database Portals Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/row-automations-shell.tsx',
        type: component,
      },
      { path: 'components/editor/row-automations.tsx', type: component },
    ],
    name: 'row-automations',
    type: component,
    description:
      'Row action buttons with DisableIf guards, status-change and field-change triggers, UTC Vixie cron schedules, atomic approve-and-lock transitions, and scoped external Update Request drawers bound to live Plate tables.',
    title: 'Row Automations',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/row-automations-shell.tsx',
        type: component,
      },
    ],
    name: 'row-automations-static',
    type: component,
    description:
      'Static server renderer for row automation tables, button definitions, cron schedules, and recent run logs.',
    title: 'Row Automations Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-tableio-shell.tsx',
        type: component,
      },
      { path: 'components/editor/records-tableio.tsx', type: component },
    ],
    name: 'records-tableio',
    type: component,
    description:
      'Schema-mapped CSV, XLSX, and Airtable table importer with column inference, primary-key Merge with CSV dry-run diffs, and multi-sheet styled XLSX workbook export.',
    title: 'Table Import & Styled XLSX Export',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-tableio-shell.tsx',
        type: component,
      },
    ],
    name: 'records-tableio-static',
    type: component,
    description:
      'Static server renderer for Table I/O merge diff reports with summary pills and cell before-and-after previews.',
    title: 'Table Import & Export Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-autofill-views-plugin.ts',
        type: lib,
      },
      {
        path: 'components/editor/records-autofill-views-shell.tsx',
        type: component,
      },
      {
        path: 'components/editor/records-autofill-views.tsx',
        type: component,
      },
    ],
    name: 'records-autofill-views',
    type: component,
    description:
      'Reactive BYOK AI Autofill columns (Summarize, Translate, Extract, Classify, Custom prompt), multi-source Linked Views across pages, 12-column Dashboard multi-widget layouts, Feed and Map (Place) views, Conditional color rules, and monotonic auto-increment ID columns.',
    title: 'AI Autofill & Linked Views',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-autofill-views-plugin.ts',
        type: lib,
      },
      {
        path: 'components/editor/records-autofill-views-shell.tsx',
        type: component,
      },
    ],
    name: 'records-autofill-views-static',
    type: component,
    description:
      'Zero-JS static server renderer for multi-source Linked Views, Dashboard multi-widget layouts, Feed streams, and inline SVG Map views.',
    title: 'AI Autofill & Linked Views Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/playbook-plugin.ts', type: lib },
      { path: 'components/editor/playbook.tsx', type: component },
    ],
    name: 'playbook',
    type: component,
    description:
      'Versioned clause playbooks: clause containers, red-flag review against preferred and fallback positions, and tracked fallback swaps.',
    title: 'Clause Playbook',
    meta: {
      docs: [{ route: '/docs/lock' }],
      examples: ['playbook-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/playbook-plugin.ts', type: lib },
      { path: 'components/editor/playbook-shell.tsx', type: component },
    ],
    name: 'playbook-static',
    type: component,
    description: 'Static server renderer for playbook clause containers.',
    title: 'Clause Playbook Static',
    meta: {
      docs: [{ route: '/docs/lock' }],
      examples: ['playbook-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/template-plugin.ts', type: lib },
      { path: 'components/editor/template.tsx', type: component },
    ],
    name: 'template',
    type: component,
    description:
      'Locked contract templates with typed variables, conditional if/else clauses, repeating table rows, schema-derived intake forms, signature capture, and isolated batch mail-merge.',
    title: 'Locked Templates & Intake',
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
      examples: ['template-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/document-tabs-plugin.ts', type: lib },
      { path: 'components/editor/document-tabs.tsx', type: component },
      { path: 'components/editor/document-tabs-shell.tsx', type: component },
    ],
    name: 'document-tabs',
    type: component,
    description:
      'Three-level nested document tabs and subtabs with per-tab URLs, collapsible heading outlines, independent Pageless or Paged layouts, and scoped Markdown/HTML exports.',
    title: 'Document Tabs & Subtabs',
    meta: {
      docs: [
        { route: '/docs/toc', title: 'Table of Contents' },
        { route: '/docs/pagination', title: 'Pagination' },
      ],
      examples: ['document-tabs-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/emailpress-plugin.ts', type: lib },
      { path: 'components/editor/emailpress.tsx', type: component },
      { path: 'components/editor/emailpress-shell.tsx', type: component },
    ],
    name: 'emailpress',
    type: component,
    description:
      'Dual-target newsletter and Bento card publisher compiling Plate documents into canonical web HTML and Outlook/Gmail/dark-mode-safe table HTML email with subscriber-tier paywall gating.',
    title: 'Newsletter & Email Dual-Publisher',
    meta: {
      docs: [{ route: '/docs/serializing', title: 'Import & Export' }],
      examples: ['emailpress-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/synced-block-plugin.ts', type: lib },
      { path: 'components/editor/synced-block.tsx', type: component },
      { path: 'components/editor/synced-block-shell.tsx', type: component },
    ],
    name: 'synced-block',
    type: component,
    description:
      'Two-way synced block portals, Loop-style voting tables with quorum tracking, and live status trackers over shared content roots.',
    title: 'Synced Blocks & Loop Components',
    meta: {
      docs: [{ route: '/docs/roots', title: 'Roots' }],
      examples: ['synced-block-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/citation-plugin.ts', type: lib },
      { path: 'components/editor/citation.tsx', type: component },
      { path: 'components/editor/citation-shell.tsx', type: component },
    ],
    name: 'citation',
    registryDependencies: ['@plate/footnote', '@plate/reference'],
    type: component,
    description:
      'Tufte margin sidenotes, auto-numbered @fig/@tbl/@eq/@sec cross-references, BibTeX/CSL bibliographies (APA, Chicago, IEEE, Bluebook), and deterministic span-cited diligence verification.',
    title: 'Citations & Sidenotes',
    meta: {
      docs: [{ route: '/docs/footnote', title: 'Footnote' }],
      examples: ['citations-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/citation-plugin.ts', type: lib },
      { path: 'components/editor/citation-shell.tsx', type: component },
    ],
    name: 'citation-static',
    type: component,
    description:
      'Server-safe static renderer for cross-references and BibTeX/CSL citations.',
    title: 'Citations Static',
    meta: {
      docs: [{ route: '/docs/footnote', title: 'Footnote' }],
      examples: ['citations-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/smart-chip-plugin.ts', type: lib },
      { path: 'components/editor/smart-chip.tsx', type: component },
      { path: 'components/editor/smart-chip-shell.tsx', type: component },
    ],
    name: 'smart-chip',
    registryDependencies: ['@plate/link'],
    type: component,
    description:
      'Live inline smart chips for GitHub PRs, Linear issues, and HubSpot CRM records with viewer-scoped out-of-band field visibility and zero CRDT metadata leakage.',
    title: 'Smart Chips',
    meta: {
      docs: [{ route: '/docs/link', title: 'Link' }],
      examples: ['smart-chip-demo'],
    },
  },
  {
    description:
      'Granola-style meeting notes: Enhance expands bold shorthand into tracked proposals with clickable transcript citations and vault links, push-to-talk or typed spoken edits, and a diarized transcript drawer.',
    files: [
      {
        path: 'components/editor/meeting-notes-workspace-shell.tsx',
        type: component,
      },
      {
        path: 'components/editor/meeting-notes-workspace.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
    },
    name: 'meeting-notes-workspace',
    title: 'Meeting Notes Workspace',
    type: component,
  },
  {
    description:
      'Zero-JS server renderer for meeting notes with transcript citation links that jump to and highlight the cited turn.',
    files: [
      {
        path: 'components/editor/meeting-notes-workspace-shell.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
    },
    name: 'meeting-notes-workspace-static',
    title: 'Meeting Notes Workspace Static',
    type: component,
  },
  {
    description:
      'In-page tabs: each reader picks a tab without editing the page, Find opens the tab that holds a match, tabs cap at 12, and removing the last tab keeps its content.',
    files: [{ path: 'components/editor/inline-tabs.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/details', title: 'Details' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'inline-tabs',
    title: 'Inline Tabs',
    type: component,
  },
  {
    description:
      'Server plugin and zero-JS renderer for inline tabs: every tab stacks under its title, with symmetric HTML and Markdown codecs.',
    files: [
      { path: 'components/editor/inline-tabs-plugin.ts', type: lib },
      { path: 'components/editor/inline-tabs-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/details', title: 'Details' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'inline-tabs-static',
    title: 'Inline Tabs Static',
    type: component,
  },
  {
    description:
      'Horizontal and vertical page rulers subscribing to usePageLayout(): drag or key page margins, paragraph indents (coupled left + first-line, independent first-line, and right), and left/center/right tab stops, with live guide lines, in/cm snap units, and single-step undo.',
    files: [
      { path: 'components/editor/page-ruler-math.ts', type: lib },
      { path: 'components/editor/page-ruler.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-ruler',
    title: 'Page Ruler',
    type: component,
  },
  {
    description:
      'Word-grade page chrome: editable first-page, odd/even and per-section headers and footers, section breaks with landscape pages and legal line numbers, auto-numbered captions, live cross-references, a list of figures and tables, watermarks, and Pageless width presets.',
    files: [{ path: 'components/editor/page-chrome.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-chrome',
    title: 'Page Chrome',
    type: component,
  },
  {
    description:
      'Page setup dialog for paged and pageless documents: paper size, orientation, margins, page color, pageless width, headers and footers, page numbers, watermark, and line numbers.',
    files: [
      { path: 'components/editor/page-setup-dialog.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-setup-dialog',
    title: 'Page Setup Dialog',
    type: component,
  },
  {
    description:
      'Server plugins and zero-JS renderers for page chrome: section breaks, page-flow controls, bookmarks, captions, cross-references and lists of captions, with HTML, Markdown and native Word (SEQ, REF, TOC) codecs, plus repeating table headers in print.',
    files: [
      { path: 'components/editor/page-chrome-plugin.ts', type: lib },
      { path: 'components/editor/page-chrome-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-chrome-static',
    title: 'Page Chrome Static',
    type: component,
  },
  {
    description:
      'Document audio player (Listen to this tab, Audio Summary, and 2-Speaker Overview with view-local paragraph highlighting and CloudSafe local-only speech), inline AudioButton pills, and continuous SpeculativeLane VoiceTypingBar dictation with voice formatting commands.',
    files: [{ path: 'components/editor/doc-audio.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
      examples: ['doc-audio-demo'],
    },
    name: 'doc-audio',
    title: 'Document Audio & Voice',
    type: component,
  },
  {
    description:
      'Server plugins and zero-JS static renderer for intent-only inline AudioButton elements and view-local DocAudioPlugin decoration wiring.',
    files: [
      { path: 'components/editor/doc-audio-plugin.ts', type: lib },
      { path: 'components/editor/doc-audio-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
      examples: ['doc-audio-demo'],
    },
    name: 'doc-audio-static',
    title: 'Document Audio Static',
    type: component,
  },
  {
    description:
      'Role-scoped document sharing dialog, @assignee comment tasks panel, auto-grouped Named Version History panel, and Two-Doc Compare modal with tracked-suggestion insertion.',
    files: [
      { path: 'components/editor/doc-share-dialog.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/doc-share', title: 'Document Share & Review' }],
      examples: ['doc-share-demo'],
    },
    name: 'doc-share',
    title: 'Document Share & Review',
    type: component,
  },
  {
    description:
      'Zero-JS server snapshot of document sharing access: active role, collaborator list, expiring guest links, disableExport policy, open comment tasks, and named version milestones.',
    files: [{ path: 'components/editor/doc-share-shell.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/doc-share', title: 'Document Share & Review' }],
      examples: ['doc-share-demo'],
    },
    name: 'doc-share-static',
    title: 'Document Share Static',
    type: component,
  },
  {
    description:
      'Composable #supertags with C3 MRO inherited typed properties, inline property inspector bar, live writable .base Table/Board/Cards view over #9 SQLite JSON1, reactive /= inline formulas, and /button workspace actions.',
    files: [
      { path: 'components/editor/supertags-plugin.ts', type: component },
      { path: 'components/editor/supertags.tsx', type: component },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/database-block',
          title: 'Workspace Supertags',
        },
      ],
      examples: ['supertags-demo'],
    },
    name: 'supertags',
    title: 'Workspace Supertags',
    type: component,
  },
  {
    description:
      'Multi-doc E2EE room toolbar: linked-doc switcher, blind relay inspector, QR and emoji SAS device pairing, instant revocation with a rejected-write check, room-wide key rotation journal, and encrypted .platevault.enc archive export and restore.',
    files: [
      { path: 'components/editor/e2ee-room-console.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'e2ee-room-console',
    title: 'E2EE Room Console',
    type: component,
  },
  {
    description:
      'Printable 12-word recovery kit with a numbered word grid, QR code, space ID, offline restore command, and a check that the words were written down correctly.',
    files: [
      { path: 'components/editor/recovery-kit-sheet.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'recovery-kit-sheet',
    title: 'Recovery Kit Sheet',
    type: component,
  },
  {
    description:
      'Server-safe blank recovery kit with 12 numbered boxes to fill in by hand, the space ID, and the offline restore command. Never takes a recovery phrase.',
    files: [],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'recovery-kit-sheet-static',
    registryDependencies: ['@plate/recovery-kit-sheet'],
    title: 'Recovery Kit Sheet Static',
    type: component,
  },
  {
    description:
      'Inline color-toned status pills bound to org presets or ad-hoc option sets, with a keyboard-accessible option menu and HTML, Markdown, DOCX and plain-text codecs that never forge a preset on paste.',
    files: [
      { path: 'components/editor/dropdown-chip-plugin.ts', type: lib },
      { path: 'components/editor/dropdown-chip-shell.tsx', type: component },
      { path: 'components/editor/dropdown-chip.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'dropdown-chip',
    title: 'Dropdown Chip',
    type: component,
  },
  {
    description:
      'Zero-JS server renderer for dropdown status pills with tone and org-preset lock badge.',
    files: [
      { path: 'components/editor/dropdown-chip-plugin.ts', type: lib },
      { path: 'components/editor/dropdown-chip-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'dropdown-chip-static',
    title: 'Dropdown Chip Static',
    type: component,
  },
  {
    description:
      'Building Blocks picker with save-selection-as-block, @ mention sources for status pills and blocks, and a bottom-bar or side-panel Format AI composer that proposes Match doc format and Match writing style as tracked suggestions.',
    files: [
      { path: 'components/editor/format-blocks-shell.tsx', type: component },
      { path: 'components/editor/format-blocks.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'format-blocks',
    registryDependencies: ['@plate/dropdown-chip', '@plate/suggestion'],
    title: 'Format Blocks',
    type: component,
  },
  {
    description:
      'Zero-JS server summary of a style blueprint, approved org Building Blocks, and dropdown status presets.',
    files: [
      { path: 'components/editor/format-blocks-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'format-blocks-static',
    registryDependencies: ['@plate/dropdown-chip-static'],
    title: 'Format Blocks Static',
    type: component,
  },
  {
    files: [{ path: 'components/editor/database-shell.tsx', type: component }],
    name: 'database-static',
    type: component,
  },
  {
    files: [
      { path: 'components/editor/field-shell.tsx', type: component },
      { path: 'components/editor/word-field-format.ts', type: lib },
    ],
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
    },
    name: 'field-static',
    type: component,
  },
  {
    files: [{ path: 'components/editor/reference-shell.tsx', type: component }],
    name: 'reference-static',
    type: component,
  },
];
