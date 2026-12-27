import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  hasPlugin,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  recordDelete,
  recordPatch,
  recordSet,
  SyncPolicyPort,
  type Transaction,
} from '../../../core';
import {
  getRawDocumentValue,
  unwrapParentEditor,
} from '../../../core/commit-pipeline';
import { nanoid } from '../../../core/nanoid';
import {
  getEditorViewAuthored,
  isEditorViewProposeOnly,
} from '../../../core/scope';
import { getActiveViewCaretActor } from '../../../core/view-carets';
import type {
  InkBrush,
  InkCopy,
  InkDigitizedMeta,
  InkDirection,
  InkLine,
  InkMargin,
  InkMark,
  InkMarkBlock,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../types';
import { isInkBrushStyle } from './inkBrushStyle.internal';
import { INK_VOID } from './inkDiff.internal';
import { inkDecodeWork } from './inkWork.internal';

export type InkSchemaLike = Readonly<{
  identity?: () => object;
  isInline: (node: any) => boolean;
  isObject?: (node: any) => boolean;
  isVoid: (node: any) => boolean;
  property?: (query: any) => any;
}>;

export type RecordSetVersion = Readonly<Record<string, unknown>> | undefined;

export const schemaIsInline = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isElementNode(node) && Boolean(schema.isInline(node));

export const schemaIsVoid = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isElementNode(node) && Boolean(schema.isVoid(node));

export const schemaIsObject = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isElementNode(node) && Boolean(schema.isObject?.(node));

export const getInternalEditorRuntimeOwner = (editor: Editor): Editor => {
  let cur: unknown = unwrapParentEditor(editor);
  for (let depth = 0; depth < 8; depth += 1) {
    const next =
      cur && typeof cur === 'object' && 'editor' in cur
        ? (cur as { readonly editor?: unknown }).editor
        : undefined;
    if (!next || next === cur) break;
    cur = next;
  }
  return cur as Editor;
};

const inkActor = (editor: Editor) =>
  editor === getInternalEditorRuntimeOwner(editor)
    ? getActiveViewCaretActor(editor)
    : editor;

export const readEditorAuthor = (editor: Editor): string =>
  inkActor(editor).userId || 'local';

export const getValueRecords = (
  value: unknown
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined => {
  const recs =
    value && typeof value === 'object'
      ? (value as { readonly records?: unknown }).records
      : undefined;
  return recs && typeof recs === 'object'
    ? (recs as Readonly<Record<string, Readonly<Record<string, unknown>>>>)
    : undefined;
};

export const getRecordSetVersion = (
  records: Readonly<Record<string, unknown>> | undefined,
  set: string
): RecordSetVersion => {
  const col = records && Object.hasOwn(records, set) ? records[set] : undefined;
  return col && typeof col === 'object'
    ? (col as Readonly<Record<string, unknown>>)
    : undefined;
};

export const readRecord = (
  setVersion: RecordSetVersion,
  id: string
): Readonly<Record<string, unknown>> | undefined => {
  const value =
    setVersion && Object.hasOwn(setVersion, id) ? setVersion[id] : undefined;
  return value && typeof value === 'object'
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
};

export const recordSetChanges = (
  previous: RecordSetVersion | null,
  next: RecordSetVersion | null
): readonly string[] => {
  const prev = previous ?? undefined;
  const cur = next ?? undefined;
  if (prev === cur) return [];
  const changed: string[] = [];
  if (cur) {
    for (const id of Object.keys(cur)) {
      if (!prev || prev[id] !== cur[id]) changed.push(id);
    }
  }
  if (prev) {
    for (const id of Object.keys(prev)) {
      if (!cur || !Object.hasOwn(cur, id)) changed.push(id);
    }
  }
  return changed;
};

export const readShownPreview = (
  editor: Editor
): 'accepted' | 'proposed' | undefined => {
  try {
    const preview =
      getEditorViewAuthored(editor)?.preview ??
      (
        editor.getPort(AuthoredPolicyPort) as
          | { readonly getViewMode?: () => string }
          | undefined
      )?.getViewMode?.();
    return preview === 'accepted' || preview === 'proposed'
      ? preview
      : undefined;
  } catch {
    return undefined;
  }
};

export const isProposeOnlyView = (editor: Editor): boolean => {
  try {
    return isEditorViewProposeOnly(inkActor(editor));
  } catch {
    return false;
  }
};

const normalizeOutcomeValue = (
  raw: unknown
): 'accepted' | 'pending' | 'rejected' | undefined => {
  if (raw === 'accepted' || raw === 'accept') return 'accepted';
  if (raw === 'rejected' || raw === 'reject') return 'rejected';
  if (raw === 'pending') return 'pending';
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    return (
      normalizeOutcomeValue(rec.outcome) ??
      normalizeOutcomeValue(rec.verdict) ??
      normalizeOutcomeValue(rec.status) ??
      normalizeOutcomeValue(rec.action) ??
      normalizeOutcomeValue(rec.decision)
    );
  }
  return undefined;
};

const readAuthoredChangeBridge = (
  editor: Editor
):
  | Readonly<{
      outcome: (
        changeId: string
      ) => 'accepted' | 'pending' | 'rejected' | undefined;
    }>
  | undefined => {
  try {
    const owner = getInternalEditorRuntimeOwner(editor);
    const hasAuthored = hasPlugin(owner, 'authored');
    const rawRecords = getRawDocumentValue(owner).records;
    if (
      !hasAuthored &&
      !(
        rawRecords &&
        (Object.hasOwn(rawRecords, 'authored-verdicts') ||
          Object.hasOwn(rawRecords, 'authored-outcomes'))
      )
    ) {
      return undefined;
    }
    return {
      outcome: (changeId: string) => {
        const port = owner.getPort(AuthoredPolicyPort) as
          | {
              readonly reviewBridge?: {
                readonly outcome?: (id: string) => unknown;
              };
            }
          | undefined;
        const direct = hasAuthored
          ? normalizeOutcomeValue(port?.reviewBridge?.outcome?.(changeId))
          : undefined;
        if (direct !== undefined || !isSafeObjectKey(changeId)) return direct;
        const recs = getRawDocumentValue(owner).records;
        for (const colKey of ['authored-verdicts', 'authored-outcomes']) {
          const bucket = getRecordSetVersion(recs, colKey);
          if (bucket && Object.hasOwn(bucket, changeId)) {
            const parsed = normalizeOutcomeValue(bucket[changeId]);
            if (parsed !== undefined) return parsed;
          }
        }
        return undefined;
      },
    };
  } catch {
    return undefined;
  }
};

export const readEditorSyncAccess = (
  editor: Editor
): 'edit' | 'read' | 'suggest' | undefined => {
  try {
    const syncPort =
      getInternalEditorRuntimeOwner(editor).getPort(SyncPolicyPort);
    if (!syncPort) return undefined;
    const access = syncPort.getActorAccess?.();
    if (access === 'edit' || access === 'read' || access === 'suggest') {
      return access;
    }
    return syncPort.isReadOnly() ? 'read' : 'edit';
  } catch {
    return undefined;
  }
};

type RuntimeAnyEditor = Editor;

export const COPIES = 'ink-copies';
export const DIGITIZED = 'ink-digitized';
export const MARKS = 'ink-marks';
export const ROUNDS = 'ink-rounds';

export type SavedRecord = Readonly<Record<string, unknown>>;

export type InkEncodedMark = Readonly<{
  copies: ReadonlyArray<Readonly<{ id: string; record: SavedRecord }>>;
  mark: SavedRecord;
}>;

type InkBlockInput = Omit<InkCopy, 'id'> & Omit<InkMarkBlock, 'copy'>;

type InkBlockSchema = Readonly<{
  isInline: (node: any) => boolean;
  isObject?: (node: any) => boolean;
  isVoid: (node: any) => boolean;
}>;

class InkRefusalError extends TypeError {
  override name = 'InkRefusalError';
}

export const isInkRefusal = (error: unknown) =>
  error instanceof InkRefusalError;

export const refuse = (message: string): never => {
  throw new InkRefusalError(`Ink mark refused: ${message}.`);
};

export const readSaved = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch (error) {
    if (isInkRefusal(error)) return undefined;
    throw error;
  }
};

