import { createEditorApi } from '../framework/editor-api';
import { createEditorRead } from './editor-read';
import { inputSurfaces } from './input-surfaces';
import { definePlugin } from './plugins';

/** Installs the standard commands, document queries and clipboard API on a headless kit. */
export const StandardSurfacesPlugin =
  /*#__PURE__*/
  definePlugin({
    key: '__standardSurfaces',
    surfaces: inputSurfaces(createEditorRead, createEditorApi),
  });
