import React from 'react';

import type { AuthoredProjectionDiagnostic } from '../authored';
import {
  cloneEditorJsonValue,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  projectEditorView,
  type RuntimePluginReference,
} from '../facade';
import { getCompiledPlatePlugin } from '../internal/plugin/compilePlateModel';
import {
  assertDetachedPlugins,
  assertOptionsObject,
  isLiveEditor,
  resolveFormatProjection,
} from '../internal/plugin/conversionLaws';
import { getPlateRuntimeOwner } from '../internal/plugin/plateRuntime';
import type {
  BasePluginInput,
  Editor,
  EditorApplicationSchema,
  EditorReference,
} from '../lib';
import {
  buildEditor,
  projectPlateFormatDocument,
} from '../lib/editor/withPlite';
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
  /** Overlay live ink annotation SVGs directly onto matching blocks (with fallback section for unmatched blocks) when `BaseInkPlugin` is installed. Defaults to `false`. */
  includeInk?: boolean;
  /** Rejected when rendering from a live editor. Pass a detached document first instead. */
  plugins?: never;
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
  /** Rejected when rendering from a live editor. Pass a detached document first instead. */
  schema?: never;
};

/** Options for detached `renderStaticHtml(document, options)` without a live editor. */
export type RenderStaticHtmlDocumentOptions<
  T extends EditorStaticProps = EditorStaticProps,
> = Omit<RenderStaticHtmlOptions<T>, 'document' | 'plugins' | 'schema'> &
  Readonly<{
    document?: undefined;
    /** Plugins whose schema, components and slots compile this static render. */
    plugins: readonly RuntimePluginReference[];
    /** Optional application schema override matching the stored document. */
    schema?: EditorApplicationSchema;
  }>;

const FORBIDDEN_APPEARANCE_KEYS = [
  'document',
  'editor',
  'fragment',
  'inertRemoteMedia',
  'presentation',
] as const;

const createDetachedStaticOwner = (
  document: EditorDocumentValue,
  plugins: readonly RuntimePluginReference[],
  schema: EditorApplicationSchema | undefined
): Readonly<{ document: EditorDocumentValue; editor: Editor }> => {
  const schemaOption = schema === undefined ? {} : { schema };
  let ownedDocument: EditorDocumentValue | undefined;
  const editor = buildEditor(
    {
      initialValue: ({ editor: candidate }) => {
        const schemaApi: EditorStateSchemaApi = candidate.read.schema;

        schemaApi.assertDocument(document);
        ownedDocument = cloneEditorJsonValue(document);

        return {
          document: ownedDocument,
          schema: schemaApi.identity(),
        };
      },
      plugins,
      ...schemaOption,
    },
    true
  );

  return {
    document: ownedDocument ?? editor.read.value(),
    editor,
  };
};

/**
 * Render one captured document through the editor's components, or through
 * `presentation` when given. Accepts either a live editor or a detached
 * `EditorDocumentValue` paired with `{ plugins, schema? }`.
 */
export function renderStaticHtml<
  T extends EditorStaticProps = EditorStaticProps,
>(
  editor: EditorReference,
  options?: RenderStaticHtmlOptions<T>
): Promise<StaticHtmlResult>;
export function renderStaticHtml<
  T extends EditorStaticProps = EditorStaticProps,
>(
  document: EditorDocumentValue,
  options: RenderStaticHtmlDocumentOptions<T>
): Promise<StaticHtmlResult>;
export async function renderStaticHtml<
  T extends EditorStaticProps = EditorStaticProps,