export const recordSetIds = (version: RecordSetVersion) =>
  recordSetChanges(null, version);

export const copiesOf = ({ copies }: SavedRecord) => {
  const ids = typeof copies === 'string' ? copies.split(' ') : [];

  return ids.length > 0 && ids.every((id) => id !== '') ? ids : null;
};

export const cached = <K extends object, V>(
  map: WeakMap<K, V>,
  key: K,
  make: () => V
) => {
  let value = map.get(key);

  if (!value) map.set(key, (value = make()));

  return value;
};

const frozen = <T extends object>(value: T): T => {
  for (const field of Object.values(value)) {
    if (typeof field === 'object' && field !== null) frozen(field);
  }

  return Object.freeze(value);
};

const sameFields = (encoded: SavedRecord, saved: SavedRecord) =>
  Object.entries(encoded).every(([key, value]) => value === saved[key]);

export const isTextBlock = (
  schema: InkBlockSchema,
  node: Descendant
): boolean =>
  isElementNode(node) &&
  !schema.isInline(node) &&
  !schema.isVoid(node) &&
  !schema.isObject?.(node) &&
  node.children.every((child) => isTextNode(child) || schema.isInline(child));

export const isVoidOrObjectBlock = (
  schema: InkBlockSchema,
  node: Descendant
): boolean =>
  isElementNode(node) &&
  !schema.isInline(node) &&
  (schema.isVoid(node) || Boolean(schema.isObject?.(node)));

