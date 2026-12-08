import type { Registry } from 'shadcn/schema';

export const examples: Registry['items'] = [
  {
    description: 'Upload files through a browser-local or R2-backed gateway.',
    files: [{ path: 'examples/upload-demo.tsx', type: 'registry:example' }],
    meta: { docs: [{ route: '/docs/upload' }] },
    name: 'upload-demo',
    title: 'Upload Files',
    type: 'registry:example',
  },
  {
    name: 'suggestion-format-demo',
    title: 'Formatting and Block Suggestions',
    description:
      'Review proposed formatting and inserted paragraphs with local history.',
    type: 'registry:example',
    files: [
      { path: 'examples/suggestion-format-demo.tsx', type: 'registry:example' },
    ],
    meta: { docs: [{ route: '/docs/suggestion', title: 'Suggestions' }] },
  },
  {
    name: 'suggestion-table-demo',
    title: 'Table Suggestions',
    description:
      'Propose and review whole table row, column, and formatting changes.',
    type: 'registry:example',
    files: [
      { path: 'examples/suggestion-table-demo.tsx', type: 'registry:example' },
    ],
    meta: { docs: [{ route: '/docs/suggestion', title: 'Suggestions' }] },
  },
  {
    name: 'suggestion-view-demo',
    title: 'Suggestion Projections',
    description:
      'Compare accepted, proposed, and markup content in a read-only document.',
    type: 'registry:example',
    files: [
      { path: 'examples/suggestion-view-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/suggestion-document.tsx',
        type: 'registry:example',
      },
    ],
    meta: { docs: [{ route: '/docs/suggestion', title: 'Suggestions' }] },
  },
  {
    name: 'suggestion-persistence-demo',
    title: 'Save and Reload Suggestions',
    description:
      'Save proposals and discussion threads together in an in-memory snapshot.',
    type: 'registry:example',
    files: [
      {
        path: 'examples/suggestion-persistence-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/suggestion-document.tsx',
        type: 'registry:example',
      },
    ],
    meta: { docs: [{ route: '/docs/suggestion', title: 'Suggestions' }] },
  },
  {
    name: 'suggestion-demo',
    title: 'Suggestions',
    description:
      'Propose text edits, review insertions and deletions, and undo decisions.',
    type: 'registry:example',
    files: [{ path: 'examples/suggestion-demo.tsx', type: 'registry:example' }],
    meta: { docs: [{ route: '/docs/suggestion', title: 'Suggestions' }] },
  },
  {
    name: 'list-focused-demo',
    title: 'List',
    description:
      'Create bulleted, numbered, and task lists with unified indent and outdent controls.',
    type: 'registry:example',
    files: [
      {
        path: 'examples/list-focused-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/list',
          title: 'List',
        },
      ],
    },
  },
  {
    name: 'comment-demo',
    title: 'Comments',
    description:
      'Create comments, reply in threads, and resolve conversations.',
    type: 'registry:example',
    files: [
      {
        path: 'examples/comment-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/comment-value.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/comment',
          title: 'Comments',
        },
      ],
    },
  },
  {
    name: 'comment-overlap-demo',
    title: 'Overlapping Comments',
    description:
      'Edit overlapping comment ranges and follow them through undo and redo.',
    type: 'registry:example',
    files: [
      {
        path: 'examples/comment-overlap-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/comment-value.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/comment',
          title: 'Comments',
        },
      ],
    },
  },
  {
    name: 'comment-persistence-demo',
    title: 'Save and Reload Comments',
    description:
      'Save a local document snapshot with comments and retry a simulated failed reply.',
    type: 'registry:example',
    files: [
      {
        path: 'examples/comment-persistence-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/comment-value.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/comment',
          title: 'Comments',
        },
      ],
    },
  },
  {
    name: 'comment-review-demo',
    title: 'Read-only and Static Comments',
    description:
      'Read comments on a read-only document and render static highlights.',
    type: 'registry:example',
    files: [
      {
        path: 'examples/comment-review-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/comment-value.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/comment',
          title: 'Comments',
        },
      ],
    },
  },
  {
    description: 'Renders AI ghost text suggestions at the cursor position.',
    files: [
      { path: 'examples/copilot-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/copilot-value.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/copilot',
          title: 'Copilot',
        },
      ],
    },
    name: 'copilot-demo',
    type: 'registry:example',
  },
  {
    description: 'A form with a select editor component for managing labels.',
    files: [
      {
        path: 'examples/select-editor-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/multi-select',
        },
      ],
    },
    name: 'select-editor-demo',
    title: 'Select Editor Form',
    type: 'registry:example',
  },
  {
    description:
      'A chat form whose message field holds @ chips and sends through the AI SDK.',
    files: [
      { path: 'examples/prompt-editor-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/prompt-editor-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/prompt-editor',
        },
      ],
    },
    name: 'prompt-editor-demo',
    title: 'Prompt Editor',
    type: 'registry:example',
  },
  {
    description:
      'AI review composer with expandable @ context chips, parameterized / slash commands, and a Cmd+K command bar.',
    files: [
      { path: 'examples/context-chips-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/context-chips-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/prompt-editor' },
        { route: '/docs/slash-command' },
      ],
    },
    name: 'context-chips-demo',
    title: 'Context Chips & Command Bar',
    type: 'registry:example',
  },
  {
    description:
      'Rich-text Agent Composer with dimmed-delimiter live Markdown styling, $ skills & Alt+Enter pinned Custom Modes, # PR/issue ref pickers, declared {{slot}} Tab-fill, Cmd+S Prompt Stash, voice dictionary cleanup, paste folding, and Queue & Steer.',
    files: [
      { path: 'examples/agent-composer-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/agent-composer-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
    },
    name: 'agent-composer-demo',
    title: 'Agent Composer',
    type: 'registry:example',
  },
  {
    description:
      'An agent workspace that opens on a Q3 launch thread: chat with traces and a pending two-question ask_user card beside a live Docs, Board, Ink and Table workbench with revisions and checkpoint rewind.',
    files: [
      { path: 'examples/agent-starter-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/agent-starter-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
    },
    name: 'agent-starter-demo',
    title: 'Agent Starter',
    type: 'registry:example',
  },
  {
    description:
      'A two-sheet quote workbook where a rate card reprices the deal quote live through XLOOKUP, INDEX/MATCH and PMT, an Accounts and Deals workspace with two-way links and rollups, and Obsidian-Bases live query views over workspace frontmatter.',
    files: [
      { path: 'examples/records-demo.tsx', type: 'registry:example' },
      { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
      { path: 'examples/values/records-presets.ts', type: 'registry:example' },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
    },
    name: 'records-demo',
    title: 'Records & Calculated Ledger',
    type: 'registry:example',
  },
  {
    description:
      'A procurement workspace shared through three portals: vendors edit only their own draft requests, approvers decide on submitted ones with margin in view, and an intake form reveals and requires fields as the amount grows. Switch who you view as and inspect exactly what reaches their browser.',
    files: [
      { path: 'examples/database-portal-demo.tsx', type: 'registry:example' },
      { path: 'examples/values/portal-presets.ts', type: 'registry:example' },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
    },
    name: 'database-portal-demo',
    title: 'Database Portals',
    type: 'registry:example',
  },
  {
    description:
      'Row action buttons with DisableIf guards, status-change triggers, UTC cron schedules, atomic approve-and-lock rows, and scoped external Update Requests bound to live Plate tables.',
    files: [
      { path: 'examples/row-automations-demo.tsx', type: 'registry:example' },
      { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
      {
        path: 'examples/values/row-automations-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
    },
    name: 'row-automations-demo',
    title: 'Row Automations & Update Requests',
    type: 'registry:example',
  },
  {
    description:
      'A revenue operations workspace importing Q4 renewal CSV updates, an Airtable deals base with a duplicate-key conflict, and a formula-bearing .xlsx workbook through a column mapper and primary-key Merge with CSV dry-run diff, then exporting a styled multi-sheet .xlsx package.',
    files: [
      { path: 'examples/table-io-demo.tsx', type: 'registry:example' },
      { path: 'examples/values/tableio-presets.ts', type: 'registry:example' },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
    },
    name: 'table-io-demo',
    title: 'Table Import & Styled XLSX Export',
    type: 'registry:example',
  },
  {
    description:
      'Two synchronized multi-source Linked Views inside one live Plate document with reactive AI Autofill columns (Summarize and Translate), monotonic auto-increment IDs, Conditional color highlights, a Multi-Source Feed, a zero-dependency SVG Map view, and a 12-column Executive Dashboard.',
    files: [
      { path: 'examples/ai-autofill-views-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/ai-autofill-views-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
    },
    name: 'ai-autofill-views-demo',
    title: 'AI Autofill Columns & Multi-Source Linked Views',
    type: 'registry:example',
  },
  {
    description:
      'A Q4 product launch chat beside a three-mode canvas: mark up the launch page or the agent plan with Ink to send a steer turn, send board fairies to cluster and cite notes into chat, and edit a streamed budget table live across Ledger, Timeline, Chart, and Pivot.',
    files: [
      { path: 'examples/agent-canvas-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/agent-canvas-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai' }],
    },
    name: 'agent-canvas-demo',
    title: 'Agent Canvas',
    type: 'registry:example',
  },
  {
    description:
      'Split-screen or inline chat beside live co-editable Plate Docs, Plans, and Code: stream word-level tracked diffs around quoted paragraphs, review hunks with SuggestionReviewBar or DocumentDiff, attach review comment chips, switch permission tiers, and rewind turns.',
    files: [
      { path: 'examples/chat-doc-artifact-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/chat-doc-artifact-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai' }],
    },
    name: 'chat-doc-artifact-demo',
    title: 'Chat Doc Artifact Workspace',
    type: 'registry:example',
  },
  {
    description:
      'Review multi-doc agent WorkspaceBranch edits across a folder tree with DocumentDiff, write-set fences blocking private docs, atomic workspace find/replace skipping locked clauses, cross-doc comment triage, and 1-click atomic cohort merge.',
    files: [
      {
        path: 'examples/branch-review-inbox-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/diff', title: 'Diff' }],
      iframeHeight: 820,
    },
    name: 'branch-review-inbox-demo',
    title: 'Branch Review Inbox',
    type: 'registry:example',
  },
  {
    description:
      'Sandboxed SEP-1865 MCP Apps ui:// pricing widget inside agent chat: widget clicks drop host-namespaced chips into PromptEditor via ui/message while the live CSP Shield blocks outbound network egress, with Code, Preview, and DocumentDiff tabs.',
    files: [
      { path: 'examples/mcp-app-artifact-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/mcp-app-artifact-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai' }],
    },
    name: 'mcp-app-artifact-demo',
    title: 'MCP Apps Artifact Sandbox',
    type: 'registry:example',
  },
  {
    description:
      'Counterparty redline review against a versioned SaaS clause playbook: locked clause containers with fillable fields, red-flag deviations, stripped-metadata re-anchoring, and tracked fallback swaps.',
    files: [
      { path: 'examples/playbook-demo.tsx', type: 'registry:example' },
      { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
      {
        path: 'examples/values/playbook-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/lock' }],
    },
    name: 'playbook-demo',
    title: 'Clause Playbook Review',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/controlled-demo.tsx',
        type: 'registry:example',
      },
    ],
    name: 'controlled-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/huge-document-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/huge-document-workbench.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/huge-document-value.tsx',
        type: 'registry:example',
      },
    ],
    name: 'huge-document-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/hundreds-editors-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/multi-editors-value.tsx',
        type: 'registry:example',
      },
    ],
    name: 'hundreds-editors-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/multiple-editors-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/basic-blocks-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/basic-marks-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/media-value.tsx',
        type: 'registry:example',
      },
    ],
    name: 'multiple-editors-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/version-history-demo.tsx',
        type: 'registry:example',
      },
    ],
    name: 'version-history-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/merge-demo.tsx',
        type: 'registry:example',
      },
    ],
    name: 'merge-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/preview-markdown-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/preview-md-value.tsx',
        type: 'registry:example',
      },
    ],
    name: 'preview-markdown-demo',
    type: 'registry:example',
  },
  {
    dependencies: [
      'remark-emoji',
      'remark-cjk-friendly',
      'remark-cjk-friendly-gfm-strikethrough',
      'remark-gfm',
      'remark-math',
    ],
    files: [
      {
        path: 'examples/markdown-to-editor-demo.tsx',
        type: 'registry:example',
      },
    ],
    name: 'markdown-to-editor-demo',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/markdown-streaming-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/markdown-streaming-inspector.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/markdown-streaming-value.ts',
        type: 'registry:example',
      },
    ],
    name: 'markdown-streaming-demo',
    title: 'Markdown streaming',
    type: 'registry:example',
  },
  {
    description:
      'Two teammates co-edit launch notes in one native sync room: live remote cursors, offline queueing with reconnect, kept conflict review, and an AI co-author that drafts the rollback plan.',
    files: [
      {
        path: 'examples/collaboration-demo.tsx',
        type: 'registry:example',
      },
    ],
    name: 'collaboration-demo',
    type: 'registry:example',
  },
  {
    description:
      'An end-to-end encrypted room with two linked docs: Laptop and Field iPad edit offline, sync signed envelopes over a blind relay, resolve a cold-merge conflict, pair a new device by emoji code, revoke a lost one, rotate keys room-wide, and export an encrypted archive with a printable recovery kit.',
    files: [
      {
        path: 'examples/local-sync-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/local-sync-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
    },
    name: 'local-sync-demo',
    title: 'Local Sync & E2EE',
    type: 'registry:example',
  },
  {
    description:
      'Edit a three-note Markdown vault in Plate beside the raw .md file: flip private frontmatter to trip CloudSafe, let an external agent edit disk and 3-way merge it, then force a clash that saves a non-destructive .conflict sidecar.',
    files: [
      {
        path: 'examples/markdown-vault-bridge-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/markdown', title: 'Markdown' }],
    },
    name: 'markdown-vault-bridge-demo',
    title: 'Markdown Vault Bridge',
    type: 'registry:example',
  },
  {
    description:
      'Turn four cryptic call-note bullets into a tracked PRD with one Enhance click: bold phrases stay put, shorthand tails strike red, expansions land green with [[wikilinks]] and transcript citations, and the vault backlinks go from 0 to 3.',
    files: [
      {
        path: 'examples/meeting-to-spec-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
    },
    name: 'meeting-to-spec-demo',
    title: 'Meeting to Spec',
    type: 'registry:example',
  },
  {
    description:
      'A docked workspace AI drawer beside a Q4 launch doc: the active-page chip follows document switches, approval modes clamp to page grants, scheduled tasks preview tracked diffs, and Search or ask hands queries to the drawer.',
    files: [
      {
        path: 'examples/workspace-ai-chat-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/workspace-ai-chat-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
    },
    name: 'workspace-ai-chat-demo',
    title: 'Workspace AI chat',
    type: 'registry:example',
  },
  {
    description:
      'A launch spec with in-page tabs for Overview, API Spec and Rollout, toggle headings 2 to 4, and an AI block that refreshes its risk summary as a tracked suggestion; switch the page to CloudSafe private and every AI path locks.',
    files: [
      {
        path: 'examples/inline-tabs-ai-block-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/inline-tabs-ai-block-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [
        { route: '/docs/details', title: 'Details' },
        { route: '/docs/suggestion', title: 'Suggestion' },
      ],
    },
    name: 'inline-tabs-ai-block-demo',
    title: 'Inline tabs and AI blocks',
    type: 'registry:example',
  },
  {
    description:
      'Share a live specification with Owner, Editor, Commenter, and Viewer personas: switch roles while keeping pending suggestions intact, mint expiring guest links, assign comment tasks, name version checkpoints, and compare against a baseline as tracked suggestions.',
    files: [
      {
        path: 'examples/doc-share-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/doc-share-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/doc-share', title: 'Document Share & Review' }],
    },
    name: 'doc-share-demo',
    title: 'Document share & review',
    type: 'registry:example',
  },
  {
    description:
      'A cloud services agreement with an editable confidential header, page-numbered footer, auto-numbered figure and table captions, live cross-references, a list of figures and tables, a landscape appendix with legal line numbers, and a watermark.',
    files: [
      {
        path: 'examples/page-chrome-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
    },
    name: 'page-chrome-demo',
    title: 'Page chrome',
    type: 'registry:example',
  },
  {
    description:
      'A launch spec with inline status pills, @ inserted dropdowns and Building Blocks, and a Format AI composer that proposes Match doc format and Match writing style as tracked suggestions, blocking rewrites that leak exemplar codenames.',
    files: [
      {
        path: 'examples/format-blocks-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/format-blocks-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
    },
    name: 'format-blocks-demo',
    title: 'Format blocks & status pills',
    type: 'registry:example',
  },
  {
    description:
      'Listen to any document tab aloud with paragraph-synced highlighting, click inline Play Audio Summary and 2-Speaker Overview buttons, dictate continuously with SpeculativeLane voice formatting commands, and toggle audience redaction or CloudSafe local-only playback.',
    files: [
      {
        path: 'examples/doc-audio-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/media', title: 'Media' }],
    },
    name: 'doc-audio-demo',
    title: 'Document audio & voice',
    type: 'registry:example',
  },
  {
    description:
      'Switch Projects with scoped instructions and files, confirm or forget persistent memories with provenance citations, toggle Incognito for zero-persistence turns, and fork thread branches synced with artifact checkpoints.',
    files: [
      {
        path: 'examples/agent-projects-memory-demo.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/agent-memory', title: 'Agent Memory' }],
    },
    name: 'agent-projects-memory-demo',
    title: 'Agent projects & memory',
    type: 'registry:example',
  },
  {
    description:
      'Author reusable $ skills and OAuth/MCP connectors in SkillPluginStudio, run recurring Scheduled Agent Tasks that propose tracked AuthoredPlugin diffs into a Plate Release Brief artifact, and approve or deny paused Always Ask tool calls with secret-scrubbed argument diffs.',
    files: [
      {
        path: 'examples/agent-skills-tasks-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/agent-automations-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/agent-automations', title: 'Agent Automations' }],
    },
    name: 'agent-skills-tasks-demo',
    title: 'Agent skills, tasks & approvals',
    type: 'registry:example',
  },
  {
    description:
      'Confirm an editable Research Plan, tune Effort or Persistent budgets under Org Managed Policy ceilings, inspect live multi-step source progress and blocked egress traces, and co-edit a Plate report where every claim carries clickable snippet-verified web and workspace [1] citations.',
    files: [
      {
        path: 'examples/deep-research-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/deep-research-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      containerClassName: 'h-dvh',
      docs: [{ route: '/docs/deep-research', title: 'Deep Research' }],
    },
    name: 'deep-research-demo',
    title: 'Deep research & verified citations',
    type: 'registry:example',
  },
  {
    description:
      'Search a 12-document release workspace through SQLite in the browser: type in the editor and BM25 hits update live, filter by team or priority, page with keyset cursors, and flip a deliverable status to move the budget rollup.',
    files: [
      {
        path: 'examples/workspace-query-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/workspace-query-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/workspace', title: 'Workspace' }],
    },
    name: 'workspace-query-demo',
    title: 'Workspace Query',
    type: 'registry:example',
  },
  {
    description:
      'Attach composable #supertags with C3 MRO inherited fields, edit live .base Table/Board/Cards views backed by SQLite JSON1, evaluate bounded /= rollups, and trigger /button workspace actions.',
    files: [
      {
        path: 'examples/supertags-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/supertags-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/workspace-types',
          title: 'Workspace Supertags',
        },
      ],
    },
    name: 'supertags-demo',
    title: 'Workspace Supertags',
    type: 'registry:example',
  },
  {
    description:
      'Migrate Notion ZIPs, Obsidian vaults, Logseq graphs, Evernote .enex, Confluence dumps, or .docx folders locally into clean .md + Records with rewritten [[wikilinks]], Loss & Fidelity Ledger, and CloudSafe quarantine.',
    files: [
      {
        path: 'examples/workspace-migrator-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/workspace-migrator-presets.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/workspace-migrator',
          title: 'Workspace Migrator',
        },
      ],
    },
    name: 'workspace-migrator-demo',
    title: 'Workspace Migrator',
    type: 'registry:example',
  },
  {
    description:
      'Edit a product vault in Plate beside its raw .md files: wikilinks stay plain, private notes never reach the sync transport, a coding agent proposes tracked edits, and conflicting disk edits land in a .conflict file you settle in one click.',
    files: [
      {
        path: 'examples/vault-bridge-workbench-demo.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/vault-bridge-workbench-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/workspace', title: 'Workspace' },
        { route: '/docs/markdown', title: 'Markdown' },
      ],
      iframeHeight: 760,
    },
    name: 'vault-bridge-workbench-demo',
    title: 'Vault bridge workbench',
    type: 'registry:example',
  },
  {
    files: [
      {
        path: 'examples/installation-next-04-value-demo.tsx',
        type: 'registry:example',
      },
    ],
    name: 'installation-next-demo',
    type: 'registry:example',
  },
  {
    files: [
      { path: 'examples/tabbable-demo.tsx', type: 'registry:example' },
      {
        path: 'examples/values/tabbable-value.tsx',
        type: 'registry:example',
      },
    ],
    name: 'tabbable-demo',
    type: 'registry:example',
  },
];

