import { type RefObject, useMemo } from 'react';

import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import type { AnyEditor } from '../../interfaces/editor';
import {
  createRangeGeometryOwner,
  type RangeGeometry,
  type RangeGeometryOwner,
  type RangeGeometrySource,
  useRangeGeometryOwner,
} from '../range-geometry';
import { useOptionalEditorContext } from './use-editor-context';

export type { RangeGeometrySource };

/** Identifies the exact mounted Editable used to resolve custom range geometry. */
export type UseRangeGeometryOptions = Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  editor?: AnyEditor | null;
}>;

const IDLE_RANGE_GEOMETRY_OWNER: RangeGeometryOwner = Object.freeze({
  activate: () => () => {},
  getServerSnapshot: () => null,
  getSnapshot: () => null,
  readArea: () => null,
  refresh: () => {},
  refreshAfterRender: () => {},
  subscribe: () => () => {},
});

/**
 * Subscribe a React component to shared viewport and clipped `RangeGeometry`
 * for one reactive range source inside one mounted Editable.
 */
export function useRangeGeometry(
  source: RangeGeometrySource | null,
  { editableRef, editor }: UseRangeGeometryOptions
): RangeGeometry | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = editor === null ? null : (editor ?? contextEditor);

  const owner = useMemo(
    () =>
      source && resolved
        ? createRangeGeometryOwner(
            getEditorRuntimeOwner(resolved),
            source,
            editableRef
          )
        : IDLE_RANGE_GEOMETRY_OWNER,
    [editableRef, resolved, source]
  );

  return useRangeGeometryOwner(owner);
}
