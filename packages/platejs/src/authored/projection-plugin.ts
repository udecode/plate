import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  valueGet,
} from '../core';
import {
  projectAuthoredNodes,
  projectDocumentAuthored,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from './projection';

/** Opt-in plugin exposing pure authored projection and suggestion-reading helpers on `AuthoredProjectionPlugin`. */
export const AuthoredProjectionPlugin =
  /*#__PURE__*/
  definePlugin({
    api: ({ editor }) => ({
      projectDocument: (
        mode: 'accepted' | 'proposed',
        value: DocumentValue = valueGet(editor),
        strict?: boolean
      ) =>
        projectDocumentAuthored(
          value,
          readSuggestionsFromValue(value),
          mode,
          strict
        ),
      projectNodes: (
        nodes: readonly Descendant[],
        mode: 'accepted' | 'proposed',
        suggestions: readonly SuggestionRecord[] = readSuggestionsFromValue(
          valueGet(editor)
        ),
        targetRoot?: string
      ) => projectAuthoredNodes(nodes, suggestions, mode, targetRoot),
      readSuggestions: (value: DocumentValue = valueGet(editor)) =>
        readSuggestionsFromValue(value),
    }),
    key: 'authoredProjection',
  });
