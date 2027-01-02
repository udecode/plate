'use client';

import type * as React from 'react';

import { VaultBridgeWorkbench } from '@/registry/components/editor/vault-bridge-workbench';

import {
  VAULT_BRIDGE_WORKBENCH_GROUNDING,
  VAULT_BRIDGE_WORKBENCH_INITIAL_FILES,
  VAULT_BRIDGE_WORKBENCH_PROPOSAL,
  VAULT_BRIDGE_WORKBENCH_VAULT_ID,
} from './values/vault-bridge-workbench-value';

export function VaultBridgeWorkbenchDemo(): React.ReactNode {
  return (
    <div
      className="mx-auto flex h-full min-h-[620px] w-full max-w-6xl flex-col p-3 in-data-[block-preview]:min-h-0 sm:p-4"
      data-vault-bridge-demo=""
    >
      <VaultBridgeWorkbench
        className="min-h-0 flex-1"
        grounding={VAULT_BRIDGE_WORKBENCH_GROUNDING}
        initialFiles={VAULT_BRIDGE_WORKBENCH_INITIAL_FILES}
        initialPath="architecture-brief.md"
        proposal={VAULT_BRIDGE_WORKBENCH_PROPOSAL}
        vaultId={VAULT_BRIDGE_WORKBENCH_VAULT_ID}
      />
    </div>
  );
}

export default VaultBridgeWorkbenchDemo;
