import {
  authored,
  authoredRecords,
  type AuthoredPlugin as NativeAuthoredPlugin,
} from 'plitejs/authored';

import { definePlugin } from '../core';
import {
  peekEditorAuthor,
  readEditorAuthor,
} from '../lib/editor/editorUser.internal';
import type { InternalBasePluginRuntimeExtension } from '../lib/plugin/BasePlugin';
import type { InternalPluginDefinitionOf } from '../lib/plugin/pluginDefinitionLookup.internal';
import { suggestionColorOf } from './suggestionColorOf';

const joinUnique = (values: readonly string[]) =>
  [...new Set(values)].join(' ');

const BaseAuthoredPlugin = definePlugin('authored', {
  dependencies: [authoredRecords],
});

const NATIVE_AUTHORED_PLUGIN = authored({ authorId: readEditorAuthor });

// The package declaration build cannot print the inferred `.extend()` type,
// which inlines Plite's private plugin brand (TS4094), so this annotation names
// its parts. Delete it once that build passes without it.
const AuthoredRuntimePlugin: InternalBasePluginRuntimeExtension<
  typeof BaseAuthoredPlugin,
  InternalPluginDefinitionOf<typeof BaseAuthoredPlugin>,
  NativeAuthoredPlugin
> = BaseAuthoredPlugin.extend(NATIVE_AUTHORED_PLUGIN);

/**
 * Suggestions attributed to the author the writing view names with
 * `createEditorView(editor, { authorId })`, else to the editor's user, or to
 * the local user when the editor has no `userId`. Also paints each node's
 * pending authored changes as `data-editor-authored-*` attributes.
 */
export const AuthoredPlugin = AuthoredRuntimePlugin.extend({
  inject: {
    nodeProps: {
      nodeKey: 'authored',
      textScope: 'nodeKey',
      transformProps: ({ editor, element, nodeValue, text }) => {
        if (!nodeValue) return {};

        const { read } = editor.plugin(AuthoredRuntimePlugin);
        const review = read.reviewOf(element ?? text);
        const { marks } = review;

        if (marks.length === 0) return {};

        // The youngest claim paints its author's color and its card opens,
        // so text typed inside another's insertion shows its own card.
        const youngest = marks.reduce((left, right) =>
          right.at > left.at ||
          (right.at === left.at && right.change > left.change)
            ? right
            : left
        );
        const cards = [youngest, ...marks].flatMap(
          (mark) => read.groupOf(mark.change)?.id ?? []
        );
        const urlBefore =
          element &&
          marks.some((mark) => mark.kind === 'format' && mark.key === 'url') &&
          typeof review.accepted.url === 'string'
            ? review.accepted.url
            : undefined;
        const urlAfter =
          element && typeof element.url === 'string' ? element.url : undefined;
        const urlDiff =
          urlBefore !== undefined &&
          urlAfter !== undefined &&
          urlBefore !== urlAfter
            ? {
                'data-editor-authored-url-after': urlAfter,
                'data-editor-authored-url-before': urlBefore,
                title: `${urlBefore} → ${urlAfter}`,
              }
            : {};

        return {
          'data-editor-authored-color': String(
            suggestionColorOf(youngest.author, {
              userId: peekEditorAuthor(editor),
            })
          ),
          'data-editor-authored-groups': joinUnique(cards),
          'data-editor-authored-author': joinUnique(
            marks.map((mark) => mark.author)
          ),
          'data-editor-authored-change': joinUnique(
            marks.map((mark) => mark.change)
          ),
          'data-editor-authored-kind': joinUnique(
            marks.flatMap((mark) =>
              'move' in mark && mark.move !== undefined
                ? [mark.kind, mark.kind === 'delete' ? 'moveFrom' : 'moveTo']
                : [mark.kind]
            )
          ),
          ...urlDiff,
        };
      },
    },
  },
});
