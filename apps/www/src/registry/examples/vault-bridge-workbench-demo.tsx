'use client';

import type * as React from 'react';

import { VaultBridgeWorkbench } from '@/registry/components/editor/vault-bridge-workbench';
import {
  VAULT_BRIDGE_WORKBENCH_INITIAL_FILES,
  VAULT_BRIDGE_WORKBENCH_PROPOSAL,
  VAULT_BRIDGE_WORKBENCH_VAULT_ID,
} from '@/registry/examples/values/vault-bridge-workbench-value';

export default function VaultBridgeWorkbenchDemo(): React.ReactNode {
  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col p-4"
      data-vault-bridge-demo=""
    >
      <VaultBridgeWorkbench
        initialFiles={VAULT_BRIDGE_WORKBENCH_INITIAL_FILES}
        initialPath="architecture-brief.md"
        proposal={VAULT_BRIDGE_WORKBENCH_PROPOSAL}
        vaultId={VAULT_BRIDGE_WORKBENCH_VAULT_ID}
      />
    </div>
  );
}
