import {
  type AnyPluginHandle,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isTextNode,
  type ReadView,
} from '../core';

/** Declarative specification of a read-projection and write-confinement lens. */
export interface LensDefinition {
  readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  readonly name: string;
  readonly projectNodes: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

/** Compiled lens handle exposing its capability slot, plugin, and project helper. */
export interface LensHandle {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly definition: LensDefinition;
  readonly plugin: AnyPluginHandle;
  readonly project: (nodes: readonly Descendant[]) => readonly Descendant[];
}

/**
 * Defines a read-projection and write-confinement lens for @plate-business
 * redaction, sensitivity labels, and multi-tab policy enforcement.
 */
export function defineLens(definition: LensDefinition): LensHandle {
  const hookMask =
    HOOK_PROJECT_READ | (definition.allowWrite ? HOOK_BEFORE_COMMIT : 0);
  const { allowWrite } = definition;
  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: () => ({
      beforeCommit: allowWrite ? (draft) => allowWrite(draft) : undefined,
      projectRead: (view: ReadView): ReadView => ({
        ...view,
        children: definition.projectNodes(view.children),
      }),
      state: {},
    }),
    hookMask,
    id: Symbol(`platejs.vnext.lens.${definition.name}`),
    priority: 15,
  };

  const plugin = definePlugin({
    capabilities: [capability],
    key: `lens:${definition.name}`,
  });

  return {
    capability,
    definition,
    plugin,
    project: (nodes) => definition.projectNodes(nodes),
  };
}

/** Composes multiple LensHandles sequentially into one combined lens. */
export function composeLenses(
  name: string,
  lenses: readonly LensHandle[]
): LensHandle {
  return defineLens({
    allowWrite: (draft) => {
      for (const lens of lenses) {
        if (!lens.definition.allowWrite) continue;
        const admission = lens.definition.allowWrite(draft);
        if (!admission.allow) return admission;
      }
      return { allow: true };
    },
    name,
    projectNodes: (nodes) => {
      let cur = nodes;
      for (const lens of lenses) {
        cur = lens.definition.projectNodes(cur);
      }
      return cur;
    },
  });
}

/** Creates a redaction lens masking matched patterns and optionally blocking writes. */
export function createSensitivityLens(options: {
  readonly name?: string;
  readonly pattern: RegExp;
  readonly readOnly?: boolean;
  readonly replacement?: string;
}): LensHandle {
  const replacement = options.replacement ?? '[REDACTED]';
  const redactNodes = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.map((node) => {
      if (isTextNode(node)) {
        return {
          ...node,
          text: node.text.replace(options.pattern, replacement),
        };
      }
      return { ...node, children: redactNodes(node.children) };
    });

  return defineLens({
    allowWrite: options.readOnly
      ? () => ({ allow: false, reason: 'lens-read-only' })
      : undefined,
    name: options.name ?? 'sensitivity',
    projectNodes: redactNodes,
  });
}
