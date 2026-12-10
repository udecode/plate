'use client';

import { FileTextIcon, SearchIcon } from 'lucide-react';
import * as React from 'react';

import { VaultBridgeWorkbench } from '@/registry/components/editor/vault-bridge-workbench';
import {
  VAULT_BRIDGE_WORKBENCH_INITIAL_FILES,
  VAULT_BRIDGE_WORKBENCH_PROPOSAL,
  VAULT_BRIDGE_WORKBENCH_VAULT_ID,
} from '@/registry/examples/values/vault-bridge-workbench-value';
import { WorkspaceQueryPanel } from '@/registry/examples/vault-bridge-panels';

export type VaultBridgeTab = 'search' | 'vault';

const TABS: ReadonlyArray<{
  hint: string;
  icon: React.ReactNode;
  id: VaultBridgeTab;
  label: string;
}> = [
  {
    hint: 'Lossless Markdown, CloudSafe receipt, Agent diff & 3-way Clash reconcile',
    icon: <FileTextIcon className="size-3.5 shrink-0" />,
    id: 'vault',
    label: 'Vault Bridge',
  },
  {
    hint: 'SQLite FTS5 BM25 search, facets, keyset paging & live budget rollup',
    icon: <SearchIcon className="size-3.5 shrink-0" />,
    id: 'search',
    label: 'SQLite Search',
  },
];

export function VaultBridgeWorkbenchDemo({
  defaultTab = 'vault',
}: {
  defaultTab?: VaultBridgeTab;
}): React.ReactNode {
  const [tab, setTab] = React.useState<VaultBridgeTab>(defaultTab);
  const activeTab = TABS.find((item) => item.id === tab) ?? TABS[0];

  return (
    <div
      className="mx-auto flex h-full min-h-[620px] w-full max-w-6xl flex-col gap-2 p-3 in-data-[block-preview]:min-h-0 sm:p-4"
      data-vault-bridge-demo=""
    >
      <div className="flex shrink-0 items-center gap-2">
        <div
          aria-label="Vault workbench view"
          className="inline-flex items-center gap-0.5 rounded-lg border bg-muted/40 p-0.5"
          role="tablist"
        >
          {TABS.map((item) => (
            <button
              aria-selected={tab === item.id}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
              data-vault-tab={item.id}
              key={item.id}
              onClick={() => setTab(item.id)}
              role="tab"
              type="button"
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
        <span className="hidden min-w-0 truncate text-xs text-muted-foreground md:inline">
          {activeTab.hint}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {tab === 'vault' ? (
          <VaultBridgeWorkbench
            className="min-h-0 flex-1"
            initialFiles={VAULT_BRIDGE_WORKBENCH_INITIAL_FILES}
            initialPath="architecture-brief.md"
            proposal={VAULT_BRIDGE_WORKBENCH_PROPOSAL}
            vaultId={VAULT_BRIDGE_WORKBENCH_VAULT_ID}
          />
        ) : (
          <WorkspaceQueryPanel />
        )}
      </div>
    </div>
  );
}

export default VaultBridgeWorkbenchDemo;
