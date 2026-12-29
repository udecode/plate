import {
  type Value,
  createBranch,
  createView,
  type EditorBranch,
  hasPlugin,
  isElementList,
} from 'platejs';
import {
  type AIVisibilityLens,
  createEditorAgent,
  type EditorEditItem,
} from 'platejs/ai';
import {
  type AgentMemoryEntry,
  computeMemoryPayloadSha256,
} from 'platejs/ai/memory';
import type { WorkspaceAiApprovalMode } from 'platejs/ai/workspace';
import { AuthoredPlugin, authoredGroups } from 'platejs/authored';
import { parseMarkdown } from 'platejs/markdown';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import {
  type Outcome,
  type WorkspaceAiAttachment,
  type WorkspaceAiEdit,
  type WorkspaceEntityLabel,
  newId,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  type WorkspaceAiAccessModel,
  type WorkspaceAiPolicy,
  resolveWorkspaceApproval,
} from '@/registry/components/editor/workspace-ai-drawer-shell';
import {
  clampDelivery,
  editsDeniedMessage,
} from '@/registry/components/editor/workspace-ai-formatting';
import { formatWorkspaceAiBlockedReason } from '@/registry/components/editor/workspace-ai-reply';
import { requestSuggestionGroupFocus } from '@/registry/lib/suggestion-review';

export type StagedBranchEntry = Readonly<{
  branch: EditorBranch;
  editor: Editor;
  expectedRevisions: Readonly<Record<string, string>>;
}>;

export function useWorkspaceAiStagedBranches(
  activePageId: string,
  editor: Editor | null
) {
  const stagedBranchesRef = React.useRef(new Map<string, StagedBranchEntry>());

  React.useEffect(() => {
    const branches = stagedBranchesRef.current;

    for (const [messageId, entry] of branches) {
      if (entry.editor === editor) continue;
      entry.branch.destroy();
      branches.delete(messageId);
    }
  }, [activePageId, editor]);

  React.useEffect(() => {
    const branches = stagedBranchesRef.current;

    return () => {
      for (const entry of branches.values()) entry.branch.destroy();
      branches.clear();
    };
  }, []);

  return stagedBranchesRef;
}

