import { isDocumentRootKey } from '../core/change/document-change';
import type { NamedRootKey } from '../interfaces/editor';
import { PointApi, type Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import { MAIN_ROOT_KEY } from './root-location';

export type DocumentRangeSource =
  | 'saved'
  | Readonly<{ view: NamedRootKey | undefined }>;

const isIndex = (value: number) => Number.isSafeInteger(value) && value >= 0;

const readPointRoot = (point: Point, source: DocumentRangeSource) => {
  if (
    !isIndex(point.offset) ||
    point.path.length === 0 ||
    ![...point.path].every(isIndex)
  ) {
    return null;
  }
  if (point.root === undefined) {
    return source === 'saved' ? MAIN_ROOT_KEY : (source.view ?? MAIN_ROOT_KEY);
  }
  if (!isDocumentRootKey(point.root)) return null;
  if (point.root === MAIN_ROOT_KEY) {
    return source === 'saved' ? MAIN_ROOT_KEY : null;
  }

  return point.root;
};

const toDocumentPoint = (point: Point, root: string): Point =>
  root === MAIN_ROOT_KEY
    ? { offset: point.offset, path: [...point.path] }
    : { offset: point.offset, path: [...point.path], root };

const isRangeShape = (value: unknown): value is Range =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'anchor' in value &&
  'focus' in value &&
  PointApi.isPoint(value.anchor) &&
  PointApi.isPoint(value.focus);

export const readDocumentRange = (
  value: unknown,
  source: DocumentRangeSource
): Range | null => {
  if (!isRangeShape(value)) return null;
  const root = readPointRoot(value.anchor, source);

  if (root === null || readPointRoot(value.focus, source) !== root) {
    return null;
  }

  return {
    anchor: toDocumentPoint(value.anchor, root),
    focus: toDocumentPoint(value.focus, root),
  };
};
