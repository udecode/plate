import { cn } from 'cn';
import { type Decoration, definePlugin, TextApi } from 'platejs';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';

import type {
  AuthorshipOrigin,
  DocumentProvenance,
} from './writing-replay-engine';

/** Active origin highlight filter for the writing replay editor. */
export type WritingReplayFilter = 'all' | AuthorshipOrigin;

/** Workspace mode switching between timeline playback and live signed capture. */
export type WritingReplayMode = 'compose' | 'replay';

/**
 * Copied plugin that paints character-level authorship provenance decorations
 * (`typed`, `pasted`, `ai`) onto any live editor without mutating the document.
 */
export const WritingReplayPlugin = definePlugin('writingReplay', {
  api: ({ store }) => ({
    setFilter: (filter: WritingReplayFilter) => {
      store.set({ filter });
    },
    setFrame: (
      provenance: DocumentProvenance,
      activeEventId: string | null
    ) => {
      store.set({ activeEventId, provenance });
    },
    setHighlight: (enabled: boolean) => {
      store.set({ highlightEnabled: enabled });
    },
  }),
  decorate: {
    attributes: ({ decoration }: { decoration: Decoration }) => {
      const origin = decoration.attributes?.['data-replay-origin'];
      const muted = decoration.attributes?.['data-replay-muted'] !== undefined;
      const active =
        decoration.attributes?.['data-replay-active'] !== undefined;

      if (muted) {
        return {
          className: 'opacity-30 transition-opacity duration-150',
        };
      }

      if (origin === 'pasted') {
        return {
          className: cn(
            'rounded-[3px] bg-amber-500/22 text-foreground transition-colors duration-150 dark:bg-amber-400/24',
            active &&
              'bg-amber-500/34 ring-1 ring-amber-500/65 dark:bg-amber-400/34'
          ),
        };
      }

      if (origin === 'ai') {
        return {
          className: cn(
            'rounded-[3px] bg-violet-500/20 text-foreground transition-colors duration-150 dark:bg-violet-400/24',
            active &&
              'bg-violet-500/34 ring-1 ring-violet-500/65 dark:bg-violet-400/34'
          ),
        };
      }

      return {
        className: cn(
          'rounded-[3px] bg-emerald-500/14 text-foreground transition-colors duration-150 dark:bg-emerald-400/18',
          active &&
            'bg-emerald-500/28 ring-1 ring-emerald-500/55 dark:bg-emerald-400/30'
        ),
      };
    },
    observe: ({ editor, refresh, store }) => {
      const pluginStore = store ?? editor.plugin(WritingReplayPlugin).store;

      return pluginStore.subscribe(() => refresh({ nodeKeys: 'all' }));
    },
    read: ({ editor, entry: [node, path], store }) => {
      const pluginStore = store ?? editor.plugin(WritingReplayPlugin).store;

      if (!TextApi.isText(node) || !pluginStore.get('highlightEnabled')) {
        return [];
      }

      const pathKey = path.join(',');
      const spans = pluginStore.get('provenance')[pathKey];

      if (!spans || spans.length === 0) return [];

      const textLength = node.text.length;
      const filter = pluginStore.get('filter');
      const activeEventId = pluginStore.get('activeEventId');
      const decorations: Decoration[] = [];

      for (const span of spans) {
        const start = Math.max(0, Math.min(span.start, textLength));
        const end = Math.max(start, Math.min(span.end, textLength));

        if (end <= start) continue;

        const muted = filter !== 'all' && span.origin !== filter;
        const active = activeEventId !== null && span.eventId === activeEventId;

        decorations.push({
          attributes: {
            'data-replay-active': active ? '' : undefined,
            'data-replay-author': span.authorId,
            'data-replay-muted': muted ? '' : undefined,
            'data-replay-origin': span.origin,
          },
          key: `${pathKey}:${start}-${end}:${span.origin}`,
          range: {
            anchor: { offset: start, path },
            focus: { offset: end, path },
          },
        });
      }

      return decorations;
    },
    static: false,
  },
  initialState: (): {
    activeEventId: string | null;
    filter: WritingReplayFilter;
    highlightEnabled: boolean;
    provenance: DocumentProvenance;
  } => ({
    activeEventId: null,
    filter: 'all',
    highlightEnabled: true,
    provenance: {},
  }),
});

/** Kit installing basic blocks, marks, and live writing replay provenance paint. */
export const WritingReplayKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  WritingReplayPlugin,
] as const;