export const demoExamples: Registry['items'] = (
  [
    {
      files: [
        {
          path: 'examples/table-nomerge-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/table-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'table-nomerge-demo',
      type: 'registry:example',
    },
    {
      description:
        'A whiteboard with a note, a shape, an arrow, a frame and a pen line, and a second board to paste into.',
      files: [
        {
          path: 'examples/board-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/board-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/board',
            title: 'Board',
          },
        ],
      },
      name: 'board-demo',
      title: 'Board',
      type: 'registry:example',
    },
    {
      description:
        'A page whose only block is a board that fills the window, like a whiteboard app.',
      files: [
        {
          path: 'examples/board-page-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/board-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/board',
            title: 'Board',
          },
        ],
      },
      name: 'board-page-demo',
      title: 'Board page',
      type: 'registry:example',
    },
    {
      description:
        'Pen markup over editable text and media with 1-tap Send to the document agent, saved with comments to local storage.',
      files: [
        {
          path: 'examples/ink-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/ink-value.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ink',
            title: 'Ink',
          },
        ],
      },
      name: 'ink-demo',
      title: 'Ink',
      type: 'registry:example',
    },
    {
      description:
        'Ask a field journal page a question and watch the answer handwrite onto a ruled Plate Ink sheet, in your own hand once you clone it from two words.',
      files: [
        {
          path: 'examples/pengpt-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ink',
            title: 'Ink',
          },
        ],
      },
      name: 'pengpt-demo',
      title: 'Handwriting-back (PenGPT)',
      type: 'registry:example',
    },
    {
      description:
        'Copyedit a launch post with a pen: scratch out words into tracked deletions, slice between sentences to split a paragraph, and circle a phrase for one-tap rewrites.',
      files: [
        {
          path: 'examples/ink-gestures-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ink',
            title: 'Ink',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestions',
          },
        ],
      },
      name: 'ink-gestures-demo',
      title: 'Ink-to-action gestures',
      type: 'registry:example',
    },
    {
      description:
        'Drag a black marker or run a 1-click PII and privileged-clause scan to review, accept, or dismiss proposed redactions as undoable transactions, then flip to the client view and export a verified zero-leak copy.',
      files: [
        {
          path: 'examples/blackout-redaction-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ink',
            title: 'Ink',
          },
        ],
      },
      name: 'blackout-redaction-demo',
      title: 'Blackout marker redaction',
      type: 'registry:example',
    },
    {
      description:
        'Scrub a continuous thumb slider from Short to Casual to Legal as inline red/green tracked word diffs morph live around your prose, then accept or reject in one tap.',
      files: [
        {
          path: 'examples/tone-morph-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/suggestion',
            title: 'Suggestion',
          },
        ],
      },
      name: 'tone-morph-demo',
      title: 'Tone & length morph slider',
      type: 'registry:example',
    },
    {
      description:
        'Drop a receipt, whiteboard, or invoice photo onto a doc and watch a calculated Plate ledger table stream in row by row with live formulas and OWASP-safe CSV export.',
      files: [
        {
          path: 'examples/screenshot-to-table-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/table',
            title: 'Table',
          },
        ],
      },
      name: 'screenshot-to-table-demo',
      title: 'Screenshot-to-table',
      type: 'registry:example',
    },
    {
      description:
        'Hold Space or tap a spoken take to fill a calculated Plate ledger cell by cell, with every row proposed as a tracked suggestion you accept or reject inline.',
      files: [
        {
          path: 'examples/voice-ledger-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/table',
            title: 'Table',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestion',
          },
        ],
      },
      name: 'voice-ledger-demo',
      title: 'Voice-to-ledger fill',
      type: 'registry:example',
    },
    {
      description:
        'Live slide deck presenter over structured headings, two-column layouts, collapsible speaker notes, and isolated whiteboard frames.',
      files: [
        {
          path: 'examples/deck-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/deck',
            title: 'Deck',
          },
        ],
      },
      name: 'deck-demo',
      title: 'Deck',
      type: 'registry:example',
    },
    {
      description:
        'Switch between an author, a security lead, and a coding agent: sections lock on sign-off, edits ask for a fresh sign-off, and the agent waits until the plan is approved.',
      files: [
        {
          path: 'examples/approvals-demo.tsx',
          type: 'registry:example',
        },
        { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
        {
          path: 'examples/values/approvals-presets.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'min-h-[680px]',
        docs: [
          {
            route: '/docs/lock',
            title: 'Lock & Approvals',
          },
        ],
      },
      name: 'approvals-demo',
      title: 'Formal approvals',
      type: 'registry:example',
    },
    {
      description:
        'Record voice notes pinned to any document block or board frame and convert spoken feedback into anchored tracked suggestions with synced transcripts.',
      files: [
        {
          path: 'examples/voice-suggestions-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/suggestion',
            title: 'Suggestions',
          },
          {
            route: '/docs/comment',
            title: 'Comments',
          },
          {
            route: '/docs/board',
            title: 'Board',
          },
        ],
      },
      name: 'voice-suggestions-demo',
      title: 'Voice-to-suggestions',
      type: 'registry:example',
    },
    {
      description:
        'Review multi-hunk tracked suggestions in portrait mobile view by swiping right to accept and left to reject with one thumb.',
      files: [
        {
          path: 'examples/mobile-diff-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/suggestion',
            title: 'Suggestions',
          },
        ],
      },
      name: 'mobile-diff-demo',
      title: 'Swipe-to-accept mobile diff',
      type: 'registry:example',
    },
    {
      description:
        'Edit Lisbon weekend trip notes in a Plate WebView on a phone, format them from a native toolbar, open the keyboard or lock the note, and reload the WebView to watch the draft come straight back.',
      files: [
        {
          path: 'examples/mobile-webview-bridge-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/mobile',
            title: 'Mobile WebView',
          },
        ],
      },
      name: 'mobile-webview-bridge-demo',
      title: 'Mobile WebView Bridge',
      type: 'registry:example',
    },
    {
      description:
        'Drop animated agent fairies onto a Plate board sticky cluster and watch their expressive cursors cluster notes into frames, draw bound arrows, and draft a summary block live.',
      files: [
        {
          path: 'examples/board-fairies-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/board',
            title: 'Board',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestions',
          },
        ],
      },
      name: 'board-fairies-demo',
      title: 'Board fairies',
      type: 'registry:example',
    },
    {
      description:
        'CSP-safe Generative UI Live Blocks inside a Plate document: interactive pricing calculator and launch checklist backed by collaborative or personal CRDT records, one-step undo, and streaming RFC 6902 SpecStream patches.',
      files: [
        {
          path: 'examples/live-block-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/live-block',
            title: 'Live Blocks',
          },
          {
            route: '/docs/ai',
            title: 'AI',
          },
        ],
      },
      name: 'live-block-demo',
      title: 'Live blocks',
      type: 'registry:example',
    },
    {
      description:
        'Live data-bound interactive explainer connecting LiveBlockKit sliders, exact-decimal Records workbook formulas, live SVG charts, reactive KaTeX equations, and step-through Mermaid diagrams synced two-way with Plate Board.',
      files: [
        {
          path: 'examples/live-explainer-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/live-block',
            title: 'Live Blocks',
          },
          {
            route: '/docs/table',
            title: 'Table',
          },
          {
            route: '/docs/board',
            title: 'Board',
          },
        ],
      },
      name: 'live-explainer-demo',
      title: 'Live data-bound explainers',
      type: 'registry:example',
    },
    {
      description:
        'Drag a tier card or edit a number sticky on a Plate board to update a schema-validated Live Block calculator below in one frame, toggle inside the block to pulse its linked board node, or lasso new shapes to recompile.',
      files: [
        {
          path: 'examples/sketch-to-block-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/live-block',
            title: 'Live Blocks',
          },
          {
            route: '/docs/board',
            title: 'Board',
          },
          {
            route: '/docs/ink',
            title: 'Ink',
          },
        ],
      },
      name: 'sketch-to-block-demo',
      title: 'Sketch to block',
      type: 'registry:example',
    },
    {
      description:
        'Scratch out a bloated AI plan section or circle an embedded upgrade card with red ink directly inside chat, then tap Steer to stream scoped word-level tracked diffs only on the marked spots.',
      files: [
        {
          path: 'examples/ink-steer-chat-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ink',
            title: 'Ink',
          },
          {
            route: '/docs/ai',
            title: 'AI',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestions',
          },
        ],
      },
      name: 'ink-steer-chat-demo',
      title: 'Ink steer chat',
      type: 'registry:example',
    },
    {
      description:
        'Ask an AI chat to audit the Q4 roadmap: a trace pill ticks through two tools, then a live calculated budget table drops into chat and morphs into a Timeline or Chart that recalculates on every cell edit.',
      files: [
        {
          path: 'examples/chat-table-morph-demo.tsx',
          type: 'registry:example',
        },
        { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ai',
            title: 'AI',
          },
          {
            route: '/docs/table',
            title: 'Table',
          },
        ],
      },
      name: 'chat-table-morph-demo',
      title: 'Chat table morph',
      type: 'registry:example',
    },
    {
      description:
        'Tweak a Pro Plan pricing card from chat: turn on Inspect, click the Upgrade button to drop it into the composer as a chip, ask for pill + emerald, and watch the validated prop patch pulse onto the live preview with a before/after diff and one-step undo.',
      files: [
        {
          path: 'examples/element-pick-composer-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/ai',
            title: 'AI',
          },
          {
            route: '/docs/prompt-editor',
            title: 'Prompt Editor',
          },
        ],
      },
      name: 'element-pick-composer-demo',
      title: 'Element pick composer',
      type: 'registry:example',
    },
    {
      description:
        'Design, fold, and mail a physical card in 3D: unfold from front cover to a live Plate inside spread with multiplayer group signing and an ink pad, rewrite or translate the inside letter with inline AI/voice diffs, step through 250 CSV mail-merge recipients, toggle 3 mm bleed and crop marks, and download a 300 DPI print-ready PDF.',
      files: [
        {
          path: 'examples/card-studio-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/suggestion',
            title: 'Suggestion',
          },
          {
            route: '/docs/ink',
            title: 'Ink',
          },
        ],
      },
      name: 'card-studio-demo',
      title: 'Physical card studio',
      type: 'registry:example',
    },
    {
      description:
        'Flip and edit all 61 chapters of Pride and Prejudice in one live paginated Plate document: drag page corners in 3D, fan through 700+ pages with the physical fore-edge scrubber, search the entire novel, and run tracked-diff rewrites that reflow downstream pages live.',
      files: [
        {
          path: 'examples/book-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/pagination',
            title: 'Pagination',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestion',
          },
        ],
      },
      name: 'book-demo',
      title: 'Live book studio',
      type: 'registry:example',
    },
    {
      description:
        'Open a shared launch brief beside the chat that wrote it: scrub v1 to v3, bookmark the version that mattered, flash word diffs between any two revisions, share a link that strips the internal note, and remix any version into your own editable copy.',
      files: [
        {
          path: 'examples/artifact-fork-remix-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/diff',
            title: 'Diff',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestion',
          },
        ],
      },
      name: 'artifact-fork-remix-demo',
      title: 'Artifact fork & remix',
      type: 'registry:example',
    },
    {
      description:
        'A launch-day war room where two teammates share one synced doc and sticky board: press / for a speech bubble on your live caret, or trigger a live reaction that bursts emoji from a teammate cursor.',
      files: [
        {
          path: 'examples/cursor-chat-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/sync',
            title: 'Sync',
          },
        ],
      },
      name: 'cursor-chat-demo',
      title: 'Cursor chat & emote burst',
      type: 'registry:example',
    },
    {
      description:
        'Scrub a signed authorship timeline to watch typed human prose separate cleanly from clipboard paste bursts and streamed AI blocks with live HMAC-SHA256 verification.',
      files: [
        {
          path: 'examples/writing-replay-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        containerClassName: 'h-dvh',
        docs: [
          {
            route: '/docs/suggestion',
            title: 'Suggestions',
          },
        ],
      },
      name: 'writing-replay-demo',
      title: 'Writing replay',
      type: 'registry:example',
    },
    {
      description: 'Restrict the editor to a single block.',
      files: [
        {
          path: 'examples/single-block-demo.tsx',
          type: 'registry:example',
        },
      ],
      name: 'single-block-demo',
      title: 'Single Block',
      type: 'registry:example',
    },
    {
      files: [
        {
          path: 'examples/editable-voids-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/editable-voids-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'editable-voids-demo',
      type: 'registry:example',
    },
    {
      description:
        'Find text with keyboard navigation and transient highlights.',
      files: [
        {
          path: 'examples/find-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/find-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'find-demo',
      type: 'registry:example',
    },
    {
      description:
        'Scrub a 60-fps timeline that glides a spotlight across live heading, toolbar, and block anchors while you edit and scroll.',
      files: [
        {
          path: 'examples/timeline-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/timeline-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'timeline-demo',
      type: 'registry:example',
    },
    {
      description:
        'Live prose linting with inline squiggles, one-click quick fixes, F8 navigation, and an async style-guide check.',
      files: [
        {
          path: 'examples/lint-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/lint-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: { iframeHeight: 900 },
      name: 'lint-demo',
      title: 'Lint',
      type: 'registry:example',
    },
    {
      description:
        'Real-time compliance guardrails: evasion-resistant banned-claim and DLP rules with inline one-click fixes, cross-block disclosures, and a live compliance panel.',
      files: [
        {
          path: 'examples/guardrails-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/lint' }],
        iframeHeight: 900,
      },
      name: 'guardrails-demo',
      title: 'Compliance Guardrails',
      type: 'registry:example',
    },
    {
      description:
        'Visual living engineering RFC and docs workbench with diff-minimal .md/.mdx patching, preserved frontmatter comments and MDX islands, synced RFC checklists, and pre-PR checks.',
      files: [
        {
          path: 'examples/gitsync-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/markdown' }],
        iframeHeight: 900,
      },
      name: 'gitsync-demo',
      title: 'Git/MDX Sync & Living RFCs',
      type: 'registry:example',
    },
    {
      description:
        'Shows the live editor selection while an owned control has focus.',
      files: [
        {
          path: 'examples/inactive-selection-demo.tsx',
          type: 'registry:example',
        },
      ],
      name: 'inactive-selection-demo',
      type: 'registry:example',
    },
    {
      description:
        'AI menu with commands, streaming responses in a preview or directly into the editor.',
      files: [
        { path: 'examples/ai-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/ai-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/ai',
            title: 'AI',
          },
        ],
      },
      name: 'ai-demo',
      title: 'AI',
      type: 'registry:example',
    },
    {
      description: 'Text alignment controls for blocks.',
      files: [
        { path: 'examples/align-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/align-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/cn/align-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/text-align', title: 'Text Align' }],
      },
      name: 'align-demo',
      type: 'registry:example',
    },
    {
      description: 'Apply formatting automatically using shortcodes.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/autoformat-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'autoformat-demo',
      title: 'Autoformat',
      type: 'registry:example',
    },
    {
      description:
        'Basic block elements like headings, quotes, and code blocks.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/basic-blocks-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/basic-blocks',
            title: 'Basic Elements',
          },
        ],
      },
      name: 'basic-blocks-demo',
      type: 'registry:example',
    },
    {
      description:
        'Basic text formatting marks like bold, italic, and underline.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/basic-marks-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/basic-marks',
            title: 'Basic Marks',
          },
        ],
      },
      name: 'basic-marks-demo',
      type: 'registry:example',
    },
    {
      description: 'Basic block elements and text marks.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/basic-nodes-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/basic-blocks-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/basic-marks-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/basic-blocks',
            title: 'Basic Elements',
          },
        ],
        keywords: ['element', 'leaf'],
      },
      name: 'basic-nodes-demo',
      type: 'registry:example',
    },
    {
      description: 'Block-level context menu with formatting options.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/block-menu-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/block-menu',
            title: 'Block Menu',
          },
        ],
      },
      name: 'block-menu-demo',
      type: 'registry:example',
    },
    {
      description: 'Visual node selection backed by editor selection.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/node-selection-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'node-selection-demo',
      type: 'registry:example',
    },
    {
      description: 'Column layout.',
      files: [
        { path: 'examples/column-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/column-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/cn/column-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/column',
            title: 'Column',
          },
        ],
      },
      name: 'column-demo',
      type: 'registry:example',
    },
    {
      description: 'Display code with syntax highlighting.',
      files: [
        { path: 'examples/code-block-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/code-block-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/code-block',
            title: 'Code Block',
          },
        ],
      },
      name: 'code-block-demo',
      type: 'registry:example',
    },
    {
      description: 'Render a 10,000-line code block with native Plate DOM.',
      files: [
        {
          path: 'examples/code-block-huge-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/huge-code-block-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/code-block',
            title: 'Code Block',
          },
        ],
      },
      name: 'code-block-huge-demo',
      type: 'registry:example',
    },
    {
      description: 'Render a 10,000-line code block with CodeMirror.',
      files: [
        {
          path: 'examples/code-block-codemirror-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/huge-code-block-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/code-block',
            title: 'Code Block',
          },
        ],
      },
      name: 'code-block-codemirror-demo',
      type: 'registry:example',
    },
    {
      description:
        'Draw Mermaid, Graphviz and Flowchart code blocks below their source.',
      files: [
        {
          path: 'examples/code-block-diagram-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/code-block-diagram-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/code-block#diagrams',
            title: 'Code Block',
          },
        ],
      },
      name: 'code-block-diagram-demo',
      title: 'Code Block Diagram',
      type: 'registry:example',
    },
    {
      description:
        'Edit shared code through native Plate and CodeMirror views.',
      files: [
        {
          path: 'examples/code-block-views-demo.tsx',
          type: 'registry:example',
        },
      ],
      name: 'code-block-views-demo',
      type: 'registry:example',
    },
    {
      description: 'Display callouts with different variants and icons.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/callout-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/callout',
            title: 'Callout',
          },
        ],
      },
      name: 'callout-demo',
      title: 'Callout',
      type: 'registry:example',
    },
    {
      description:
        "Review each block's comments and suggestions in Floating Discussion.",
      files: [
        { path: 'examples/discussion-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [
          {
            route: '/docs/comment',
            title: 'Comments',
          },
          {
            route: '/docs/discussion',
            title: 'Discussion',
          },
          {
            route: '/docs/suggestion',
            title: 'Suggestion',
          },
        ],
      },
      name: 'discussion-demo',
      title: 'Discussion',
      type: 'registry:example',
    },
    {
      description:
        'Plate content on measured pages, with plugin elements, marks, comments and drag handles.',
      files: [
        { path: 'examples/pagination-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/pagination-value.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      },
      name: 'pagination-demo',
      title: 'Pagination',
      type: 'registry:example',
    },
    {
      description: 'Inline date elements with calendar selection interface.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/date-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/date',
            title: 'Date',
          },
        ],
      },
      name: 'date-demo',
      type: 'registry:example',
    },
    {
      description:
        'A residential lease template where Author, Landlord, and Tenant switch roles, fill conditional fields, and submit with inline status feedback.',
      files: [
        { path: 'examples/field-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/field-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/cn/field-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/field', title: 'Field' }],
      },
      name: 'field-demo',
      type: 'registry:example',
    },
    {
      description:
        'Run a Checkout API rollback runbook: Stop-Step gated checklist, inline severity fields, a confirm-gated rollback callout, a SEV-1 escalation branch, and an ops agent that waits on the Stop Step, all logged to the run history.',
      files: [
        { path: 'examples/procedure-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/procedure-value.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/callout', title: 'Callout' }],
      },
      name: 'procedure-demo',
      type: 'registry:example',
    },
    {
      description:
        'Author locked contract templates with typed variables, conditional if/else clauses, repeating pricing table rows, schema-derived Q&A intake forms, signature capture, and isolated batch mail-merge.',
      files: [
        { path: 'examples/template-demo.tsx', type: 'registry:example' },
        { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
        {
          path: 'examples/values/template-presets.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/field', title: 'Field' }],
      },
      name: 'template-demo',
      title: 'Locked Templates & Intake',
      type: 'registry:example',
    },
    {
      description:
        'Run a product launch dossier as nested document tabs: a pageless overview, a US Letter rollout brief, an A4 partner SLA and a go-live checklist, each with its own link, heading outline and Markdown or HTML export.',
      files: [
        { path: 'examples/document-tabs-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [
          { route: '/docs/toc', title: 'Table of Contents' },
          { route: '/docs/pagination', title: 'Pagination' },
        ],
      },
      name: 'document-tabs-demo',
      title: 'Document Tabs & Subtabs',
      type: 'registry:example',
    },
    {
      description:
        'Write a newsletter issue once, then preview it as an inbox email, a mobile or dark-mode email, a web page, or plain text, with a paywall break, subscriber-tier previews, and a live Gmail size meter.',
      files: [
        { path: 'examples/emailpress-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [{ route: '/docs/examples/export', title: 'Export' }],
      },
      name: 'emailpress-demo',
      title: 'Newsletter & Email Dual-Publisher',
      type: 'registry:example',
    },
    {
      description:
        'Share one launch gate, release vote, and milestone tracker between two documents, so every edit, vote, and status change shows up in both at once.',
      files: [
        { path: 'examples/synced-block-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [{ route: '/docs/roots', title: 'Roots' }],
      },
      name: 'synced-block-demo',
      title: 'Synced Blocks & Loop Components',
      type: 'registry:example',
    },
    {
      description:
        'Author Tufte margin sidenotes, auto-numbered @fig/@tbl/@eq/@sec cross-references, BibTeX/CSL bibliographies (APA, Chicago, IEEE, Bluebook), and a span-cited diligence matrix with deterministic corpus grounding.',
      files: [
        { path: 'examples/citations-demo.tsx', type: 'registry:example' },
        { path: 'examples/sector-preset-picker.tsx', type: 'registry:example' },
        {
          path: 'examples/values/citations-presets.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/footnote', title: 'Footnote' }],
      },
      name: 'citations-demo',
      title: 'Citations & Sidenotes',
      type: 'registry:example',
    },
    {
      description:
        'Switch between Engineering, Sales, and Guest views in a Q4 launch brief to see live GitHub, Linear, and HubSpot smart chips adapt per viewer.',
      files: [
        { path: 'examples/smart-chip-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [{ route: '/docs/link', title: 'Link' }],
      },
      name: 'smart-chip-demo',
      title: 'Smart Chips',
      type: 'registry:example',
    },
    {
      description:
        'Author a lease template: insert fields from the toolbar and click a chip to change its kind, role, name or condition.',
      files: [
        { path: 'examples/field-authoring-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [{ route: '/docs/field', title: 'Field' }],
      },
      name: 'field-authoring-demo',
      type: 'registry:example',
    },
    {
      description:
        'Fill a lease as one role: only the fields of that role open, the rest of the document stays locked and undo takes back only its answers.',
      files: [
        { path: 'examples/field-fill-demo.tsx', type: 'registry:example' },
      ],
      meta: {
        docs: [{ route: '/docs/field', title: 'Field' }],
      },
      name: 'field-fill-demo',
      type: 'registry:example',
    },
    {
      description:
        "Prefill sample data, validate each role's required and conditional fields with human inline errors, and review a grouped summary or print preview.",
      files: [
        { path: 'examples/field-submit-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/field-submit-value.ts',
          type: 'registry:example',
        },
        {
          path: 'examples/values/cn/field-submit-value.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/field', title: 'Field' }],
      },
      name: 'field-submit-demo',
      type: 'registry:example',
    },
    {
      description:
        'Export fields with a mention and a date to HTML, Markdown and Word, and the diagnostics of each format.',
      files: [
        {
          path: 'examples/field-serialization-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/field', title: 'Field' }],
      },
      name: 'field-serialization-demo',
      type: 'registry:example',
    },
    {
      description:
        'GFM footnote references and definitions as dedicated editor nodes.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/footnote-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/footnote',
            title: 'Footnote',
          },
        ],
      },
      name: 'footnote-demo',
      title: 'Footnote',
      type: 'registry:example',
    },
    {
      description:
        'Implements draggable functionality for editor blocks, including drag handles and drop indicators.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/dnd-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/dnd',
            title: 'Drag & Drop',
          },
        ],
      },
      name: 'dnd-demo',
      title: 'Drag & Drop',
      type: 'registry:example',
    },
    {
      description:
        'Lock chosen clauses and table cells against edits, deletion, drag, and AI rewrites while keeping text selectable and inline fields fillable.',
      files: [
        {
          path: 'examples/lock-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/lock-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/lock',
            title: 'Block Lock',
          },
        ],
      },
      name: 'lock-demo',
      title: 'Block Lock',
      type: 'registry:example',
    },
    {
      description:
        'Drags blocks between two views of one document, where they move, and into another editor, where they copy.',
      files: [
        {
          path: 'examples/dnd-multi-editor-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/dnd-multi-editor-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/dnd',
            title: 'Drag & Drop',
          },
        ],
      },
      name: 'dnd-multi-editor-demo',
      title: 'Drag & Drop Between Editors',
      type: 'registry:example',
    },
    {
      description: 'Drags table rows, columns and the blocks inside columns.',
      files: [
        {
          path: 'examples/dnd-table-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/dnd-table-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/dnd',
            title: 'Drag & Drop',
          },
        ],
      },
      name: 'dnd-table-demo',
      title: 'Drag & Drop in Tables and Columns',
      type: 'registry:example',
    },
    {
      description: 'Emoji insertion via toolbar or colon-triggered combobox.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/emoji-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/emoji',
            title: 'Emoji',
          },
        ],
      },
      name: 'emoji-demo',
      type: 'registry:example',
    },
    {
      description: 'LaTeX equations with inline and block formats.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/equation-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/equation',
            title: 'Equation',
          },
        ],
      },
      name: 'equation-demo',
      type: 'registry:example',
    },
    {
      description: 'Exit a large block using a shortcut.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/exit-break-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'exit-break-demo',
      title: 'Exit Break',
      type: 'registry:example',
    },
    // {
    //
    //     description: 'LaTeX equations with inline and block formats.',
    //     docs: [
    //       {
    //         route: '/docs/equation',
    //         title: 'Equation',
    //       },
    //     ],
    //   },
    //   files: [
    // {type: 'registry:example',path:  //     'examples/demo.tsx',}
    // {type: 'registry:example',path:  //     'components/editor/math.tsx',}
    // {type: 'registry:example',path:  //     'examples/values/equation-value.tsx',}
    //   ],
    //   name: 'equation-demo',
    //   type: 'registry:example',
    // },
    {
      description:
        'Floating toolbar with text formatting and AI assistance options.',
      files: [
        {
          path: 'examples/floating-toolbar-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/floating-toolbar-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/ai',
            title: 'AI',
          },
        ],
      },
      name: 'floating-toolbar-demo',
      type: 'registry:example',
    },
    {
      description: 'Color picker for text and background colors.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/font-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'font-demo',
      type: 'registry:example',
    },
    {
      description: 'Indent and outdent blocks.',
      files: [
        { path: 'examples/indent-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/indent-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/cn/indent-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/indent', title: 'Indent' }],
      },
      name: 'indent-demo',
      type: 'registry:example',
    },
    {
      description: 'Turn any block into a list item.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/list-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/indent',
            title: 'Indent',
          },
          {
            route: '/docs/list',
            title: 'List',
          },
        ],
      },
      name: 'list-demo',
      type: 'registry:example',
    },
    {
      description: 'Line height adjustment controls.',
      files: [
        { path: 'examples/line-height-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/line-height-value.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/cn/line-height-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/line-height', title: 'Line Height' }],
      },
      name: 'line-height-demo',
      type: 'registry:example',
    },
    {
      description: 'Clear text and block styles from a selection.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/clear-formatting-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'clear-formatting-demo',
      type: 'registry:example',
    },
    {
      description: 'Copy the look of one piece of text onto another.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/format-painter-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'format-painter-demo',
      type: 'registry:example',
    },
    {
      description:
        'Toggle view-only non-printing characters for spaces, tabs, soft breaks, paragraph endings, and page or section breaks.',
      files: [
        { path: 'examples/non-printing-demo.tsx', type: 'registry:example' },
      ],
      name: 'non-printing-demo',
      type: 'registry:example',
    },
    {
      description:
        'Hyperlinks with toolbar insertion, floating actions, and URL autolink.',
      files: [
        { path: 'examples/link-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/link-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/link',
            title: 'Link',
          },
        ],
      },
      name: 'link-demo',
      type: 'registry:example',
    },
    {
      description: 'Media embedding and management.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/media-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'media-demo',
      type: 'registry:example',
    },
    {
      description: 'Mention functionality for referencing users or entities.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/mention-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/mention',
            title: 'Mention',
          },
        ],
      },
      name: 'mention-demo',
      type: 'registry:example',
    },
    {
      description:
        'Bidirectional wikilinks, rename-safe backlinks panel, hover transclusion cards, and version-pinned citation drift detection.',
      files: [
        { path: 'examples/reference-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/reference-value.ts',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/reference',
            title: 'Reference',
          },
        ],
      },
      name: 'reference-demo',
      title: 'Reference',
      type: 'registry:example',
    },
    {
      files: [{ path: 'examples/demo.tsx', type: 'registry:example' }],
      name: 'block-placeholder-demo',
      type: 'registry:example',
    },
    {
      description:
        'Export a document as HTML, Markdown, or Word, copy it as Markdown, or print it as a PDF.',
      files: [{ path: 'examples/export-demo.tsx', type: 'registry:example' }],
      name: 'export-demo',
      title: 'Export',
      type: 'registry:example',
    },
    {
      description:
        'Paste from Word, drop or import a .docx redline with tracked changes and comments, review it, and export back to Word.',
      files: [
        { path: 'examples/docx-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/deserialize-docx-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'docx-demo',
      title: 'Word DOCX & Redline Review',
      type: 'registry:example',
    },
    {
      description: 'Copy paste from HTML to Plate.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/deserialize-html-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'html-demo',
      title: 'Serializing HTML',
      type: 'registry:example',
    },
    {
      description: 'Copy paste from Markdown to Plate.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/deserialize-md-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'markdown-demo',
      title: 'Serializing Markdown',
      type: 'registry:example',
    },
    {
      description:
        'Slash command menu for quick insertion of various content types.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/slash-command-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/slash-command',
            title: 'Slash Command',
          },
        ],
      },
      name: 'slash-command-demo',
      type: 'registry:example',
    },
    {
      description: 'Slash menu items that the app adds through SlashPlugin.',
      files: [
        {
          path: 'examples/slash-command-items-demo.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/slash-command',
            title: 'Slash Command',
          },
        ],
      },
      name: 'slash-command-items-demo',
      type: 'registry:example',
    },
    {
      description:
        'Use plugin rules to customize the common editing behaviors.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/plugin-rules-value.tsx',
          type: 'registry:example',
        },
      ],
      name: 'plugin-rules-demo',
      title: 'Plugin Rules',
      type: 'registry:example',
    },
    {
      description:
        'Customizable tables with resizable columns and row merging options.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/table-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/table',
            title: 'Table',
          },
        ],
      },
      name: 'table-demo',
      type: 'registry:example',
    },
    {
      description: 'Dynamic TOC with in-document element for easy navigation.',
      files: [
        { path: 'examples/demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/toc-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [
          {
            route: '/docs/toc',
            title: 'TOC',
          },
        ],
      },
      name: 'toc-demo',
      title: 'Table of Contents',
      type: 'registry:example',
    },
    {
      description: 'Collapsible content blocks.',
      files: [{ path: 'examples/demo.tsx', type: 'registry:example' }],
      name: 'details-demo',
      type: 'registry:example',
    },
  ] as Registry['items']
).map((item) => ({
  ...item,
  meta: {
    ...item.meta,
    registry: false,
  },
}));