export const isLeafInkBlock = (
  schema: InkBlockSchema,
  node: Descendant
): boolean => isVoidOrObjectBlock(schema, node) || isTextBlock(schema, node);

export const isLiveVoidBlock = (
  schema: InkBlockSchema,
  node: Descendant | null | undefined,
  savedVoids: string | undefined,
  liveVoids: () => string | undefined
): boolean =>
  Boolean(node) &&
  isVoidOrObjectBlock(schema, node as Descendant) &&
  (savedVoids === undefined || liveVoids() === savedVoids);

// cyrb53's mixing (public domain, bryc).
export const digest = (text: string) => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;

  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);

    h1 = Math.imul(h1 ^ code, 2_654_435_761);
    h2 = Math.imul(h2 ^ code, 1_597_334_677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);

  return (
    (h2 >>> 0).toString(16).padStart(8, '0') +
    (h1 >>> 0).toString(16).padStart(8, '0')
  );
};

const zigzag = (delta: number) => (delta < 0 ? -delta * 2 - 1 : delta * 2);
const unzigzag = (value: number) =>
  value % 2 === 0 ? value / 2 : -(value + 1) / 2;
const SAFE_ZIGZAG_REACH = Number.MAX_SAFE_INTEGER / 4;

const onGrid = (value: number, steps: number) => {
  const grid = Math.round(value * steps);

  if (Math.abs(grid) > SAFE_ZIGZAG_REACH) refuse('a sample lies too far out');

  return grid === 0 ? 0 : grid / steps;
};

export const roundPixel = (value: number) => onGrid(value, 100);

export const roundSample = ([x, y, pressure, time]: InkSample): InkSample => [
  roundPixel(x),
  roundPixel(y),
  onGrid(pressure, 1000),
  onGrid(time, 1),
];

const GRID_STEPS = [100, 100, 1000, 1];
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VALUES = new Map(ALPHABET.split('').map((char, value) => [char, value]));

const toUnpaddedBase64 = (bytes: readonly number[]) => {
  let text = '';

  for (let at = 0; at < bytes.length; at += 3) {
    const chunk =
      (bytes[at] << 16) | ((bytes[at + 1] ?? 0) << 8) | (bytes[at + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - at) * 4) / 3));

    for (let char = 0; char < chars; char++) {
      text += ALPHABET[(chunk >> (18 - 6 * char)) & 63];
    }
  }

  return text;
};

const fromUnpaddedBase64 = (text: string) => {
  const bytes: number[] = [];
  let held = 0;
  let bits = 0;

  for (const char of text) {
    const value =
      VALUES.get(char) ?? refuse('points must be base64 without = padding');

    held = (held << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(held >> bits);
      held &= (1 << bits) - 1;
    }
  }

  return bytes;
};

const writeVarint = (bytes: number[], value: number) => {
  let rest = value;

  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
};

const encodePoints = (samples: readonly InkSample[]) => {
  const bytes: number[] = [];
  let last = [0, 0, 0, 0];

  writeVarint(bytes, samples.length);
  for (const sample of samples) {
    const grid = sample.map((value, at) => Math.round(value * GRID_STEPS[at]));

    for (let at = 0; at < 4; at++) {
      writeVarint(bytes, zigzag(grid[at] - last[at]));
    }
    last = grid;
  }

  return toUnpaddedBase64(bytes);
};

