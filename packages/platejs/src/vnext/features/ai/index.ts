import { definePlugin } from '../../core';
import { deserializeMarkdown, serializeMarkdown } from '../../markdown';

export * from './ai-contracts';

export interface AIProposal {
  readonly id: string;
  readonly insertAt: number;
  readonly markdown: string;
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
      acceptProposal: () => {
        const proposal = state.get('pending');
        if (!proposal) return false;
        const nodes = deserializeMarkdown(proposal.markdown);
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
