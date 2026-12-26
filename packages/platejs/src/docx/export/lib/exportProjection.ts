import {
  type Editor,
  getPluginStore,
  hasPlugin,
  type Range,
  valueGet,
} from '../../../core';
import type { TableWidthState } from '../../internal/listAndTableHelpers.internal';
import type { readDocumentPageSettings } from '../../internal/pageLayout';
import {
  type CompiledEditorSchema,
  createDocxView,
  type EditorStateSchemaApi,
  getCompiledPlateModel,
  getPlateRuntime,
  isDocumentView,
  type NativeAuthoredDocumentCapability,
  projectPlateFormatDocument,
  readAuthoredView,
} from '../../internal/plateAdapter.internal';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { safeProjectRange } from './exportCommentRange.internal';
import type {
  CapturedExportSnapshot,
  DocxExportOptions,
  ExportCapture,
} from './exportTypes';
import { createReviewProjection } from './reviewProjection';

const getCompiledElementType = (
  editor: Editor,
  pluginName: string
): string | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins[pluginName];

  if (!plugin || plugin.enabled === false) return undefined;

  return (
    getCompiledPlateModel(editor).bindings.find(
      (binding) => binding.name === pluginName
    )?.elementType ?? undefined
  );
};

const getTableWidthState = (
  editor: Editor,
  detached: boolean
): TableWidthState | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins.table;

  if (!plugin || plugin.enabled === false) return undefined;
  if (!detached && hasPlugin(editor, 'table')) {
    const state = getPluginStore<{
      defaultTableWidth?: number | null;
      minColumnWidth?: number;
    }>(editor, 'table').get();
    if (state) {
      return {
        defaultTableWidth:
          typeof state.defaultTableWidth === 'number' ||
          state.defaultTableWidth === null
            ? state.defaultTableWidth
            : null,
        minColumnWidth:
          typeof state.minColumnWidth === 'number' && state.minColumnWidth > 0
            ? state.minColumnWidth
            : 48,
      };
    }
  }
  const initial = plugin.initialState as Partial<TableWidthState> | undefined;

  return {
    defaultTableWidth:
      typeof initial?.defaultTableWidth === 'number' ||
      initial?.defaultTableWidth === null
        ? initial.defaultTableWidth
        : null,
    minColumnWidth:
      typeof initial?.minColumnWidth === 'number' ? initial.minColumnWidth : 48,
  };
};

export const captureExportSnapshot = (
  editor: Editor,
  projection: DocxExportOptions['projection']
): CapturedExportSnapshot => {
  const storedEditor =
    !isDocumentView(editor) && readAuthoredView(editor)?.preview !== undefined
      ? createDocxView(editor, {
          authored: { intent: 'edit' },
          readOnly: true,
        })
      : editor;
  const stored = valueGet(storedEditor);

  if (projection === 'review') {
    return Object.freeze({
      diagnostics: Object.freeze([]),
      document: stored,
      stored,
    });
  }

  const projected = projectPlateFormatDocument(editor, stored, projection);

  return Object.freeze({
    diagnostics: projected.diagnostics,
    document: projected.document,
    stored,
  });
};

const mapCommentRanges = (
  comments: readonly DocxComment[],
  project: (range: Range) => Range | null
) =>
  Object.freeze(
    comments.map((comment) => {
      if (!comment.target) return comment;
      const range = project(comment.target.range);

      return Object.freeze({
        ...comment,
        target: range ? Object.freeze({ range }) : null,
      });
    })
  );

export const remapPageSettingsForProjection = (
  pageSettings: ReturnType<typeof readDocumentPageSettings>,
  locationMap: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  > | null,
  storedMainCount: number,
  projectedMainCount: number
): ReturnType<typeof readDocumentPageSettings> => {
  if (
    !pageSettings?.sections ||
    pageSettings.sections.length < 2 ||
    !locationMap
  ) {
    return pageSettings;
  }

  const mainMap = locationMap('main');
  const remappedSections = pageSettings.sections.map((section, idx) => {
    const isLast = idx === (pageSettings.sections?.length ?? 0) - 1;

    if (isLast || section.afterBlockIndex === undefined) return section;
    const bounded = Math.min(
      Math.max(0, section.afterBlockIndex),
      Math.max(0, storedMainCount - 1)
    );
    let mappedBlockIdx = -1;

    for (let i = bounded; i >= 0; i -= 1) {
      try {
        const mappedPath = mainMap.path([i]);

        if (mappedPath && mappedPath[0] !== undefined) {
          mappedBlockIdx = mappedPath[0];
          break;
        }
      } catch {
        // Out of bounds block index; scan earlier blocks.
      }
    }

    if (mappedBlockIdx < 0) {
      return {
        ...section,
        afterBlockIndex: -1,
      };
    }

    return {
      ...section,
      afterBlockIndex: Math.min(
        mappedBlockIdx,
        Math.max(0, projectedMainCount - 1)
      ),
    };
  });

  return {
    ...pageSettings,
    sections: remappedSections,
  };
};

export const captureExportFromSnapshot = (
  editor: Editor,
  snapshot: CapturedExportSnapshot,
  projection: DocxExportOptions['projection'],
  comments: readonly DocxComment[],
  {
    authored,
    compiledSchema,
    detached,
    resolveAuthor,
    schema,
  }: Readonly<{
    authored: NativeAuthoredDocumentCapability | undefined;
    compiledSchema: CompiledEditorSchema;
    detached: boolean;
    resolveAuthor: (userId: string) => string;
    schema: EditorStateSchemaApi;
  }>
): ExportCapture => {
  if (projection === 'review') {
    const review = createReviewProjection(
      {
        resolveAuthor,
        ...(authored
          ? {
              reviewOf: (node: unknown) =>
                authored.reviewOf(snapshot.stored, node, compiledSchema),
            }
          : {}),
        schema,
        tableType: getCompiledElementType(editor, 'table'),
        tableWidthState: getTableWidthState(editor, detached),
      },
      snapshot.stored
    );

    return Object.freeze({
      comments,
      diagnostics: Object.freeze([]),
      document: review.document,
      review,
      snapshot,
    });
  }
  const projected: DocxComment[] = [];
  const diagnostics: DocxDiagnostic[] = [];
  const locationMapForRoot =
    snapshot.stored !== snapshot.document && authored
      ? authored.projectLocationMap(
          snapshot.stored,
          snapshot.document,
          projection,
          compiledSchema
        )
      : null;

  mapCommentRanges(comments, (range) =>
    locationMapForRoot
      ? safeProjectRange(locationMapForRoot, snapshot.stored, projection, range)
      : range
  ).forEach((comment, index) => {
    // Like deciding a suggestion in Word, a projection drops a comment when
    // none of the content it annotates survives.
    if (comment.target === null && comments[index]?.target) {
      diagnostics.push({
        code: 'authored-lossy-projection',
        message: `The ${projection} projection omits comment ${comment.id} because it excludes all of the annotated content.`,
        severity: 'warning',
      });
    } else {
      projected.push(comment);
    }
  });

  return Object.freeze({
    comments: Object.freeze(projected),
    diagnostics: Object.freeze(diagnostics),
    document: snapshot.document,
    locationMapForRoot,
    review: undefined,
    snapshot,
  });
};
