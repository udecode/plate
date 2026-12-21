export const DEMO_HOST_NAMES = [
  'agent-skills-tasks-demo',
  'agent-starter-demo',
  'context-chips-demo',
  'guardrails-demo',
  'live-explainer-demo',
  'pagination-demo',
  'records-demo',
  'template-demo',
  'vault-bridge-workbench-demo',
] as const;

export type DemoHostName = (typeof DEMO_HOST_NAMES)[number];

const DEMO_HOST_NAME_SET: ReadonlySet<string> = new Set(DEMO_HOST_NAMES);

export function hasDemoHost(name: string): name is DemoHostName {
  return DEMO_HOST_NAME_SET.has(name);
}