const decodePoints = (text: string): InkSample[] => {
  const bytes = fromUnpaddedBase64(text);
  let at = 0;
  const readVarint = () => {
    let value = 0;
    let scale = 1;

    for (;;) {
      const byte = bytes[at] ?? refuse('points end inside a sample');

      at += 1;
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) break;
      scale *= 0x80;
    }

    return Number.isSafeInteger(value)
      ? value
      : refuse('a points number is too large');
  };
  const count = readVarint();

  if (count > bytes.length / 4) {
    refuse('points name more samples than their bytes hold');
  }

  const samples = new Array<InkSample>(count);
  let last = [0, 0, 0, 0];

  for (let i = 0; i < count; i++) {
    const grid = last.map((v) => v + unzigzag(readVarint()));

    if (grid[2] < 0 || grid[2] > 1000) refuse('a pressure runs from 0 to 1');
    if (grid[3] < last[3]) refuse("a sample's time never goes back");
    if (grid.some((v) => Math.abs(v) > SAFE_ZIGZAG_REACH)) {
      refuse('a sample lies too far out');
    }
    samples[i] = [grid[0] / 100, grid[1] / 100, grid[2] / 1000, grid[3]];
    last = grid;
  }
  if (at < bytes.length) refuse('points hold bytes after their last sample');
  if (encodePoints(samples) !== text) refuse('points must be what add writes');

  return samples;
};

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const numberIn = (
  value: unknown,
  name: string,
  min = -Infinity,
  max = Infinity
) =>
  isNumber(value) && value >= min && value <= max
    ? value === 0
      ? 0
      : value
    : refuse(`${name} must be a finite number from ${min} to ${max}`);

const positiveIn = (value: unknown, name: string, max?: number) => {
  const n = numberIn(value, name, 0, max);

  return n > 0 ? n : refuse(`${name} must be greater than 0`);
};

const offsetIn = (value: unknown, name: string, min: number, max?: number) => {
  const offset = numberIn(value, name, min, max);

  return Number.isInteger(offset)
    ? offset
    : refuse(`${name} must be a whole number`);
};

const textIn = (value: unknown, name: string) =>
  typeof value === 'string' && value.length > 0
    ? value
    : refuse(`${name} must be a non-empty string`);

const listIn = <T>(value: unknown, name: string) =>
  Array.isArray(value)
    ? (value as readonly T[])
    : refuse(`${name} must be an array`);

const directionIn = (value: unknown): InkDirection =>
  value === 'ltr' || value === 'rtl'
    ? value
    : refuse("direction must be 'ltr' or 'rtl'");

const sideIn = (value: unknown): InkMargin['side'] =>
  value === 'left' || value === 'right'
    ? value
    : refuse("margin.side must be 'left' or 'right'");

const brushStyleIn = (value: unknown): InkBrush['style'] =>
  value === undefined || value === 'solid'
    ? undefined
    : isInkBrushStyle(value)
      ? value
      : refuse('brush.style must be a valid ink brush style');

const validateInkBrush = (value: unknown, strictPositive = false): InkBrush => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    refuse('brush must be an object');
  }

  const brush = value as Readonly<Partial<Record<keyof InkBrush, unknown>>>;
  const color = textIn(brush.color, 'brush.color');
  const opacity = strictPositive
    ? positiveIn(brush.opacity, 'brush.opacity', 1)
    : numberIn(brush.opacity, 'brush.opacity', 0, 1);
  const size = strictPositive
    ? positiveIn(brush.size, 'brush.size')
    : numberIn(brush.size, 'brush.size', 0);
  const style = brushStyleIn(brush.style);

  return { color, opacity, size, ...(style ? { style } : {}) };
};

export const isValidInkBrush = (
  value: unknown,
  strictPositive = false
): value is InkBrush =>
  readSaved(() => validateInkBrush(value, strictPositive)) !== undefined;

export const parseInkBrushPatch = (
  brush: Partial<InkBrush>
): Readonly<{ set: Record<string, unknown>; unset: string[] }> | null =>
  readSaved(() => {
    const set: Record<string, unknown> = {};
    const unset: string[] = [];

    if (brush.color !== undefined) {
      set.color = textIn(brush.color, 'brush.color');
    }
    if (brush.opacity !== undefined) {
      set.opacity = positiveIn(brush.opacity, 'brush.opacity', 1);
    }
    if (brush.size !== undefined) {
      set.size = positiveIn(brush.size, 'brush.size');
    }
    if (brush.style !== undefined) {
      const style = brushStyleIn(brush.style);

      if (style) set.style = style;
      else unset.push('style');
    }

    return Object.keys(set).length > 0 || unset.length > 0
      ? { set, unset }
      : null;
  }) ?? null;

