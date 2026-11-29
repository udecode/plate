import type { AnyEditor as Editor, RootKey } from '../interfaces/editor';
import { LocationApi } from '../interfaces/location';
import type { Path } from '../interfaces/path';
import { PointApi, type Point } from '../interfaces/point';
import { RangeApi, type Range } from '../interfaces/range';
import { getDefined } from '../internal/get-defined';
import { assertDocumentRootKey } from '../internal/root-location';
import {
  ANCHOR_STORED_RESOLVERS,
  type Anchor,
  type AnchorOptions,
  type AnchorValue,
  assertAnchorView,
  cloneAnchorValue,
  hasRoot,
  pointRoot,
} from './anchor-shared';
import { valueRootIndex } from './change/document-change';
import type { JsonEditorValue } from './change/tokens';
import { getDocumentViewDocument } from './document-view-read';
import { getEditorRuntimeRoot } from './editor-runtime';
import { toPublicRoot } from './public-root';

/**
 * Create an immutable snapshot anchor bound to a `{ document }` view.
 * Document views never subscribe to live anchor state or inspect runtime node keys.
 */
export function createDocumentViewAnchor<TValue extends AnchorValue>(
  viewEditor: Editor,
  value: TValue,
  options: Omit<AnchorOptions<TValue>, 'root'> & Readonly<{ root?: RootKey }>,
  explicitRoot?: string
): Anchor<TValue> {
  const kind = LocationApi.isPath(value)
    ? 'path'
    : PointApi.isPoint(value)
      ? 'point'
      : RangeApi.isRange(value)
        ? 'range'
        : null;

  if (!kind) throw new Error('Anchor value must be a path, point, or range.');

  const capturedValue = cloneAnchorValue(value) as AnchorValue;
  const pathValue = kind === 'path' ? (capturedValue as Path) : null;
  const pointValue = kind === 'point' ? (capturedValue as Point) : null;
  const rangeValue = kind === 'range' ? (capturedValue as Range) : null;
  const firstPoint = pointValue ?? rangeValue?.anchor ?? null;
  const root =
    explicitRoot ??
    firstPoint?.root ??
    options.root ??
    getEditorRuntimeRoot(viewEditor);
  assertDocumentRootKey(root);

  if (rangeValue && pointRoot(rangeValue.focus, root) !== root) {
    throw new Error('A range anchor cannot cross document roots.');
  }

  const association =
    options.association ?? (kind === 'range' ? 'inward' : 'forward');
  const sourceValue = getDefined(
    getDocumentViewDocument(viewEditor)
  ) as unknown as JsonEditorValue;
  const sourceDocument = valueRootIndex(sourceValue, root);

  if (pathValue && pathValue.length > 0) {
    let isNodePath = false;

    try {
      sourceDocument.nodeRange(pathValue);
      isNodePath = true;
    } catch {
      isNodePath = false;
    }
    if (!isNodePath) {
      sourceDocument.childPosition(
        pathValue.slice(0, -1),
        getDefined(pathValue.at(-1))
      );
    }
  } else if (pointValue) {
    sourceDocument.positionAt({
      offset: pointValue.offset,
      path: [...pointValue.path],
    });
  } else if (rangeValue) {
    sourceDocument.positionAt({
      offset: rangeValue.anchor.offset,
      path: [...rangeValue.anchor.path],
    });
    sourceDocument.positionAt({
      offset: rangeValue.focus.offset,
      path: [...rangeValue.focus.path],
    });
  }

  let released = false;
  let current: AnchorValue | null =
    pathValue?.length === 0 && !hasRoot(sourceValue, root)
      ? null
      : capturedValue;

  const resolveRawValue = (): TValue | null =>
    released ? null : (cloneAnchorValue(current) as TValue | null);

  const anchor = Object.freeze({
    association,
    deletion: options.deletion,
    kind,
    release() {
      const resolved = this.resolve();

      if (!released) {
        released = true;
        current = null;
      }

      return resolved;
    },
    resolve(view?: Editor) {
      if (released) return null;
      assertAnchorView(viewEditor, root, view);

      return resolveRawValue();
    },
    root: toPublicRoot(root),
  }) as Anchor<TValue>;

  ANCHOR_STORED_RESOLVERS.set(anchor, resolveRawValue);

  return anchor;
}
