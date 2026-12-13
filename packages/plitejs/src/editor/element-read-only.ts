import { getEditorDocumentValue } from '../core/document-revisions';
import {
  withEditorRootChildren,
  withEditorUpdateRootScope,
} from '../core/draft-selection';
import { getEditorSchema } from '../core/editor-runtime';
import { getCompiledEditorSchemaFromApi } from '../core/editor-schema';
import {
  above as editorAbove,
  isElementReadOnly as editorIsElementReadOnly,
  isInline as editorIsInline,
  parent as editorParent,
  point as editorPoint,
} from '../core/editor-static-api';
import { resolveGridSelectionInValue } from '../core/grid-selection';
import {
  hasReadOnlyAncestorOrOwner,
  hasReadOnlyOwnerRoot,
  schemaHasReadOnlyElement,
} from '../core/non-writable';
import { getEditorUpdateRoot } from '../core/owner-store';
import { getSelectionRanges } from '../core/selection-protocol';
import type { AnyEditor, EditorStaticApi, RootKey } from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import type { GridCellSelection, NodeSelection } from '../interfaces/selection';
import { getLocationRoot, stripLocationRoots } from '../internal/root-location';

export const elementReadOnly: EditorStaticApi['elementReadOnly'] = (
  editor,
  options = {}
) =>
  editorAbove(editor, {
    ...options,
    match: (n): n is Element =>
      NodeApi.isElement(n) && editorIsElementReadOnly(editor, n),
  });

const isReadOnlyGridCellOrRow = (editor: AnyEditor, element: Element) => {
  const structure = getCompiledEditorSchemaFromApi(
    getEditorSchema(editor)
  )?.elements.byType.get(element.type)?.structure;

  return (
    structure?.kind === 'grid' &&
    (structure.role === 'cell' || structure.role === 'row')
  );
};

const hasPartialReadOnlyBlockEdge = (
  editor: AnyEditor,
  edge: Point,
  side: 'end' | 'start'
) => {
  const readOnly = elementReadOnly(editor, { at: edge, mode: 'highest' });

  if (!readOnly) return false;

  const [element, path] = readOnly;
  const schema = getEditorSchema(editor);

  if (
    schema.isInline(element) ||
    schema.isVoid(element) ||
    isReadOnlyGridCellOrRow(editor, element)
  ) {
    return false;
  }

  const blockStart = editorPoint(editor, path, { edge: 'start' });

  if (side === 'start') {
    return !PointApi.equals(edge, blockStart);
  }

  const blockEnd = editorPoint(editor, path, { edge: 'end' });

  return !PointApi.equals(edge, blockStart) && !PointApi.equals(edge, blockEnd);
};

const refusesReadOnlyWriteInCurrentRoot = (
  editor: AnyEditor,
  at: Point | Range
) => {
  if (hasEdgeInReadOnlyInline(editor, at)) return true;

  const readOnly = elementReadOnly(editor, { at, mode: 'highest' });

  if (!readOnly) {
    if (RangeApi.isRange(at) && RangeApi.isExpanded(at)) {
      const [start, end] = RangeApi.edges(at);

      return (
        hasPartialReadOnlyBlockEdge(editor, start, 'start') ||
        hasPartialReadOnlyBlockEdge(editor, end, 'end')
      );
    }

    return false;
  }

  if (RangeApi.isRange(at) && RangeApi.isExpanded(at)) {
    if (
      editorIsInline(editor, readOnly[0]) ||
      isReadOnlyGridCellOrRow(editor, readOnly[0])
    ) {
      return true;
    }

    const [start, end] = RangeApi.edges(at);
    const blockStart = editorPoint(editor, readOnly[1], { edge: 'start' });
    const blockEnd = editorPoint(editor, readOnly[1], { edge: 'end' });

    return !(
      start.offset === blockStart.offset &&
      PathApi.equals(start.path, blockStart.path) &&
      end.offset === blockEnd.offset &&
      PathApi.equals(end.path, blockEnd.path)
    );
  }

  return true;
};

export const refusesReadOnlyWrite = (
  editor: AnyEditor,
  at: Point | Range
): boolean => {
  if (!schemaHasReadOnlyElement(editor)) return false;

  if (
    RangeApi.isRange(at) &&
    at.anchor.root !== undefined &&
    at.focus.root !== undefined &&
    at.anchor.root !== at.focus.root
  ) {
    return (
      refusesReadOnlyWrite(editor, at.anchor) ||
      refusesReadOnlyWrite(editor, at.focus)
    );
  }

  const explicitRoot = getLocationRoot(at);
  const targetRoot = explicitRoot ?? getEditorUpdateRoot(editor);

  if (hasReadOnlyOwnerRoot(editor, targetRoot)) return true;

  if (!explicitRoot) {
    return refusesReadOnlyWriteInCurrentRoot(editor, at);
  }

  return withEditorUpdateRootScope(editor, explicitRoot, () =>
    refusesReadOnlyWriteInCurrentRoot(editor, stripLocationRoots(at))
  );
};

