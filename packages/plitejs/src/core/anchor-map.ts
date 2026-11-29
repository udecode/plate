import type { Point } from '../interfaces/point';
import {
  type AnchorDeletionPolicy,
  withPublicPointRoot,
} from './anchor-shared';
import {
  type DocumentChange,
  getInternalDocumentRootChange,
  mapDocumentRangeReplacement,
} from './change/document-change';
import type { DocumentIndex } from './change/document-index';
import { isElementNode, type JsonEditorValue } from './change/tokens';
import { elementStreamLength, isTextBearingElement } from './change/v4/apply';
import {
  findElementInIndexRanges,
  locateV4StreamPointInIndex,
  mapV4StreamPoints,
  resolveV4StreamPoint,
  type V4StreamPoint,
} from './change/v4/map-point';
import type { V4Step } from './change/v4/types';

export const mapAnchorPosition = (
  change: DocumentChange,
  position: number,
  association: -1 | 1,
  deletion: AnchorDeletionPolicy,
  root?: string
) => {
  const mapOptions = {
    association:
      association === -1 ? ('backward' as const) : ('forward' as const),
    ...(root && root !== 'main' ? { root } : {}),
  };
  const tracked = change.mapPosition(position, {
    ...mapOptions,
    track: 'around',
  });

  return tracked !== null || deletion === 'drop'
    ? tracked
    : change.mapPosition(position, mapOptions);
};

export const changeCoversSourceRange = (
  change: DocumentChange,
  root: string,
  from: number,
  to: number
) => {
  if (from === to) return false;

  const changed: Array<readonly [number, number]> = [];
  getInternalDocumentRootChange(change, root)?.iterChangedRanges(
    (changedFrom, changedTo) => {
      if (changedTo > from && changedFrom < to) {
        changed.push([changedFrom, changedTo]);
      }
    }
  );
  changed.sort((left, right) => left[0] - right[0]);

  let coveredTo = from;
  for (const [changedFrom, changedTo] of changed) {
    if (changedFrom > coveredTo) return false;
    coveredTo = Math.max(coveredTo, changedTo);
    if (coveredTo >= to) return true;
  }

  return false;
};