export const internalExamples: Registry['items'] = (
  [
    {
      files: [
        {
          path: 'examples/document-migration-demo.tsx',
          type: 'registry:example',
        },
        {
          path: 'examples/values/document-migration-value.ts',
          type: 'registry:example',
        },
      ],
      name: 'document-migration-demo',
      type: 'registry:example',
    },
    {
      files: [
        { path: 'examples/playground-demo.tsx', type: 'registry:example' },
      ],
      name: 'playground-demo',
      type: 'registry:example',
    },
    {
      files: [
        { path: 'examples/playground-demo.tsx', type: 'registry:example' },
      ],
      name: 'demo',
      type: 'registry:example',
    },
    {
      files: [
        { path: 'examples/potion-iframe-demo.tsx', type: 'registry:example' },
      ],
      name: 'potion-iframe-demo',
      type: 'registry:example',
    },
    {
      files: [
        {
          path: 'examples/installation-next-01-editor-demo.tsx',
          type: 'registry:example',
        },
      ],
      name: 'installation-next-01-editor-demo',
      type: 'registry:example',
    },
    {
      files: [
        {
          path: 'examples/installation-next-02-marks-demo.tsx',
          type: 'registry:example',
        },
      ],
      name: 'installation-next-02-marks-demo',
      type: 'registry:example',
    },
    {
      files: [
        {
          path: 'examples/installation-next-03-elements-demo.tsx',
          type: 'registry:example',
        },
      ],
      name: 'installation-next-03-elements-demo',
      type: 'registry:example',
    },
    {
      description:
        'Edit an Arabic, English or Hebrew document, each in its own direction.',
      files: [
        { path: 'examples/rtl-demo.tsx', type: 'registry:example' },
        {
          path: 'examples/values/rtl-value.tsx',
          type: 'registry:example',
        },
      ],
      meta: {
        docs: [{ route: '/docs/rtl', title: 'Right-to-left' }],
      },
      name: 'rtl-demo',
      type: 'registry:example',
    },
    // Editor (not used?)
    {
      files: [
        {
          path: 'examples/editor-default.tsx',
          type: 'registry:example',
        },
      ],
      name: 'editor-default',
      type: 'registry:example',
    },
    {
      files: [
        {
          path: 'examples/editor-disabled.tsx',
          type: 'registry:example',
        },
      ],
      name: 'editor-disabled',
      type: 'registry:example',
    },
    {
      files: [
        {
          path: 'examples/editor-full-width.tsx',
          type: 'registry:example',
        },
      ],
      name: 'editor-full-width',
      type: 'registry:example',
    },
  ] as Registry['items']
).map((item) => ({
  ...item,
  meta: {
    ...item.meta,
    registry: false,
  },
}));

export const registryExamples: Registry['items'] = (
  [...examples, ...demoExamples, ...internalExamples] as Registry['items']
).map((example) => ({
  ...example,
}));
