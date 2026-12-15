import {
  type InternalEditorRuntime,
  setEditorRuntime,
} from '../core/editor-runtime';
import type {
  AnyEditor,
  CreateEditorOptions,
  Descendant,
  Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorMarks,
  EditorSelection,
  Element,
  Location,
  Node,
  NodeEntry,
  NodeKey,
  Path,
  Point,
  Range,
  Selection,
  Text,
  Value,
} from '../interfaces';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import {
  attachEditorKernel,
  buildKernelChange,
  createRegisteredCoreEditor,
  EditorKernel,
  getKernelPluginInstaller,
  hydrateKernelIfRegistered,
  isCoreHydratorRegistered,
  KERNEL_CHANGE_SNAPSHOTS,
  KERNEL_PLUGIN_META,
  type KernelApplyStepsResult,
  NEEDS_CORE_HYDRATION,
  readKernelIndex,
  serializeKernelChange,
  TX_HAS_DOM,
  TX_HAS_GUARDS,
  TX_HAS_LISTENERS,
  TX_HAS_TELEMETRY,
} from './editor-kernel';
import {
  applyKernelStep,
  createChangeSet,
  EMPTY_CHANGE_SET,
  getNodeAtPath,
  type KernelChangeSet,
  type KernelStep,
  mapPathThroughStep,
  mapPointThroughStep,
} from './steps';

const DEFAULT_OPEN_SCHEMA_IDENTITY = Object.freeze({
  fingerprint: 'fnv1a64:4ab826046e3713a7',
  kind: 'derived' as const,
});
const EMPTY_CONTENT_ROOTS = Object.freeze({});
const EMPTY_OWNED_ROOTS: readonly string[] = Object.freeze([]);
const DEFAULT_SLICE_POLICY = Object.freeze({
  endMatter: false,
  plainText: false,
  preserveContext: false,
  replaceWhenCovered: true,
});

const ACTIVE_TELEMETRY_COUNTER = Symbol.for(
  'editor.activeTelemetryWorkCounter'
);
const throwNeedsCoreHydration = (): never => {
  throw NEEDS_CORE_HYDRATION;
};

const GRAPHEME_SEGMENTER: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const stepBackwardGrapheme = (
  text: string,
  offset: number,
  distance: number
): number => {
  if (offset <= 0 || distance <= 0) return Math.max(0, offset);
  const seg = GRAPHEME_SEGMENTER;

  if (seg) {
    const starts: number[] = [];

    for (const part of seg.segment(text.slice(0, offset))) {
      starts.push(part.index);
    }
    if (starts.length === 0) return 0;

    return starts[Math.max(0, starts.length - distance)] ?? 0;
  }
  let pos = offset;

  for (let step = 0; step < distance && pos > 0; step += 1) {
    pos -= 1;
    const low = text.charCodeAt(pos);

    if (pos > 0 && low >= 0xdc_00 && low <= 0xdf_ff) {
      const high = text.charCodeAt(pos - 1);

      if (high >= 0xd8_00 && high <= 0xdb_ff) {
        pos -= 1;
      }
    }
  }

  return pos;
};

const stepForwardGrapheme = (
  text: string,
  offset: number,
  distance: number
): number => {
  if (offset >= text.length || distance <= 0) {
    return Math.min(text.length, offset);
  }
  const seg = GRAPHEME_SEGMENTER;

  if (seg) {
    let count = 0;

    for (const part of seg.segment(text.slice(offset))) {
      count += 1;
      if (count >= distance) {
        return offset + part.index + part.segment.length;
      }
    }

    return text.length;
  }
  let pos = offset;

  for (let step = 0; step < distance && pos < text.length; step += 1) {
    const high = text.charCodeAt(pos);

    pos += 1;
    if (pos < text.length && high >= 0xd8_00 && high <= 0xdb_ff) {
      const low = text.charCodeAt(pos);

      if (low >= 0xdc_00 && low <= 0xdf_ff) {
        pos += 1;
      }
    }
  }

  return pos;
};

const extractTextBetweenPoints = (
  children: readonly Descendant[],
  start: Point,
  end: Point
): string => {
  let out = '';
  let started = false;
  let finished = false;

  const walk = (nodes: readonly Descendant[], prefix: number[]): void => {
    for (let i = 0; i < nodes.length && !finished; i += 1) {
      const node = nodes[i];
      const curPath = [...prefix, i];

      if (isTx(node)) {
        const isStart = !started && PathApi.equals(curPath, start.path);
        const isEnd = PathApi.equals(curPath, end.path);

        if (isStart && isEnd) {
          out += node.text.slice(start.offset, end.offset);
          finished = true;

          return;
        }
        if (isStart) {
          started = true;
          out += node.text.slice(start.offset);
        } else if (isEnd) {
          out += node.text.slice(0, end.offset);
          finished = true;

          return;
        } else if (started) {
          out += node.text;
        }
      } else if (isEl(node)) {
        walk(node.children, curPath);
      }
    }
  };

  walk(children, []);

  return out;
};

const collectSubtreeNodes = (node: Descendant, out: object[]): void => {
  out.push(node);
  if (isEl(node)) {
    for (const child of node.children) {
      collectSubtreeNodes(child, out);
    }
  }
};

const DEFAULT_PARAGRAPH = (): Descendant[] => [
  { children: [{ text: '' }], type: 'paragraph' },
];

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const isPlainObject = (v: object): boolean => {
  const proto = Object.getPrototypeOf(v);

  if (proto === Object.prototype || proto === null) return true;
  // Cross-realm plain object check (e.g. vm.runInNewContext)
  if (
    proto !== null &&
    typeof proto === 'object' &&
    Object.getPrototypeOf(proto) === null &&
    Object.prototype.toString.call(v) === '[object Object]'
  ) {
    return true;
  }

  return false;
};

const isPlainArray = (v: unknown): v is unknown[] => {
  if (!Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);

  if (proto === Array.prototype) return true;

  return (
    proto !== null &&
    typeof proto === 'object' &&
    Object.getPrototypeOf(proto) !== null &&
    Object.getPrototypeOf(Object.getPrototypeOf(proto)) === null
  );
};

const assertNoAccessor = (obj: object, key: string): void => {
  const desc = Object.getOwnPropertyDescriptor(obj, key);

  if (desc && (desc.get !== undefined || desc.set !== undefined)) {
    throw new TypeError(`Noncanonical accessor property "${key}".`);
  }
};

const normalizeCrossRealmValue = (v: unknown, seen: Set<object>): unknown => {
  if (v === null || typeof v !== 'object') return v;
  if (seen.has(v)) {
    throw new TypeError('Cyclic document value is not supported.');
  }
  if (Array.isArray(v)) {
    if (!isPlainArray(v)) {
      throw new TypeError('Noncanonical array container in document value.');
    }
    seen.add(v);
    const out = new Array(v.length);

    for (let i = 0; i < v.length; i += 1) {
      out[i] = normalizeCrossRealmValue(v[i], seen);
    }
    seen.delete(v);

    return out;
  }
  if (!isPlainObject(v)) {
    throw new TypeError('Noncanonical object container in document value.');
  }
  seen.add(v);
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(v)) {
    assertNoAccessor(v, key);
    out[key] = normalizeCrossRealmValue(
      (v as Record<string, unknown>)[key],
      seen
    );
  }
  seen.delete(v);

  return out;
};

const validateNodeListFast = (list: unknown, label: string): Descendant[] => {
  if (!isPlainArray(list)) {
    throw new Error(`${label} is invalid! Expected a list of elements.`);
  }
  const sameRealmArray = Object.getPrototypeOf(list) === Array.prototype;
  let needsNormalize = !sameRealmArray;

  if (!needsNormalize) {
    for (const node of list) {
      if (typeof node !== 'object' || node === null) {
        throw new Error(`${label} is invalid! Expected a list of elements.`);
      }
      const proto = Object.getPrototypeOf(node);

      if (proto !== Object.prototype && proto !== null) {
        if (!isPlainObject(node)) {
          throw new Error(`${label} is invalid! Expected plain node objects.`);
        }
        needsNormalize = true;
        break;
      }
      if (!Array.isArray((node as Element).children)) {
        throw new Error(`${label} is invalid! Expected a list of elements.`);
      }
    }
  }

  if (needsNormalize) {
    return normalizeCrossRealmValue(list, new Set()) as Descendant[];
  }

  return list as Descendant[];
};

const parseInitialValue = (
  raw: unknown
): Readonly<{
  children: Descendant[];
  explicit: boolean;
  meta: Record<string, unknown> | undefined;
  roots: Record<string, Descendant[]> | null;
}> => {
  if (raw === undefined) {
    return {
      children: DEFAULT_PARAGRAPH(),
      explicit: false,
      meta: undefined,
      roots: null,
    };
  }
  if (Array.isArray(raw)) {
    const children = validateNodeListFast(raw, 'initialValue');

    if (children.length === 0) {
      throw new Error(
        'initialValue is invalid! Expected at least one element.'
      );
    }

    return { children, explicit: true, meta: undefined, roots: null };
  }
  if (typeof raw !== 'object' || raw === null || !isPlainObject(raw)) {
    throw new Error('initialValue is invalid! Expected a list of elements.');
  }
  let rec = raw as Record<string, unknown>;
  let isPersistedEnvelope = false;

  if (
    Object.hasOwn(rec, 'document') &&
    Object.hasOwn(rec, 'schema') &&
    !Object.hasOwn(rec, 'children') &&
    rec.document !== null &&
    typeof rec.document === 'object'
  ) {
    isPersistedEnvelope = true;
    if (Array.isArray(rec.document)) {
      const children = validateNodeListFast(rec.document, 'initialValue');

      return { children, explicit: true, meta: undefined, roots: null };
    }
    rec = rec.document as Record<string, unknown>;
  }
  const isFrozenEnvelope = Object.isFrozen(rec);

  if (!isFrozenEnvelope && Object.hasOwn(rec, 'children')) {
    assertNoAccessor(rec, 'children');
  }
  const children = validateNodeListFast(rec.children, 'initialValue');

  if (children.length === 0 && !isPersistedEnvelope) {
    throw new Error('initialValue is invalid! Expected at least one element.');
  }

  let roots: Record<string, Descendant[]> | null = null;

  if (rec.roots !== undefined) {
    if (!isFrozenEnvelope) {
      assertNoAccessor(rec, 'roots');
    }
    if (
      typeof rec.roots !== 'object' ||
      rec.roots === null ||
      !isPlainObject(rec.roots)
    ) {
      throw new TypeError('initialValue.roots must be a plain object.');
    }
    const rawRoots =
      Object.getPrototypeOf(rec.roots) === Object.prototype
        ? (rec.roots as Record<string, unknown>)
        : (normalizeCrossRealmValue(rec.roots, new Set()) as Record<
            string,
            unknown
          >);
    const nextRoots: Record<string, Descendant[]> = {};

    for (const k of Object.keys(rawRoots)) {
      if (!Object.hasOwn(rawRoots, k)) continue;
      nextRoots[k] = validateNodeListFast(
        rawRoots[k],
        `initialValue.roots.${k}`
      );
    }
    if (Object.keys(nextRoots).length > 0) roots = nextRoots;
  }

  let meta: Record<string, unknown> | undefined;

  if (rec.meta !== undefined) {
    assertNoAccessor(rec, 'meta');
    if (
      typeof rec.meta !== 'object' ||
      rec.meta === null ||
      !isPlainObject(rec.meta)
    ) {
      throw new TypeError('initialValue.meta must be a plain object.');
    }
    meta =
      Object.getPrototypeOf(rec.meta) === Object.prototype
        ? (rec.meta as Record<string, unknown>)
        : (normalizeCrossRealmValue(rec.meta, new Set()) as Record<
            string,
            unknown
          >);
  }

  return { children, explicit: true, meta, roots };
};

const firstTextEntry = (
  children: readonly Descendant[],
  prefix: Path = []
): [Text, Path] | null => {
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const p = [...prefix, i];

    if (isTx(node)) return [node, p];
    if (isEl(node)) {
      const found = firstTextEntry(node.children, p);

      if (found) return found;
    }
  }

  return null;
};

const lastTextEntry = (
  children: readonly Descendant[],
  prefix: Path = []
): [Text, Path] | null => {
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const node = children[i];
    const p = [...prefix, i];

    if (isTx(node)) return [node, p];
    if (isEl(node)) {
      const found = lastTextEntry(node.children, p);

      if (found) return found;
    }
  }

  return null;
};

const textStringOf = (node: Node): string => {
  if (isTx(node)) return node.text;
  if (!isEl(node)) return '';
  let out = '';

  for (const child of node.children) {
    out += textStringOf(child);
  }

  return out;
};

const findPathOfNode = (
  children: readonly Descendant[],
  target: object,
  prefix: Path = []
): Path | null => {
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const p = [...prefix, i];

    if (node === target) return p;
    if (isEl(node)) {
      const found = findPathOfNode(node.children, target, p);

      if (found) return found;
    }
  }

  return null;
};

const resolvePathFromLocation = (
  children: readonly Descendant[],
  at: Location | undefined,
  selection: Selection
): Path | null => {
  const loc = at ?? selection;

  if (loc === null || loc === undefined) return null;
  if (Array.isArray(loc)) return loc as Path;
  if (typeof loc === 'object') {
    if ('path' in loc && Array.isArray(loc.path)) {
      return loc.path;
    }
    if ('anchor' in loc && loc.anchor) {
      return loc.anchor.path;
    }
  }

  return null;
};

const resolvePointFromLocation = (
  children: readonly Descendant[],
  at: Location | undefined,
  selection: Selection,
  edge: 'end' | 'start' = 'start'
): Point | null => {
  const loc = at ?? selection;

  if (loc === null || loc === undefined) return null;
  if (typeof loc === 'object' && !Array.isArray(loc)) {
    if ('path' in loc && typeof loc.offset === 'number') {
      return loc;
    }
    if ('anchor' in loc && 'focus' in loc) {
      const r = loc;

      return edge === 'end' ? RangeApi.end(r) : RangeApi.start(r);
    }
  }
  if (Array.isArray(loc)) {
    const node = getNodeAtPath(children, loc as Path);

    if (!node) return null;
    if (isTx(node)) {
      return {
        offset: edge === 'end' ? node.text.length : 0,
        path: loc as Path,
      };
    }
    if (isEl(node)) {
      const entry =
        edge === 'end'
          ? lastTextEntry(node.children, loc as Path)
          : firstTextEntry(node.children, loc as Path);

      return entry
        ? { offset: edge === 'end' ? entry[0].text.length : 0, path: entry[1] }
        : null;
    }
  }

  return null;
};