export function useWorkspaceAiAttachmentUrls(onAbortRun: () => void): Readonly<{
  revokeAttachment: (attachment: WorkspaceAiAttachment) => void;
  toAttachment: (file: File) => WorkspaceAiAttachment;
}> {
  const objectUrlsRef = React.useRef(new Set<string>());
  const abortRunRef = React.useRef(onAbortRun);

  React.useLayoutEffect(() => {
    abortRunRef.current = onAbortRun;
  });

  React.useEffect(() => {
    const urls = objectUrlsRef.current;

    return () => {
      abortRunRef.current();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const toAttachment = (file: File): WorkspaceAiAttachment => {
    const image = file.type.startsWith('image/');
    const previewUrl = image ? URL.createObjectURL(file) : undefined;

    if (previewUrl) objectUrlsRef.current.add(previewUrl);

    return {
      file,
      id: newId(),
      kind: image ? 'image' : 'file',
      name: file.name,
      ...(previewUrl ? { previewUrl } : {}),
      size: file.size,
      type: file.type,
    };
  };

  const revokeAttachment = (attachment: WorkspaceAiAttachment) => {
    if (!attachment.previewUrl) return;
    URL.revokeObjectURL(attachment.previewUrl);
    objectUrlsRef.current.delete(attachment.previewUrl);
  };

  return { revokeAttachment, toAttachment };
}

const snapshotAuthoredGroupIds = (
  editor: Editor,
  delivery: 'direct' | 'suggest'
): ReadonlySet<string> | null =>
  delivery === 'suggest' && hasPlugin(editor, AuthoredPlugin)
    ? new Set(authoredGroups(editor).map((group) => group.id))
    : null;

const focusNewestSuggestedGroup = (
  editor: Editor,
  beforeGroupIds: ReadonlySet<string> | null,
  authorId: string
): void => {
  if (!beforeGroupIds) return;
  const afterGroups = authoredGroups(editor);
  let createdGroup = afterGroups.find((group) => !beforeGroupIds.has(group.id));
  if (!createdGroup) {
    for (let i = afterGroups.length - 1; i >= 0; i -= 1) {
      if (afterGroups[i]?.authorId === authorId) {
        createdGroup = afterGroups[i];
        break;
      }
    }
  }

  if (createdGroup) {
    requestSuggestionGroupFocus(editor, createdGroup.id);
  }
};

/**
 * Writes structured AI edit patches into the editor through `platejs/ai`.
 * `suggest` records one tracked `AuthoredPlugin` proposal; `edit` changes the
 * document directly when authorized.
 */
export function applyWorkspaceAiEdits(
  editor: Editor,
  edits: readonly WorkspaceAiEdit[],
  options: {
    access?: 'edit' | 'suggest';
    authorId: string;
    lens?: AIVisibilityLens;
    mode: 'edit' | 'suggest';
    reason?: string;
  }
): number {
  if (edits.length === 0) return 0;

  const delivery = options.mode === 'edit' ? 'direct' : 'suggest';
  const beforeGroupIds = snapshotAuthoredGroupIds(editor, delivery);

  const agent = createEditorAgent(editor, {
    access: options.access ?? options.mode,
    authorId: options.authorId,
    lens: options.lens ?? 'allow-all',
  });
  let receipt;
  try {
    receipt = agent.executeSync('editor_edit', {
      delivery,
      edits: edits.map((edit) => ({ ...edit })),
      ...(options.reason ? { reason: options.reason } : {}),
    });
  } finally {
    agent.dispose();
  }

  if (receipt.ok && receipt.kind === 'write') {
    focusNewestSuggestedGroup(editor, beforeGroupIds, options.authorId);
  }

  return receipt.ok && receipt.kind === 'write'
    ? receipt.affectedBlockIds.length
    : 0;
}

export const parseReplyMarkdownBlocks = (
  markdownEditor: Editor,
  raw: string
): Value => {
  const trimmed = raw.trim();

  if (!trimmed) return [];

  const parsed = parseMarkdown(trimmed, markdownEditor, {
    lossPolicy: 'allow',
    mode: 'slice',
  });

  if (
    parsed.ok &&
    isElementList(parsed.slice.content) &&
    parsed.slice.content.length > 0
  ) {
    return parsed.slice.content;
  }

  return trimmed
    .split(/\n{2,}/)
    .filter((paragraph) => paragraph.trim())
    .map((paragraph) => ({
      children: [{ text: paragraph }],
      type: 'paragraph',
    }));
};

export const isWorkspaceMemoryInScope = (
  memory: AgentMemoryEntry,
  scope: Readonly<{ ownerId: string; tenantId: string }>
): boolean =>
  memory.ownerId === scope.ownerId &&
  memory.tenantId === scope.tenantId &&
  (memory.scope !== 'project' || memory.projectId === null);

export const applyInlineMemoryDecision = (
  memories: readonly AgentMemoryEntry[],
  memoryId: string,
  decision: 'confirm' | 'reject',
  ownerId: string,
  nowMs = Date.now()
): AgentMemoryEntry[] => {
  if (decision === 'reject') {
    return memories.filter((memory) => memory.id !== memoryId);
  }

  return memories.map((memory) => {
    if (memory.id !== memoryId) return memory;
    const next: AgentMemoryEntry = {
      ...memory,
      provenance: {
        ...memory.provenance,
        confirmedAtMs: nowMs,
        confirmedBy: ownerId,
      },
      status: 'active',
    };

    return {
      ...next,
      baseRevision: memory.revision,
      payloadSha256: computeMemoryPayloadSha256(next),
      revision: memory.revision + 1,
      updatedAtMs: nowMs,
    };
  });
};

export const applyPendingDrawerEdits = ({
  authorId,
  delivery,
  editLens,
  editor,
  edits,
  effectiveMode,
  entityLabel = 'page',
  reason,
  stagedEntry,
}: Readonly<{
  authorId: string;
  delivery: 'direct' | 'suggest';
  editLens: AIVisibilityLens;
  editor: Editor | null | undefined;
  edits: readonly EditorEditItem[];
  effectiveMode: 'edit' | 'suggest';
  entityLabel?: WorkspaceEntityLabel;
  reason?: string;
  stagedEntry?: StagedBranchEntry;
}>) => {
  if (!editor) {
    return {
      ok: false as const,
      reason: `Open the ${entityLabel} to apply these edits.`,
    };
  }
  const beforeGroupIds = snapshotAuthoredGroupIds(editor, delivery);
  const applyAgent = createEditorAgent(editor, {
    access: effectiveMode,
    authorId,
    lens: editLens,
  });
  try {
    const receipt =
      stagedEntry && stagedEntry.editor === editor
        ? applyAgent.commitBranch(stagedEntry.branch, {
            delivery,
            expectedRevisions: stagedEntry.expectedRevisions,
            ...(reason ? { reason } : {}),
          })
        : applyAgent.executeSync('editor_edit', {
            delivery,
            edits: edits.map((edit) => ({ ...edit })),
            ...(reason ? { reason } : {}),
          });
    if (receipt.ok && receipt.kind === 'write') {
      focusNewestSuggestedGroup(editor, beforeGroupIds, authorId);
    }
    return receipt;
  } finally {
    applyAgent.dispose();
  }
};

export const applyOrBlockDrawerEdits = ({
  access,
  agentName,
  approvalMode,
  currentActivePageId,
  currentEditor,
  editLens,
  editRule,
  edits,
  entityLabel,
  messageId,
  pageId,
  pageTitle,
  policy,
  replyMeta,
  stagedBranches,
  target,
}: Readonly<{
  access: WorkspaceAiAccessModel;
  agentName: string;
  approvalMode: WorkspaceAiApprovalMode;
  currentActivePageId: string;
  currentEditor: Editor | null;
  editLens: AIVisibilityLens;
  editRule: string | undefined;
  edits: readonly WorkspaceAiEdit[];
  entityLabel: WorkspaceEntityLabel;
  messageId: string;
  pageId: string;
  pageTitle?: string;
  policy?: WorkspaceAiPolicy;
  replyMeta?: Readonly<{
    deliveryCeiling?: 'edit' | 'suggest';
    effectiveApprovalMode?: WorkspaceAiApprovalMode;
    reason?: string;
  }>;
  stagedBranches: Map<string, StagedBranchEntry>;
  target: Editor;
}>): Outcome => {
  const entityTerms = workspaceEntityTerms(entityLabel);

  if (editRule === 'deny') {
    return { kind: 'blocked', reason: editsDeniedMessage(entityLabel) };
  }

  const resolution = resolveWorkspaceApproval(
    access,
    pageId,
    approvalMode,
    policy
  );

  if (!resolution.allowed) {
    return {
      kind: 'blocked',
      reason: formatWorkspaceAiBlockedReason(resolution.reason, entityLabel),
    };
  }
  if (resolution.capability === 'read-only') {
    return {
      kind: 'blocked',
      reason: `${agentName} can only read ${pageTitle ?? `this ${entityTerms.singular}`}.`,
    };
  }

  const effectiveMode = clampDelivery(
    resolution.editorAccess,
    replyMeta?.deliveryCeiling
  );
  const targetMounted =
    target === currentEditor && pageId === currentActivePageId;
  const askedByToolPolicy = editRule === 'always-ask';
  // An Auto rule skips the approval mode's pause, but never a policy's.
  const autoResolution =
    editRule === 'auto'
      ? resolveWorkspaceApproval(access, pageId, 'auto', policy)
      : resolution;
  const requiresPreToolApproval =
    askedByToolPolicy ||
    replyMeta?.effectiveApprovalMode === 'always-ask' ||
    !autoResolution.allowed ||
    autoResolution.capability === 'read-only' ||
    autoResolution.requiresPreToolApproval;

  if (requiresPreToolApproval || !targetMounted) {
    if (targetMounted) {
      let confinedTarget: Editor | null = target;

      if (editLens !== 'allow-all') {
        try {
          const { root } = target.state;
          confinedTarget = createView(target, {
            lens: editLens,
            ...(root && root !== 'main' ? { root } : {}),
          });
        } catch {
          confinedTarget = null;
        }
      }

      if (confinedTarget) {
        const branch = createBranch(confinedTarget);
        const branchAgent = createEditorAgent(branch, {
          access: 'edit',
          authorId: access.agentId,
          lens: 'allow-all',
        });
        let stored = false;
        try {
          const staged = branchAgent.executeSync('editor_edit', {
            delivery: 'direct',
            edits: edits.map((edit) => ({ ...edit })),
          });

          if (staged.ok) {
            const expectedRevisions: Record<string, string> = {};

            for (const edit of edits) {
              expectedRevisions[edit.blockId] = edit.expectedRevision;
            }
            stagedBranches.get(messageId)?.branch.destroy();
            stagedBranches.set(messageId, {
              branch,
              editor: target,
              expectedRevisions,
            });
            stored = true;
          }
        } finally {
          branchAgent.dispose();
          if (!stored) branch.destroy();
        }
      }
    }

    return {
      ...(askedByToolPolicy ? { askedByToolPolicy } : {}),
      ...(replyMeta?.deliveryCeiling
        ? { deliveryCeiling: replyMeta.deliveryCeiling }
        : {}),
      edits,
      kind: 'pending',
      pageId,
      ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
    };
  }

  const delivery = effectiveMode === 'edit' ? 'direct' : 'suggest';
  const beforeGroupIds = snapshotAuthoredGroupIds(target, delivery);
  const editAgent = createEditorAgent(target, {
    access: effectiveMode,
    authorId: access.agentId,
    lens: editLens,
  });
  let receipt;
  try {
    receipt = editAgent.executeSync('editor_edit', {
      delivery,
      edits: edits.map((edit) => ({ ...edit })),
      ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
    });
  } finally {
    editAgent.dispose();
  }

  if (!receipt.ok || receipt.kind !== 'write') {
    return {
      kind: 'blocked',
      reason: formatWorkspaceAiBlockedReason(
        receipt.ok ? undefined : receipt.reason,
        entityLabel
      ),
    };
  }

  focusNewestSuggestedGroup(target, beforeGroupIds, access.agentId);

  return {
    count: receipt.affectedBlockIds.length,
    edits,
    kind: 'applied',
    mode: effectiveMode,
    pageId,
  };
};

export const resolvePendingDrawerOutcome = ({
  access,
  agentName,
  approvalMode,
  approve,
  editLens,
  editRule,
  editor,
  entityLabel,
  messageId,
  pageTitle,
  pending,
  policy,
  stagedBranches,
}: Readonly<{
  access: WorkspaceAiAccessModel;
  agentName: string;
  approvalMode: WorkspaceAiApprovalMode;
  approve: boolean;
  editLens: AIVisibilityLens;
  editRule: string | undefined;
  editor: Editor | null;
  entityLabel: WorkspaceEntityLabel;
  messageId: string;
  pageTitle?: string;
  pending: Extract<Outcome, { kind: 'pending' }>;
  policy?: WorkspaceAiPolicy;
  stagedBranches: Map<string, StagedBranchEntry>;
}>): Outcome => {
  const entityTerms = workspaceEntityTerms(entityLabel);
  const stagedEntry = stagedBranches.get(messageId);

  const discardStaged = () => {
    if (!stagedEntry) return;
    stagedEntry.branch.destroy();
    stagedBranches.delete(messageId);
  };

  if (!approve) {
    discardStaged();

    return { kind: 'blocked', reason: 'Skipped.' };
  }
  if (editRule === 'deny') {
    discardStaged();

    return { kind: 'blocked', reason: editsDeniedMessage(entityLabel) };
  }

  const resolution = resolveWorkspaceApproval(
    access,
    pending.pageId,
    approvalMode,
    policy
  );

  if (!resolution.allowed || resolution.capability === 'read-only') {
    discardStaged();

    return {
      kind: 'blocked',
      reason: resolution.allowed
        ? `${agentName} can only read ${pageTitle ?? `this ${entityTerms.singular}`}.`
        : formatWorkspaceAiBlockedReason(resolution.reason, entityLabel),
    };
  }

  const effectiveMode = clampDelivery(
    resolution.editorAccess,
    pending.deliveryCeiling
  );
  const delivery = effectiveMode === 'edit' ? 'direct' : 'suggest';
  const receipt = applyPendingDrawerEdits({
    authorId: access.agentId,
    delivery,
    editLens,
    editor,
    edits: pending.edits,
    effectiveMode,
    entityLabel,
    reason: pending.reason,
    stagedEntry,
  });

  discardStaged();

  return receipt.ok && receipt.kind === 'write'
    ? {
        count: receipt.affectedBlockIds.length,
        edits: pending.edits,
        kind: 'applied',
        mode: effectiveMode,
        pageId: pending.pageId,
      }
    : {
        kind: 'blocked',
        reason: formatWorkspaceAiBlockedReason(
          receipt.ok ? undefined : receipt.reason,
          entityLabel
        ),
      };
};