export const encodeSamples = (input: unknown) => {
  const samples = listIn<InkSample>(input, 'samples');
  let time = 0;

  if (samples.length === 0) refuse('a mark needs at least one sample');

  const checked = samples.map((sample, at): InkSample => {
    const name = `samples[${at}]`;

    if (!Array.isArray(sample) || sample.length !== 4) {
      refuse(`${name} must be [x, y, pressure, time]`);
    }
    time = numberIn(sample[3], `${name} time`, time);

    return roundSample([
      numberIn(sample[0], `${name} x`),
      numberIn(sample[1], `${name} y`),
      numberIn(sample[2], `${name} pressure`, 0, 1),
      time,
    ]);
  });

  return encodePoints(checked);
};

const validateCopy = (
  copy: Readonly<Partial<Record<keyof Omit<InkCopy, 'id'>, unknown>>>,
  name: string
) => {
  const text =
    typeof copy.text === 'string'
      ? copy.text
      : refuse(`${name}.text must be a string`);
  const rawLines = listIn<InkLine>(copy.lines, `${name}.lines`);
  const flat: number[] = [];
  const lines: InkLine[] = [];
  let end = 0;

  for (const [at, line] of rawLines.entries()) {
    const lineName = `${name}.lines[${at}]`;

    end = offsetIn(line?.end, `${lineName}.end`, end, text.length);
    const clean: InkLine = {
      end,
      height: numberIn(line.height, `${lineName}.height`, 0),
      left: numberIn(line.left, `${lineName}.left`),
      top: numberIn(line.top, `${lineName}.top`),
      width: numberIn(line.width, `${lineName}.width`, 0),
    };

    lines.push(clean);
    flat.push(clean.end, clean.left, clean.top, clean.width, clean.height);
  }
  if (end !== text.length) refuse(`${name}.lines must end where its text ends`);

  return {
    block: textIn(copy.block, `${name}.block`),
    flatLines: flat,
    height: numberIn(copy.height, `${name}.height`, 0),
    lines,
    text,
    voids:
      copy.voids === undefined
        ? undefined
        : text.includes(INK_VOID) || text.length === 0
          ? textIn(copy.voids, `${name}.voids`)
          : refuse(`${name}.voids needs an inline void in its text`),
    width: numberIn(copy.width, `${name}.width`, 0),
  };
};

const validateMargin = (margin: unknown): InkMargin | undefined =>
  margin === undefined
    ? undefined
    : typeof margin === 'object' && margin !== null && !Array.isArray(margin)
      ? {
          reach: numberIn(
            (margin as Record<string, unknown>).reach,
            'margin.reach',
            0
          ),
          side: sideIn((margin as Record<string, unknown>).side),
        }
      : refuse('margin must be an object');

const validateRun = (
  run: Partial<InkRun> | undefined,
  name: string,
  textLength: number
): InkRun => {
  const start = offsetIn(run?.start, `${name}.start`, 0, textLength);

  return {
    end: offsetIn(run?.end, `${name}.end`, start, textLength),
    left: numberIn(run?.left, `${name}.left`),
    start,
    width: numberIn(run?.width, `${name}.width`, 0),
  };
};

export const validateInkMarkInput = (
  input: unknown,
  voidsOf: (block: string, text: string) => string | undefined
) => {
  if (typeof input !== 'object' || input === null) {
    refuse('input must be an object');
  }

  const raw = input as Partial<InkMarkInput>;
  const rawBlocks = listIn<InkBlockInput>(raw.blocks, 'blocks');
  const margin = validateMargin(raw.margin);

  if (rawBlocks.length === 0) refuse('a mark needs at least one block');

  const seenBlocks = new Set<string>();
  const blocks = rawBlocks.map((block, at) => {
    const name = `blocks[${at}]`;

    if (typeof block !== 'object' || block === null) {
      refuse(`${name} must be an object`);
    }
    const copy = validateCopy(block, name);

    if (seenBlocks.has(copy.block)) refuse('a mark names each block once');
    seenBlocks.add(copy.block);

    const rawRuns = listIn<InkRun>(block.runs, `${name}.runs`);

    if (margin !== undefined && rawRuns.length > 0) {
      refuse('a margin note marks no words');
    }
    if (copy.lines.length === 0 && rawRuns.length > 0) {
      refuse('a zero-line block marks no words');
    }

    const runs = rawRuns.map((run, index) =>
      validateRun(run, `${name}.runs[${index}]`, copy.text.length)
    );
    const voids = Object.hasOwn(block, 'voids')
      ? copy.voids
      : voidsOf(copy.block, copy.text);

    return {
      block: copy.block,
      flatLines: copy.flatLines,
      height: copy.height,
      left: numberIn(block.left, `${name}.left`),
      lines: copy.lines,
      runs,
      text: copy.text,
      top: numberIn(block.top, `${name}.top`),
      ...(voids === undefined ? {} : { voids }),
      width: copy.width,
    };
  });

  return {
    at: numberIn(raw.at, 'at', 0),
    blocks,
    brush: validateInkBrush(raw.brush),
    direction: directionIn(raw.direction),
    ...(margin ? { margin } : {}),
  };
};

