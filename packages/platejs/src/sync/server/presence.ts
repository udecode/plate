import {
  type DocumentValue,
  getNodeAtDoc,
  isSafeObjectKey,
  isTextNode,
  type Path,
} from '../../core';
import { SYNC_MAX_PRESENCE_META_BYTES } from '../compat-contracts';
import { getRootBlocks } from './room';

const MAX_PRESENCE_BYTES = 8192;
const encoder = new TextEncoder();

type PresencePoint = {
  readonly id?: string;
  readonly offset: number;
  readonly path?: Path;
  readonly root?: string;
};

export type PresencePayload = Readonly<{
  actor?: string;
  selection?: { anchor: PresencePoint; focus: PresencePoint } | null;
  version?: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPoint(value: unknown): value is PresencePoint {
  if (!isRecord(value) || !isIndex(value.offset)) return false;
  if (
    value.root !== undefined &&
    (typeof value.root !== 'string' ||
      !value.root ||
      !isSafeObjectKey(value.root))
  ) {
    return false;
  }
  if (value.id !== undefined) {
    return (
      typeof value.id === 'string' &&
      value.id.length > 0 &&
      value.path === undefined
    );
  }
  return (
    Array.isArray(value.path) &&
    value.path.length > 0 &&
    value.path.length <= 64 &&
    value.path.every(isIndex)
  );
}

function isViewport(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    ['anchorBlockId', 'root', 'surface'].every(
      (key) => value[key] === undefined || typeof value[key] === 'string'
    ) &&
    ['height', 'width', 'x', 'y', 'zoom'].every(
      (key) => value[key] === undefined || Number.isFinite(value[key])
    ) &&
    (value.spotlight === undefined || typeof value.spotlight === 'boolean')
  );
}

function isPresence(value: unknown): value is PresencePayload {
  if (!isRecord(value)) return false;
  const {
    actor,
    kind,
    meta,
    peer,
    pointer,
    removed,
    selection,
    version,
    viewport,
  } = value;
  return (
    (actor === undefined || typeof actor === 'string') &&
    (kind === undefined || typeof kind === 'string') &&
    (peer === undefined || typeof peer === 'string') &&
    (pointer == null ||
      (isRecord(pointer) &&
        Number.isFinite(pointer.x) &&
        Number.isFinite(pointer.y) &&
        (pointer.surface === undefined ||
          typeof pointer.surface === 'string'))) &&
    (removed === undefined || typeof removed === 'boolean') &&
    (version === undefined || isIndex(version)) &&
    (viewport == null || isViewport(viewport)) &&
    (meta == null ||
      (isRecord(meta) &&
        encoder.encode(JSON.stringify(meta)).length <=
          SYNC_MAX_PRESENCE_META_BYTES)) &&
    (selection == null ||
      (isRecord(selection) &&
        isPoint(selection.anchor) &&
        isPoint(selection.focus)))
  );
}

export function parsePresence(json: string): PresencePayload | null {
  if (
    json.length > MAX_PRESENCE_BYTES ||
    encoder.encode(json).length > MAX_PRESENCE_BYTES
  ) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(json);
    return isPresence(value) ? value : null;
  } catch {
    return null;
  }
}

export function projectPresenceSelection(
  selection: NonNullable<PresencePayload['selection']>,
  source: DocumentValue,
  target: DocumentValue
) {
  function projectPoint({ id, offset, path, root }: PresencePoint) {
    const sourceBlocks = getRootBlocks(source, root);
    const targetBlocks = getRootBlocks(target, root);
    const sourceIndex = path
      ? path[0]
      : sourceBlocks.findIndex((node) => node.id === id);
    const blockId = sourceBlocks[sourceIndex]?.id;
    if (source !== target && (typeof blockId !== 'string' || !blockId)) {
      return null;
    }
    const targetIndex =
      source === target
        ? sourceIndex
        : targetBlocks.findIndex((node) => node.id === blockId);
    if (targetIndex === -1) return null;
    const sourcePath = path ?? [sourceIndex, 0];
    const targetPath = [targetIndex, ...sourcePath.slice(1)];
    const from = getNodeAtDoc(source, sourcePath, root);
    const to = getNodeAtDoc(target, targetPath, root);
    if (
      !from ||
      !to ||
      !isTextNode(from) ||
      !isTextNode(to) ||
      from.text !== to.text ||
      offset > to.text.length
    ) {
      return null;
    }
    return { offset, path: targetPath, ...(root ? { root } : {}) };
  }
  const anchor = projectPoint(selection.anchor);
  const focus = projectPoint(selection.focus);
  return anchor && focus ? { anchor, focus } : null;
}
