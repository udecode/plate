import type { Editor } from '../core/editor';
import { provide } from '../core/facet';
import { historyFacet, type HistorySettings } from '../core/facets';
import { keymap } from '../core/keymap';
import { definePlugin } from '../core/plugin';
import { historyOf } from '../core/reader';

const turn =
  (step: 'undo' | 'redo') =>
  ({ editor }: { editor: Editor }) => {
    const history = historyOf(editor);
    history?.turn(step);
    return !!history;
  };
const SETTINGS: HistorySettings = {};
/**
 * Undo settings and shortcuts. An editor keeps undo steps without this plugin too. Add it to change the limit, the
 * delay or the keys, and set `enabled` to false for an editor without undo.
 */
export const HistoryPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'history',
    options: SETTINGS,
    build: ({ options: { limit, delay } }) => [
      provide(historyFacet, {
        ...(limit !== undefined && { limit }),
        ...(delay !== undefined && { delay }),
      }),
      keymap('history', {
        undo: { keys: 'mod+z', handler: turn('undo') },
        redo: { keys: ['mod+shift+z', 'mod+y'], handler: turn('redo') },
      }),
    ],
  });
