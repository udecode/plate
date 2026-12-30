/** @jsxRuntime automatic */
import {
  AuthoredPlugin,
  authoredSetView,
  authoredView,
  authoredWidget,
  suggestionAttributes,
} from '../../../authored';
import {
  isReading,
  showsProjection,
  viewStoreOf,
} from '../../../authored/reading';
import { provide } from '../../../core/facet';
import { definePlugin } from '../../../core/plugin';
import { domEvents, viewFacet } from '../../../dom/facets';
import { widgetView } from '../../../react/elements';
import type { WidgetProps } from '../../../react/plate-view';
import { usePluginStore } from '../../../react/selectors';

/** Content of a suggestion that is not in the text around it: removed text, or text that waits to go in. */
export function SuggestionWidget({ editor, widget }: WidgetProps) {
  usePluginStore(AuthoredPlugin, 'activeId');
  const found = authoredWidget(editor, widget);
  if (!found) return null;
  const { change, part, html } = found;
  const Tag = part.kind === 'delete' ? 'del' : 'ins';
  return (
    <Tag
      {...suggestionAttributes(editor, change, part.kind)}
      // oxlint-disable-next-line react/no-danger -- `toHTML` escapes the text and leaves out what could run code.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** Draws suggestions in React views, and makes the one that is clicked the active one. */
export const AuthoredReactPlugin = definePlugin({
  key: 'authoredReact',
  requires: [AuthoredPlugin],
  build: () => [
    widgetView({ name: AuthoredPlugin.key, component: SuggestionWidget }),
    provide(viewFacet, ({ editor }) => {
      const check = () => {
        if (showsProjection(editor) && !isReading(editor)) {
          throw new Error(
            'This view cannot show suggestions in its text. Give it authoredEditor(editor).'
          );
        }
      };
      check();
      return viewStoreOf(editor).subscribe(check);
    }),
    domEvents({
      click({ editor, event }) {
        const { target } = event;
        const el =
          target instanceof Element
            ? target.closest('[data-suggestion]')
            : null;
        const id = el?.getAttribute('data-suggestion') ?? null;
        const { activeId, mode } = authoredView(editor);
        // A view of the active suggestion alone keeps it, wherever the reader clicks.
        if (id !== activeId && (id !== null || mode !== 'active')) {
          authoredSetView(editor, { activeId: id });
        }
      },
    }),
  ],
});
