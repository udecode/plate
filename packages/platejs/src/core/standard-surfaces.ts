import { definePlugin } from './define-plugin';
import { createEditorApi } from './editor-api';
import { createEditorRead } from './editor-read';
import {
  buildCommitSummary,
  collectDirtyStateKeys,
  normalizeInitialRecords,
  resolveCommitTags,
  validateCommitSchemaSteps,
} from './editor-update';
import { inputSurfaces } from './input-surfaces';

/** Installs the standard commands, document queries and clipboard API on a headless kit. */
export const StandardSurfacesPlugin =
  /*#__PURE__*/
  (() =>
    definePlugin({
      key: '__standardSurfaces',
      surfaces: inputSurfaces(createEditorRead, createEditorApi, {
        buildCommitSummary,
        collectDirtyStateKeys,
        normalizeInitialRecords,
        resolveCommitTags,
        validateCommitSchemaSteps,
      }),
    }))();
