import type { Route } from 'next';

export type RetiredDemoAlias = Readonly<{
  mode?: string;
  tab?: string;
  target: string;
}>;

export const RETIRED_DEMO_ALIASES: Readonly<Record<string, RetiredDemoAlias>> =
  {
    'agent-canvas-demo': { tab: 'canvas', target: 'agent-starter-demo' },
    'agent-composer-demo': { mode: 'skills', target: 'context-chips-demo' },
    'agent-projects-memory-demo': {
      tab: 'memory',
      target: 'agent-skills-tasks-demo',
    },
    'ai-autofill-views-demo': { tab: 'views', target: 'records-demo' },
    'board-page-demo': { mode: 'page', target: 'board-demo' },
    'chat-doc-artifact-demo': { tab: 'artifact', target: 'agent-starter-demo' },
    'code-block-codemirror-demo': {
      tab: 'codemirror',
      target: 'code-block-demo',
    },
    'code-block-diagram-demo': { tab: 'diagram', target: 'code-block-demo' },
    'code-block-huge-demo': { tab: 'huge', target: 'code-block-demo' },
    'code-block-views-demo': { tab: 'views', target: 'code-block-demo' },
    'comment-overlap-demo': { tab: 'overlap', target: 'comment-demo' },
    'comment-persistence-demo': { tab: 'persistence', target: 'comment-demo' },
    'comment-review-demo': { tab: 'review', target: 'comment-demo' },
    'database-portal-demo': { tab: 'portals', target: 'records-demo' },
    'dnd-table-demo': { tab: 'table', target: 'dnd-multi-editor-demo' },
    'document-migration-demo': { target: 'document-migration' },
    'field-authoring-demo': { tab: 'authoring', target: 'field-demo' },
    'field-fill-demo': { tab: 'fill', target: 'field-demo' },
    'field-serialization-demo': { tab: 'serialization', target: 'field-demo' },
    'field-submit-demo': { tab: 'submit', target: 'field-demo' },
    'floating-toolbar-demo': { target: 'basic-nodes-demo' },
    'format-blocks-demo': { tab: 'blocks', target: 'template-demo' },
    'lint-demo': { tab: 'lint', target: 'guardrails-demo' },
    'live-block-demo': { tab: 'blocks', target: 'live-explainer-demo' },
    'markdown-vault-bridge-demo': { target: 'vault-bridge-workbench-demo' },
    'multiple-editors-demo': { target: 'hundreds-editors-demo' },
    'page-chrome-demo': { tab: 'chrome', target: 'pagination-demo' },
    'playground-demo': { target: 'playground' },
    'prompt-editor-demo': { mode: 'basic', target: 'context-chips-demo' },
    'row-automations-demo': { tab: 'automations', target: 'records-demo' },
    'suggestion-format-demo': { tab: 'format', target: 'suggestion-demo' },
    'suggestion-persistence-demo': {
      tab: 'persistence',
      target: 'suggestion-demo',
    },
    'suggestion-table-demo': { tab: 'table', target: 'suggestion-demo' },
    'suggestion-view-demo': { tab: 'view', target: 'suggestion-demo' },
    'table-io-demo': { tab: 'io', target: 'records-demo' },
    'workspace-ai-chat-demo': {
      tab: 'workspace-ai',
      target: 'agent-starter-demo',
    },
    'workspace-query-demo': {
      tab: 'search',
      target: 'vault-bridge-workbench-demo',
    },
  };

export function getRetiredDemoAlias(
  slug: string
): RetiredDemoAlias | undefined {
  return Object.hasOwn(RETIRED_DEMO_ALIASES, slug)
    ? RETIRED_DEMO_ALIASES[slug]
    : undefined;
}

export function getRetiredDemoRedirectHref(
  alias: RetiredDemoAlias,
  basePath?: '/blocks' | '/view'
): Route;
export function getRetiredDemoRedirectHref(
  alias: RetiredDemoAlias,
  basePath: '/blocks' | '/view' = '/blocks'
): string {
  const params = new URLSearchParams();

  if (alias.tab) params.set('tab', alias.tab);
  if (alias.mode) params.set('mode', alias.mode);

  const query = params.toString();

  return query
    ? `${basePath}/${alias.target}?${query}`
    : `${basePath}/${alias.target}`;
}