export const mapAnchorEndpoints = <TResult>({
  associations,
  beforeDocument,
  beforeValue,
  change,
  deletion,
  endpoints,
  fallbackPoint,
  getAfterDocument,
  includeRoots,
  nextValue,
  root,
  sourceFrom,
  sourceTo,
  targetWasExpanded,
  useChangedRangesOptimization,
  v4Steps,
  wrapPoint,
}: {
  associations: ReadonlyArray<-1 | 1>;
  beforeDocument: DocumentIndex;
  beforeValue: JsonEditorValue;
  change: DocumentChange;
  deletion: AnchorDeletionPolicy;
  endpoints: readonly Point[];
  fallbackPoint: (index: number) => TResult | null;
  getAfterDocument: () => DocumentIndex;
  includeRoots: readonly boolean[];
  nextValue: JsonEditorValue;
  root: string;
  sourceFrom: number;
  sourceTo: number;
  targetWasExpanded: boolean;
  useChangedRangesOptimization: boolean;
  v4Steps: readonly V4Step[] | null;
  wrapPoint: (point: Point, index: number) => TResult;
}): {
  mappedPoints: ReadonlyArray<TResult | null>;
  replacement: readonly [number, number] | null;
  v4AllResolved: boolean;
  v4RangeDeleted: boolean;
} => {
  let v4Mapped: ReadonlyArray<TResult | null> | null = null;
  let v4RangeDeleted = false;
  let v4AllResolved = false;

  if (v4Steps && v4Steps.length > 0) {
    const located: V4StreamPoint[] = [];

    for (const pt of endpoints) {
      const hit = locateV4StreamPointInIndex(beforeDocument, root, pt);

      if (!hit) break;
      located.push(hit);
    }

    if (located.length === endpoints.length) {
      let cachedChangedRanges: ReturnType<
        DocumentIndex['changedChildren']
      > | null = null;
      const getChangedRanges = () => {
        cachedChangedRanges ??=
          beforeDocument.changedChildren(getAfterDocument());

        return cachedChangedRanges;
      };
      const lookupBeforeLength = useChangedRangesOptimization
        ? (targetId: string): number | undefined => {
            for (let i = 0; i < located.length; i += 1) {
              if (located[i].id !== targetId) continue;

              const host = beforeDocument.find(endpoints[i].path.slice(0, -1));

              if (host && isElementNode(host) && isTextBearingElement(host)) {
                return elementStreamLength(host);
              }
            }

            const hit = findElementInIndexRanges(
              beforeDocument,
              getChangedRanges().map(([from, to]) => [from, to] as const),
              targetId
            );

            return hit && isTextBearingElement(hit.node)
              ? elementStreamLength(hit.node)
              : undefined;
          }
        : undefined;
      const result = mapV4StreamPoints(
        v4Steps,
        located,
        associations.map((assoc) => ({
          deletion,
          insertAssociation: assoc,
          splitAssociation: assoc,
        })),
        beforeValue,
        lookupBeforeLength
      );

      v4RangeDeleted = result.rangeDeleted;
      v4Mapped = result.points.map((mappedPoint, index) => {
        if (!mappedPoint) return null;

        const endpoint = endpoints[index];
        const findInAfter = useChangedRangesOptimization
          ? (targetId: string) => {
              const afterDoc = getAfterDocument();
              const ranges = getChangedRanges();
              const beforeTop = endpoint.path[0];

              if (
                beforeTop !== undefined &&
                mappedPoint.id === located[index].id
              ) {
                let delta = 0;
                let insideChanged = false;

                for (const [bFrom, bTo, aFrom, aTo] of ranges) {
                  if (bTo <= beforeTop) {
                    delta += aTo - aFrom - (bTo - bFrom);
                  } else if (bFrom <= beforeTop) {
                    insideChanged = true;
                    break;
                  }
                }

                if (!insideChanged) {
                  const shiftedPath = [
                    beforeTop + delta,
                    ...endpoint.path.slice(1, -1),
                  ];
                  const shifted = afterDoc.find(shiftedPath);

                  if (
                    shifted &&
                    isElementNode(shifted) &&
                    shifted.id === targetId
                  ) {
                    return { node: shifted, path: shiftedPath };
                  }
                }
              }

              return findElementInIndexRanges(
                afterDoc,
                ranges.map((range) => [range[2], range[3]] as const),
                targetId
              );
            }
          : undefined;
        const resolved = resolveV4StreamPoint(
          nextValue,
          root,
          mappedPoint,
          mappedPoint.id === located[index].id
            ? endpoint.path.slice(0, -1)
            : undefined,
          findInAfter
        );

        if (!resolved) return null;

        return wrapPoint(
          withPublicPointRoot(resolved, root, includeRoots[index]),
          index
        );
      });
      v4AllResolved = v4Mapped.every((entry) => entry !== null);
    }
  }

  const replacement =
    endpoints.length === 2 &&
    deletion === 'nearest' &&
    targetWasExpanded &&
    (!v4AllResolved || v4RangeDeleted)
      ? mapDocumentRangeReplacement(
          change,
          root,
          sourceFrom,
          sourceTo,
          associations as readonly [-1 | 1, -1 | 1]
        )
      : null;

  const mappedPoints = endpoints.map((_, index) => {
    if (replacement) {
      const point = getAfterDocument().pointAt(
        replacement[index],
        associations[index]
      );

      if (!point) return null;

      return wrapPoint(
        withPublicPointRoot(point, root, includeRoots[index]),
        index
      );
    }
    if (v4Mapped) {
      const mapped = v4Mapped[index];

      if (mapped !== null) return mapped;
      if (deletion === 'drop') return null;
    }

    return fallbackPoint(index);
  });

  return { mappedPoints, replacement, v4AllResolved, v4RangeDeleted };
};
