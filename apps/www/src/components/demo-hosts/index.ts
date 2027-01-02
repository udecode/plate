import * as React from 'react';

import { type DemoHostName, hasDemoHost } from './names';

type DemoHostComponent = React.LazyExoticComponent<React.ComponentType<any>>;

const DEMO_HOSTS: Readonly<Record<DemoHostName, DemoHostComponent>> = {
  'agent-skills-tasks-demo': React.lazy(
    () => import('./agent-skills-tasks-host')
  ),
  'agent-starter-demo': React.lazy(() => import('./agent-starter-host')),
  'context-chips-demo': React.lazy(() => import('./context-chips-host')),
  'guardrails-demo': React.lazy(() => import('./guardrails-host')),
  'live-explainer-demo': React.lazy(() => import('./live-explainer-host')),
  'pagination-demo': React.lazy(() => import('./pagination-host')),
  'records-demo': React.lazy(() => import('./records-host')),
  'template-demo': React.lazy(() => import('./template-host')),
  'vault-bridge-workbench-demo': React.lazy(
    () => import('./vault-bridge-host')
  ),
};

export function getDemoHost(name: string): DemoHostComponent | undefined {
  return hasDemoHost(name) ? DEMO_HOSTS[name] : undefined;
}
