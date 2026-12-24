import { buildSurfaceIO } from './clipboard';
import { InsertBreak, InsertText } from './commands';
import type { EditorSurfaceRuntime } from './commit-pipeline';
import { definePlugin } from './define-plugin';
import { createEditorApi } from './editor-api';
import { createEditorRead } from './editor-read';
import {
  buildCommitSummary,
  collectDirtyStateKeys,
  resolveCommitTags,
} from './editor-update';
import { inputSurfaces } from './input-surfaces';
import {
  normalizeInitialRecordsRich,
  validateCommitSchemaStepsRich,
} from './plugins-rich';

/** Installs the standard commands, document queries and clipboard API on a headless kit. */
export const StandardSurfacesPlugin =
  /*#__PURE__*/
  (() =>
    definePlugin({
      key: '__standardSurfaces',
      surfaces: inputSurfaces(createEditorRead, createEditorApi, {
        buildCommitSummary,
        collectDirtyStateKeys,
        getClipboard: (rt: EditorSurfaceRuntime) =>
          buildSurfaceIO(rt).clipboard,
        InsertBreak,
        InsertText,
        normalizeInitialRecords: normalizeInitialRecordsRich,
        resolveCommitTags,
        validateCommitSchemaSteps: validateCommitSchemaStepsRich,
      }),
    }))();
