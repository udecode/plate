import type { Registry } from 'shadcn/schema';

export const registryLib: Registry['items'] = [
  {
    dependencies: ['frimousse@0.4.0'],
    description:
      'Loads Emojibase emoji with GitHub shortcodes and ranks emoji searches.',
    files: [
      {
        path: 'lib/emoji-data.ts',
        type: 'registry:lib',
      },
    ],
    name: 'emoji-data',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'lib/inline-suggestion.ts',
        type: 'registry:lib',
      },
    ],
    name: 'suggestion-style',
    type: 'registry:lib',
  },
  {
    description:
      'Shared leaf block conversion helpers for Block Menu and Turn Into.',
    files: [
      {
        path: 'lib/turn-into-block.ts',
        type: 'registry:lib',
      },
    ],
    name: 'turn-into-block',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency Managed Workspace Policy parser, mode lattice, tag-only context ref parser, Unicode/Spotlighting sanitizer, egress URL guard, and local editor agent policy hook.',
    files: [
      {
        path: 'lib/agent-policy-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'agent-policy',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency Workspace AI policy engine: effective approval-mode clamping, Share-modal agent access grants, sanitized Page-as-Instructions and Skills context compilation, Search-or-Ask ranking, and UTC cron scheduling for creator-ceiling AI tasks.',
    files: [
      {
        path: 'lib/workspace-ai-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'workspace-ai-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency engine for inline tabs and AI blocks: tab title and cap rules, CloudSafe page and section checks, prompt approval digests, secret-taint and prompt-injection guards, and page AI share links.',
    files: [
      {
        path: 'lib/ai-block-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'ai-block-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Date chip value helpers: optional time and reminder presets stored inside the date value string, relative chip labels, and past-due checks.',
    files: [
      {
        path: 'lib/date-reminder.ts',
        type: 'registry:lib',
      },
    ],
    name: 'date-reminder',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-import agent projects, persistent memory, and thread branching engine: pure memory normalization, taint-tracked anti-poisoning screening, CloudSafe/PII/secret/directive scrubbing, deterministic FTS5 query tokenization, ChatGPT/Claude/Markdown memory importer, Incognito zero-persistence helpers, thread branch DAG lineage, and embedded SHA-256/HMAC-SHA-256.',
    files: [
      {
        path: 'lib/agent-memory-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'agent-memory-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency agent automations engine: reusable skill specs compiled to PromptSkill with canonical SHA-256 instruction-drift digests, 3 canonical OAuth/MCP connector manifests (GitHub, Slack, MCP HTTP) with host pinning and SSRF blocking, monotonic non-loosening Org Managed Policy lattice, embedded-secret scanner and argument diffing, Vixie 5-field UTC Cron scheduler, and pause/resume run state machine.',
    files: [
      {
        path: 'lib/agent-automation-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'agent-automation-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency deep research engine: editable research plans with SHA-256 pinning, monotonic Effort and Persistent budget clamping, two-channel provider and web-fetch egress firewall with IP-literal and trailing-dot blocking, monotonic CaMeL capability taint plus multi-layer secret DLP, invisible-first HTML extraction and symmetric nonce-bound Spotlighting, and snippet-verified web and workspace citation grounding.',
    files: [
      {
        path: 'lib/deep-research-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'deep-research-engine',
    type: 'registry:lib',
  },
];
