import type { Registry } from 'shadcn/schema';

const component = 'registry:component';
const lib = 'registry:lib';

/** Agent chats, artifacts and workspace AI. */
export const registryAgentVerticals: Registry['items'] = [
  {
    description:
      'A message field for a chat form: multiline input with inline ghost completion, dimmed-delimiter live Markdown styling, expandable @ context chips, # ref pickers, $ skills & pinned Custom Modes, declared {{slot}} Tab-fill, Cmd+S stash, history, Queue & Steer, and parameterized / commands.',
    files: [
      { path: 'components/editor/prompt-editor.tsx', type: component },
      { path: 'components/editor/prompt-editor-types.ts', type: lib },
      { path: 'components/editor/prompt-editor-chips.tsx', type: component },
      { path: 'components/editor/prompt-editor-menus.tsx', type: component },
      {
        path: 'components/editor/prompt-editor-source-menus.tsx',
        type: component,
      },
      { path: 'components/editor/use-prompt-async-search.ts', type: lib },
      {
        path: 'components/editor/use-prompt-editor-controller.ts',
        type: lib,
      },
      { path: 'components/editor/prompt-cite.tsx', type: component },
      { path: 'components/editor/prompt-cite-dom.ts', type: lib },
      { path: 'components/editor/prompt-token-chip.tsx', type: component },
      { path: 'components/editor/prompt-queue.tsx', type: component },
      { path: 'components/editor/prompt-composer-attachments.ts', type: lib },
      { path: 'components/editor/prompt-composer-state.ts', type: lib },
      { path: 'components/editor/use-prompt-composer.ts', type: lib },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['context-chips-demo'],
    },
    name: 'prompt-editor',
    title: 'Prompt Editor',
    type: component,
  },
  {
    description:
      'Chat-thread citation reader and scroll-pinning helpers: selection cite popover, reply cite button, assistant inline [n] citation chips, editor block jump-back, and resize scroll-pin hook.',
    files: [
      { path: 'components/editor/chat-cite-reader.tsx', type: component },
      {
        path: 'components/editor/chat-inline-citations.tsx',
        type: component,
      },
      { path: 'components/editor/chat-scroll-pin.ts', type: lib },
    ],
    name: 'chat-viewer',
    title: 'Chat Viewer',
    type: component,
  },
  {
    description:
      'Composable Agent Composer chrome for PromptEditor: pinned $ Custom Mode pills, declared {{slot}} strip, Prompt Stash drawer, folded paste attachment strip, voice dictionary cleanup, and Queue & Steer rail.',
    files: [
      { path: 'components/editor/prompt-composer-bar.tsx', type: component },
      {
        path: 'components/editor/prompt-composer-menus.tsx',
        type: component,
      },
      { path: 'components/editor/prompt-voice-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['context-chips-demo'],
    },
    name: 'agent-composer',
    title: 'Agent Composer',
    type: component,
  },
  {
    description:
      'A two-pane agent workspace: a collapsible thread sidebar, a chat column with a model, access tier and WebMCP settings popover, traces, ask_user questionnaires, Quote to Composer and Queue & Steer, and a live Docs, Board, Ink and Table workbench with agent suggestions to review, revisions and checkpoint rewind.',
    files: [
      {
        path: 'components/editor/agent-starter-questionnaire.tsx',
        type: component,
      },
      { path: 'components/editor/agent-starter.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['agent-starter-demo'],
    },
    name: 'agent-starter',
    title: 'Agent Starter',
    type: component,
  },
  {
    description:
      'Search palette for a SQLite workspace query store: BM25 full-text hits with highlighted snippets, facet filters, keyset pagination, a live record rollup and a cache health popover, all refreshed on every workspace change.',
    files: [
      { path: 'components/editor/workspace-query-bar.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/workspace', title: 'Workspace' }],
      examples: ['vault-bridge-workbench-demo'],
    },
    name: 'workspace-query-bar',
    title: 'Workspace Query Palette',
    type: component,
  },
  {
    dependencies: ['@ai-sdk/react@4', 'ai@7'],
    files: [
      { path: 'components/editor/agent-chat-context.ts', type: lib },
      { path: 'components/editor/agent-chat-ink.ts', type: lib },
      { path: 'components/editor/agent-chat-message.tsx', type: component },
      { path: 'components/editor/agent-chat.tsx', type: component },
    ],
    name: 'agent-chat',
    registryDependencies: ['@plate/ai-api'],
    type: component,
    description:
      'Sidebar agent chat with suggest/direct editing, active selection and comment chips, handwritten ink review, and opt-in suggest-only WebMCP.',
    title: 'Agent Chat',
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/agent-trace-drawer.tsx', type: component },
    ],
    name: 'agent-trace-drawer',
    type: component,
    description:
      'Inspect live synced agent traces with actor filters and block jump links.',
    title: 'Agent Trace Drawer',
    meta: {
      docs: [{ route: '/docs/sync', title: 'Sync' }],
      examples: ['collaboration-demo'],
    },
  },
  {
    description:
      'Bounded browser localStorage + memory LRU cache helper enforcing entry count and aggregate byte budgets for artifact snapshots and metadata.',
    files: [{ path: 'components/editor/artifact-storage-cache.ts', type: lib }],
    name: 'artifact-storage-cache',
    title: 'Artifact Storage Cache',
    type: lib,
  },
  {
    description:
      'Shared Plate diff plugin stack with line-wrapped DiffCodeBlockElement for Docs and Sandbox DocumentDiff views.',
    files: [
      {
        path: 'components/editor/artifact-diff-plugins.tsx',
        type: component,
      },
    ],
    name: 'artifact-diff-plugins',
    title: 'Artifact Diff Plugins',
    type: component,
  },
  {
    description:
      'Zero-dependency header, menu, and canvas inset tokens shared across workspace shells and artifact modalities.',
    files: [
      {
        path: 'components/editor/artifact-chrome-tokens.ts',
        type: component,
      },
    ],
    name: 'artifact-chrome-tokens',
    title: 'Artifact Chrome Tokens',
    type: component,
  },
  {
    description:
      'Shared declarative ArtifactHeader and ArtifactModalityShell framing Docs, Sheets, Slides, Whiteboard, Design, and Sandbox over SyncCanvasViewport.',
    files: [
      {
        path: 'components/editor/artifact-modality-shell.tsx',
        type: component,
      },
    ],
    name: 'artifact-modality-shell',
    title: 'Artifact Modality Shell',
    type: component,
  },
  {
    description:
      'Spreadsheet artifact workspace pairing an exact-decimal ledger with a synced 7-view database: formula columns recomputed on every write, Calculate footers, AI autofill, and a side-peek row drawer with notes and quote-to-chat, persisted as document records for room sync and agent tools.',
    files: [
      { path: 'components/editor/artifact-sheets-plugin.ts', type: lib },
      { path: 'components/editor/artifact-sheets.tsx', type: component },
    ],
    name: 'artifact-sheets',
    title: 'Artifact Sheets',
    type: component,
  },
  {
    description:
      'Slide deck artifact workspace: filmstrip rail, a live Plate editor per slide that keeps the filmstrip title in sync with the first heading, speaker notes, cite-to-chat, and a keyboard-driven full-screen presenter, with a validated state shape for persistence.',
    files: [{ path: 'components/editor/artifact-slides.tsx', type: component }],
    name: 'artifact-slides',
    title: 'Artifact Slides',
    type: component,
  },
  {
    description:
      'Design artifact workspace: live blocks on a canvas styled by closed-enum design tokens, built-in and saved design presets, and a token inspector with undo. Token edits are document records that sync over a room.',
    files: [{ path: 'components/editor/artifact-design.tsx', type: component }],
    name: 'artifact-design',
    title: 'Artifact Design',
    type: component,
  },
  {
    description:
      'Whiteboard artifact workspace: sticky notes, shapes, arrows, frames and ink on a board whose notes are inserted as their own synced shapes, with cite-to-chat.',
    files: [
      { path: 'components/editor/artifact-whiteboard.tsx', type: component },
    ],
    name: 'artifact-whiteboard',
    title: 'Artifact Whiteboard',
    type: component,
  },
  {
    files: [
      { path: 'components/editor/agent-canvas-shell.tsx', type: component },
      { path: 'components/editor/agent-canvas.tsx', type: component },
    ],
    name: 'agent-canvas',
    type: component,
    description:
      'A chat thread beside a multimodal canvas: Ink steer marks on replies and UI captures, a docked board with Pip, Milo and Sera fairies that cite clusters into chat, and streamed Markdown tables upgraded to live exact-decimal Ledger, Timeline, Chart and Pivot views.',
    title: 'Agent Canvas',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      { path: 'components/editor/agent-canvas-shell.tsx', type: component },
    ],
    name: 'agent-canvas-static',
    registryDependencies: ['@plate/records-static'],
    type: component,
    description:
      'Static server renderers for Agent Canvas threads, Ink steer marks, and chat tables with exact-decimal totals and a spend chart.',
    title: 'Agent Canvas Static',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-artifact-workspace-shell.tsx',
        type: component,
      },
      {
        path: 'components/editor/agent-artifact-workspace.tsx',
        type: component,
      },
      { path: 'components/editor/agent-chat-thread.tsx', type: component },
      {
        path: 'components/editor/agent-workspace-chat-pane.tsx',
        type: component,
      },
      { path: 'components/editor/agent-workspace-io.ts', type: lib },
      {
        path: 'components/editor/agent-workspace-shell.tsx',
        type: component,
      },
      { path: 'components/editor/agent-workspace-types.ts', type: lib },
      {
        path: 'components/editor/artifact-chrome-menus.tsx',
        type: component,
      },
      { path: 'components/editor/artifact-doc-pane.tsx', type: component },
      { path: 'components/editor/artifact-workspace-store.ts', type: lib },
      { path: 'components/editor/artifact-hydration.ts', type: lib },
      { path: 'components/editor/artifact-turn-controller.ts', type: lib },
      { path: 'components/editor/export-document-shell.ts', type: component },
    ],
    name: 'agent-artifact-workspace',
    type: component,
    description:
      'Reusable split-screen or inline live Plate artifact workspace beside chat (Doc, Plan, Code) with word-level streamed tracked diffs, SuggestionReviewBar, DocumentDiff turn review, block review comment chips, permission tiers, per-turn rewind checkpoints, inline version pills with read-only preview and compare, a zero-token Design inspector, and Share & Remix snapshots.',
    title: 'Agent Artifact Workspace',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-artifact-workspace-shell.tsx',
        type: component,
      },
    ],
    name: 'agent-artifact-workspace-static',
    type: component,
    description:
      'Static server renderer for Agent Artifact Workspace documents, plans, code snapshots, permission badges, and review comments.',
    title: 'Agent Artifact Workspace Static',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/artifact-sandbox-shell.tsx',
        type: component,
      },
      { path: 'components/editor/artifact-sandbox.tsx', type: component },
    ],
    name: 'artifact-sandbox',
    type: component,
    description:
      'Sandboxed HTML/React/SVG and SEP-1865 MCP Apps ui:// artifact preview pane with Preview/Code/Diff tabs reusing DocumentDiff, desktop/mobile and light/dark HostContext sync, inline/fullscreen/pip modes, strict opaque srcdoc or cross-origin double-iframe proxy isolation, and live CSP Shield.',
    title: 'Artifact Sandbox Pane',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['mcp-app-artifact-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/artifact-sandbox-shell.tsx',
        type: component,
      },
    ],
    name: 'artifact-sandbox-static',
    type: component,
    description:
      'Server-safe static snapshot renderer for Artifact Sandbox Pane HTML/SVG and MCP Apps ui:// source previews with compiled CSP summaries.',
    title: 'Artifact Sandbox Pane Static',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['mcp-app-artifact-demo'],
    },
  },
  {
    files: [{ path: 'components/editor/artifact-ux.tsx', type: component }],
    name: 'artifact-ux',
    type: component,
    description:
      'Artifact review UI: a zero-token design inspector over closed tokens with one-step undo and inline v1 · v2 ★ · v3 version pills with bookmarks and read-only preview.',
    title: 'Artifact UX',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    description:
      'Review inbox for an agent branch of several documents, with live editable excerpts, cross-document undo/redo, a collapsible folder tree, write-set fences, a DocumentDiff viewer, revision-pinned selective merge and rebase, find/replace that skips locked clauses, and cross-document comment triage.',
    files: [
      {
        path: 'components/editor/workspace-branch-inbox.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-branch-excerpts.ts',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/diff', title: 'Diff' }],
      examples: ['branch-review-inbox-demo'],
    },
    name: 'workspace-branch-inbox',
    title: 'Workspace Branch Inbox',
    type: component,
  },
  {
    description:
      'Docked workspace AI drawer with a rich prompt editor (@ pages and blocks, / commands, $ skills, queued and steered follow-ups), streaming Markdown replies with numbered inline citations that jump to the cited block, Research, Slides, Spreadsheets and Visualize modes with deck preview and diagram insert, an MCP Connections manager, editor read and edit-proposal cards, a model picker, a + menu for files, web search and skills, Always ask / Review for me / Auto approval modes clamped by page grants, memory, skills and scheduled-task views, conversation branches, a Search-or-Ask modal, and Share-modal agent access settings.',
    files: [
      {
        path: 'components/editor/workspace-ai-drawer-model.ts',
        type: component,
      },
      {
        path: 'components/editor/workspace-ai-formatting.ts',
        type: component,
      },
      { path: 'components/editor/workspace-ai-session.ts', type: component },
      {
        path: 'components/editor/workspace-ai-controls.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-ai-edit-cards.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-ai-reply-markdown.tsx',
        type: component,
      },
      { path: 'components/editor/workspace-ai-reply.tsx', type: component },
      {
        path: 'components/editor/workspace-ai-connections-panel.tsx',
        type: component,
      },
      { path: 'components/editor/workspace-ai-panels.tsx', type: component },
      { path: 'components/editor/workspace-ai-edits.ts', type: component },
      {
        path: 'components/editor/workspace-ai-turn-runner.ts',
        type: component,
      },
      { path: 'components/editor/workspace-ai-threads.ts', type: component },
      {
        path: 'components/editor/workspace-ai-editor-actions.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-ai-drawer-controller.tsx',
        type: component,
      },
      { path: 'components/editor/workspace-ai-header.tsx', type: component },
      {
        path: 'components/editor/workspace-ai-tools-views.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-ai-composer-tools.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-ai-composer.tsx',
        type: component,
      },
      { path: 'components/editor/workspace-ai-drawer.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['agent-starter-demo'],
    },
    name: 'workspace-ai-drawer',
    title: 'Workspace AI Drawer',
    type: component,
  },
  {
    description:
      'Optional extension slots connecting agent-memory (MemoryPanel, ThreadBranchTree), agent-automations (SkillPluginStudio, ScheduledTasksPanel) and the deck presenter into WorkspaceAiDrawer.',
    files: [
      {
        path: 'components/editor/workspace-ai-extensions.tsx',
        type: component,
      },
    ],
    name: 'workspace-ai-extensions',
    title: 'Workspace AI Extensions',
    type: component,
  },
  {
    description:
      'Zero-JS server snapshot of the workspace AI companion: active page, approval mode, linked instructions and skills, scheduled task cadence, and the page agent access policy.',
    files: [
      {
        path: 'components/editor/workspace-ai-drawer-shell.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['agent-starter-demo'],
    },
    name: 'workspace-ai-drawer-static',
    title: 'Workspace AI Drawer Static',
    type: component,
  },
  {
    description:
      'Project workspace shell with scoped instructions and pinned files, inspectable MemoryPanel and MemoryPanelSheet with provenance citations, Edit/Pin/Forget, pending-review confirmation, memory import, Incognito zero-persistence toggle, and ThreadBranchTree synced with artifact checkpoints.',
    files: [{ path: 'components/editor/agent-memory.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/agent-memory', title: 'Agent Memory' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-memory',
    title: 'Agent Projects & Memory',
    type: component,
  },
  {
    description:
      'Zero-JS React Server Component summary rendering Project instructions, pinned files, active memories with provenance citations, and thread branch lineage.',
    files: [
      { path: 'components/editor/agent-memory-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/agent-memory', title: 'Agent Memory' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-memory-static',
    title: 'Agent Memory Static',
    type: component,
  },
  {
    description:
      'Skill & Plugin Studio (<SkillPluginStudio> compiling skills to PromptSkill with drift badges and 3 canonical OAuth/MCP connectors), recurring <ScheduledTasksPanel> writing tracked AuthoredPlugin diffs into artifacts, and <ToolApprovalCard> with Manual/Auto/Always Ask governance and secret-scrubbed argument diffs.',
    files: [
      { path: 'components/editor/agent-automations.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/agent-automations', title: 'Agent Automations' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-automations',
    title: 'Agent Skills, Tasks & Tool Approvals',
    type: component,
  },
  {
    description:
      'Zero-JS React Server Component summary (<AgentAutomationsSummaryStatic>) and shared neutral badges/formatters for skills, connectors, scheduled tasks, and Org Managed Policy locks.',
    files: [
      {
        path: 'components/editor/agent-automations-shell.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/agent-automations', title: 'Agent Automations' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-automations-static',
    title: 'Agent Automations Static',
    type: component,
  },
  {
    description:
      'Deep Research planner and citation workspace: editable <ResearchPlanCard> with plan digest pinning, clamped <ResearchBudgetDial> (Quick/Standard/Deep/Persistent), live collapsible <ResearchProgressRail> bridging <AgentTraceDrawer />, and clickable IEEE [1] verified web and workspace citation pills over CitationKit.',
    files: [{ path: 'components/editor/deep-research.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/deep-research', title: 'Deep Research' }],
      examples: ['deep-research-demo'],
    },
    name: 'deep-research',
    title: 'Deep Research Workspace',
    type: component,
  },
  {
    description:
      'Zero-JS React Server Component summary (<DeepResearchSummaryStatic>) and neutral source/verification badges for approved research plans, effort budgets, and verified source ledgers.',
    files: [
      { path: 'components/editor/deep-research-shell.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/deep-research', title: 'Deep Research' }],
      examples: ['deep-research-demo'],
    },
    name: 'deep-research-static',
    title: 'Deep Research Static',
    type: component,
  },
  {
    description:
      'Local ZIP/folder workspace migrator for Notion, Obsidian, Logseq, Evernote .enex, Confluence, and .docx into clean .md + Records with rewritten [[wikilinks]], Loss & Fidelity Ledger, and CloudSafe quarantine.',
    files: [
      {
        path: 'components/editor/workspace-migrator-document.tsx',
        type: component,
      },
      {
        path: 'components/editor/workspace-migrator-review.ts',
        type: component,
      },
      { path: 'components/editor/workspace-migrator.tsx', type: component },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/connectors',
          title: 'Workspace Migrator',
        },
      ],
      examples: ['workspace-migrator-demo'],
    },
    name: 'workspace-migrator',
    title: 'Workspace Migrator',
    type: component,
  },
  {
    description:
      'Zero-JS server renderer for branch review inbox folder trees, write-set policy badges, and open cross-doc review comments.',
    files: [],
    meta: {
      docs: [{ route: '/docs/diff', title: 'Diff' }],
      examples: ['branch-review-inbox-demo'],
    },
    name: 'workspace-branch-inbox-static',
    registryDependencies: ['@plate/workspace-branch-inbox'],
    title: 'Workspace Branch Inbox Static',
    type: component,
  },
];
