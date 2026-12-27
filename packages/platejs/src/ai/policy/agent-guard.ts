import { evaluateUntrustedEgressUrl } from './egress';
import {
  type AgentInteractionMode,
  type AgentRuntimeMode,
  type ManagedWorkspacePolicyDocument,
  parseManagedWorkspacePolicy,
  isRuntimeMode,
  isInteractionMode,
  compareRuntimeModes,
  compareInteractionModes,
} from './managed-policy';
import {
  type EffectiveWorkspacePolicy,
  type ToolDecisionInput,
  type ToolDecisionOutcome,
  resolveEffectiveWorkspacePolicy,
  evaluatePolicyToolDecision,
} from './resolution';

/** Parent effective policy and child request parameters evaluated when spawning a sub-agent. */
export type ResolveDelegatedAgentInput = Readonly<{
  childRequestBypassPermissions?: boolean;
  childRequestedInteractionMode?: AgentInteractionMode;
  childRequestedRuntimeMode?: AgentRuntimeMode;
  childRequestedTools?: readonly string[];
  managed: ManagedWorkspacePolicyDocument;
  parentAllowedTools?: readonly string[] | null;
  parentInteractionMode: AgentInteractionMode;
  parentRuntimeMode: AgentRuntimeMode;
}>;

/** Denial code emitted when a delegated child requests privileges exceeding its parent policy. */
export type DelegatedAgentDenialCode =
  | 'managed-policy-bypass-denied'
  | 'managed-policy-child-interaction-escalation-denied'
  | 'managed-policy-child-mode-escalation-denied'
  | 'managed-policy-child-tool-escalation-denied'
  | 'managed-policy-parent-above-ceiling';

/** Monotonically tightened runtime mode, interaction mode, and tool allowlist for a child agent. */
export type DelegatedAgentPolicyResult =
  | Readonly<{
      allowedTools: readonly string[] | null;
      interactionMode: AgentInteractionMode;
      ok: true;
      runtimeMode: AgentRuntimeMode;
    }>
  | Readonly<{
      code: DelegatedAgentDenialCode;
      detail: string;
      ok: false;
    }>;

/** Minimal tool invocation descriptor checked by local editor agent guards. */
export type LocalAgentToolCallLike = Readonly<{
  name: string;
  readOnly?: boolean;
  writes?: boolean;
}>;

/** Editor agent options shape tightened by a local managed policy guard. */
export type LocalAgentBaseOptions = Readonly<{
  access?: 'edit' | 'suggest';
  allow?: (call: LocalAgentToolCallLike) => Promise<boolean> | boolean;
  allowRemoteMediaUrl?: (url: string) => boolean;
  filter?: unknown;
}>;

/** Reusable guard applying resolved managed workspace policy to local editor agent options. */
export type LocalAgentPolicyGuard = Readonly<{
  applyToAgentOptions: <TOptions extends LocalAgentBaseOptions>(
    base: TOptions,
    overrides?: Readonly<{
      commandName?: string;
      mcpServer?: string;
      skillName?: string;
    }>
  ) => Omit<TOptions, 'access' | 'allow' | 'allowRemoteMediaUrl'> &
    Readonly<{
      access: 'edit' | 'suggest';
      allow: (call: LocalAgentToolCallLike) => Promise<boolean>;
      allowRemoteMediaUrl: (url: string) => boolean;
    }>;
  effective: EffectiveWorkspacePolicy;
  evaluateTool: (input: ToolDecisionInput) => ToolDecisionOutcome;
  policy: ManagedWorkspacePolicyDocument;
}>;

