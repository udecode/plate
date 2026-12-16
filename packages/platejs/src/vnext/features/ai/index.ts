import {
  AuthoredPolicyPort,
  definePlugin,
  type Descendant,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
} from '../../core';
import { deserializeMarkdown, serializeMarkdown } from '../../markdown';

export * from './ai-contracts';

export interface AIProposal {
  readonly id: string;
  readonly insertAt: number;
  readonly markdown: string;
  readonly mode?: 'direct' | 'suggest';
}

export interface AcceptAIProposalOptions {
  readonly authorId?: string;
  readonly mode?: 'direct' | 'suggest';
}

function findEdgeTextLeaf(
  nodes: readonly Descendant[],
  blockIndex: number,
  edge: 'end' | 'start'
): { readonly offset: number; readonly path: Path } | null {
  if (nodes.length === 0) return null;
  const clampedIdx = Math.max(0, Math.min(blockIndex, nodes.length - 1));
  const walk = (
    node: Descendant,
    path: Path
  ): { readonly offset: number; readonly path: Path } | null => {
    if (isTextNode(node)) {
      return { offset: edge === 'end' ? node.text.length : 0, path };
    }
    if (!isElementNode(node) || node.children.length === 0) return null;
    if (edge === 'end') {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const hit = walk(node.children[i], [...path, i]);
        if (hit) return hit;
      }
      return null;
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = walk(node.children[i], [...path, i]);
      if (hit) return hit;
    }
    return null;
  };
  return walk(nodes[clampedIdx], [clampedIdx]);
}

/**
 * Headless AI streaming & proposal plugin.
 */
export const AIPlugin = definePlugin({
  api: ({ editor, state }) => {
    const ed = editor;
    return {
      exportContextMarkdown: () => serializeMarkdown(ed.read.value()),
      getPendingProposal: () => state.get('pending'),
      isStreaming: () => state.get('streaming'),
    };
  },
  commands: ({ editor, state }) => {
    const ed = editor;
    return {
      acceptProposal: (options?: AcceptAIProposalOptions) => {
        const proposal = state.get('pending');
        if (!proposal) return false;
        const nodes = deserializeMarkdown(proposal.markdown);
        const authored = ed.getPort(AuthoredPolicyPort);
        const effectiveMode: 'direct' | 'suggest' =
          options?.mode ??
          proposal.mode ??
          (authored?.getMode() === 'suggesting' ? 'suggest' : 'direct');

        if (effectiveMode === 'suggest') {
          const children = ed.read.children();
          const target =
            proposal.insertAt > 0
              ? (findEdgeTextLeaf(children, proposal.insertAt - 1, 'end') ??
                findEdgeTextLeaf(children, 0, 'start'))
              : findEdgeTextLeaf(children, 0, 'start');
          const insertText = getPlainText(nodes) || proposal.markdown.trim();
          if (!target || insertText.length === 0) return false;

          let committed: unknown = null;
          if (authored?.getMode() === 'suggesting') {
            committed = ed.tx(
              (tx) => {
                tx.insertText(target.path, target.offset, insertText);
              },
              {
                merge: false,
                origin: 'ai:suggest',
                ...(options?.authorId ? { userId: options.authorId } : {}),
              }
            );
          } else {
            const authorId = options?.authorId ?? ed.userId ?? 'ai';
            const sugId = `sug_${authorId}_${proposal.id}`;
            committed = ed.tx(
              (tx) => {
                tx.setRecord('suggestions', sugId, {
                  authorId,
                  createdAt: Date.now(),
                  id: sugId,
                  kind: 'insert',
                  offset: target.offset,
                  path: target.path.slice(),
                  text: insertText,
                });
              },
              { merge: false, origin: 'ai:suggest' }
            );
          }
          if (!committed) return false;
          state.set('pending', null);
          state.set('streaming', false);
          return true;
        }

        const committed = ed.tx(
          (tx) => {
            tx.insertNodes([], proposal.insertAt, nodes);
          },
          { merge: false, origin: 'ai:accept' }
        );
        if (!committed) return false;
        state.set('pending', null);
        state.set('streaming', false);
        return true;
      },
      proposeMarkdown: (proposal: AIProposal) => {
        state.set('pending', proposal);
        state.set('streaming', false);
      },
      rejectProposal: () => {
        state.set('pending', null);
        state.set('streaming', false);
      },
      setStreaming: (flag: boolean) => {
        state.set('streaming', flag);
      },
    };
  },
  key: 'ai',
  stateFields: () => ({
    pending: null as AIProposal | null,
    streaming: false as boolean,
  }),
});
