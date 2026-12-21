import { definePlugin, type Descendant, type DocumentValue } from '../core';
import {
  projectAuthoredNodes,
  projectDocumentAuthored,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from './projection';

/** Opt-in plugin exposing pure authored projection and suggestion-reading helpers on `editor.api.authoredProjection`. */
export const AuthoredProjectionPlugin =
  /*#__PURE__*/
  definePlugin({
    api: ({ editor }) => ({
      projectDocument: (
        mode: 'accepted' | 'proposed',
        value: DocumentValue = editor.read.value(),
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
          editor.read.value()
        ),
        targetRoot?: string
      ) => projectAuthoredNodes(nodes, suggestions, mode, targetRoot),
      readSuggestions: (value: DocumentValue = editor.read.value()) =>
        readSuggestionsFromValue(value),
    }),
    key: 'authoredProjection',
  });