/** Ensures a delegated child agent receives a strict subset of its parent effective permissions. */
export function resolveDelegatedAgentPolicy(
  input: ResolveDelegatedAgentInput
): DelegatedAgentPolicyResult {
  const parsed = parseManagedWorkspacePolicy(input.managed);
  if (!parsed.ok) {
    return {
      code: 'managed-policy-parent-above-ceiling',
      detail: parsed.detail,
      ok: false,
    };
  }
  const managed = parsed.policy;
  const managedInteraction = managed.maxInteractionMode ?? 'default';

  if (
    !isRuntimeMode(input.parentRuntimeMode) ||
    !isInteractionMode(input.parentInteractionMode)
  ) {
    return {
      code: 'managed-policy-parent-above-ceiling',
      detail: 'Parent agent runtime or interaction mode is invalid.',
      ok: false,
    };
  }
  if (
    input.childRequestedRuntimeMode !== undefined &&
    !isRuntimeMode(input.childRequestedRuntimeMode)
  ) {
    return {
      code: 'managed-policy-child-mode-escalation-denied',
      detail: `Invalid child runtimeMode "${String(input.childRequestedRuntimeMode)}".`,
      ok: false,
    };
  }
  if (
    input.childRequestedInteractionMode !== undefined &&
    !isInteractionMode(input.childRequestedInteractionMode)
  ) {
    return {
      code: 'managed-policy-child-interaction-escalation-denied',
      detail: `Invalid child interactionMode "${String(input.childRequestedInteractionMode)}".`,
      ok: false,
    };
  }

  if (
    compareRuntimeModes(input.parentRuntimeMode, managed.maxRuntimeMode) > 0 ||
    compareInteractionModes(input.parentInteractionMode, managedInteraction) > 0
  ) {
    return {
      code: 'managed-policy-parent-above-ceiling',
      detail: 'Parent agent mode exceeds Managed Policy ceiling.',
      ok: false,
    };
  }

  if (
    input.childRequestBypassPermissions === true &&
    (managed.disableBypassPermissionsMode === true ||
      input.parentRuntimeMode !== 'full-access' ||
      managed.maxRuntimeMode !== 'full-access')
  ) {
    return {
      code: 'managed-policy-bypass-denied',
      detail: 'Delegated child cannot request bypass permissions mode.',
      ok: false,
    };
  }

  const childRuntime =
    input.childRequestedRuntimeMode ?? input.parentRuntimeMode;
  if (compareRuntimeModes(childRuntime, input.parentRuntimeMode) > 0) {
    return {
      code: 'managed-policy-child-mode-escalation-denied',
      detail: `Child runtimeMode "${childRuntime}" exceeds parent runtimeMode "${input.parentRuntimeMode}".`,
      ok: false,
    };
  }

  const childInteraction =
    input.childRequestedInteractionMode ?? input.parentInteractionMode;
  if (
    compareInteractionModes(childInteraction, input.parentInteractionMode) > 0
  ) {
    return {
      code: 'managed-policy-child-interaction-escalation-denied',
      detail: `Child interactionMode "${childInteraction}" exceeds parent interactionMode "${input.parentInteractionMode}".`,
      ok: false,
    };
  }

  const deniedSet = new Set(managed.deniedTools);
  const managedAllowed =
    managed.allowManagedPermissionRulesOnly === true
      ? (managed.allowedTools ?? [])
      : managed.allowedTools;
  const parentTools =
    input.parentAllowedTools === undefined || input.parentAllowedTools === null
      ? (managedAllowed ?? null)
      : managedAllowed
        ? input.parentAllowedTools.filter((t) => managedAllowed.includes(t))
        : [...input.parentAllowedTools];

  if (input.childRequestedTools !== undefined) {
    for (const tool of input.childRequestedTools) {
      if (deniedSet.has(tool)) {
        return {
          code: 'managed-policy-child-tool-escalation-denied',
          detail: `Child requested denied tool "${tool}".`,
          ok: false,
        };
      }
      if (parentTools !== null && !parentTools.includes(tool)) {
        return {
          code: 'managed-policy-child-tool-escalation-denied',
          detail: `Child requested tool "${tool}" outside parent allowlist.`,
          ok: false,
        };
      }
    }

    return {
      allowedTools: Object.freeze([...new Set(input.childRequestedTools)]),
      interactionMode: childInteraction,
      ok: true,
      runtimeMode: childRuntime,
    };
  }

  return {
    allowedTools:
      parentTools === null
        ? null
        : Object.freeze(parentTools.filter((t) => !deniedSet.has(t))),
    interactionMode: childInteraction,
    ok: true,
    runtimeMode: childRuntime,
  };
}

/** Constructs a reusable local guard that clamps editor agent access and tool callbacks to managed policy. */
export function createLocalAgentPolicyGuard(
  policy: ManagedWorkspacePolicyDocument
): LocalAgentPolicyGuard {
  const resolved = resolveEffectiveWorkspacePolicy({ managed: policy });
  if (!resolved.ok) {
    throw new Error(resolved.detail);
  }
  const { effective } = resolved;
  const readOnly = effective.runtimeMode === 'read-only';
  const forceSuggest =
    compareRuntimeModes(effective.runtimeMode, 'approval-required') <= 0;

  return Object.freeze({
    applyToAgentOptions: <TOptions extends LocalAgentBaseOptions>(
      base: TOptions,
      overrides?: Readonly<{
        commandName?: string;
        mcpServer?: string;
        skillName?: string;
      }>
    ) => {
      const access: 'edit' | 'suggest' =
        readOnly || forceSuggest ? 'suggest' : (base.access ?? 'suggest');
      const baseAllow = base.allow;
      const baseAllowRemote = base.allowRemoteMediaUrl;

      return {
        ...base,
        access,
        allow: async (call: LocalAgentToolCallLike): Promise<boolean> => {
          const isWriteTool = call.writes === true || call.readOnly !== true;
          if (readOnly && isWriteTool) {
            return false;
          }
          const decision = evaluatePolicyToolDecision(effective, {
            ...(overrides?.commandName
              ? { commandName: overrides.commandName }
              : {}),
            isWriteTool,
            ...(overrides?.mcpServer ? { mcpServer: overrides.mcpServer } : {}),
            ...(overrides?.skillName ? { skillName: overrides.skillName } : {}),
            tool: call.name,
          });
          if (decision.decision !== 'allow') {
            return false;
          }
          if (baseAllow) {
            return Boolean(await baseAllow(call));
          }
          return true;
        },
        allowRemoteMediaUrl: (url: string): boolean => {
          const egress = evaluateUntrustedEgressUrl(url, {
            allowedEgressHosts: effective.allowedEgressHosts,
            hasUntrustedContext: effective.allowedEgressHosts !== null,
          });
          if (!egress.ok) return false;
          return baseAllowRemote ? baseAllowRemote(url) : true;
        },
      };
    },
    effective,
    evaluateTool: (input: ToolDecisionInput) =>
      evaluatePolicyToolDecision(effective, input),
    policy,
  });
}