export const readOnlyInlineAt = (editor: AnyEditor, point: Point) => {
  const schema = getEditorSchema(editor);
  const inline = editorAbove(editor, {
    at: point,
    match: (n): n is Element =>
      NodeApi.isElement(n) && schema.isInline(n) && schema.isReadOnly(n),
    mode: 'highest',
    voids: true,
  });
  const atomic =
    inline &&
    editorAbove(editor, {
      at: point,
      match: (n) =>
        NodeApi.isElement(n) && (schema.isVoid(n) || schema.isAtom(n)),
      mode: 'highest',
      voids: true,
    });
  const atomicOwnsInline =
    !!atomic && !!inline && !PathApi.isAncestor(inline[1], atomic[1]);

  return inline && !atomicOwnsInline ? inline : undefined;
};

export const hasEdgeInReadOnlyInline = (editor: AnyEditor, at: Point | Range) =>
  (RangeApi.isRange(at) ? RangeApi.edges(at) : [at]).some(
    (edge) => !!readOnlyInlineAt(editor, edge)
  );

export const isWritableMarkLeaf = (
  editor: AnyEditor,
  path: Path,
  root: RootKey,
  key?: string
): boolean => {
  if (hasReadOnlyAncestorOrOwner(editor, path, root)) {
    return false;
  }

  const [parentNode] = withEditorRootChildren(editor, root, () =>
    editorParent(editor, path)
  );

  if (!NodeApi.isElement(parentNode)) {
    return false;
  }

  const schema = getEditorSchema(editor);

  return (
    (key === undefined || schema.isTextPropertyAllowedAt(key, path, root)) &&
    (!schema.isVoid(parentNode) || schema.isMarkableVoid(parentNode))
  );
};

export const isMarkableVoidLeaf = (
  editor: AnyEditor,
  path: Path,
  root: RootKey
): boolean => {
  const [parentNode] = withEditorRootChildren(editor, root, () =>
    editorParent(editor, path)
  );

  return (
    NodeApi.isElement(parentNode) &&
    getEditorSchema(editor).isMarkableVoid(parentNode)
  );
};

export const refusesReadOnlyNodeSelection = (
  editor: AnyEditor,
  selection: NodeSelection
): boolean => {
  if (!schemaHasReadOnlyElement(editor)) return false;

  const root = selection.root ?? getEditorUpdateRoot(editor);

  if (hasReadOnlyOwnerRoot(editor, root)) return true;

  return selection.paths.some((path) =>
    hasReadOnlyAncestorOrOwner(editor, PathApi.parent(path), root)
  );
};

export const resolveDraftGridSelectionRanges = (
  editor: AnyEditor,
  selection: GridCellSelection,
  root: RootKey = selection.root ?? getEditorUpdateRoot(editor)
): readonly Range[] => {
  const compiled = getCompiledEditorSchemaFromApi(getEditorSchema(editor));

  if (!compiled) return [];

  const documentValue = getEditorDocumentValue(editor);
  const grid = resolveGridSelectionInValue(
    compiled,
    selection,
    documentValue,
    root
  );

  if (!grid) return [];

  return getSelectionRanges(editor, selection, documentValue, root);
};

export const refusesReadOnlyGridSelection = (
  editor: AnyEditor,
  selection: GridCellSelection
): boolean => {
  if (!schemaHasReadOnlyElement(editor)) return false;

  const root = selection.root ?? getEditorUpdateRoot(editor);

  if (hasReadOnlyOwnerRoot(editor, root)) return true;

  const compiled = getCompiledEditorSchemaFromApi(getEditorSchema(editor));

  if (!compiled) return false;

  const grid = resolveGridSelectionInValue(
    compiled,
    selection,
    getEditorDocumentValue(editor),
    root
  );

  if (!grid) return false;

  const schema = getEditorSchema(editor);

  return withEditorRootChildren(editor, root, () => {
    for (const cellPath of grid.cellPaths) {
      if (hasReadOnlyAncestorOrOwner(editor, cellPath, root)) return true;

      const cellNode = NodeApi.getIf(editor, cellPath);

      if (
        cellNode &&
        NodeApi.isElement(cellNode) &&
        schema.isReadOnly(cellNode)
      ) {
        return true;
      }

      const start = editorPoint(editor, cellPath, { edge: 'start' });
      const end = editorPoint(editor, cellPath, { edge: 'end' });
      const cellRange: Range =
        root === 'main'
          ? { anchor: start, focus: end }
          : { anchor: { ...start, root }, focus: { ...end, root } };

      if (refusesReadOnlyWrite(editor, cellRange)) return true;
    }

    return false;
  });
};