const resolveRangeFromLocation = (
  children: readonly Descendant[],
  at: Location | undefined,
  selection: Selection
): Range | null => {
  const loc = at ?? selection;

  if (loc === null || loc === undefined) return null;
  if (typeof loc === 'object' && !Array.isArray(loc)) {
    if ('anchor' in loc && 'focus' in loc) {
      return { anchor: loc.anchor, focus: loc.focus };
    }
    if ('path' in loc && typeof loc.offset === 'number') {
      return { anchor: loc, focus: loc };
    }
  }
  if (Array.isArray(loc)) {
    const start = resolvePointFromLocation(children, loc, selection, 'start');
    const end = resolvePointFromLocation(children, loc, selection, 'end');

    return start && end ? { anchor: start, focus: end } : null;
  }

  return null;
};

const mapSelectionThroughStep = (
  sel: Selection,
  step: KernelStep
): Selection => {
  if (!sel || typeof sel !== 'object' || !('anchor' in sel && 'focus' in sel)) {
    return sel;
  }
  const a = mapPointThroughStep(sel.anchor, step);
  const f = mapPointThroughStep(sel.focus, step);

  if (!a || !f) return null;

  return a === sel.anchor && f === sel.focus
    ? sel
    : { ...sel, anchor: a, focus: f };
};

const extractTextMarks = (node: Text): EditorMarks => {
  const marks: Record<string, unknown> = {};

  for (const k of Object.keys(node)) {
    if (k !== 'text') marks[k] = (node as Record<string, unknown>)[k];
  }

  return marks;
};

const createSnapshotIndex = (
  kernel: EditorKernel,
  nodes: readonly Descendant[]
) =>
  Object.freeze({
    entries: () => {
      const out: Array<readonly [NodeKey, Path]> = [];
      const walk = (list: readonly Descendant[], prefix: Path) => {
        for (let i = 0; i < list.length; i += 1) {
          const node = list[i];
          const path = Object.freeze([...prefix, i]);

          out.push(Object.freeze([kernel.keyOf(node), path] as const));
          if (isEl(node)) walk(node.children, path);
        }
      };

      walk(nodes, []);

      return Object.freeze(out);
    },
    keyAt: (path: Path) => {
      if (!path || path.length === 0) return null;
      const node = getNodeAtPath(nodes, path);

      return node ? kernel.keyOf(node) : null;
    },
    pathOf: (nodeKey: NodeKey) => {
      const node = kernel.getNodeByKey(nodeKey);
      const direct = node ? findPathOfNode(nodes, node) : null;

      if (direct) return direct;
      const findByKey = (
        list: readonly Descendant[],
        prefix: Path
      ): Path | null => {
        for (let i = 0; i < list.length; i += 1) {
          const candidate = list[i];
          const p = [...prefix, i];

          if (kernel.nodeToKey.get(candidate) === nodeKey) return p;
          if (isEl(candidate)) {
            const found = findByKey(candidate.children, p);

            if (found) return found;
          }
        }

        return null;
      };

      return findByKey(nodes, []);
    },
  });

const makeCommitChanged = (
  kernel: EditorKernel,
  afterChildren: readonly Descendant[],
  steps: readonly KernelStep[],
  selectionChanged: boolean,
  marksChanged: boolean
) => {
  let hasText = false;
  let hasStructure = false;
  let hasProps = false;
  let hasReplace = false;
  const touchedPaths: Path[] = [];

  for (const step of steps) {
    const k = step.kind;

    if (k === 'text-splice') {
      hasText = true;
      touchedPaths.push(step.path);
    } else if (k === 'node-props') {
      hasProps = true;
      touchedPaths.push(step.path);
    } else if (k === 'replace-doc') {
      hasReplace = true;
    } else {
      hasStructure = true;
      if (k === 'child-splice') {
        touchedPaths.push(
          step.path.length === 0 ? [step.index] : [...step.path, step.index]
        );
      } else if ('path' in step && Array.isArray(step.path)) {
        touchedPaths.push(step.path);
      }
    }
  }
  const hasDoc = steps.length > 0;

  const has = (kind: string): boolean => {
    switch (kind) {
      case 'decoration':
      case 'document': {
        return hasDoc;
      }
      case 'marks': {
        return marksChanged || hasProps;
      }
      case 'properties': {
        return hasProps;
      }
      case 'replace': {
        return hasReplace;
      }
      case 'root-order': {
        return hasStructure || hasReplace;
      }
      case 'selection': {
        return selectionChanged;
      }
      case 'structure': {
        return hasStructure || hasReplace;
      }
      case 'text': {
        return hasText || hasStructure || hasReplace;
      }
      default: {
        return false;
      }
    }
  };

  const nodeKeys = (kind?: string): readonly NodeKey[] => {
    if (!hasDoc) return [];
    const seen = new Set<NodeKey>();
    const addPathAndAncestors = (p: Path) => {
      for (let len = 1; len <= p.length; len += 1) {
        const node = getNodeAtPath(afterChildren, p.slice(0, len));

        if (node) seen.add(kernel.keyOf(node));
      }
    };

    if (hasReplace || touchedPaths.length === 0) {
      for (const child of afterChildren) {
        seen.add(kernel.keyOf(child));
      }
    } else if (kind === 'path' && hasStructure) {
      let lo = Infinity;

      for (const tp of touchedPaths) {
        const idx = tp[0];

        if (typeof idx === 'number' && idx < lo) lo = idx;
      }
      const start = lo === Infinity ? 0 : lo;

      for (let i = start; i < afterChildren.length; i += 1) {
        seen.add(kernel.keyOf(afterChildren[i]));
      }
    } else {
      for (const tp of touchedPaths) {
        addPathAndAncestors(tp);
      }
    }

    return [...seen];
  };

  const topLevelRanges = (): ReadonlyArray<readonly [number, number]> => {
    if (!hasDoc) return [];
    if (hasReplace || touchedPaths.length === 0) {
      return afterChildren.length > 0 ? [[0, afterChildren.length - 1]] : [];
    }
    let lo = Infinity;
    let hi = -1;

    for (const tp of touchedPaths) {
      const idx = tp[0];

      if (typeof idx === 'number') {
        if (idx < lo) lo = idx;
        if (idx > hi) hi = idx;
      }
    }
    if (hasStructure && afterChildren.length > 0 && lo !== Infinity) {
      hi = Math.max(hi, afterChildren.length - 1);
    }

    return hi >= lo ? [[lo, hi]] : [];
  };

  return {
    has,
    hasAny: (...kinds: string[]) => kinds.some(has),
    nodeKeys,
    paths: () => touchedPaths,
    topLevelRanges,
  };
};

const EMPTY_EFFECTS: readonly never[] = Object.freeze([]);

class KernelCommitSnapshot {
  readonly children: readonly Descendant[];
  readonly selection: Selection;
  readonly version: number;
  private readonly _kernel: EditorKernel;
  private _index: ReturnType<typeof createSnapshotIndex> | null = null;

  constructor(
    kernel: EditorKernel,
    children: readonly Descendant[],
    selection: Selection,
    version: number
  ) {
    this._kernel = kernel;
    this.children = children;
    this.selection = selection;
    this.version = version;
  }

  get index(): ReturnType<typeof createSnapshotIndex> {
    if (this._index === null) {
      this._index = createSnapshotIndex(this._kernel, this.children);
    }

    return this._index;
  }
}

class KernelCommit {
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly author: string | undefined;
  readonly effects: readonly never[] = EMPTY_EFFECTS;
  readonly origin: string | undefined;
  readonly previousVersion: number;
  readonly selectionAfter: Selection;
  readonly selectionBefore: Selection;
  readonly selectionChanged: boolean;
  readonly steps: readonly KernelStep[];
  readonly tags: readonly string[];
  readonly timestamp: number;
  readonly version: number;
  private readonly _afterChildren: readonly Descendant[];
  private readonly _beforeChildren: readonly Descendant[];
  private readonly _kernel: EditorKernel;
  private readonly _marksChanged: boolean;
  private _after: KernelCommitSnapshot | null = null;
  private _before: KernelCommitSnapshot | null = null;
  private _changed: ReturnType<typeof makeCommitChanged> | null = null;
  private _changes: KernelChangeSet | null = null;
  private _inverseChanges: KernelChangeSet | null = null;

  constructor(
    kernel: EditorKernel,
    beforeChildren: readonly Descendant[],
    afterChildren: readonly Descendant[],
    beforeSelection: Selection,
    afterSelection: Selection,
    steps: readonly KernelStep[],
    prevVersion: number,
    version: number,
    selectionChanged: boolean,
    marksChanged: boolean,
    tags: readonly string[],
    annotations: Readonly<Record<string, unknown>>,
    origin: string | undefined,
    author: string | undefined
  ) {
    this._kernel = kernel;
    this._beforeChildren = beforeChildren;
    this._afterChildren = afterChildren;
    this._marksChanged = marksChanged;
    this.annotations = annotations;
    this.author = author;
    this.origin = origin;
    this.previousVersion = prevVersion;
    this.selectionAfter = afterSelection;
    this.selectionBefore = beforeSelection;
    this.selectionChanged = selectionChanged;
    this.steps = steps;
    this.tags = tags;
    this.timestamp = Date.now();
    this.version = version;
  }

  get before(): KernelCommitSnapshot {
    if (this._before === null) {
      this._before = new KernelCommitSnapshot(
        this._kernel,
        this._beforeChildren,
        this.selectionBefore,
        this.previousVersion
      );
    }

    return this._before;
  }

  get after(): KernelCommitSnapshot {
    if (this._after === null) {
      this._after = new KernelCommitSnapshot(
        this._kernel,
        this._afterChildren,
        this.selectionAfter,
        this.version
      );
    }

    return this._after;
  }

  get changes(): KernelChangeSet {
    if (this._changes === null) {
      const beforeChildren = this._beforeChildren;
      const afterChildren = this._afterChildren;
      const { steps } = this;
      const built = buildKernelChange(
        { children: beforeChildren } as EditorDocumentValue,
        { children: afterChildren } as EditorDocumentValue
      );

      if (built) {
        this._changes = built as KernelChangeSet;

        return this._changes;
      }
      const raw =
        steps.length === 0 ? EMPTY_CHANGE_SET : createChangeSet(steps);

      this._changes = Object.assign(Object.create(null), raw, {
        [KERNEL_CHANGE_SNAPSHOTS]: {
          after: { children: afterChildren },
          before: { children: beforeChildren },
        },
        toJSON: () =>
          serializeKernelChange(
            { children: beforeChildren } as EditorDocumentValue,
            { children: afterChildren } as EditorDocumentValue,
            steps
          ),
      }) as KernelChangeSet;
    }

    return this._changes;
  }

  get inverseChanges(): KernelChangeSet {
    if (this._inverseChanges === null) {
      const built = buildKernelChange(
        { children: this._afterChildren } as EditorDocumentValue,
        { children: this._beforeChildren } as EditorDocumentValue
      );

      this._inverseChanges = built
        ? (built as KernelChangeSet)
        : this.changes.invert();
    }

    return this._inverseChanges;
  }

  get changed(): ReturnType<typeof makeCommitChanged> {
    if (this._changed === null) {
      this._changed = makeCommitChanged(
        this._kernel,
        this._afterChildren,
        this.steps,
        this.selectionChanged,
        this._marksChanged
      );
    }

    return this._changed;
  }

  keyOf(node: object): NodeKey {
    return this._kernel.keyOf(node);
  }
}

type KernelAnchorEntry = {
  deleted: boolean;
  kind: 'path' | 'point' | 'range';
  released: boolean;
  root: string;
  upgraded: {
    release: () => void;
    resolve: (targetEditor?: AnyEditor) => unknown;
  } | null;
  value: unknown;
};

let nextKernelEditorId = 0;

/**
 * Create one unified monomorphic `EditorKernel`-backed editor.
 * Zero static imports of heavy optional core subsystems (`editor-schema`,
 * `document-change`, `v4`, `snapshot-index`, `identity-owner`, `owner-store`,
 * `transaction-runner`, `slice-fit`, `anchor-state`, `branch`, `lens`,
 * `index-engine`, `speculative`, `telemetry`).
 */
