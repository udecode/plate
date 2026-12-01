import React from 'react';

import type { AuthoredProjectionDiagnostic } from '../authored';
import { type EditorDocumentValue, projectEditorView } from '../facade';
import {
  assertOptionsObject,
  resolveFormatProjection,
} from '../internal/plugin/conversionLaws';
import { getPlateRuntimeOwner } from '../internal/plugin/plateRuntime';
import type { BasePluginInput, Editor, EditorReference } from '../lib';
import { projectPlateFormatDocument } from '../lib/editor/withPlite';
import {
  EditorStatic,
  type EditorStaticProps,
} from './components/EditorStatic';
import { loadStaticRenderer } from './internal/loadStaticRenderer';
import { recordStaticPendingMedia } from './internal/staticPendingMedia.internal';
import { bindStaticPresentation } from './internal/staticPresentation';

export type StaticHtmlDiagnostic =
  | AuthoredProjectionDiagnostic
  | Readonly<{
      code: 'missing-static-presentation';
      message: string;
      /**
       * Name of the plugin whose element, mark or slot drawing the
       * presentation lacked.
       */
      plugin: string;
      severity: 'warning';
    }>;

export type StaticHtmlResult = Readonly<{
  data: string;
  diagnostics: readonly StaticHtmlDiagnostic[];
}>;

export type RenderStaticHtmlOptions<
  T extends EditorStaticProps = EditorStaticProps,
> = {
  /** Component used to render the captured document. */
  component?: React.ComponentType<T>;
  /** Complete document to render. Defaults to the editor's current document. */
  document?: EditorDocumentValue;
  /**
   * Static plugins that draw the render, such as the app's static kit. Each
   * element component, mark component and `wrapNode`, `wrapNodeChildren` or
   * `afterNodeChildren` function an installed plugin declares is drawn by the
   * plugin of the same name here, unless the installed plugin's `editOnly`
   * leaves it out. Decoration sources with `decorate.static !== false` are
   * also filtered by plugin name to peers present here while running the
   * editor's activated `read`. The editor keeps the document and every other plugin
   * setting. A drawing this list lacks is left out, so the content renders
   * plainly, and adds a `missing-static-presentation` diagnostic; an installed
   * tag name, such as `component: 'p'`, stays instead. `afterNodeChildren`
   * draws from this list on an element no installed plugin renders too, and an
   * installed `afterNodeChildren` component, `React.memo` included, with no
   * function here is reported missing. A drawing reads plugin state through its
   * `editor` prop. This list compiles without activating its plugins, so a
   * drawing created in a `configure((ctx) => ...)` callback is unsupported:
   * calling a context getter, or a kept `store`, `read` or `update`, while
   * drawing throws; a plain value the callback copied out, such as a
   * destructured `plugin` or `name`, keeps this list's own configuration; and
   * `ctx.editor` reads return an empty document or throw. Pass a stable array:
   * each new array is compiled again.
   */
  presentation?: readonly BasePluginInput[];
  /**
   * Version of an authored document to export. `accepted` drops pending changes
   * and `proposed` applies them as plain content. Either choice adds an
   * `authored-lossy-projection` warning while changes are pending. Required
   * when pending changes exist; omitting it then throws a `TypeError`. A
   * document with no pending changes renders as-is when `projection` is
   * omitted. Any other value throws a `TypeError`.
   */
  projection?: 'accepted' | 'proposed';
  /**
   * Appearance props passed to the static editor component, such as `style`.
   * Pass the editor as the first argument and `document` or `presentation` as
   * top-level options.
   */
  props?: Partial<
    Omit<
      T,
      'document' | 'editor' | 'fragment' | 'inertRemoteMedia' | 'presentation'
    >
  > & {
    document?: never;
    editor?: never;
    fragment?: never;
    inertRemoteMedia?: never;
    presentation?: never;
  };
};

/**
 * Render one captured document through the editor's components, or through
 * `presentation` when given.
 */
export const renderStaticHtml = async <
  T extends EditorStaticProps = EditorStaticProps,
>(
  editor: EditorReference,
  options: RenderStaticHtmlOptions<T> = {}
): Promise<StaticHtmlResult> => {
  assertOptionsObject('Static HTML', options, true);
  const {
    component: Component = EditorStatic as React.ComponentType<T>,
    document: documentOption,
    presentation,
    projection: rawProjection,
    props = {},
  } = options;
  const projection = resolveFormatProjection(rawProjection);
  const appearance = { ...props } as Record<string, unknown>;

  for (const key of [
    'document',
    'editor',
    'fragment',
    'inertRemoteMedia',
    'presentation',
  ] as const) {
    if (appearance[key] !== undefined) {
      throw new TypeError(
        key === 'editor'
          ? 'Static HTML props cannot include "editor". Pass the editor as the first argument to renderStaticHtml.'
          : key === 'document' || key === 'presentation'
            ? `Static HTML props cannot include "${key}". Pass "${key}" as a top-level renderStaticHtml option.`
            : `Static HTML props cannot include "${key}". "${key}" is an EditorStatic preview prop, not a renderStaticHtml option.`
      );
    }
  }
  const plateEditor = editor as unknown as Editor;
  const document = documentOption ?? plateEditor.read.value();
  const projected = projectPlateFormatDocument(
    plateEditor,
    document,
    projection
  );
  const renderEditor = projectEditorView(getPlateRuntimeOwner(plateEditor), {
    document: projected.document,
  });

  if (projection === 'proposed') {
    recordStaticPendingMedia(plateEditor, document, renderEditor);
  }

  const missing = bindStaticPresentation(renderEditor, {
    plugins: presentation,
  });
  const { renderToStaticMarkup } = await loadStaticRenderer();
  const html = renderToStaticMarkup(
    React.createElement(Component as React.ComponentType<EditorStaticProps>, {
      ...appearance,
      editor: renderEditor,
    })
  );

  return Object.freeze({
    data: html,
    diagnostics: Object.freeze([
      ...projected.diagnostics,
      ...Array.from(missing.keys(), (plugin) =>
        Object.freeze({
          code: 'missing-static-presentation' as const,
          message: `Plugin "${plugin}" has no drawing in the presentation, so its content was drawn without it.`,
          plugin,
          severity: 'warning' as const,
        })
      ),
    ]),
  });
};