export const encodeMark = (
  input: InkMarkInput,
  author: string,
  voidsOf: (block: string, text: string) => string | undefined
): InkEncodedMark => {
  const clean = validateInkMarkInput(input, voidsOf);
  const copies = clean.blocks.map((block) => {
    // Exact key order is hashed for `p_<cyrb53>` copy deduplication IDs.
    const record = {
      block: block.block,
      height: block.height,
      lines: block.flatLines.join(' '),
      text: block.text,
      width: block.width,
      ...(block.voids === undefined ? {} : { voids: block.voids }),
    };

    return { id: `p_${digest(JSON.stringify(record))}`, record };
  });
  const origins: number[] = [];
  const runs: number[] = [];

  for (const [at, block] of clean.blocks.entries()) {
    origins.push(block.left, block.top);
    for (const run of block.runs) {
      runs.push(at, run.start, run.end, run.left, run.width);
    }
  }

  return {
    copies,
    mark: {
      at: clean.at,
      author,
      color: clean.brush.color,
      copies: copies.map((c) => c.id).join(' '),
      direction: clean.direction,
      opacity: clean.brush.opacity,
      origins: origins.join(' '),
      size: clean.brush.size,
      ...(clean.brush.style ? { style: clean.brush.style } : {}),
      ...(clean.margin
        ? { reach: clean.margin.reach, side: clean.margin.side }
        : { runs: runs.join(' ') }),
    },
  };
};

const savedList = (value: unknown, name: string) =>
  typeof value === 'string'
    ? value === ''
      ? []
      : value.split(' ')
    : refuse(`${name} must be a string`);

const savedNumbers = (value: unknown, name: string, stride: number) => {
  const numbers = savedList(value, name).map(Number);

  if (numbers.length % stride !== 0) {
    refuse(`${name} must hold ${stride} numbers per entry`);
  }

  return numbers.map((n, at) => numberIn(n, `${name}[${at}]`));
};

// The store keeps an unchanged record as the same object, so each decode is
// cached on its record.
const decodedCopies = new WeakMap<SavedRecord, InkCopy | undefined>();
const decodedMarks = new WeakMap<
  SavedRecord,
  Readonly<{ mark?: InkMark; named: ReadonlyArray<SavedRecord | undefined> }>
>();

const decodeCopy = (id: string, record: SavedRecord): InkCopy | undefined =>
  readSaved(() => {
    inkDecodeWork.copies += 1;

    const nums = savedNumbers(record.lines, 'lines', 5);
    const parsedLines: InkLine[] = [];

    for (let at = 0; at < nums.length; at += 5) {
      parsedLines.push({
        end: nums[at],
        height: nums[at + 4],
        left: nums[at + 1],
        top: nums[at + 2],
        width: nums[at + 3],
      });
    }

    const { block, flatLines, height, lines, text, voids, width } =
      validateCopy({ ...record, lines: parsedLines }, 'copy');

    if (flatLines.join(' ') !== record.lines) {
      refuse('a saved copy must be what add writes');
    }

    return frozen({
      block,
      height,
      id,
      lines,
      text,
      width,
      ...(voids === undefined ? {} : { voids }),
    });
  });