>(
  target: EditorDocumentValue | EditorReference,
  rawOptions?: RenderStaticHtmlDocumentOptions<T> | RenderStaticHtmlOptions<T>
): Promise<StaticHtmlResult> {
  const live = isLiveEditor(target);

  if (live) {
    assertOptionsObject('Static HTML', rawOptions, true);
    const liveOptions = (rawOptions ?? {}) as Readonly<{
      plugins?: unknown;
      schema?: unknown;
    }>;

    if (liveOptions.plugins !== undefined || liveOptions.schema !== undefined) {
      throw new TypeError(
        'Static HTML with a live editor cannot include "plugins" or "schema". Pass a detached document as the first argument instead.'
      );
    }
  } else {
    if (
      typeof target !== 'object' ||
      target === null ||
      Array.isArray(target)
    ) {
      throw new TypeError(
        'Static HTML requires a live editor or a document object.'
      );
    }
    assertDetachedPlugins('Static HTML', rawOptions);
    if (
      (rawOptions as Readonly<{ document?: unknown }>).document !== undefined
    ) {
      throw new TypeError(
        'Static HTML detached render cannot include "document" in options. Pass the document as the first argument to renderStaticHtml.'
      );
    }
  }

  const options:
    | RenderStaticHtmlDocumentOptions<T>
    | RenderStaticHtmlOptions<T> = rawOptions ?? {};

  const {
    component: Component = EditorStatic as React.ComponentType<T>,
    document: documentOption,
    includeInk = false,
    presentation,
    projection: rawProjection,
    props: rawProps,
  } = options as RenderStaticHtmlOptions<T>;
  const projection = resolveFormatProjection(rawProjection);

  if (
    rawProps !== undefined &&
    (typeof rawProps !== 'object' ||
      rawProps === null ||
      Array.isArray(rawProps))
  ) {
    throw new TypeError('Static HTML props must be an object.');
  }
  if (presentation !== undefined && !Array.isArray(presentation)) {
    throw new TypeError('Static HTML presentation must be a plugin array.');
  }

  const appearance = (rawProps ? { ...rawProps } : {}) as Record<
    string,
    unknown
  >;

  for (const key of FORBIDDEN_APPEARANCE_KEYS) {
    if (appearance[key] !== undefined) {
      throw new TypeError(
        key === 'editor'
          ? 'Static HTML props cannot include "editor". Pass the editor as the first argument to renderStaticHtml.'
          : key === 'document'
            ? live
              ? 'Static HTML props cannot include "document". Pass "document" as a top-level renderStaticHtml option.'
              : 'Static HTML props cannot include "document". Pass the document as the first argument to renderStaticHtml.'
            : key === 'presentation'
              ? 'Static HTML props cannot include "presentation". Pass "presentation" as a top-level renderStaticHtml option.'
              : `Static HTML props cannot include "${key}". "${key}" is an EditorStatic preview prop, not a renderStaticHtml option.`
      );
    }
  }

  const hasExplicitDocument = live && documentOption !== undefined;
  let detachedEditor: Editor | undefined;
  let plateEditor: Editor;
  let sourceDocument: EditorDocumentValue;

  if (live) {
    plateEditor = target;
    sourceDocument = hasExplicitDocument ? documentOption : target.read.value();
  } else {
    const detachedOptions = options as RenderStaticHtmlDocumentOptions<T>;
    const detached = createDetachedStaticOwner(
      target as EditorDocumentValue,
      [...detachedOptions.plugins],
      detachedOptions.schema
    );

    detachedEditor = detached.editor;
    plateEditor = detached.editor;
    sourceDocument = detached.document;
  }

  try {
    const projected = projectPlateFormatDocument(
      plateEditor,
      sourceDocument,
      projection,
      !hasExplicitDocument
    );
    const renderEditor = projectEditorView(getPlateRuntimeOwner(plateEditor), {
      document: projected.document,
    });

    if (projection === 'proposed') {
      recordStaticPendingMedia(plateEditor, sourceDocument, renderEditor);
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
    let outputHtml = html;

    if (includeInk) {
      const compiledInk = getCompiledPlatePlugin(renderEditor, 'ink');

      if (compiledInk) {
        const portal = renderEditor.plugin(compiledInk) as Readonly<{
          installed?: boolean;
          read?: Readonly<{
            documentSvg?: () => string | null;
            overlayStaticHtml?: (inputHtml: string) => string;
          }>;
        }>;

        if (portal.installed) {
          if (portal.read?.overlayStaticHtml) {
            outputHtml = portal.read.overlayStaticHtml(outputHtml);
          } else {
            const inkHtml = portal.read?.documentSvg?.() ?? null;

            if (inkHtml) {
              outputHtml = `${outputHtml}${inkHtml}`;
            }
          }
        }
      }
    }

    return Object.freeze({
      data: outputHtml,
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
  } finally {
    detachedEditor?.destroy();
  }
}
