import { createEditorApi } from '../framework/editor-api';
import { definePlugin } from './define-plugin';
import { createPluginRuntime } from './editor-plugins';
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
        createPluginRuntime,
        normalizeInitialRecords,
        resolveCommitTags,
        validateCommitSchemaSteps,
      }),
    }))();