const decodeMark = (
  id: string,
  record: SavedRecord,
  copyOf: (id: string) => InkCopy | undefined
): InkMark | undefined =>
  readSaved(() => {
    inkDecodeWork.marks += 1;

    const copyIds = savedList(record.copies, 'copies');

    if (copyIds.length === 0) refuse('a mark needs at least one block');
    const copies = copyIds.map(
      (cid, at) => copyOf(cid) || refuse(`copies[${at}] must name a saved copy`)
    );

    if (new Set(copies.map((c) => c.block)).size !== copies.length) {
      refuse('a mark names each block once');
    }

    const origins = savedNumbers(record.origins, 'origins', 2);

    if (
      origins.length !== copies.length * 2 ||
      origins.join(' ') !== record.origins
    ) {
      refuse('a saved mark must be what add writes');
    }

    const blockRuns: InkRun[][] = copies.map(() => []);
    let margin: InkMargin | undefined;

    if (record.runs === undefined) {
      margin = validateMargin({ reach: record.reach, side: record.side });
    } else {
      const rawRuns = savedNumbers(record.runs, 'runs', 5);
      const packed: number[] = [];
      let prevIdx = 0;

      for (let at = 0; at < rawRuns.length; at += 5) {
        const idx = offsetIn(
          rawRuns[at],
          `runs[${at}]`,
          prevIdx,
          copies.length - 1
        );
        const copy = copies[idx];

        if (copy.lines.length === 0) refuse('a zero-line block marks no words');
        prevIdx = idx;

        const run = validateRun(
          {
            end: rawRuns[at + 2],
            left: rawRuns[at + 3],
            start: rawRuns[at + 1],
            width: rawRuns[at + 4],
          },
          `runs[${at}]`,
          copy.text.length
        );

        packed.push(idx, run.start, run.end, run.left, run.width);
        blockRuns[idx].push(run);
      }
      if (packed.join(' ') !== record.runs) {
        refuse('a saved mark must be what add writes');
      }
    }

    const author =
      typeof record.author === 'string'
        ? record.author
        : refuse('author must be a string');

    if (record.style === 'solid') {
      refuse('style must be a valid non-default ink brush style');
    }

    return frozen({
      at: numberIn(record.at, 'at', 0),
      author,
      blocks: copies.map((copy, i) => ({
        copy: copy.id,
        left: origins[i * 2],
        runs: blockRuns[i],
        top: origins[i * 2 + 1],
      })),
      brush: validateInkBrush({
        color: record.color,
        opacity: record.opacity,
        size: record.size,
        style: record.style,
      }),
      direction: directionIn(record.direction),
      id,
      ...(margin ? { margin } : {}),
      samples: decodePoints(textIn(record.points, 'points')),
    });
  });

export const copyIn = (copies: RecordSetVersion, id: string) => {
  const record = readRecord(copies, id);

  if (record && !decodedCopies.has(record)) {
    decodedCopies.set(record, decodeCopy(id, record));
  }

  return record && decodedCopies.get(record);
};

export const markIn = (
  id: string,
  record: SavedRecord,
  copies: RecordSetVersion
) => {
  const named = (copiesOf(record) ?? []).map((cid) => readRecord(copies, cid));
  const decoded = decodedMarks.get(record);

  if (decoded?.named.every((copy, at) => copy === named[at])) {
    return decoded.mark;
  }

  const mark = decodeMark(id, record, (cid) => copyIn(copies, cid));

  decodedMarks.set(record, { mark, named });

  return mark;
};

export const stringListOf = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;

  const unique: string[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }

  return unique.length > 0 ? Object.freeze(unique) : undefined;
};

const isChangeLinkedMeta = (meta: InkDigitizedMeta | undefined): boolean =>
  Boolean(meta?.changeIds?.length && !meta.threadIds?.length);

const extractDigitizedMeta = (
  record: SavedRecord | InkDigitizedMeta,
  mutable = false
): Record<string, unknown> & InkDigitizedMeta => {
  const changeIds = stringListOf(record.changeIds);
  const threadIds = stringListOf(record.threadIds);

  return {
    ...(isNumber(record.at) ? { at: record.at } : {}),
    ...(typeof record.by === 'string' && record.by.length > 0
      ? { by: record.by }
      : {}),
    ...(changeIds ? { changeIds: mutable ? [...changeIds] : changeIds } : {}),
    ...(typeof record.roundId === 'string' && record.roundId.length > 0
      ? { roundId: record.roundId }
      : {}),
    ...(threadIds ? { threadIds: mutable ? [...threadIds] : threadIds } : {}),
  };
};

export const normalizeDigitizedMeta = (
  meta: InkDigitizedMeta
): Readonly<Record<string, unknown>> => extractDigitizedMeta(meta, true);

