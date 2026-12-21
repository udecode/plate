import { definePlugin } from '../core';
import {
  buildRemapRecordSteps,
  planProposedDeleteOps,
  resolveProposedInsertTarget,
  seedNextSuggestionId,
  stepAffectsPositions,
} from './remap';

/** Opt-in plugin exposing authored suggestion remapping and proposed-edit planning helpers on `editor.api.authoredRemap`. */
export const AuthoredRemapPlugin =
  /*#__PURE__*/
  definePlugin({
    api: () => ({
      buildRemapRecordSteps,
      planProposedDeleteOps,
      resolveProposedInsertTarget,
      seedNextSuggestionId,
      stepAffectsPositions,
    }),
    key: 'authoredRemap',
  });
