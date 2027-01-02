import { hasPlugin, isElementNode, type NodeJSON } from 'platejs';
import {
  type AgentMemoryEntry,
  computeMemoryPayloadSha256,
} from 'platejs/agent/memory';
import type { WorkspaceAiApprovalMode } from 'platejs/agent/policy';
import { type AIEdit, type AIVisibilityLens, createEditorAI } from 'platejs/ai';
import { AuthoredPlugin, authoredChanges } from 'platejs/authored';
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
    ? new Set(authoredChanges(editor).map((group) => group.id))
    : null;

const focusNewestSuggestedGroup = (
  editor: Editor,
  beforeGroupIds: ReadonlySet<string> | null,
  authorId: string
): void => {
  if (!beforeGroupIds) return;
  const afterGroups = authoredChanges(editor);
  let createdGroup = afterGroups.find((group) => !beforeGroupIds.has(group.id));
  if (!createdGroup) {
    for (let i = afterGroups.length - 1; i >= 0; i -= 1) {
      if (afterGroups[i]?.author === authorId) {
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

  const ai = createEditorAI(editor, {
    access: options.access ?? options.mode,
    authorId: options.authorId,
    lens: options.lens ?? 'allow-all',
  });
  const receipt = ai.edit(edits, {
    delivery,
    ...(options.reason ? { reason: options.reason } : {}),
  });

  if (receipt.ok) {
    focusNewestSuggestedGroup(editor, beforeGroupIds, options.authorId);
  }

  return receipt.ok ? receipt.blocks.length : 0;
}

export const parseReplyMarkdownBlocks = (
  markdownEditor: Editor,
  raw: string
): readonly NodeJSON[] => {
  const trimmed = raw.trim();

  if (!trimmed) return [];

  const parsed = parseMarkdown(trimmed, markdownEditor, {
    lossPolicy: 'allow',
    mode: 'slice',
  });

  if (
    parsed.ok &&
    parsed.slice.content.length > 0 &&
    parsed.slice.content.every(isElementNode)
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
}: Readonly<{
  authorId: string;
  delivery: 'direct' | 'suggest';
  editLens: AIVisibilityLens;
  editor: Editor | null | undefined;
  edits: readonly AIEdit[];
  effectiveMode: 'edit' | 'suggest';
  entityLabel?: WorkspaceEntityLabel;
  reason?: string;
}>) => {
  if (!editor) {
    return {
      ok: false as const,
      reason: `Open the ${entityLabel} to apply these edits.`,
    };
  }
  const beforeGroupIds = snapshotAuthoredGroupIds(editor, delivery);
  const ai = createEditorAI(editor, {
    access: effectiveMode,
    authorId,
    lens: editLens,
  });
  const receipt = ai.edit(edits, {
    delivery,
    ...(reason ? { reason } : {}),
  });
  if (receipt.ok) {
    focusNewestSuggestedGroup(editor, beforeGroupIds, authorId);
  }
  return receipt;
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
  pageId,
  pageTitle,
  policy,
  replyMeta,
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
  pageId: string;
  pageTitle?: string;
  policy?: WorkspaceAiPolicy;
  replyMeta?: Readonly<{
    deliveryCeiling?: 'edit' | 'suggest';
    effectiveApprovalMode?: WorkspaceAiApprovalMode;
    reason?: string;
  }>;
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
  const ai = createEditorAI(target, {
    access: effectiveMode,
    authorId: access.agentId,
    lens: editLens,
  });
  const receipt = ai.edit(edits, {
    delivery,
    ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
  });

  if (!receipt.ok) {
    return {
      kind: 'blocked',
      reason: formatWorkspaceAiBlockedReason(receipt.reason, entityLabel),
    };
  }

  focusNewestSuggestedGroup(target, beforeGroupIds, access.agentId);

  return {
    count: receipt.blocks.length,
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
  pageTitle,
  pending,
  policy,
}: Readonly<{
  access: WorkspaceAiAccessModel;
  agentName: string;
  approvalMode: WorkspaceAiApprovalMode;
  approve: boolean;
  editLens: AIVisibilityLens;
  editRule: string | undefined;
  editor: Editor | null;
  entityLabel: WorkspaceEntityLabel;
  pageTitle?: string;
  pending: Extract<Outcome, { kind: 'pending' }>;
  policy?: WorkspaceAiPolicy;
}>): Outcome => {
  const entityTerms = workspaceEntityTerms(entityLabel);

  if (!approve) {
    return { kind: 'blocked', reason: 'Skipped.' };
  }
  if (editRule === 'deny') {
    return { kind: 'blocked', reason: editsDeniedMessage(entityLabel) };
  }

  const resolution = resolveWorkspaceApproval(
    access,
    pending.pageId,
    approvalMode,
    policy
  );

  if (!resolution.allowed || resolution.capability === 'read-only') {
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
  });

  return receipt.ok
    ? {
        count: receipt.blocks.length,
        edits: pending.edits,
        kind: 'applied',
        mode: effectiveMode,
        pageId: pending.pageId,
      }
    : {
        kind: 'blocked',
        reason: formatWorkspaceAiBlockedReason(receipt.reason, entityLabel),
      };
};
