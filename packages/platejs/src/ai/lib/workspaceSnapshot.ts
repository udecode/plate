import { AuthoredPlugin } from '../../authored';
import { type Editor, NodeApi } from '../../core';
import type { AIVisibilityLens } from './aiPolicy.internal';
import type {
  AIContextRecordProvider,
  AIContextRecordRef,
} from './aiRecords.internal';
import { createEditorAgent, type EditorReadBlock } from './editorAgent';

/** Block snapshot entry annotated with pending authored-suggestion presence. */
export type WorkspaceAiSnapshotBlock = EditorReadBlock &
  Readonly<{ hasPendingSuggestion?: boolean }>;

/** Active editor snapshot assembled for a Workspace AI turn or page-context build. */
export type WorkspaceAiEditorSnapshot = Readonly<{
  blocks: readonly WorkspaceAiSnapshotBlock[];
  markdown: string;
  recordRefs: readonly AIContextRecordRef[];
}>;

/** Options for reading editable blocks and structured record refs from an editor. */
export type ReadWorkspaceAiEditorSnapshotOptions = Readonly<{
  authorId: string;
  lens: AIVisibilityLens;
  limit?: number;
  maxRecords?: number;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

/** Reads visible editable blocks via `createEditorAgent` and disposes the temporary agent. */
export const readWorkspaceAiEditableBlocks = (
  editor: Editor,
  options: Readonly<{
    authorId: string;
    lens: AIVisibilityLens;
    limit?: number;
  }>
): readonly EditorReadBlock[] => {
  const agent = createEditorAgent(editor, {
    authorId: options.authorId,
    lens: options.lens,
  });

  try {
    const result = agent.executeSync('editor_read', {
      limit: options.limit ?? 200,
    });

    return result.ok && result.kind === 'read' ? result.blocks : [];
  } finally {
    agent.dispose();
  }
};

/** Annotates read blocks with `hasPendingSuggestion: true` when `AuthoredPlugin` has pending changes on their path. */
export const annotatePendingAuthoredBlocks = (
  editor: Editor,
  blocks: readonly EditorReadBlock[]
): readonly WorkspaceAiSnapshotBlock[] => {
  if (blocks.length === 0) return blocks;

  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed || authored.read.changes().items.length === 0) {
    return blocks;
  }

  const pathByBlockId = new Map<string, readonly number[]>();

  for (const [index, block] of editor.read.children().entries()) {
    for (const [element, relPath] of NodeApi.elements(block)) {
      const blockId = (element as { id?: unknown }).id;

      if (typeof blockId === 'string' && blockId) {
        pathByBlockId.set(blockId, [index, ...relPath]);
      }
    }
  }

  return blocks.map((block) => {
    const path = pathByBlockId.get(block.id);

    if (!path) return block;

    const pending = authored.read.changes({ at: path }).items;

    return pending.length > 0
      ? { ...block, hasPendingSuggestion: true }
      : block;
  });
};

/**
 * Extracts deduplicated structured `AIContextRecordRef` entries from visible editor blocks
 * using `recordProviders`, falling back to an `allow-all` `editor_read` projection when
 * `AuthoredPlugin` holds pending suggestions.
 */
export const readWorkspaceAiRecordRefs = (
  editor: Editor,
  options: Readonly<{
    authorId: string;
    limit?: number;
    maxRecords?: number;
    recordProviders?: readonly AIContextRecordProvider[];
  }>
): readonly AIContextRecordRef[] => {
  const providers = options.recordProviders;

  if (!providers || providers.length === 0) return [];

  const limit = options.limit ?? 200;
  const maxRecords = options.maxRecords ?? 100;
  const seen = new Set<string>();
  const out: AIContextRecordRef[] = [];
  const topBlocks = editor.read.children().slice(0, limit);

  for (const [index, block] of topBlocks.entries()) {
    if (out.length >= maxRecords) break;

    for (const [element, relPath] of NodeApi.elements(block)) {
      if (out.length >= maxRecords) break;

      const rawId = (element as { id?: unknown }).id;
      const blockId =
        typeof rawId === 'string' && rawId.length > 0
          ? rawId
          : String(editor.key(element) ?? `b-${index}`);
      const path = [index, ...relPath];

      for (const provider of providers) {
        if (out.length >= maxRecords) break;
        if (!provider.extract) continue;

        const extracted = provider.extract({
          blockId,
          node: element,
          path,
          read: editor.read,
        });

        if (!extracted) continue;

        const refs = Array.isArray(extracted) ? extracted : [extracted];

        for (const ref of refs) {
          if (out.length >= maxRecords) break;

          const metaKey = ref.metadata ? JSON.stringify(ref.metadata) : '';
          const dedupeKey = `${ref.kind}:${ref.id}:${metaKey}`;

          if (seen.has(dedupeKey)) continue;

          seen.add(dedupeKey);
          out.push(ref);
        }
      }
    }
  }

  if (out.length === 0) return out;

  const authored = editor.plugin(AuthoredPlugin);

  if (authored.installed && authored.read.changes().items.length > 0) {
    const recordAgent = createEditorAgent(editor, {
      authorId: options.authorId,
      lens: 'allow-all',
      recordProviders: providers,
    });

    try {
      const readRes = recordAgent.executeSync('editor_read', { limit });

      return readRes.ok && readRes.kind === 'read'
        ? (readRes.recordRefs ?? [])
        : [];
    } finally {
      recordAgent.dispose();
    }
  }

  return out;
};

/**
 * Reads an editor's Workspace AI snapshot: editable blocks (tagged with pending
 * authored-suggestion state), joined Markdown, and deduplicated structured record refs.
 */
export const readWorkspaceAiEditorSnapshot = (
  editor: Editor,
  options: ReadWorkspaceAiEditorSnapshotOptions
): WorkspaceAiEditorSnapshot => {
  const rawBlocks = readWorkspaceAiEditableBlocks(editor, options);
  const blocks = annotatePendingAuthoredBlocks(editor, rawBlocks);
  const recordRefs = readWorkspaceAiRecordRefs(editor, options);
  const markdown = rawBlocks
    .map((block) => block.markdown)
    .filter(Boolean)
    .join('\n\n');

  return { blocks, markdown, recordRefs };
};