export function createKernelEditor<
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant = false,
  forceLean = false
): Editor<V, TPlugins> {
  if (!forceLean && isCoreHydratorRegistered()) {
    let optInLean = false;
    let hasCorePlugin = false;
    const scan = (item: unknown): void => {
      if (Array.isArray(item)) {
        for (const sub of item) scan(sub);
      } else if (item && typeof item === 'object') {
        const reg = getKernelPluginInstaller(item);

        if (reg?.isCore) hasCorePlugin = true;
        const meta = (item as { [KERNEL_PLUGIN_META]?: { name?: string } })[
          KERNEL_PLUGIN_META
        ];

        if (meta?.name === 'history' && !reg?.isCore) {
          optInLean = true;
        }
      }
    };

    if (options.plugins) scan(options.plugins);
    if (!optInLean || hasCorePlugin) {
      const direct = createRegisteredCoreEditor(options, dormant);

      if (direct) return direct as Editor<V, TPlugins>;
      const bootKernel = new EditorKernel('main');

      bootKernel.initialOptions = options;
      bootKernel.dormant = dormant;
      const shell = {} as Editor<V, TPlugins>;

      attachEditorKernel(shell, bootKernel);
      hydrateKernelIfRegistered(shell);

      return shell;
    }
  }

  const kernel = new EditorKernel('main');
  const parsed = parseInitialValue(options.initialValue);

  kernel.children = parsed.children;
  kernel.roots = parsed.roots;
  kernel.meta = parsed.meta;
  kernel.initialExplicit = parsed.explicit;
  kernel.initialOptions = options;
  kernel.dormant = dormant;
  kernel.readOnly = options.readOnly === true;
  if (
    options.maxLength !== undefined &&
    (typeof options.maxLength !== 'number' ||
      !Number.isSafeInteger(options.maxLength) ||
      options.maxLength < 0)
  ) {
    throw new RangeError('maxLength must be a non-negative safe integer.');
  }
  kernel.maxLength = options.maxLength;
  kernel.lifecycleErrorSink = options.lifecycleErrorSink as
    | ((error: unknown) => void)
    | undefined;

  let needsCoreBootHydration =
    parsed.roots !== null || options.maxLength !== undefined;

  if (options.initialSelection !== undefined) {
    kernel.selectionExplicit = true;
    if (options.initialSelection === 'start') {
      const first = firstTextEntry(kernel.children);

      kernel.selection = first
        ? SelectionApi.text({
            anchor: { offset: 0, path: first[1] },
            focus: { offset: 0, path: first[1] },
          })
        : null;
    } else if (options.initialSelection === 'end') {
      const last = lastTextEntry(kernel.children);

      kernel.selection = last
        ? SelectionApi.text({
            anchor: { offset: last[0].text.length, path: last[1] },
            focus: { offset: last[0].text.length, path: last[1] },
          })
        : null;
    } else if (options.initialSelection === null) {
      kernel.selection = null;
    } else if (SelectionApi.isSelection(options.initialSelection)) {
      kernel.selection = options.initialSelection;
      if (!SelectionApi.isText(options.initialSelection)) {
        needsCoreBootHydration = true;
      }
    } else {
      throw new Error('Invalid editor selection.');
    }
  }

  let editor!: Editor<V, TPlugins>;
  let txDepth = 0;
  let txSteps: KernelStep[] = [];
  let txBeforeChildren: Descendant[] = kernel.children;
  let txDraftChildren: Descendant[] | null = null;
  let txBeforeSelection: Selection = kernel.selection;
  let txMarksChanged = false;
  let txTags = new Set<string>();
  let txAnnotations: Record<string, unknown> = Object.create(null);
  let txOrigin: string | undefined;
  let txAuthor: string | undefined;
  let txAfterCommitCbs: Array<(commit: unknown) => void> = [];
  let txKeyUpdates: Array<readonly [NodeKey, object]> = [];
  let txRemovedNodes: object[] = [];
  let activeTxToken = 0;
  let nextTxToken = 0;
  const activeAnchors = new Set<KernelAnchorEntry>();

  kernel.onHydrateAnchors = (coreEditor) => {
    for (const entry of activeAnchors) {
      if (entry.released || entry.deleted || entry.upgraded) continue;
      entry.upgraded = (
        coreEditor.anchor as unknown as (target: unknown) => {
          release: () => void;
          resolve: (targetEditor?: AnyEditor) => unknown;
        }
      )(entry.value);
    }
    activeAnchors.clear();
  };

  const flushStagedKeyUpdates = (
    updates: ReadonlyArray<readonly [NodeKey, object]>,
    removedNodes: readonly object[]
  ): void => {
    for (const removed of removedNodes) {
      const k = kernel.nodeToKey.get(removed);

      if (k !== undefined) {
        kernel.keyToNode.delete(k);
      }
    }
    for (const [k, target] of updates) {
      kernel.setNodeForKey(k, target);
    }
  };

  const currentDocValue = (): EditorDocumentValue<V> =>
    ({
      children: kernel.children as unknown as V,
      ...(kernel.meta !== undefined ? { meta: kernel.meta } : {}),
      ...(kernel.roots ? { roots: kernel.roots } : {}),
    }) as EditorDocumentValue<V>;

  const recordStep = (step: KernelStep): void => {
    const prevChildren = kernel.children;
    let copiedRoot = false;

    if (txDepth > 0 && step.kind !== 'replace-doc') {
      if (txDraftChildren === null) {
        txDraftChildren = prevChildren.slice();
        copiedRoot = true;
      }
      // Capture old nodes along step.path BEFORE in-place root slot mutation.
      const prevChain: Descendant[] = [];

      if (
        step.kind === 'text-splice' ||
        step.kind === 'node-props' ||
        step.kind === 'child-splice'
      ) {
        let oldList: readonly Descendant[] = txDraftChildren;

        for (const idx of step.path) {
          const oldNode = oldList[idx];

          if (!oldNode) break;
          prevChain.push(oldNode);
          if (!isEl(oldNode)) break;
          oldList = oldNode.children;
        }
      }
      if (step.kind === 'child-splice' && step.removed.length > 0) {
        for (const rm of step.removed) {
          collectSubtreeNodes(rm, txRemovedNodes);
        }
      } else if (step.kind === 'replace-blocks' && step.removed.length > 0) {
        for (const rm of step.removed) {
          collectSubtreeNodes(rm, txRemovedNodes);
        }
      }

      kernel.children = applyKernelStep(txDraftChildren, step, true);
      txDraftChildren = kernel.children;

      if (prevChain.length > 0 && 'path' in step) {
        let newList: readonly Descendant[] = kernel.children;

        for (let i = 0; i < prevChain.length; i += 1) {
          const oldNode = prevChain[i];
          const newNode = newList[step.path[i]];

          if (!newNode) break;
          if (oldNode !== newNode) {
            const existingKey = kernel.nodeToKey.get(oldNode);

            if (existingKey !== undefined) {
              txKeyUpdates.push([existingKey, newNode]);
            }
          }
          if (!isEl(newNode)) break;
          newList = newNode.children;
        }
      }
    } else {
      copiedRoot = true;
      if (step.kind === 'replace-doc') {
        for (const child of prevChildren) {
          collectSubtreeNodes(child, txRemovedNodes);
        }
      }
      kernel.children = applyKernelStep(prevChildren, step, false);
      txDraftChildren = txDepth > 0 ? kernel.children : null;
      if (
        step.kind === 'text-splice' ||
        step.kind === 'node-props' ||
        step.kind === 'child-splice'
      ) {
        let oldList: readonly Descendant[] = prevChildren;
        let newList: readonly Descendant[] = kernel.children;

        for (const idx of step.path) {
          const oldNode = oldList[idx];
          const newNode = newList[idx];

          if (!oldNode || !newNode) break;
          if (oldNode !== newNode) {
            const existingKey = kernel.nodeToKey.get(oldNode);

            if (existingKey !== undefined) {
              txKeyUpdates.push([existingKey, newNode]);
            }
          }
          if (!isEl(oldNode) || !isEl(newNode)) break;
          oldList = oldNode.children;
          newList = newNode.children;
        }
      }
    }

    const activeCounter =
      (kernel.hookMask & TX_HAS_TELEMETRY) !== 0 && kernel.telemetry?.countWork
        ? kernel.telemetry.countWork
        : (
            globalThis as {
              [ACTIVE_TELEMETRY_COUNTER]?: (
                index: number,
                amount?: number
              ) => void;
            }
          )[ACTIVE_TELEMETRY_COUNTER];

    if (activeCounter) {
      const pathAllocs =
        step.kind === 'text-splice' || step.kind === 'node-props'
          ? Math.max(1, step.path.length)
          : step.kind === 'child-splice'
            ? Math.max(1, step.path.length + step.inserted.length)
            : step.kind === 'replace-doc'
              ? Math.max(1, step.next.length)
              : 1;
      const realCopyWork = (copiedRoot ? prevChildren.length : 0) + pathAllocs;

      activeCounter(0, realCopyWork);
      activeCounter(2, pathAllocs);
      activeCounter(3, pathAllocs);
    }
    if (step.kind === 'replace-doc') {
      if (Object.hasOwn(step, 'nextMeta')) kernel.meta = step.nextMeta;
      if (Object.hasOwn(step, 'nextRoots')) {
        kernel.roots = step.nextRoots ?? null;
      }
    } else if (step.kind === 'root-write') {
      if (step.next === undefined) {
        if (kernel.roots) {
          const next = { ...kernel.roots };

          delete next[step.root];
          kernel.roots = Object.keys(next).length > 0 ? next : null;
        }
      } else {
        kernel.roots = {
          ...kernel.roots,
          [step.root]: step.next.slice(),
        };
      }
    }
    txSteps.push(step);
    kernel.selection = mapSelectionThroughStep(kernel.selection, step);
    if (activeAnchors.size > 0) {
      for (const entry of activeAnchors) {
        if (entry.deleted || entry.released) continue;
        if (entry.kind === 'path') {
          const np = mapPathThroughStep(entry.value as Path, step);

          if (!np) entry.deleted = true;
          else entry.value = np;
        } else if (entry.kind === 'point') {
          const np = mapPointThroughStep(entry.value as Point, step);

          if (!np) entry.deleted = true;
          else entry.value = np;
        } else {
          const r = entry.value as Range;
          const a = mapPointThroughStep(r.anchor, step);
          const f = mapPointThroughStep(r.focus, step);

          if (!a || !f) entry.deleted = true;
          else entry.value = { anchor: a, focus: f };
        }
      }
    }
  };

  // Pre-bound reusable read state view (zero per-read closure allocation)
  const readNodesApi = {
    above: (opts?: {
      at?: Location;
      match?: (n: Node, p: Path) => boolean;
    }) => {
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p) return undefined;
      for (let len = p.length - 1; len >= 1; len -= 1) {
        const ancPath = p.slice(0, len);
        const node = getNodeAtPath(kernel.children, ancPath);

        if (node && (!opts?.match || opts.match(node, ancPath))) {
          return [node, ancPath] as NodeEntry;
        }
      }

      return undefined;
    },
    children: () => kernel.children as unknown as V,
    first: (at?: Location) => {
      const p =
        resolvePathFromLocation(kernel.children, at ?? [], kernel.selection) ??
        [];
      const node = getNodeAtPath(kernel.children, p);

      if (!node) return undefined;
      if (isTx(node)) return [node, p] as NodeEntry;
      if (isEl(node)) {
        const entry = firstTextEntry(node.children, p);

        return entry ? (entry as NodeEntry) : undefined;
      }

      return undefined;
    },
    get: (at: Location | NodeKey) => {
      if (typeof at === 'string') {
        const node = kernel.getNodeByKey(at);

        if (!node) return undefined;
        const p = findPathOfNode(kernel.children, node);

        return p ? ([node as Node, p] as NodeEntry) : undefined;
      }
      const p = resolvePathFromLocation(kernel.children, at, kernel.selection);

      if (!p) return undefined;
      const node = getNodeAtPath(kernel.children, p);

      return node ? ([node, p] as NodeEntry) : undefined;
    },
    has: (at: Location) => {
      const p = resolvePathFromLocation(kernel.children, at, kernel.selection);

      return p !== null && getNodeAtPath(kernel.children, p) !== null;
    },
    last: (at?: Location) => {
      const p =
        resolvePathFromLocation(kernel.children, at ?? [], kernel.selection) ??
        [];
      const node = getNodeAtPath(kernel.children, p);

      if (!node) return undefined;
      if (isTx(node)) return [node, p] as NodeEntry;
      if (isEl(node)) {
        const entry = lastTextEntry(node.children, p);

        return entry ? (entry as NodeEntry) : undefined;
      }

      return undefined;
    },
    leaf: (at: Location) => {
      const pt = resolvePointFromLocation(
        kernel.children,
        at,
        kernel.selection
      );

      if (!pt) throw new Error('Cannot resolve leaf at location.');
      const node = getNodeAtPath(kernel.children, pt.path);

      if (!node || !isTx(node)) {
        throw new Error('Cannot resolve text leaf at location.');
      }

      return [node, pt.path] as NodeEntry<Text>;
    },
    parent: (at: Location) => {
      const p = resolvePathFromLocation(kernel.children, at, kernel.selection);

      if (!p || p.length === 0) throw new Error('Cannot get parent of root.');
      const pp = p.slice(0, -1);
      const node = getNodeAtPath(kernel.children, pp);

      if (!node) throw new Error('Missing parent node.');

      return [node, pp] as NodeEntry;
    },
    isContent: () => true,
    isEmpty: (element: Descendant) => textStringOf(element).length === 0,
    isSelectable: () => true,
    path: (at: Location | NodeKey) => {
      if (typeof at === 'string') {
        const node = kernel.getNodeByKey(at);

        return node ? findPathOfNode(kernel.children, node) : null;
      }

      return resolvePathFromLocation(kernel.children, at, kernel.selection);
    },
    pathByKey: (nodeKey: NodeKey) => {
      const node = kernel.getNodeByKey(nodeKey);

      return node ? findPathOfNode(kernel.children, node) : null;
    },
  };

  const readTextApi = {
    string: (at?: Location) => {
      if (at === undefined) {
        let out = '';

        for (const child of kernel.children) {
          out += textStringOf(child);
        }

        return out;
      }
      const r = resolveRangeFromLocation(kernel.children, at, kernel.selection);

      if (!r) return '';
      const start = RangeApi.start(r);
      const end = RangeApi.end(r);

      if (PathApi.equals(start.path, end.path)) {
        const node = getNodeAtPath(kernel.children, start.path);

        return node && isTx(node)
          ? node.text.slice(start.offset, end.offset)
          : '';
      }

      return extractTextBetweenPoints(kernel.children, start, end);
    },
  };

  const readNormalizedSelection = (): Range | null => {
    const sel = kernel.selection;

    if (!sel) return null;
    if (SelectionApi.isText(sel)) {
      return { anchor: sel.anchor, focus: sel.focus };
    }

    return sel as unknown as Range;
  };

  const readSelectionApi = Object.assign(() => readNormalizedSelection(), {
    isCollapsed: () =>
      kernel.selection !== null &&
      SelectionApi.isText(kernel.selection) &&
      RangeApi.isCollapsed(kernel.selection),
    isExpanded: () =>
      kernel.selection !== null &&
      SelectionApi.isText(kernel.selection) &&
      RangeApi.isExpanded(kernel.selection),
    point: (at: Location, opts?: { edge?: 'end' | 'start' }) => {
      const pt = resolvePointFromLocation(
        kernel.children,
        at,
        kernel.selection,
        opts?.edge ?? 'start'
      );

      if (!pt) throw new Error('Cannot resolve point at location.');

      return pt;
    },
    range: (at: Location, to?: Location) => {
      const a = resolvePointFromLocation(
        kernel.children,
        at,
        kernel.selection,
        'start'
      );
      const b = resolvePointFromLocation(
        kernel.children,
        to ?? at,
        kernel.selection,
        'end'
      );

      if (!a || !b) throw new Error('Cannot resolve range.');

      return { anchor: a, focus: b };
    },
    isValid: (sel: unknown) => {
      hydrateKernelIfRegistered(editor);
      if (kernel.coreHydrated && kernel.coreDelegates) {
        return kernel.coreDelegates.read.selection.isValid(sel);
      }

      return sel === null || (typeof sel === 'object' && sel !== null);
    },
    value: () => kernel.selection,
  });

  const readViewApi = {
    isBlocksReadOnly: () => kernel.readOnly,
    isComposing: () => kernel.composing,
    isFocused: () => kernel.focused,
    isReadOnly: () => kernel.readOnly,
    isViewing: () => kernel.viewing,
    root: () => undefined,
  };

  const readMarks = (): EditorMarks | null => {
    if (kernel.storedMarks) return { ...kernel.storedMarks };
    const sel = kernel.selection;

    if (!sel || !SelectionApi.isText(sel)) return null;
    const node = getNodeAtPath(kernel.children, sel.anchor.path);

    return node && isTx(node) ? extractTextMarks(node) : null;
  };

  const readKey = (target: Descendant | Location): NodeKey | null => {
    if (
      typeof target === 'object' &&
      target !== null &&
      !Array.isArray(target) &&
      ('children' in target || 'text' in target)
    ) {
      return kernel.keyOf(target);
    }
    const p = resolvePathFromLocation(
      kernel.children,
      target as Location,
      kernel.selection
    );

    if (!p || p.length === 0) return null;
    const node = getNodeAtPath(kernel.children, p);

    return node ? kernel.keyOf(node) : null;
  };

  const readPersisted = (opts?: { selection?: boolean }) =>
    Object.freeze({
      document: currentDocValue(),
      schema: DEFAULT_OPEN_SCHEMA_IDENTITY,
      ...(opts?.selection && kernel.selection
        ? { selection: kernel.selection }
        : {}),
    });

  const readIndex = (handle: unknown, key?: string | number) =>
    readKernelIndex(editor, handle, key);

  const makeSnapshotIndex = (nodes: readonly Descendant[]) =>
    createSnapshotIndex(kernel, nodes);

  const snapshotIndex = Object.freeze({
    entries: () => makeSnapshotIndex(kernel.children).entries(),
    keyAt: (path: Path) => readKey(path),
    pathOf: (nodeKey: NodeKey) => readNodesApi.pathByKey(nodeKey),
  });

  const EMPTY_ROOT_ENTRIES: readonly never[] = Object.freeze([]);
  const readRoot = (name: string) =>
    name === 'main'
      ? kernel.children
      : kernel.roots && Object.hasOwn(kernel.roots, name)
        ? kernel.roots[name]
        : undefined;
  const readRoots = () =>
    kernel.roots
      ? Object.freeze(
          Object.keys(kernel.roots).map((root) =>
            Object.freeze({ owners: EMPTY_ROOT_ENTRIES, root })
          )
        )
      : EMPTY_ROOT_ENTRIES;

  const stateView: Record<string, unknown> = {
    children: () => kernel.children as unknown as V,
    index: readIndex,
    key: readKey,
    lastCommit: () => kernel.lastCommit,
    marks: readMarks,
    nodes: readNodesApi,
    persisted: readPersisted,
    root: readRoot,
    roots: readRoots,
    runtime: {
      snapshot: () => ({
        children: kernel.children,
        index: snapshotIndex,
        selection: kernel.selection,
        version: kernel.version,
      }),
    },
    schema: {
      assertDocument: (doc: unknown) => {
        parseInitialValue(doc);
      },
      assertFragment: (frag: unknown) => {
        validateNodeListFast(frag, 'fragment');
      },
      carryChildren: (children: readonly Descendant[]) => children,
      element: () => null,
      getElementContent: () => null,
      getElementContentRoots: () => EMPTY_CONTENT_ROOTS,
      getElementOwnedRoots: () => EMPTY_OWNED_ROOTS,
      getElementSlicePolicy: () => DEFAULT_SLICE_POLICY,
      hasContentRoots: () => false,
      identity: () => DEFAULT_OPEN_SCHEMA_IDENTITY,
      isBlock: (n: Node) => isEl(n),
      isInline: () => false,
      isObject: () => false,
      isOpaqueUnknownElement: () => false,
      isSetRoot: () => false,
      fitDocument: (...args: unknown[]) => {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated && kernel.coreDelegates) {
          return kernel.coreDelegates.read.schema.fitDocument(...args);
        }

        return args[0];
      },
      fitDocumentRaw: (...args: unknown[]) => {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated && kernel.coreDelegates) {
          return kernel.coreDelegates.read.schema.fitDocumentRaw(...args);
        }

        return args[0];
      },
      isVoid: () => false,
    },
    selection: readSelectionApi,
    slice: {
      export: (...args: unknown[]) => {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated && kernel.coreDelegates) {
          return kernel.coreDelegates.read.slice.export(...args);
        }

        return null;
      },
      get: (opts?: { at?: Location }) => {
        const range = resolveRangeFromLocation(
          kernel.children,
          opts?.at,
          kernel.selection
        );

        if (!range) {
          return Object.freeze({
            content: Object.freeze([]),
            openEnd: 0,
            openStart: 0,
          });
        }
        const start = RangeApi.start(range);
        const end = RangeApi.end(range);
        const sliceNode = (
          nodes: readonly Descendant[],
          depth: number
        ): Descendant[] => {
          const fromIdx = start.path[depth] ?? 0;
          const toIdx = end.path[depth] ?? nodes.length - 1;
          const out: Descendant[] = [];

          for (let i = fromIdx; i <= toIdx && i < nodes.length; i += 1) {
            const node = nodes[i];
            const atStart = i === fromIdx;
            const atEnd = i === toIdx;

            if (isTx(node)) {
              const sOff = atStart ? start.offset : 0;
              const eOff = atEnd ? end.offset : node.text.length;

              out.push({ ...node, text: node.text.slice(sOff, eOff) });
            } else if (isEl(node)) {
              const subChildren =
                atStart || atEnd
                  ? sliceNode(node.children, depth + 1)
                  : node.children;

              out.push({ ...node, children: subChildren });
            }
          }

          return out;
        };

        return Object.freeze({
          content: Object.freeze(sliceNode(kernel.children, 0)),
          openEnd: Math.max(0, end.path.length - 1),
          openStart: Math.max(0, start.path.length - 1),
        });
      },
      landing: (...args: unknown[]) => {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated && kernel.coreDelegates) {
          return kernel.coreDelegates.read.slice.landing(...args);
        }

        return null;
      },
    },
    text: readTextApi,
    transaction: (...args: unknown[]) => {
      hydrateKernelIfRegistered(editor);
      if (kernel.coreHydrated && kernel.coreDelegates) {
        const coreRead = kernel.coreDelegates.read as (
          fn: (s: { transaction: (...a: unknown[]) => unknown }) => unknown
        ) => unknown;

        return coreRead((s) => s.transaction(...args));
      }

      return null;
    },
    value: currentDocValue,
    version: () => kernel.version,
    view: readViewApi,
  };

  const sameTextMarks = (a: Text, b: Record<string, unknown>): boolean => {
    let aCount = 0;

    for (const k in a) {
      if (k === 'text') continue;
      const v = (a as Record<string, unknown>)[k];

      if (v === undefined) continue;
      if (b[k] !== v) return false;
      aCount += 1;
    }
    let bCount = 0;

    for (const k in b) {
      if (k === 'text') continue;
      if (b[k] === undefined) continue;
      bCount += 1;
    }

    return aCount === bCount;
  };

  const makeMarkedText = (
    text: string,
    marks: Record<string, unknown>
  ): Text => {
    const next: Record<string, unknown> = { text };

    for (const k in marks) {
      if (k === 'text') continue;
      const v = marks[k];

      if (v !== undefined) next[k] = v;
    }

    return next as unknown as Text;
  };

  const stripTextMarks = (node: Text): Record<string, unknown> => {
    const out: Record<string, unknown> = {};

    for (const k in node) {
      if (k === 'text') continue;
      const v = (node as Record<string, unknown>)[k];

      if (v !== undefined) out[k] = v;
    }

    return out;
  };

  const findWordBoundaryBackward = (text: string, offset: number): number => {
    let i = offset;

    while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
    while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;

    return i;
  };

  const findWordBoundaryForward = (text: string, offset: number): number => {
    let i = offset;

    while (i < text.length && /\s/.test(text[i])) i += 1;
    while (i < text.length && !/\s/.test(text[i])) i += 1;

    return i;
  };

  const mergeAdjacentBlocks = (parentPath: Path, firstIndex: number): void => {
    const parentChildren =
      parentPath.length === 0
        ? kernel.children
        : (() => {
            const pNode = getNodeAtPath(kernel.children, parentPath);

            return pNode && isEl(pNode) ? pNode.children : null;
          })();

    if (
      !parentChildren ||
      firstIndex < 0 ||
      firstIndex + 1 >= parentChildren.length
    ) {
      return;
    }
    const leftBlock = parentChildren[firstIndex];
    const rightBlock = parentChildren[firstIndex + 1];

    if (!isEl(leftBlock) || !isEl(rightBlock)) return;
    const leftKids = leftBlock.children;
    const rightKids = rightBlock.children;

    if (leftKids.length === 0 || rightKids.length === 0) return;

    const lastLeft = leftKids.at(-1);
    const firstRight = rightKids[0];
    let mergedChildren: Descendant[];
    let caretLeafIdx: number;
    let caretOffset: number;

    if (isTx(lastLeft) && isTx(firstRight)) {
      const sameMarks = sameTextMarks(lastLeft, stripTextMarks(firstRight));

      if (lastLeft.text.length === 0 && leftKids.length === 1) {
        mergedChildren = rightKids.slice();
        caretLeafIdx = 0;
        caretOffset = 0;
      } else if (firstRight.text.length === 0 && rightKids.length === 1) {
        mergedChildren = leftKids.slice();
        caretLeafIdx = leftKids.length - 1;
        caretOffset = lastLeft.text.length;
      } else if (sameMarks) {
        caretLeafIdx = leftKids.length - 1;
        caretOffset = lastLeft.text.length;
        const combined: Text = {
          ...lastLeft,
          text: lastLeft.text + firstRight.text,
        };

        mergedChildren = [
          ...leftKids.slice(0, -1),
          combined,
          ...rightKids.slice(1),
        ];
      } else {
        caretLeafIdx = leftKids.length - 1;
        caretOffset = lastLeft.text.length;
        mergedChildren = [...leftKids, ...rightKids];
      }
    } else {
      caretLeafIdx = leftKids.length - 1;
      caretOffset = isTx(lastLeft) ? lastLeft.text.length : 0;
      mergedChildren = [...leftKids, ...rightKids];
    }

    const mergedBlock: Element = {
      ...leftBlock,
      children: mergedChildren,
    };

    recordStep({
      index: firstIndex,
      inserted: [mergedBlock],
      kind: 'child-splice',
      path: parentPath,
      removed: [leftBlock, rightBlock],
    });
    const caretPath = [...parentPath, firstIndex, caretLeafIdx];

    kernel.selection = SelectionApi.text({
      anchor: { offset: caretOffset, path: caretPath },
      focus: { offset: caretOffset, path: caretPath },
    });
  };

  const deleteExpandedRange = (start: Point, end: Point): void => {
    if (PathApi.equals(start.path, end.path)) {
      const node = getNodeAtPath(kernel.children, start.path);

      if (!node || !isTx(node)) return;
      const removed = node.text.slice(start.offset, end.offset);

      if (removed.length > 0) {
        recordStep({
          inserted: '',
          kind: 'text-splice',
          offset: start.offset,
          path: start.path,
          removed,
        });
      }
      kernel.selection = SelectionApi.text({ anchor: start, focus: start });

      return;
    }

    const startParentPath = start.path.slice(0, -1);
    const endParentPath = end.path.slice(0, -1);

    if (PathApi.equals(startParentPath, endParentPath)) {
      const block = getNodeAtPath(kernel.children, startParentPath);

      if (!block || !isEl(block)) return;
      const sIdx = start.path.at(-1) ?? 0;
      const eIdx = end.path.at(-1) ?? 0;
      const sLeaf = block.children[sIdx];
      const eLeaf = block.children[eIdx];

      if (!isTx(sLeaf) || !isTx(eLeaf)) return;
      const leftText = sLeaf.text.slice(0, start.offset);
      const rightText = eLeaf.text.slice(end.offset);
      const replacement: Descendant[] = [];

      if (sameTextMarks(sLeaf, stripTextMarks(eLeaf))) {
        replacement.push({ ...sLeaf, text: leftText + rightText });
      } else {
        if (leftText.length > 0 || rightText.length === 0) {
          replacement.push({ ...sLeaf, text: leftText });
        }
        if (rightText.length > 0) {
          replacement.push({ ...eLeaf, text: rightText });
        }
      }
      recordStep({
        index: sIdx,
        inserted: replacement,
        kind: 'child-splice',
        path: startParentPath,
        removed: block.children.slice(sIdx, eIdx + 1),
      });
      const caretOffset = leftText.length;

      kernel.selection = SelectionApi.text({
        anchor: { offset: caretOffset, path: [...startParentPath, sIdx] },
        focus: { offset: caretOffset, path: [...startParentPath, sIdx] },
      });

      return;
    }

    // General cross-branch range deletion at any depth (including depth 2, tables, lists, blockquotes).
    let lcaLen = 0;
    const minLen = Math.min(start.path.length, end.path.length);

    while (lcaLen < minLen && start.path[lcaLen] === end.path[lcaLen]) {
      lcaLen += 1;
    }
    const lcaPath = start.path.slice(0, lcaLen);
    const lcaChildren =
      lcaPath.length === 0
        ? kernel.children
        : (() => {
            const pNode = getNodeAtPath(kernel.children, lcaPath);

            return pNode && isEl(pNode) ? pNode.children : null;
          })();

    if (!lcaChildren) return;
    const sBranchIdx = start.path[lcaLen];
    const eBranchIdx = end.path[lcaLen];

    if (
      sBranchIdx === undefined ||
      eBranchIdx === undefined ||
      sBranchIdx < 0 ||
      eBranchIdx >= lcaChildren.length
    ) {
      return;
    }

    const sLeafNode = getNodeAtPath(kernel.children, start.path);
    const eLeafNode = getNodeAtPath(kernel.children, end.path);

    if (!sLeafNode || !eLeafNode || !isTx(sLeafNode) || !isTx(eLeafNode)) {
      return;
    }

    const leftText = sLeafNode.text.slice(0, start.offset);
    const rightText = eLeafNode.text.slice(end.offset);
    const sLeafParentPath = start.path.slice(0, -1);
    const eLeafParentPath = end.path.slice(0, -1);
    const sLeafParent = getNodeAtPath(kernel.children, sLeafParentPath);
    const eLeafParent = getNodeAtPath(kernel.children, eLeafParentPath);

    if (
      !sLeafParent ||
      !eLeafParent ||
      !isEl(sLeafParent) ||
      !isEl(eLeafParent)
    ) {
      return;
    }
    const sLeafIdx = start.path.at(-1) ?? 0;
    const eLeafIdx = end.path.at(-1) ?? 0;
    const prefix = sLeafParent.children.slice(0, sLeafIdx);
    const suffix = eLeafParent.children.slice(eLeafIdx + 1);
    const mid: Descendant[] = [];

    if (sameTextMarks(sLeafNode, stripTextMarks(eLeafNode))) {
      mid.push({ ...sLeafNode, text: leftText + rightText });
    } else {
      if (
        leftText.length > 0 ||
        (prefix.length === 0 && rightText.length === 0)
      ) {
        mid.push({ ...sLeafNode, text: leftText });
      }
      if (rightText.length > 0 || mid.length === 0) {
        mid.push({ ...eLeafNode, text: rightText });
      }
    }

    // Rebuild the surviving left chain from sLeafParent up to lcaPath.
    let mergedBranch: Descendant = {
      ...sLeafParent,
      children: [...prefix, ...mid, ...suffix],
    };

    for (let depth = sLeafParentPath.length - 1; depth > lcaLen; depth -= 1) {
      const ancPath = start.path.slice(0, depth);
      const anc = getNodeAtPath(kernel.children, ancPath);

      if (!anc || !isEl(anc)) return;
      const keepIdx = start.path[depth];
      const nextKids: Descendant[] = [
        ...anc.children.slice(0, keepIdx),
        mergedBranch,
      ];

      mergedBranch = { ...anc, children: nextKids };
    }

    // Preserve any trailing right-branch siblings strictly between eLeafParent and lcaPath.
    const trailingBranches: Descendant[] = [];

    for (let depth = eLeafParentPath.length - 1; depth > lcaLen; depth -= 1) {
      const ancPath = end.path.slice(0, depth);
      const anc = getNodeAtPath(kernel.children, ancPath);

      if (!anc || !isEl(anc)) break;
      const afterIdx = end.path[depth] + 1;

      if (afterIdx < anc.children.length) {
        trailingBranches.push(...anc.children.slice(afterIdx));
      }
    }

    recordStep({
      index: sBranchIdx,
      inserted: [mergedBranch, ...trailingBranches],
      kind: 'child-splice',
      path: lcaPath,
      removed: lcaChildren.slice(sBranchIdx, eBranchIdx + 1),
    });

    kernel.selection = SelectionApi.text({
      anchor: { offset: leftText.length, path: start.path },
      focus: { offset: leftText.length, path: start.path },
    });
  };

  // Pre-bound reusable transaction facade (zero per-keystroke closure allocations)
  const txTextApi = {
    deleteBackward: (opts?: {
      distance?: number;
      unit?: 'block' | 'character' | 'line' | 'word';
    }) => {
      txTextApi.delete({ ...opts, reverse: true });
    },
    deleteForward: (opts?: {
      distance?: number;
      unit?: 'block' | 'character' | 'line' | 'word';
    }) => {
      txTextApi.delete({ ...opts, reverse: false });
    },
    delete: (opts?: {
      at?: Location;
      distance?: number;
      reverse?: boolean;
      unit?: 'block' | 'character' | 'line' | 'word';
    }) => {
      const sel = kernel.selection;
      const range = resolveRangeFromLocation(kernel.children, opts?.at, sel);

      if (!range) return;
      if (RangeApi.isExpanded(range)) {
        deleteExpandedRange(RangeApi.start(range), RangeApi.end(range));

        return;
      }
      const pt = range.anchor;
      const node = getNodeAtPath(kernel.children, pt.path);

      if (!node || !isTx(node)) return;
      const dist = opts?.distance ?? 1;
      const unit = opts?.unit ?? 'character';

      if (opts?.reverse) {
        if (pt.offset > 0) {
          const startOff =
            unit === 'word'
              ? findWordBoundaryBackward(node.text, pt.offset)
              : unit === 'line' || unit === 'block'
                ? 0
                : stepBackwardGrapheme(node.text, pt.offset, dist);
          const removed = node.text.slice(startOff, pt.offset);

          if (removed.length > 0) {
            recordStep({
              inserted: '',
              kind: 'text-splice',
              offset: startOff,
              path: pt.path,
              removed,
            });
            kernel.selection = SelectionApi.text({
              anchor: { offset: startOff, path: pt.path },
              focus: { offset: startOff, path: pt.path },
            });
          }

          return;
        }
        // At offset 0: walk into previous text leaf or merge with previous block.
        if (pt.path.length >= 2) {
          const parentPath = pt.path.slice(0, -1);
          const leafIdx = pt.path.at(-1) ?? 0;
          const parentEl = getNodeAtPath(kernel.children, parentPath);

          if (parentEl && isEl(parentEl) && leafIdx > 0) {
            const prevLeaf = parentEl.children[leafIdx - 1];

            if (isTx(prevLeaf) && prevLeaf.text.length > 0) {
              const prevPath = [...parentPath, leafIdx - 1];
              const startOff =
                unit === 'word'
                  ? findWordBoundaryBackward(
                      prevLeaf.text,
                      prevLeaf.text.length
                    )
                  : stepBackwardGrapheme(
                      prevLeaf.text,
                      prevLeaf.text.length,
                      dist
                    );
              const removed = prevLeaf.text.slice(startOff);

              recordStep({
                inserted: '',
                kind: 'text-splice',
                offset: startOff,
                path: prevPath,
                removed,
              });
              kernel.selection = SelectionApi.text({
                anchor: { offset: startOff, path: prevPath },
                focus: { offset: startOff, path: prevPath },
              });

              return;
            }
          }
          const blockIdx = parentPath.at(-1) ?? 0;

          if (blockIdx > 0) {
            mergeAdjacentBlocks(parentPath.slice(0, -1), blockIdx - 1);
          }
        }
      } else {
        if (pt.offset < node.text.length) {
          const endOff =
            unit === 'word'
              ? findWordBoundaryForward(node.text, pt.offset)
              : unit === 'line' || unit === 'block'
                ? node.text.length
                : stepForwardGrapheme(node.text, pt.offset, dist);
          const removed = node.text.slice(pt.offset, endOff);

          if (removed.length > 0) {
            recordStep({
              inserted: '',
              kind: 'text-splice',
              offset: pt.offset,
              path: pt.path,
              removed,
            });
          }

          return;
        }
        // At end of leaf: walk into next text leaf or merge next block.
        if (pt.path.length >= 2) {
          const parentPath = pt.path.slice(0, -1);
          const leafIdx = pt.path.at(-1) ?? 0;
          const parentEl = getNodeAtPath(kernel.children, parentPath);

          if (
            parentEl &&
            isEl(parentEl) &&
            leafIdx + 1 < parentEl.children.length
          ) {
            const nextLeaf = parentEl.children[leafIdx + 1];

            if (isTx(nextLeaf) && nextLeaf.text.length > 0) {
              const nextPath = [...parentPath, leafIdx + 1];
              const endOff =
                unit === 'word'
                  ? findWordBoundaryForward(nextLeaf.text, 0)
                  : stepForwardGrapheme(nextLeaf.text, 0, dist);
              const removed = nextLeaf.text.slice(0, endOff);

              recordStep({
                inserted: '',
                kind: 'text-splice',
                offset: 0,
                path: nextPath,
                removed,
              });

              return;
            }
          }
          const blockIdx = parentPath.at(-1) ?? 0;

          mergeAdjacentBlocks(parentPath.slice(0, -1), blockIdx);
        }
      }
    },
    insert: (rawText: string, opts?: { at?: Location }) => {
      if (rawText.length === 0) return;
      let text = rawText;
      const range = resolveRangeFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!range) return;
      let start = RangeApi.start(range);
      const end = RangeApi.end(range);

      if (RangeApi.isExpanded(range) && !PathApi.equals(start.path, end.path)) {
        deleteExpandedRange(start, end);
        const curSel = kernel.selection;

        if (!curSel || !SelectionApi.isText(curSel)) return;
        start = curSel.anchor;
      }

      const node = getNodeAtPath(kernel.children, start.path);

      if (!node || !isTx(node)) return;
      const removed =
        RangeApi.isExpanded(range) && PathApi.equals(start.path, end.path)
          ? node.text.slice(start.offset, end.offset)
          : '';

      if (kernel.maxLength !== undefined) {
        const currentLen = readTextApi.string().length;
        const remaining = kernel.maxLength - (currentLen - removed.length);

        if (remaining <= 0) return;
        if (text.length > remaining) {
          text = text.slice(0, remaining);
        }
      }

      // Honor pending storedMarks (e.g. Cmd+B followed by typing) by splitting into a marked leaf.
      if (
        opts?.at === undefined &&
        kernel.storedMarks !== null &&
        !sameTextMarks(node, kernel.storedMarks) &&
        start.path.length >= 2
      ) {
        const parentPath = start.path.slice(0, -1);
        const leafIdx = start.path.at(-1) ?? 0;
        const leftStr = node.text.slice(0, start.offset);
        const rightStr = node.text.slice(start.offset + removed.length);
        const insertedLeaf = makeMarkedText(text, kernel.storedMarks);
        const replacement: Descendant[] = [];
        let targetLeafIdx = leafIdx;

        if (leftStr.length > 0) {
          replacement.push({ ...node, text: leftStr });
          targetLeafIdx = leafIdx + 1;
        }
        replacement.push(insertedLeaf);
        if (rightStr.length > 0) {
          replacement.push({ ...node, text: rightStr });
        }
        recordStep({
          index: leafIdx,
          inserted: replacement,
          kind: 'child-splice',
          path: parentPath,
          removed: [node],
        });
        kernel.storedMarks = null;
        const afterPt: Point = {
          offset: text.length,
          path: [...parentPath, targetLeafIdx],
        };

        kernel.selection = SelectionApi.text({
          anchor: afterPt,
          focus: afterPt,
        });

        return;
      }

      kernel.storedMarks = null;
      recordStep({
        inserted: text,
        kind: 'text-splice',
        offset: start.offset,
        path: start.path,
        removed,
      });
      const afterPt: Point = {
        offset: start.offset + text.length,
        path: start.path,
      };

      if (opts?.at === undefined) {
        kernel.selection = SelectionApi.text({
          anchor: afterPt,
          focus: afterPt,
        });
      }
    },
  };

  const applyMarkOnExpandedRange = (
    key: string,
    value: unknown,
    isRemove: boolean
  ): void => {
    const sel = kernel.selection;

    if (!sel || !SelectionApi.isText(sel) || !RangeApi.isExpanded(sel)) return;
    const start = RangeApi.start(sel);
    const end = RangeApi.end(sel);

    if (PathApi.equals(start.path, end.path)) {
      const node = getNodeAtPath(kernel.children, start.path);

      if (!node || !isTx(node)) return;
      if (start.offset === 0 && end.offset === node.text.length) {
        const prevVal = (node as Record<string, unknown>)[key];

        recordStep({
          kind: 'node-props',
          next: { [key]: isRemove ? undefined : value },
          path: start.path,
          prev: { [key]: prevVal },
        });

        return;
      }
      if (start.path.length >= 2) {
        const parentPath = start.path.slice(0, -1);
        const leafIdx = start.path.at(-1) ?? 0;
        const leftStr = node.text.slice(0, start.offset);
        const midStr = node.text.slice(start.offset, end.offset);
        const rightStr = node.text.slice(end.offset);
        const nextMarks = stripTextMarks(node);

        if (isRemove) {
          delete nextMarks[key];
        } else {
          nextMarks[key] = value;
        }
        const replacement: Descendant[] = [];
        let midLeafIdx = leafIdx;

        if (leftStr.length > 0) {
          replacement.push({ ...node, text: leftStr });
          midLeafIdx = leafIdx + 1;
        }
        replacement.push(makeMarkedText(midStr, nextMarks));
        if (rightStr.length > 0) {
          replacement.push({ ...node, text: rightStr });
        }
        recordStep({
          index: leafIdx,
          inserted: replacement,
          kind: 'child-splice',
          path: parentPath,
          removed: [node],
        });
        const midPath = [...parentPath, midLeafIdx];

        kernel.selection = SelectionApi.text({
          anchor: { offset: 0, path: midPath },
          focus: { offset: midStr.length, path: midPath },
        });
      }

      return;
    }

    // Multi-leaf / multi-block expanded mark: update each covered leaf.
    const leaves: Array<readonly [Text, Path]> = [];
    const collectLeaves = (list: readonly Descendant[], prefix: Path): void => {
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        const p = [...prefix, i];

        if (isTx(item)) {
          if (
            PathApi.compare(p, start.path) >= 0 &&
            PathApi.compare(p, end.path) <= 0
          ) {
            leaves.push([item, p]);
          }
        } else if (isEl(item)) {
          collectLeaves(item.children, p);
        }
      }
    };

    collectLeaves(kernel.children, []);

    for (let i = leaves.length - 1; i >= 0; i -= 1) {
      const [leafNode, leafPath] = leaves[i];
      const isFirst = PathApi.equals(leafPath, start.path);
      const isLast = PathApi.equals(leafPath, end.path);
      const fromOff = isFirst ? start.offset : 0;
      const toOff = isLast ? end.offset : leafNode.text.length;

      if (fromOff === 0 && toOff === leafNode.text.length) {
        const prevVal = (leafNode as Record<string, unknown>)[key];

        recordStep({
          kind: 'node-props',
          next: { [key]: isRemove ? undefined : value },
          path: leafPath,
          prev: { [key]: prevVal },
        });
      } else if (toOff > fromOff && leafPath.length >= 2) {
        const parentPath = leafPath.slice(0, -1);
        const leafIdx = leafPath.at(-1) ?? 0;
        const leftStr = leafNode.text.slice(0, fromOff);
        const midStr = leafNode.text.slice(fromOff, toOff);
        const rightStr = leafNode.text.slice(toOff);
        const nextMarks = stripTextMarks(leafNode);

        if (isRemove) delete nextMarks[key];
        else nextMarks[key] = value;
        const replacement: Descendant[] = [];

        if (leftStr.length > 0) {
          replacement.push({ ...leafNode, text: leftStr });
        }
        replacement.push(makeMarkedText(midStr, nextMarks));
        if (rightStr.length > 0) {
          replacement.push({ ...leafNode, text: rightStr });
        }
        recordStep({
          index: leafIdx,
          inserted: replacement,
          kind: 'child-splice',
          path: parentPath,
          removed: [leafNode],
        });
      }
    }
  };

  const txMarksApi = {
    add: (key: string, value: unknown) => {
      txMarksChanged = true;
      const sel = kernel.selection;

      if (sel && SelectionApi.isText(sel) && RangeApi.isExpanded(sel)) {
        applyMarkOnExpandedRange(key, value, false);
      } else {
        kernel.storedMarks = { ...readMarks(), [key]: value };
      }
    },
    remove: (key: string) => {
      txMarksChanged = true;
      const sel = kernel.selection;

      if (sel && SelectionApi.isText(sel) && RangeApi.isExpanded(sel)) {
        applyMarkOnExpandedRange(key, undefined, true);
      } else {
        const next = { ...readMarks() };

        delete next[key];
        kernel.storedMarks = next;
      }
    },
    set: (..._args: unknown[]) => throwNeedsCoreHydration(),
    toggle: (key: string, value: unknown = true) => {
      const current = readMarks();

      if (current && current[key] === value) {
        txMarksApi.remove(key);
      } else {
        txMarksApi.add(key, value);
      }
    },
  };

  const txSelectionApi = Object.assign(() => readNormalizedSelection(), {
    collapse: (opts?: { edge?: 'anchor' | 'end' | 'focus' | 'start' }) => {
      const sel = kernel.selection;

      if (!sel || !SelectionApi.isText(sel)) return;
      const edge = opts?.edge ?? 'anchor';
      const pt =
        edge === 'focus'
          ? sel.focus
          : edge === 'start'
            ? RangeApi.start(sel)
            : edge === 'end'
              ? RangeApi.end(sel)
              : sel.anchor;

      kernel.selection = SelectionApi.text({ anchor: pt, focus: pt });
    },
    move: (opts?: { distance?: number; reverse?: boolean }) => {
      const sel = kernel.selection;

      if (!sel || !SelectionApi.isText(sel)) return;
      const node = getNodeAtPath(kernel.children, sel.focus.path);

      if (!node || !isTx(node)) return;
      const d = opts?.distance ?? 1;
      const nextOff = opts?.reverse
        ? Math.max(0, sel.focus.offset - d)
        : Math.min(node.text.length, sel.focus.offset + d);
      const pt = { offset: nextOff, path: sel.focus.path };

      kernel.selection = SelectionApi.text({ anchor: pt, focus: pt });
    },
    set: (next: EditorSelection | Range | null) => {
      kernel.storedMarks = null;
      kernel.selectionExplicit = true;
      if (next === null) {
        kernel.selection = null;

        return;
      }
      if ('anchor' in next && 'focus' in next && !('kind' in next)) {
        kernel.selection = SelectionApi.text(next);

        return;
      }
      if (!SelectionApi.isText(next)) {
        throwNeedsCoreHydration();
      }
      kernel.selection = next;
    },
  });

  const txNodesApi = {
    insert: (
      nodes: Descendant | readonly Descendant[],
      opts?: { at?: Location }
    ) => {
      const list = Array.isArray(nodes)
        ? (nodes as readonly Descendant[])
        : [nodes as Descendant];

      if (list.length === 0) return;
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p) {
        recordStep({
          index: kernel.children.length,
          inserted: list,
          kind: 'child-splice',
          path: [],
          removed: [],
        });

        return;
      }
      recordStep({
        index: p.at(-1) ?? 0,
        inserted: list,
        kind: 'child-splice',
        path: p.slice(0, -1),
        removed: [],
      });
    },
    lift: (..._args: unknown[]) => throwNeedsCoreHydration(),
    move: (..._args: unknown[]) => throwNeedsCoreHydration(),
    remove: (opts?: { at?: Location }) => {
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p || p.length === 0) return false;
      const node = getNodeAtPath(kernel.children, p);

      if (!node) return false;
      recordStep({
        index: p.at(-1) ?? 0,
        inserted: [],
        kind: 'child-splice',
        path: p.slice(0, -1),
        removed: [node as Descendant],
      });

      return true;
    },
    replace: (
      replacement: Descendant | readonly Descendant[],
      opts?: { at?: Location }
    ) => {
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p || p.length === 0) return false;
      const node = getNodeAtPath(kernel.children, p);

      if (!node) return false;
      const inserted = Array.isArray(replacement)
        ? (replacement as readonly Descendant[])
        : [replacement as Descendant];

      recordStep({
        index: p.at(-1) ?? 0,
        inserted,
        kind: 'child-splice',
        path: p.slice(0, -1),
        removed: [node as Descendant],
      });

      return true;
    },
    replaceChildren: (..._args: unknown[]) => throwNeedsCoreHydration(),
    set: (props: Record<string, unknown>, opts?: { at?: Location }) => {
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p || p.length === 0) return false;
      const node = getNodeAtPath(kernel.children, p);

      if (!node) return false;
      const prev: Record<string, unknown> = {};
      let changed = false;

      for (const k of Object.keys(props)) {
        const cur = (node as unknown as Record<string, unknown>)[k];

        prev[k] = cur;
        if (!Object.is(cur, props[k])) changed = true;
      }
      if (!changed) return false;
      recordStep({ kind: 'node-props', next: props, path: p, prev });

      return true;
    },
    unset: (keys: string | readonly string[], opts?: { at?: Location }) => {
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p || p.length === 0) return false;
      const node = getNodeAtPath(kernel.children, p);

      if (!node) return false;
      const keyList = typeof keys === 'string' ? [keys] : keys;
      const next: Record<string, unknown> = {};
      const prev: Record<string, unknown> = {};
      let changed = false;

      for (const k of keyList) {
        if (k in node) {
          prev[k] = (node as unknown as Record<string, unknown>)[k];
          next[k] = undefined;
          changed = true;
        }
      }
      if (!changed) return false;
      recordStep({ kind: 'node-props', next, path: p, prev });

      return true;
    },
    split: (opts?: { at?: Location }) => {
      const pt = resolvePointFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!pt || pt.path.length < 2) return;
      const blockPath = pt.path.slice(0, -1);
      const textIdx = pt.path.at(-1) ?? 0;
      const block = getNodeAtPath(kernel.children, blockPath);

      if (!block || !isEl(block)) return;
      const leaf = block.children[textIdx];

      if (!leaf || !isTx(leaf)) return;
      const leftLeaf: Text = { ...leaf, text: leaf.text.slice(0, pt.offset) };
      const rightLeaf: Text = { ...leaf, text: leaf.text.slice(pt.offset) };
      const leftBlock: Element = {
        ...block,
        children: [...block.children.slice(0, textIdx), leftLeaf],
      };
      const rightBlockRaw: Record<string, unknown> = {
        ...(block as unknown as Record<string, unknown>),
        children: [rightLeaf, ...block.children.slice(textIdx + 1)],
      };

      if ('id' in rightBlockRaw) {
        delete rightBlockRaw.id;
      }
      const rightBlock = rightBlockRaw as unknown as Element;
      const blockIdx = blockPath.at(-1) ?? 0;

      recordStep({
        index: blockIdx,
        inserted: [leftBlock, rightBlock],
        kind: 'child-splice',
        path: blockPath.slice(0, -1),
        removed: [block],
      });
      const nextBlockPath = [...blockPath.slice(0, -1), blockIdx + 1];

      kernel.selection = SelectionApi.text({
        anchor: { offset: 0, path: [...nextBlockPath, 0] },
        focus: { offset: 0, path: [...nextBlockPath, 0] },
      });
    },
    wrap: (..._args: unknown[]) => throwNeedsCoreHydration(),
  };

  const txBreakApi = {
    insert: () => {
      const sel = kernel.selection;

      if (sel && SelectionApi.isText(sel) && RangeApi.isExpanded(sel)) {
        deleteExpandedRange(RangeApi.start(sel), RangeApi.end(sel));
      }
      txNodesApi.split();
    },
    insertSoft: () => {
      txTextApi.insert('\n');
    },
  };

  const txDocumentApi = {
    replace: (next: {
      children: readonly Descendant[];
      meta?: Record<string, unknown>;
      roots?: Record<string, Descendant[]>;
      selection?: Selection;
    }) => {
      recordStep({
        kind: 'replace-doc',
        next: next.children.slice(),
        ...(Object.hasOwn(next, 'meta')
          ? { nextMeta: next.meta, prevMeta: kernel.meta }
          : {}),
        ...(Object.hasOwn(next, 'roots')
          ? {
              nextRoots: next.roots,
              prevRoots: kernel.roots ?? undefined,
            }
          : {}),
        prev: kernel.children,
      });
      if (next.selection !== undefined) {
        kernel.selection = next.selection;
      }
    },
  };

  const txChangesApi = {
    apply: (change: { apply?: (doc: unknown) => unknown; empty?: boolean }) => {
      if (!change || change.empty) return;
      if (typeof change.apply !== 'function') {
        throw new TypeError('tx.changes.apply requires a DocumentChange.');
      }
      if (!kernel.coreHydrated) {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated) {
          editor.update((tx) => {
            (
              tx as unknown as {
                changes: { apply: (c: typeof change) => void };
              }
            ).changes.apply(change);
          });

          return;
        }
      }
      const applied = change.apply(currentDocValue()) as
        | Descendant[]
        | { children?: Descendant[]; roots?: Record<string, Descendant[]> };
      const nextChildren = Array.isArray(applied) ? applied : applied?.children;

      if (!Array.isArray(nextChildren)) return;
      recordStep({
        kind: 'replace-doc',
        next: nextChildren.slice(),
        ...(!Array.isArray(applied) && applied?.roots
          ? {
              nextRoots: { ...applied.roots },
              prevRoots: kernel.roots ?? undefined,
            }
          : {}),
        prev: kernel.children,
      });
    },
  };

  const txBlocksApi = {
    insert: (..._args: unknown[]) => throwNeedsCoreHydration(),
    set: (props: Record<string, unknown>, opts?: { at?: Location }) =>
      txNodesApi.set(props, opts),
    toggle: (
      props: Record<string, unknown>,
      opts?: { at?: Location; defaultType?: string }
    ) => {
      const p = resolvePathFromLocation(
        kernel.children,
        opts?.at,
        kernel.selection
      );

      if (!p || p.length === 0) return false;
      const node = getNodeAtPath(kernel.children, p);

      if (!node || !isEl(node)) return false;
      const rec = node as unknown as Record<string, unknown>;
      const allMatch = Object.keys(props).every((k) =>
        Object.is(rec[k], props[k])
      );

      if (allMatch) {
        const next: Record<string, unknown> = {};

        for (const k of Object.keys(props)) {
          next[k] = k === 'type' ? (opts?.defaultType ?? 'p') : undefined;
        }

        return txNodesApi.set(next, { at: p });
      }

      return txNodesApi.set(props, { at: p });
    },
    unset: (keys: string | readonly string[], opts?: { at?: Location }) =>
      txNodesApi.unset(keys, opts),
  };

  const txValueApi = Object.assign(() => currentDocValue(), {
    repair: (..._args: unknown[]) => throwNeedsCoreHydration(),
    replace: (
      next:
        | readonly Descendant[]
        | {
            children: readonly Descendant[];
            meta?: Record<string, unknown>;
            roots?: Record<string, Descendant[]>;
            selection?: Selection;
          }
    ) => {
      if (Array.isArray(next)) {
        txDocumentApi.replace({ children: next });
      } else {
        txDocumentApi.replace(
          next as {
            children: readonly Descendant[];
            meta?: Record<string, unknown>;
            roots?: Record<string, Descendant[]>;
            selection?: Selection;
          }
        );
      }
    },
  });

  const annotationKeyOf = (token: unknown): string =>
    typeof token === 'string'
      ? token
      : typeof token === 'object' && token !== null && 'name' in token
        ? String(token.name)
        : String(token);

  const txAnnotationsApi = {
    delete: (token: unknown) => {
      delete txAnnotations[annotationKeyOf(token)];
    },
    get: (token: unknown) => txAnnotations[annotationKeyOf(token)],
    has: (token: unknown) =>
      Object.hasOwn(txAnnotations, annotationKeyOf(token)),
    set: (token: unknown, value: unknown) => {
      txAnnotations[annotationKeyOf(token)] = value;
    },
  };

  const makeCoreHydratingGroup = (): Record<
    string,
    (...args: unknown[]) => never
  > =>
    new Proxy(Object.create(null), {
      get(_target, prop) {
        if (typeof prop === 'symbol') return undefined;

        return throwNeedsCoreHydration;
      },
    });

  const txSliceApi = makeCoreHydratingGroup();
  const txEffectsApi = makeCoreHydratingGroup();
  const txPluginsApi = makeCoreHydratingGroup();
  const txRecordsApi = makeCoreHydratingGroup();
  const txRootsApi = makeCoreHydratingGroup();

  const txFacade: Record<string, unknown> = {
    ...stateView,
    anchor: (..._args: unknown[]) => throwNeedsCoreHydration(),
    annotate: (token: unknown, value: unknown) => {
      txAnnotations[annotationKeyOf(token)] = value;
    },
    annotations: txAnnotationsApi,
    blocks: txBlocksApi,
    break: txBreakApi,
    changes: txChangesApi,
    command: (..._args: unknown[]) => throwNeedsCoreHydration(),
    document: txDocumentApi,
    effects: txEffectsApi,
    marks: txMarksApi,
    nodes: txNodesApi,
    plugins: txPluginsApi,
    records: txRecordsApi,
    roots: txRootsApi,
    selection: txSelectionApi,
    slice: txSliceApi,
    tags: {
      add: (tag: string) => {
        txTags.add(tag);
      },
      has: (tag: string) => txTags.has(tag),
      values: () => [...txTags],
    },
    text: txTextApi,
    value: txValueApi,
  };

  const createScopedTxHandle = (token: number): Record<string, unknown> => {
    const assertLive = (): void => {
      if (token !== activeTxToken || txDepth <= 0) {
        throw new Error(
          'Cannot use an editor transaction handle after its transaction has finished.'
        );
      }
    };
    const wrapGroup = (group: object): object =>
      new Proxy(group, {
        apply(target, thisArg, args) {
          assertLive();

          return Reflect.apply(
            target as (...a: unknown[]) => unknown,
            thisArg,
            args
          );
        },
        get(target, prop, receiver) {
          assertLive();
          const val = Reflect.get(target, prop, receiver);

          if (typeof val === 'function') {
            return (...args: unknown[]) => {
              assertLive();

              return val.apply(target, args);
            };
          }

          return val;
        },
      });
    const groupCache = new WeakMap<object, object>();

    return new Proxy(txFacade, {
      get(target, prop, receiver) {
        assertLive();
        const val = Reflect.get(target, prop, receiver);

        if (typeof val === 'function') {
          if (Object.keys(val).length > 0) {
            let wrapped = groupCache.get(val);

            if (!wrapped) {
              wrapped = wrapGroup(val);
              groupCache.set(val, wrapped);
            }

            return wrapped;
          }

          return (...args: unknown[]) => {
            assertLive();

            return val.apply(target, args);
          };
        }
        if (typeof val === 'object' && val !== null) {
          let wrapped = groupCache.get(val);

          if (!wrapped) {
            wrapped = wrapGroup(val);
            groupCache.set(val, wrapped);
          }

          return wrapped;
        }

        return val;
      },
    });
  };

  const txContext = {
    afterCommit: (cb: (commit: unknown) => void) => {
      txAfterCommitCbs.push(cb);
    },
    get editor() {
      return editor;
    },
  };

  const finishCommit = (
    steps: readonly KernelStep[],
    beforeChildren: Descendant[],
    beforeSelection: Selection,
    marksChanged: boolean,
    tags: readonly string[],
    annotations: Readonly<Record<string, unknown>>,
    origin: string | undefined,
    author: string | undefined,
    afterCommitCbs: Array<(commit: unknown) => void>
  ): void => {
    const selectionChanged =
      beforeSelection !== kernel.selection &&
      !SelectionApi.equals(beforeSelection, kernel.selection);

    if (steps.length === 0 && !selectionChanged && !marksChanged) return;

    const prevVersion = kernel.version;

    kernel.version += 1;
    if (steps.length > 0) {
      kernel.docVersion += 1;
      for (const st of steps) {
        if (st.kind !== 'text-splice' && st.kind !== 'node-props') {
          kernel.structuralVersion += 1;
          break;
        }
      }
    }
    if (selectionChanged || marksChanged) {
      kernel.selectionVersion += 1;
    }

    const afterChildren = kernel.children;
    const afterSelection = kernel.selection;
    const commit = new KernelCommit(
      kernel,
      beforeChildren,
      afterChildren,
      beforeSelection,
      afterSelection,
      steps,
      prevVersion,
      kernel.version,
      selectionChanged,
      marksChanged,
      tags,
      annotations,
      origin,
      author
    );

    kernel.lastCommit = commit;

    if ((kernel.hookMask & TX_HAS_DOM) !== 0 && kernel.dom?.onCommit) {
      kernel.dom.onCommit(editor as AnyEditor, commit);
    }
    if ((kernel.hookMask & TX_HAS_LISTENERS) !== 0) {
      for (const listener of kernel.commitListeners) {
        (listener as (c: unknown, s: unknown) => void)(commit, commit.after);
      }
      for (const listener of kernel.fenceListeners) {
        (listener as (c: unknown, s: unknown) => void)(commit, commit.after);
      }
    }
    for (const cb of afterCommitCbs) {
      cb(commit);
    }
  };

  const snapshotAnchors = (): Map<
    KernelAnchorEntry,
    { deleted: boolean; value: unknown }
  > | null => {
    if (activeAnchors.size === 0) return null;
    const snap = new Map<
      KernelAnchorEntry,
      { deleted: boolean; value: unknown }
    >();

    for (const entry of activeAnchors) {
      snap.set(entry, { deleted: entry.deleted, value: entry.value });
    }

    return snap;
  };

  const restoreAnchors = (
    snap: Map<KernelAnchorEntry, { deleted: boolean; value: unknown }> | null
  ): void => {
    if (!snap) return;
    for (const [entry, saved] of snap) {
      entry.deleted = saved.deleted;
      entry.value = saved.value;
    }
  };

  const runUpdate = <R>(
    fn: (tx: any, ctx: any) => R,
    opts?: Readonly<{
      author?: string;
      origin?: string;
      tags?: readonly string[];
    }>,
    directShortcut = false
  ): R => {
    if (kernel.coreHydrated && kernel.coreDelegates) {
      const surface = opts
        ? kernel.coreDelegates.update.with(opts)
        : kernel.coreDelegates.update;

      return surface(fn);
    }
    if (kernel.destroyed) {
      throw new Error('Cannot update a destroyed editor.');
    }
    if (txDepth > 0) {
      txDepth += 1;
      try {
        return fn(
          directShortcut ? txFacade : createScopedTxHandle(activeTxToken),
          txContext
        );
      } finally {
        txDepth -= 1;
      }
    }

    const executeBody = (): R => {
      txDepth = 1;
      kernel.inTransaction = true;
      nextTxToken += 1;
      const myToken = nextTxToken;

      activeTxToken = myToken;
      txSteps = [];
      txBeforeChildren = kernel.children;
      txDraftChildren = null;
      txBeforeSelection = kernel.selection;
      const beforeRoots = kernel.roots;
      const beforeMeta = kernel.meta;
      const beforeStoredMarks = kernel.storedMarks;
      const beforeSelectionExplicit = kernel.selectionExplicit;
      const savedAnchors = snapshotAnchors();

      txMarksChanged = false;
      txTags = new Set(opts?.tags);
      txAnnotations = Object.create(null);
      txOrigin = opts?.origin;
      txAuthor = opts?.author;
      txAfterCommitCbs = [];
      txKeyUpdates = [];
      txRemovedNodes = [];

      let result!: R;
      let needsHydrate = false;

      try {
        result = fn(
          directShortcut ? txFacade : createScopedTxHandle(myToken),
          txContext
        );
        if ((kernel.hookMask & TX_HAS_GUARDS) !== 0) {
          for (const guard of kernel.transactionGuards) {
            (guard as (ctx: unknown) => void)({
              after: currentDocValue(),
              before: { children: txBeforeChildren },
              change: createChangeSet(txSteps),
              editor,
              effects: [],
            });
          }
        }
      } catch (error) {
        kernel.children = txBeforeChildren;
        kernel.selection = txBeforeSelection;
        kernel.roots = beforeRoots;
        kernel.meta = beforeMeta;
        kernel.storedMarks = beforeStoredMarks;
        kernel.selectionExplicit = beforeSelectionExplicit;
        txDraftChildren = null;
        txKeyUpdates = [];
        txRemovedNodes = [];
        restoreAnchors(savedAnchors);
        activeTxToken = 0;
        txDepth = 0;
        kernel.inTransaction = false;
        if (error === NEEDS_CORE_HYDRATION) {
          needsHydrate = true;
        } else {
          throw error;
        }
      }

      if (needsHydrate) {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated && kernel.coreDelegates) {
          const surface = opts
            ? kernel.coreDelegates.update.with(opts)
            : kernel.coreDelegates.update;

          return surface(fn);
        }
        throw new Error(
          'Requested editor capability requires core plugin runtime hydration.'
        );
      }

      const committedSteps = txSteps;
      const committedTags = [...txTags];
      const committedAnnotations = txAnnotations;
      const committedOrigin = txOrigin;
      const committedAuthor = txAuthor;
      const committedAfterCbs = txAfterCommitCbs;
      const committedMarksChanged = txMarksChanged;
      const committedKeyUpdates = txKeyUpdates;
      const committedRemovedNodes = txRemovedNodes;

      txDraftChildren = null;
      txKeyUpdates = [];
      txRemovedNodes = [];
      activeTxToken = 0;
      txDepth = 0;
      kernel.inTransaction = false;
      flushStagedKeyUpdates(committedKeyUpdates, committedRemovedNodes);
      finishCommit(
        committedSteps,
        txBeforeChildren,
        txBeforeSelection,
        committedMarksChanged,
        committedTags,
        committedAnnotations,
        committedOrigin,
        committedAuthor,
        committedAfterCbs
      );

      return result;
    };

    if (
      (kernel.hookMask & TX_HAS_TELEMETRY) !== 0 &&
      kernel.telemetry?.withCommitSpan
    ) {
      return kernel.telemetry.withCommitSpan(executeBody);
    }

    return executeBody();
  };

  const runCan = (
    fn: (tx: any) => boolean | void,
    directShortcut = false
  ): boolean => {
    if (kernel.coreHydrated && kernel.coreDelegates) {
      return kernel.coreDelegates.can(fn);
    }
    if (kernel.destroyed || kernel.readOnly) return false;
    const savedChildren = kernel.children;
    const savedDraftChildren = txDraftChildren;
    const savedSelection = kernel.selection;
    const savedSelectionExplicit = kernel.selectionExplicit;
    const savedRoots = kernel.roots;
    const savedMeta = kernel.meta;
    const savedStoredMarks = kernel.storedMarks;
    const savedSteps = txSteps;
    const savedDepth = txDepth;
    const savedToken = activeTxToken;
    const savedKeyUpdates = txKeyUpdates;
    const savedRemovedNodes = txRemovedNodes;
    const savedAnchors = snapshotAnchors();

    txDepth = savedDepth + 1;
    nextTxToken += 1;
    const myToken = nextTxToken;

    activeTxToken = myToken;
    txDraftChildren = null;
    txSteps = [];
    txKeyUpdates = [];
    txRemovedNodes = [];
    let ok = true;
    let needsHydrate = false;

    try {
      const res = fn(directShortcut ? txFacade : createScopedTxHandle(myToken));

      if (res === false) ok = false;
    } catch (error) {
      if (error === NEEDS_CORE_HYDRATION) {
        needsHydrate = true;
      } else {
        ok = false;
      }
    } finally {
      kernel.children = savedChildren;
      txDraftChildren = savedDraftChildren;
      kernel.selection = savedSelection;
      kernel.selectionExplicit = savedSelectionExplicit;
      kernel.roots = savedRoots;
      kernel.meta = savedMeta;
      kernel.storedMarks = savedStoredMarks;
      txSteps = savedSteps;
      txDepth = savedDepth;
      activeTxToken = savedToken;
      txKeyUpdates = savedKeyUpdates;
      txRemovedNodes = savedRemovedNodes;
      restoreAnchors(savedAnchors);
    }

    if (needsHydrate) {
      hydrateKernelIfRegistered(editor);
      if (kernel.coreHydrated && kernel.coreDelegates) {
        return kernel.coreDelegates.can(fn);
      }

      return false;
    }

    return ok;
  };

  kernel.applySteps = (
    steps: readonly KernelStep[],
    opts?: Readonly<{
      origin?: string;
      selectionAfter?: Selection;
      tags?: readonly string[];
    }>
  ): KernelApplyStepsResult => {
    if (kernel.readOnly) {
      return { reason: 'read-only', status: 'refused' };
    }
    const beforeChildren = kernel.children;
    const beforeSelection = kernel.selection;
    const beforeRoots = kernel.roots;
    const beforeMeta = kernel.meta;
    const applied: KernelStep[] = [];

    const stagedKeyUpdates: Array<readonly [NodeKey, object]> = [];
    const stagedRemovedNodes: object[] = [];

    try {
      for (const s of steps) {
        const prevStepChildren = kernel.children;

        if (s.kind === 'child-splice' && s.removed.length > 0) {
          for (const rm of s.removed) {
            collectSubtreeNodes(rm, stagedRemovedNodes);
          }
        }
        kernel.children = applyKernelStep(prevStepChildren, s);
        if (
          s.kind === 'text-splice' ||
          s.kind === 'node-props' ||
          s.kind === 'child-splice'
        ) {
          let oldList: readonly Descendant[] = prevStepChildren;
          let newList: readonly Descendant[] = kernel.children;

          for (const idx of s.path) {
            const oldNode = oldList[idx];
            const newNode = newList[idx];

            if (!oldNode || !newNode) break;
            if (oldNode !== newNode) {
              const existingKey = kernel.nodeToKey.get(oldNode);

              if (existingKey !== undefined) {
                stagedKeyUpdates.push([existingKey, newNode]);
              }
            }
            if (!isEl(oldNode) || !isEl(newNode)) break;
            oldList = oldNode.children;
            newList = newNode.children;
          }
        }
        if (s.kind === 'replace-doc') {
          if (Object.hasOwn(s, 'nextMeta')) kernel.meta = s.nextMeta;
          if (Object.hasOwn(s, 'nextRoots')) kernel.roots = s.nextRoots ?? null;
        }
        applied.push(s);
      }
      if (opts?.selectionAfter !== undefined) {
        kernel.selection = opts.selectionAfter;
      }
    } catch (error) {
      kernel.children = beforeChildren;
      kernel.selection = beforeSelection;
      kernel.roots = beforeRoots;
      kernel.meta = beforeMeta;

      return {
        reason: error instanceof Error ? error.message : 'stale',
        status: 'stale',
      };
    }

    flushStagedKeyUpdates(stagedKeyUpdates, stagedRemovedNodes);

    finishCommit(
      applied,
      beforeChildren,
      beforeSelection,
      false,
      opts?.tags ?? [],
      Object.create(null),
      opts?.origin,
      undefined,
      []
    );

    return { status: 'applied' };
  };

  const subscribeCommitFn = (listener: (commit: any) => void) => {
    if (kernel.coreHydrated && kernel.coreDelegates) {
      return kernel.coreDelegates.subscribeCommit(listener);
    }
    kernel.commitListeners.add(listener);
    kernel.hookMask |= TX_HAS_LISTENERS;

    return () => {
      kernel.commitListeners.delete(listener);
      const hydratedUnsub = kernel.listenerHydratedUnsubs.get(listener);

      if (hydratedUnsub) {
        kernel.listenerHydratedUnsubs.delete(listener);
        hydratedUnsub();
      }
      if (
        kernel.commitListeners.size === 0 &&
        kernel.fenceListeners.size === 0
      ) {
        kernel.hookMask &= ~TX_HAS_LISTENERS;
      }
    };
  };

  const subscribeFenceFn = (listener: (commit: any) => void) => {
    if (kernel.coreHydrated && kernel.coreDelegates) {
      return kernel.coreDelegates.subscribeFence(listener);
    }
    kernel.fenceListeners.add(listener);
    kernel.hookMask |= TX_HAS_LISTENERS;

    return () => {
      kernel.fenceListeners.delete(listener);
      const hydratedUnsub = kernel.listenerHydratedUnsubs.get(listener);

      if (hydratedUnsub) {
        kernel.listenerHydratedUnsubs.delete(listener);
        hydratedUnsub();
      }
      if (
        kernel.commitListeners.size === 0 &&
        kernel.fenceListeners.size === 0
      ) {
        kernel.hookMask &= ~TX_HAS_LISTENERS;
      }
    };
  };

  const wrapReadGroup = <T extends object>(group: T, groupName: string): T => {
    const record = group as unknown as Record<string, unknown>;
    const out = (
      typeof group === 'function'
        ? (...args: unknown[]) =>
            kernel.coreHydrated && kernel.coreDelegates
              ? kernel.coreDelegates.read[groupName](...args)
              : (group as (...a: unknown[]) => unknown)(...args)
        : {}
    ) as Record<string, unknown>;

    for (const k of Object.keys(record)) {
      const fn = record[k];

      out[k] =
        typeof fn === 'function'
          ? (...args: unknown[]) =>
              kernel.coreHydrated && kernel.coreDelegates
                ? kernel.coreDelegates.read[groupName][k](...args)
                : (fn as (...a: unknown[]) => unknown)(...args)
          : fn;
    }

    return out as T;
  };

  const readCallable = Object.assign(
    <T>(fn: (state: any) => T): T =>
      kernel.coreHydrated && kernel.coreDelegates
        ? kernel.coreDelegates.read(fn)
        : fn(stateView),
    {
      children: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.children()
          : (kernel.children as unknown as V),
      index: (handle: unknown, key?: string | number) =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.index(handle, key)
          : readIndex(handle, key),
      key: (target: Descendant | Location) =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.key(target)
          : readKey(target),
      lastCommit: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.lastCommit()
          : kernel.lastCommit,
      marks: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.marks()
          : readMarks(),
      nodeRevision: (id?: string) =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.nodeRevision(id)
          : kernel.version,
      nodes: wrapReadGroup(readNodesApi, 'nodes'),
      persisted: (opts?: { selection?: boolean }) =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.persisted(opts)
          : readPersisted(opts),
      revision: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.revision()
          : kernel.version,
      root: (name: string) =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.root(name)
          : readRoot(name),
      roots: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.roots()
          : readRoots(),
      runtime: wrapReadGroup(
        stateView.runtime as Record<string, any>,
        'runtime'
      ),
      schema: wrapReadGroup(stateView.schema as Record<string, any>, 'schema'),
      selection: wrapReadGroup(readSelectionApi, 'selection'),
      slice: wrapReadGroup(stateView.slice as Record<string, any>, 'slice'),
      text: wrapReadGroup(readTextApi, 'text'),
      value: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.value()
          : currentDocValue(),
      version: () =>
        kernel.coreHydrated && kernel.coreDelegates
          ? kernel.coreDelegates.read.version()
          : kernel.version,
      view: wrapReadGroup(readViewApi, 'view'),
    }
  );

  const wrapDirectGroup = <T extends object>(
    group: T,
    groupName: string,
    policy?: { author?: string; origin?: string; tags?: readonly string[] }
  ): T => {
    const out: Record<string, unknown> = {};
    const record = group as Record<string, (...args: any[]) => any>;

    for (const k of Object.keys(record)) {
      if (groupName === 'value' && k === 'repair') {
        out[k] = (...args: unknown[]) => {
          hydrateKernelIfRegistered(editor);
          if (kernel.coreHydrated && kernel.coreDelegates) {
            const surface = policy
              ? kernel.coreDelegates.update.with(policy)
              : kernel.coreDelegates.update;

            return surface.value.repair(...args);
          }

          return undefined;
        };
        continue;
      }
      const fn = record[k];

      out[k] = (...args: unknown[]) => {
        if (kernel.coreHydrated && kernel.coreDelegates) {
          const surface = policy
            ? kernel.coreDelegates.update.with(policy)
            : kernel.coreDelegates.update;

          return surface[groupName][k](...args);
        }

        return runUpdate(
          (tx: any) => {
            if (kernel.coreHydrated) {
              return tx[groupName][k](...args);
            }

            return fn(...args);
          },
          policy,
          true
        );
      };
    }

    return out as T;
  };

  const wrapHydratingDirectGroup = (
    groupName: string,
    policy?: { author?: string; origin?: string; tags?: readonly string[] }
  ): Record<string, (...args: unknown[]) => unknown> =>
    new Proxy(Object.create(null), {
      get(_target, prop) {
        if (typeof prop === 'symbol') return undefined;

        return (...args: unknown[]) => {
          hydrateKernelIfRegistered(editor);
          if (kernel.coreHydrated && kernel.coreDelegates) {
            const surface = policy
              ? kernel.coreDelegates.update.with(policy)
              : kernel.coreDelegates.update;

            return surface[groupName][prop](...args);
          }
          throw new Error(
            `Editor update.${groupName}.${String(prop)} requires core plugin runtime hydration.`
          );
        };
      },
    });

  const wrapCanGroup = <T extends object>(group: T, groupName: string): T => {
    const out: Record<string, unknown> = {};
    const record = group as Record<string, (...args: any[]) => any>;

    for (const k of Object.keys(record)) {
      if (groupName === 'value' && k === 'repair') {
        out[k] = (...args: unknown[]) => {
          hydrateKernelIfRegistered(editor);
          if (kernel.coreHydrated && kernel.coreDelegates) {
            return kernel.coreDelegates.can.value.repair(...args);
          }

          return false;
        };
        continue;
      }
      const fn = record[k];

      out[k] = (...args: unknown[]) => {
        if (kernel.coreHydrated && kernel.coreDelegates) {
          return kernel.coreDelegates.can[groupName][k](...args);
        }

        return runCan((tx: any) => {
          if (kernel.coreHydrated) {
            return tx[groupName][k](...args);
          }

          return fn(...args);
        }, true);
      };
    }

    return out as T;
  };

  const wrapHydratingCanGroup = (
    groupName: string
  ): Record<string, (...args: unknown[]) => boolean> =>
    new Proxy(Object.create(null), {
      get(_target, prop) {
        if (typeof prop === 'symbol') return undefined;

        return (...args: unknown[]) => {
          hydrateKernelIfRegistered(editor);
          if (kernel.coreHydrated && kernel.coreDelegates) {
            return kernel.coreDelegates.can[groupName][prop](...args);
          }

          return false;
        };
      },
    });

  const makeUpdateSurface = (policy?: {
    author?: string;
    origin?: string;
    tags?: readonly string[];
  }) => {
    const callable = <R>(fn: (tx: any, ctx: any) => R): R =>
      runUpdate(fn, policy);
    const runResult = <R>(fn: (tx: any, ctx: any) => R) => {
      if (kernel.coreHydrated && kernel.coreDelegates) {
        const surface = policy
          ? kernel.coreDelegates.update.with(policy)
          : kernel.coreDelegates.update;

        return surface.result(fn);
      }
      const beforeVer = kernel.version;

      try {
        const value = runUpdate(fn, policy);

        if (kernel.coreHydrated) {
          return {
            commit: editor.read.lastCommit(),
            status: 'committed' as const,
            value,
          };
        }

        return kernel.version !== beforeVer
          ? { commit: kernel.lastCommit, status: 'committed' as const, value }
          : { status: 'unchanged' as const, value };
      } catch (error) {
        return { reason: error, status: 'refused' as const };
      }
    };

    return Object.assign(callable, {
      blocks: wrapDirectGroup(txBlocksApi, 'blocks', policy),
      break: wrapDirectGroup(txBreakApi, 'break', policy),
      command: (...args: unknown[]) => {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated) {
          const surface = policy
            ? (editor.update as any).with(policy)
            : (editor.update as any);

          return surface.command(...args);
        }

        return false;
      },
      document: wrapDirectGroup(txDocumentApi, 'document', policy),
      effects: wrapHydratingDirectGroup('effects', policy),
      marks: wrapDirectGroup(txMarksApi, 'marks', policy),
      nodes: wrapDirectGroup(txNodesApi, 'nodes', policy),
      plugins: wrapHydratingDirectGroup('plugins', policy),
      records: wrapHydratingDirectGroup('records', policy),
      result: runResult,
      roots: wrapHydratingDirectGroup('roots', policy),
      selection: wrapDirectGroup(txSelectionApi, 'selection', policy),
      slice: wrapHydratingDirectGroup('slice', policy),
      text: wrapDirectGroup(txTextApi, 'text', policy),
      value: wrapDirectGroup(txValueApi, 'value', policy),
      with: (nextPolicy: {
        author?: string;
        origin?: string;
        tags?: readonly string[];
      }) => makeUpdateSurface({ ...policy, ...nextPolicy }),
    });
  };

  const updateCallable = makeUpdateSurface();
  const canCallable = Object.assign(
    (fn: (tx: any) => boolean | void): boolean => runCan(fn),
    {
      blocks: wrapCanGroup(txBlocksApi, 'blocks'),
      break: wrapCanGroup(txBreakApi, 'break'),
      command: (...args: unknown[]) => {
        hydrateKernelIfRegistered(editor);
        if (kernel.coreHydrated) {
          return (editor.can as any).command(...args);
        }

        return false;
      },
      document: wrapCanGroup(txDocumentApi, 'document'),
      effects: wrapHydratingCanGroup('effects'),
      marks: wrapCanGroup(txMarksApi, 'marks'),
      nodes: wrapCanGroup(txNodesApi, 'nodes'),
      plugins: wrapHydratingCanGroup('plugins'),
      records: wrapHydratingCanGroup('records'),
      roots: wrapHydratingCanGroup('roots'),
      selection: wrapCanGroup(txSelectionApi, 'selection'),
      slice: wrapHydratingCanGroup('slice'),
      text: wrapCanGroup(txTextApi, 'text'),
      value: wrapCanGroup(txValueApi, 'value'),
    }
  );

  const anchorApi = (target: Path | Point | Range, opts?: unknown) => {
    if (opts !== undefined) {
      hydrateKernelIfRegistered(editor);
    }
    if (kernel.coreHydrated && kernel.coreDelegates) {
      return kernel.coreDelegates.anchor(target, opts);
    }
    const kind: KernelAnchorEntry['kind'] = Array.isArray(target)
      ? 'path'
      : 'anchor' in target
        ? 'range'
        : 'point';
    const entry: KernelAnchorEntry = {
      deleted: false,
      kind,
      released: false,
      root: 'main',
      upgraded: null,
      value: target,
    };

    activeAnchors.add(entry);

    return {
      release: () => {
        entry.released = true;
        activeAnchors.delete(entry);
        entry.upgraded?.release();
      },
      resolve: (targetEditor?: AnyEditor) => {
        if (entry.upgraded) {
          return entry.upgraded.resolve(targetEditor);
        }
        if (targetEditor && targetEditor !== editor) {
          throw new Error(
            "Anchor can only resolve on the same editor, in the anchor's root or the page."
          );
        }

        return entry.released || entry.deleted ? null : entry.value;
      },
    };
  };

  const installPlugin = (
    plugin: unknown,
    pluginOptions?: unknown
  ): (() => void) => {
    if (kernel.coreHydrated && kernel.coreDelegates) {
      return kernel.coreDelegates.install(plugin, pluginOptions);
    }
    if (Array.isArray(plugin)) {
      const cleanups = plugin.map((p) => installPlugin(p, pluginOptions));

      return () => {
        for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]();
      };
    }
    const registered = getKernelPluginInstaller(plugin);

    if (registered) {
      const isDynamic = !kernel.bootingPlugins;

      kernel.installedPluginRefs.add(plugin);
      if (isDynamic && !registered.isCore) {
        kernel.dynamicInstalledPlugins.push(plugin);
      }
      const cleanup = registered.install(editor as AnyEditor, kernel, plugin);

      if (cleanup) {
        kernel.pluginCleanups.push(cleanup);

        return () => {
          kernel.installedPluginRefs.delete(plugin);
          const idx = kernel.dynamicInstalledPlugins.lastIndexOf(plugin);

          if (idx !== -1) kernel.dynamicInstalledPlugins.splice(idx, 1);
          cleanup();
        };
      }

      return () => {
        kernel.installedPluginRefs.delete(plugin);
        const idx = kernel.dynamicInstalledPlugins.lastIndexOf(plugin);

        if (idx !== -1) kernel.dynamicInstalledPlugins.splice(idx, 1);
      };
    }
    throw new TypeError(
      'Editor plugins must be created with definePlugin or an editor plugin helper.'
    );
  };

  const editorId = options.id ?? `editor-${(nextKernelEditorId += 1)}`;
  const apiBag = Object.create(null) as Record<string, unknown>;
  const destroyFn = () => {
    if (kernel.coreHydrated && kernel.coreDelegates) {
      kernel.coreDelegates.destroy();
      kernel.keyToNode.clear();
      kernel.listenerHydratedUnsubs.clear();

      return;
    }
    if (kernel.destroyed) return;
    kernel.destroyed = true;
    for (let i = kernel.pluginCleanups.length - 1; i >= 0; i -= 1) {
      kernel.pluginCleanups[i]();
    }
    kernel.pluginCleanups.length = 0;
    kernel.commitListeners.clear();
    kernel.fenceListeners.clear();
    kernel.listenerHydratedUnsubs.clear();
    kernel.keyToNode.clear();
    activeAnchors.clear();
  };

  kernel.kernelDestroy = destroyFn;

  editor = {
    anchor: anchorApi,
    api: apiBag as Editor<V, TPlugins>['api'],
    can: canCallable,
    destroy: destroyFn,
    id: editorId,
    install: (plugin: unknown, pluginOptions?: unknown) => {
      if (kernel.coreHydrated && kernel.coreDelegates) {
        return kernel.coreDelegates.install(plugin, pluginOptions);
      }

      return installPlugin(plugin, pluginOptions);
    },
    key: (target: Descendant | Location) =>
      kernel.coreHydrated && kernel.coreDelegates
        ? kernel.coreDelegates.key(target)
        : readKey(target),
    plugin: (ref: unknown) =>
      kernel.installedPluginRefs.has(ref) ? ref : undefined,
    read: readCallable,
    subscribeCommit: subscribeCommitFn,
    update: updateCallable,
  } as unknown as Editor<V, TPlugins>;

  attachEditorKernel(editor, kernel);

  const kernelRuntime = {
    can: (fn: (tx: any) => boolean | void) => runCan(fn),
    getChildList: () => kernel.children,
    getChildren: () => kernel.children as unknown as V,
    getFragment: () => kernel.children,
    getLastCommit: () => kernel.lastCommit as EditorCommit<V> | null,
    getNodeKey: (path: Path) => readKey(path),
    getPathByNodeKey: (nodeKey: NodeKey) => readNodesApi.pathByKey(nodeKey),
    getSelection: () => kernel.selection,
    getSnapshot: () => ({
      children: kernel.children,
      index: snapshotIndex,
      selection: kernel.selection,
      version: kernel.version,
    }),
    getViewState: (k: 'composing' | 'focused' | 'readOnly') =>
      k === 'composing'
        ? kernel.composing
        : k === 'focused'
          ? kernel.focused
          : kernel.readOnly,
    install: editor.install,
    read: <T>(fn: (state: any) => T): T => fn(stateView),
    schema: stateView.schema,
    setViewState: (k: 'composing' | 'focused' | 'readOnly', v: boolean) => {
      const prev =
        k === 'composing'
          ? kernel.composing
          : k === 'focused'
            ? kernel.focused
            : kernel.readOnly;

      if (prev === v) return false;
      if (k === 'composing') kernel.composing = v;
      else if (k === 'focused') {
        kernel.focused = v;
        kernel.focusVersion += 1;
      } else {
        kernel.readOnly = v;
      }

      return true;
    },
    subscribe: subscribeCommitFn,
    subscribeCommit: subscribeCommitFn,
    subscribeFence: subscribeFenceFn,
    update: (fn: (tx: any, ctx: any) => any, opts?: any) => runUpdate(fn, opts),
  } as unknown as InternalEditorRuntime<V>;

  setEditorRuntime(editor, kernelRuntime, editor, 'main');

  if (needsCoreBootHydration) {
    hydrateKernelIfRegistered(editor);
  }

  let hydratedInBatch = false;
  let hasLinearHistory = false;

  if (options.plugins) {
    // Check if any plugin requires core hydration (e.g. definePlugin / history() / transfer()).
    // Core plugins attach a batch initializer on `KERNEL_PLUGIN_INSTALL` that hydrates
    // the full core capability set onto THIS exact editor + kernel in one atomic pass.
    const flatPlugins: unknown[] = [];
    const flatten = (item: unknown) => {
      if (Array.isArray(item)) {
        for (const sub of item) flatten(sub);
      } else if (item !== undefined && item !== null) {
        flatPlugins.push(item);
      }
    };

    flatten(options.plugins);

    for (const plug of flatPlugins) {
      const reg = getKernelPluginInstaller(plug);
      const meta = (plug as { [KERNEL_PLUGIN_META]?: { name?: string } })?.[
        KERNEL_PLUGIN_META
      ];

      if (meta?.name === 'history' && !reg?.isCore) {
        hasLinearHistory = true;
      }
    }

    // If a full core plugin is present, invoke its installer first so it hydrates
    // all initial plugins atomically via publishInitialPlugins on this exact editor.
    for (const plug of flatPlugins) {
      const registered = getKernelPluginInstaller(plug);

      if (registered?.isCore) {
        kernel.bootingPlugins = true;
        try {
          registered.install(editor as AnyEditor, kernel, plug);
        } finally {
          kernel.bootingPlugins = false;
        }
        hydratedInBatch = true;
        break;
      }
    }

    if (!hydratedInBatch) {
      if (!forceLean && !hasLinearHistory && isCoreHydratorRegistered()) {
        hydrateKernelIfRegistered(editor);
        hydratedInBatch = true;
      } else {
        for (const plug of flatPlugins) {
          installPlugin(plug);
        }
      }
    }
  } else if (!forceLean && !kernel.coreHydrated && isCoreHydratorRegistered()) {
    hydrateKernelIfRegistered(editor);
  }

  if (dormant && kernel.coreHydrated) {
    // Dormant lifetime is handled during core hydration when core plugins are present.
  }

  return editor;
}