const decodeDigitizedMeta = (
  record: SavedRecord | undefined
): InkDigitizedMeta | undefined =>
  record ? Object.freeze(extractDigitizedMeta(record)) : undefined;

const changeLinkedDigitizedCache = new WeakMap<
  NonNullable<RecordSetVersion>,
  boolean
>();

export const hasChangeLinkedDigitized = (
  digitized: RecordSetVersion
): boolean => {
  if (!digitized) return false;
  const hit = changeLinkedDigitizedCache.get(digitized);

  if (hit !== undefined) return hit;

  const linked = recordSetIds(digitized).some((id) =>
    isChangeLinkedMeta(decodeDigitizedMeta(readRecord(digitized, id)))
  );

  changeLinkedDigitizedCache.set(digitized, linked);

  return linked;
};

export const readEffectiveDigitized = (
  editor: RuntimeAnyEditor,
  digitized: RecordSetVersion | undefined,
  id: string
): InkDigitizedMeta | undefined => {
  const meta = digitized
    ? decodeDigitizedMeta(readRecord(digitized, id))
    : undefined;

  if (!meta) return undefined;
  if (meta.changeIds && isChangeLinkedMeta(meta)) {
    const bridge = readAuthoredChangeBridge(editor);

    if (
      bridge &&
      meta.changeIds.every((cid) => bridge.outcome(cid) === 'rejected')
    ) {
      return undefined;
    }
  }

  return meta;
};

export const canRemoveMarkAuthor = (
  editor: RuntimeAnyEditor,
  author: unknown
): boolean => {
  const access = readEditorSyncAccess(editor);
  if (access === 'read') return false;
  return (
    (!isProposeOnlyView(editor) && access !== 'suggest') ||
    (typeof author === 'string' && author === readEditorAuthor(editor))
  );
};

export const writeEncodedMark = (
  tx: Transaction,
  id: string,
  encoded: InkEncodedMark,
  points: string,
  replaceExisting: boolean
) => {
  const existingCopies = getRecordSetVersion(
    getValueRecords(tx.getValue()),
    COPIES
  );
  const copyIds: string[] = [];

  for (const copy of encoded.copies) {
    let copyId = copy.id;
    let existing = readRecord(existingCopies, copyId);

    while (
      existing !== undefined &&
      (Object.keys(existing).length !== Object.keys(copy.record).length ||
        !sameFields(copy.record, existing))
    ) {
      copyId = `${copy.id}_${nanoid(6)}`;
      existing = readRecord(existingCopies, copyId);
    }
    copyIds.push(copyId);
    if (existing === undefined) recordSet(tx, COPIES, copyId, copy.record);
  }
  if (!replaceExisting) {
    recordSet(tx, MARKS, id, {
      ...encoded.mark,
      copies: copyIds.join(' '),
      points,
    });

    return;
  }

  const set: Record<string, unknown> = {
    copies: copyIds.join(' '),
    direction: encoded.mark.direction,
    origins: encoded.mark.origins,
    points,
  };
  let unset: readonly string[] | undefined;

  if (typeof encoded.mark.runs === 'string') {
    set.runs = encoded.mark.runs;
    unset = ['reach', 'side'];
  } else if (typeof encoded.mark.side === 'string') {
    set.side = encoded.mark.side;
    set.reach = encoded.mark.reach;
    unset = ['runs'];
  }
  recordPatch(tx, MARKS, id, { set, ...(unset ? { unset } : {}) });
};

export const referencedCopyIds = (marks: RecordSetVersion | undefined) => {
  const referenced = new Set<string>();

  if (!marks) return referenced;
  for (const markId of recordSetIds(marks)) {
    const rec = readRecord(marks, markId);

    if (!rec) continue;
    for (const copyId of copiesOf(rec) ?? []) referenced.add(copyId);
  }

  return referenced;
};

export const pruneUnreferencedCopies = (
  tx: Transaction,
  candidates?: Iterable<string>
) => {
  const store = getValueRecords(tx.getValue());
  const finalCopies = getRecordSetVersion(store, COPIES);

  if (!finalCopies) return;

  const referenced = referencedCopyIds(getRecordSetVersion(store, MARKS));

  for (const copyId of candidates ?? recordSetIds(finalCopies)) {
    if (
      !referenced.has(copyId) &&
      readRecord(finalCopies, copyId) !== undefined
    ) {
      recordDelete(tx, COPIES, copyId);
    }
  }
};
