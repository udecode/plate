import {
  correctionFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  lifecycleFacet,
  provide,
  recordDelete,
  recordSetSchema,
  renderStaticFacet,
  schemaFacet,
} from '../core';
import { projectionFacet } from '../core/projection';
import {
  followInkCommit,
  followInkEdit,
  startInkEdit,
} from './lib/inkLifecycle.internal';
import { projectInkDocument } from './lib/inkProjection.internal';
import {
  COPIES,
  DIGITIZED,
  inkViewStore,
  MARKS,
  namedCopies,
  PLACES,
  recordIds,
  ROUNDS,
} from './lib/inkStore.internal';

export * from './api';
export type * from './types';

/** Headless plugin that keeps pen marks on document text and media, and keeps them with their words. */
export const InkPlugin = definePlugin({
  build: () => [
    provide(schemaFacet, ({ nodes }) => {
      nodes.set('ink', { pluginKey: 'ink', type: 'ink', void: true });
    }),
    recordSetSchema(
      {
        names: [COPIES, DIGITIZED, MARKS, PLACES, ROUNDS],
        // Strokes of the older ink block have a set for each block.
        prefixes: ['ink:'],
      },
      'ink'
    ),
    provide(domElementSpecFacet, {
      renderer: () =>
        draw({
          attrs: {
            'data-foreign-surface': 'foreign-widget',
            'data-void': 'true',
          },
          tag: 'div',
        }),
      type: 'ink',
    }),
    provide(renderStaticFacet, {
      options: {},
      render: () => '<figure data-ink-canvas="true"></figure>',
      type: 'ink',
    }),
    inkViewStore(),
    provide(projectionFacet, projectInkDocument),
    provide(
      correctionFacet,
      { check: followInkEdit, id: 'ink-follow', scope: 'document', type: '*' },
      // Ink follows what the other rules leave.
      { precedence: 'lowest' }
    ),
    provide(lifecycleFacet, {
      before: startInkEdit,
      key: 'ink',
      mount: ({ editor }) => {
        if (editor.readOnly) return;
        const marks = new Set(recordIds(editor, MARKS));
        const named = namedCopies(editor);
        const unused = [
          ...recordIds(editor, COPIES).flatMap((id) =>
            named.has(id) ? [] : [[COPIES, id] as const]
          ),
          ...([DIGITIZED, PLACES] as const).flatMap((set) =>
            recordIds(editor, set).flatMap((id) =>
              marks.has(id) ? [] : [[set, id] as const]
            )
          ),
        ];
        if (unused.length === 0) return;
        editor.update(
          (tx) => {
            for (const [set, id] of unused) recordDelete(tx, set, id);
          },
          { save: false, tags: ['ink:init'] }
        );
      },
      onCommit: ({ editor, receipt }) => followInkCommit(editor, receipt),
    }),
  ],
  key: 'ink',
});
