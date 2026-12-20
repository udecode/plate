import {
  type Point,
  type Editor,
  type ElementNode,
  type TextNode,
  type Path,
  getNodeAtDoc,
  isElementNode,
  pathCompare,
  SelectionApi,
  pathEquals,
  type Transaction,
  type Descendant,
  isTextNode,
  definePlugin as _defineCorePlugin,
} from '../../core';
import {
  writableFormatTarget,
  collectBlockTextLeaves,
  calcFlatOffsetInParent,
  mergeAdjacentEqualMarkLeaves,
  resolveFlatOffsetInParent,
} from './selection';

const CLEARABLE_BLOCK_FORMAT_KEYS = [
  'align',
  'backgroundColor',
  'borderBottom',
  'borderLeft',
  'borderRight',
  'borderTop',
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'lineHeight',
  'keepWithNext',
  'paragraphBorder',
  'paragraphShading',
  'shading',
  'spaceAfter',
  'spaceBefore',
  'textAlign',
] as const;

function isClearableTextMarkKey(key: string): boolean {
  return (
    key !== 'text' &&
    key !== 'comment' &&
    !key.startsWith('comment_') &&
    key !== 'suggestion' &&
    !key.startsWith('suggestion_') &&
    key !== 'authored' &&
    !key.startsWith('authored_')
  );
}

type FormatOptions = {
  readonly at?: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  };
};
type FormatValues = Readonly<Record<string, unknown>>;
type CapturedFormat = {
  readonly text: FormatValues;
  readonly block?: FormatValues;
};
type FormatTarget = {
  kind: string;
  type?: string;
  targets?: FormatTarget[];
  inner?: FormatTarget;
};
type FormatProperty = {
  key: string;
  placement: string;
  role?: string;
  target?: FormatTarget;
  exclusive?: ReadonlyArray<{ id: string }>;
  value?: { kind: string; values?: readonly unknown[]; required?: boolean };
};

function formatTargetMatches(
  target: FormatTarget | undefined,
  type: string,
  parent?: string
): boolean {
  switch (target?.kind) {
    case 'type': {
      return target.type === type;
    }
    case 'and': {
      return !!target.targets?.every((t) =>
        formatTargetMatches(t, type, parent)
      );
    }
    case 'or': {
      return !!target.targets?.some((t) =>
        formatTargetMatches(t, type, parent)
      );
    }
    case 'parent': {
      return !!parent && formatTargetMatches(target.inner, parent);
    }
    default: {
      return true;
    }
  }
}

function formattingPolicy(editor: Editor) {
  const properties = (editor.kit.schemaConfig?.properties ??
    []) as readonly FormatProperty[];
  const blockKeys = new Set<string>(CLEARABLE_BLOCK_FORMAT_KEYS);
  const vetoes: Array<(write: { kind: string; node: ElementNode }) => boolean> =
    [];
  for (const entry of editor.kit.pluginsOrdered) {
    for (const contribution of entry.handle.spec.contributions ?? []) {
      const { point, value } = contribution as {
        point?: { id: string };
        value?: unknown;
      };
      if (point?.id === 'formatting') {
        const keys = (value as { block?: readonly string[] })?.block;
        for (const key of keys ?? []) blockKeys.add(key);
      }
      if (point?.id === 'node.write.veto' && typeof value === 'function') {
        vetoes.push(value as (typeof vetoes)[number]);
      }
    }
  }
  const descriptor = (key: string, type: string, placement: string) =>
    properties.find(
      (p) =>
        p.placement === placement &&
        p.key === key &&
        formatTargetMatches(p.target, type)
    );
  const content = (key: string, type: string) =>
    isClearableTextMarkKey(key) &&
    descriptor(key, type, 'text')?.role !== 'metadata';
  const fits = (
    key: string,
    value: unknown,
    type: string,
    placement: string,
    leaf?: TextNode
  ) => {
    const property = descriptor(key, type, placement);
    if (!property) {
      return !properties.some(
        (p) => p.placement === placement && p.key === key
      );
    }
    if (
      leaf &&
      property.exclusive?.some((group) =>
        Object.keys(leaf).some(
          (k) =>
            k !== key &&
            descriptor(k, type, 'text')?.exclusive?.some(
              (g) => g.id === group.id
            )
        )
      )
    ) {
      return false;
    }
    const field = property.value;
    if (field?.kind === 'enum') return field.values?.includes(value);
    if (
      field?.kind === 'number' ||
      field?.kind === 'string' ||
      field?.kind === 'boolean'
    ) {
      return typeof value === field.kind;
    }
    return true;
  };
  return { blockKeys, content, fits, properties, vetoes };
}

function formatRange(sel: NonNullable<FormatOptions['at']>) {
  const cmp =
    pathCompare(sel.anchor.path, sel.focus.path) ||
    sel.anchor.offset - sel.focus.offset;
  return {
    start: cmp > 0 ? sel.focus : sel.anchor,
    end: cmp > 0 ? sel.anchor : sel.focus,
    root: SelectionApi.root({ ...sel, kind: 'text' }),
    backward: cmp > 0,
    collapsed: cmp === 0,
  };
}

function coversBlock(node: ElementNode, path: Path, start: Point, end: Point) {
  const leaves = collectBlockTextLeaves(node, path);
  const first = leaves[0];
  const last = node.children.some(
    (child) => isElementNode(child) && child.type === 'link'
  )
    ? (leaves.findLast(([n]) => n.text.length) ?? leaves.at(-1))
    : leaves.at(-1);
  if (!first || !last) return false;
  return (
    (pathCompare(start.path, first[1]) < 0 ||
      (pathEquals(start.path, first[1]) && start.offset === 0)) &&
    (pathCompare(end.path, last[1]) > 0 ||
      (pathEquals(end.path, last[1]) && end.offset >= last[0].text.length))
  );
}

function captureFormat(
  editor: Editor,
  opts?: FormatOptions
): CapturedFormat | undefined {
  const selection = editor.read.selection();
  const sel = opts?.at ?? (selection?.kind === 'text' ? selection : null);
  if (!sel) return undefined;
  const { start, end, root, collapsed } = formatRange(sel);
  if (collapsed) return undefined;
  const policy = formattingPolicy(editor);
  const blocks = editor.read.nodes.blocks({
    at: { kind: 'text', anchor: start, focus: end, root },
    mode: 'lowest',
    root,
  });
  for (const [block, path] of blocks) {
    const first = collectBlockTextLeaves(block, path).find(
      ([leaf, p]) =>
        leaf.text.length &&
        (pathCompare(p, start.path) > 0 ||
          (pathEquals(p, start.path) && start.offset < leaf.text.length)) &&
        (pathCompare(p, end.path) < 0 ||
          (pathEquals(p, end.path) && end.offset > 0))
    );
    if (!first) continue;
    const text = Object.fromEntries(
      Object.entries(first[0]).filter(([key]) =>
        policy.content(key, block.type)
      )
    );
    if (!coversBlock(block, path, start, end)) return { text };
    const settings: Record<string, unknown> = {};
    for (const key of policy.blockKeys) {
      if (block[key] !== undefined) settings[key] = block[key];
    }
    if (!block.listType && !block.listStyleType) {
      if (block.indent !== undefined) settings.indent = block.indent;
      if (block.type === 'heading' || block.type === 'paragraph') {
        settings.type = block.type;
        settings.level = block.level;
      }
    }
    return { text, block: settings };
  }
  return undefined;
}

function applyFormat(
  tx: Transaction,
  editor: Editor,
  format?: CapturedFormat,
  opts?: FormatOptions
): boolean {
  const selection = tx.selection();
  const sel = opts?.at ?? (selection?.kind === 'text' ? selection : null);
  const doc = tx.getValue();
  if (!sel) {
    if (selection?.kind !== 'node') return false;
    let changed = false;
    for (const path of selection.paths.toSorted((a, b) => pathCompare(b, a))) {
      const anchor = tx.points.start(path, selection.root);
      const focus = tx.points.end(path, selection.root);
      if (!anchor || !focus) continue;
      changed =
        applyFormatRange(
          tx,
          editor,
          { anchor, focus, root: selection.root },
          format,
          true
        ) || changed;
    }
    tx.setSelection(selection);
    return changed;
  }
  const { start, root, collapsed } = formatRange(sel);
  if (collapsed) {
    if (
      format ||
      selection?.kind !== 'text' ||
      !pathEquals(selection.anchor.path, start.path) ||
      selection.anchor.offset !== start.offset
    ) {
      return false;
    }
    const policy = formattingPolicy(editor);
    const block = getNodeAtDoc(doc, start.path.slice(0, -1), root);
    if (!block || !isElementNode(block)) return false;
    const keys = {
      ...getNodeAtDoc(doc, start.path, root),
      ...editor.read.marks(),
    };
    const overrides: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(keys)) {
      if (key !== 'text') {
        overrides[key] = policy.content(key, block.type) ? false : value;
      }
    }
    tx.setStoredMarks(overrides);
    return true;
  }
  return applyFormatRange(tx, editor, sel, format, false);
}

function applyFormatRange(
  tx: Transaction,
  editor: Editor,
  sel: NonNullable<FormatOptions['at']>,
  format: CapturedFormat | undefined,
  nodeSelection: boolean
) {
  const { start, end, root, backward } = formatRange(sel);
  const policy = formattingPolicy(editor);
  const doc = tx.getValue();
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  const startFlat = calcFlatOffsetInParent(doc, startParent, start, root);
  const endFlat = calcFlatOffsetInParent(doc, endParent, end, root);
  let changed = false;
  const blocks = tx.nodes.blocks({
    at: { kind: 'text', anchor: start, focus: end, root },
    mode: 'all',
    root,
  });
  const parents = new Map<string, Path>();
  const leaves = new Map<string, readonly [TextNode, Path, string]>();
  for (const [block, path] of blocks) {
    if (!writableFormatTarget(editor, doc, path, root)) continue;
    let { type } = block;
    if (
      (!format ||
        (format.block &&
          block.children.every(
            (child) => !isElementNode(child) || tx.schema.isInline(child.type)
          ))) &&
      coversBlock(block, path, start, end)
    ) {
      const parent =
        path.length > 1
          ? getNodeAtDoc(doc, path.slice(0, -1), root)
          : undefined;
      const parentType = parent && isElementNode(parent) ? parent.type : 'root';
      const index = path.at(-1) ?? 0;
      const slot =
        parentType === 'root'
          ? tx.schema.rootConstraint?.prefix[index]
          : tx.schema.nodes.get(parentType)?.contentPrefix?.[index];
      const siblings =
        parent && isElementNode(parent) ? parent.children : tx.children(root);
      const previous = siblings[index - 1];
      const list = block.listType || block.listStyleType;
      const continuation =
        previous &&
        isElementNode(previous) &&
        previous.listType &&
        Number(previous.indent) < Number(block.indent);
      const patch: Record<string, unknown> = {};
      const next = format?.block?.type;
      if (
        !list &&
        !slot &&
        (type === 'paragraph' || type === 'heading') &&
        typeof next === 'string' &&
        tx.schema.canInsert(parentType, next) &&
        (type === next ||
          !policy.vetoes.some((veto) =>
            veto({ kind: 'retype', node: block })
          )) &&
        !policy.properties.some(
          (p) =>
            p.placement === 'element' &&
            p.value?.required &&
            formatTargetMatches(p.target, next, parentType) &&
            block[p.key] === undefined
        )
      ) {
        type = next;
        patch.type = next;
        patch.level = format?.block?.level;
      }
      for (const key of [...policy.blockKeys, 'indent']) {
        if (key === 'indent' && (list || continuation)) continue;
        if (slot && Object.hasOwn(slot.properties, key)) continue;
        const value = format?.block?.[key];
        const accepted = policy.fits(key, value, type, 'element')
          ? value
          : undefined;
        if (block[key] !== accepted) patch[key] = accepted;
      }
      if (Object.keys(patch).length) {
        tx.setNodeProps(path, patch, root);
        changed = true;
      }
    }
    for (const [leaf, p] of collectBlockTextLeaves(block, path)) {
      if (pathCompare(p, start.path) < 0 || pathCompare(p, end.path) > 0) {
        continue;
      }
      if (!writableFormatTarget(editor, doc, p.slice(0, -1), root)) continue;
      leaves.set(p.join(','), [leaf, p, type]);
    }
  }
  for (const [leaf, path, type] of [...leaves.values()].reverse()) {
    let from = pathEquals(path, start.path) ? start.offset : 0;
    let to = pathEquals(path, end.path) ? end.offset : leaf.text.length;
    if (from >= to && leaf.text.length) continue;
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(leaf)) {
      if (policy.content(key, type)) patch[key] = undefined;
    }
    for (const [key, value] of Object.entries(format?.text ?? {})) {
      if (
        policy.content(key, type) &&
        policy.fits(key, value, type, 'text', leaf)
      ) {
        patch[key] = value;
      }
    }
    if (!Object.keys(patch).length) continue;
    if (tx.schema.nodes.get(type)?.contentMax === 1) {
      from = 0;
      to = leaf.text.length;
    }
    if (to < leaf.text.length) tx.splitLeaf(path, to, root);
    if (from > 0) tx.splitLeaf(path, from, root);
    const parent = path.slice(0, -1);
    tx.setLeafMarks(
      from ? [...parent, (path.at(-1) ?? 0) + 1] : path,
      patch,
      root
    );
    parents.set(parent.join(','), parent);
  }
  for (const path of parents.values()) {
    mergeAdjacentEqualMarkLeaves(tx, path, root);
  }
  if (!changed && !parents.size) return false;
  if (!nodeSelection && !format) {
    const a =
      resolveFlatOffsetInParent(
        tx.getValue(),
        startParent,
        startFlat,
        'start',
        root
      ) ?? start;
    const b =
      resolveFlatOffsetInParent(
        tx.getValue(),
        endParent,
        endFlat,
        'end',
        root
      ) ?? end;
    tx.setSelection({
      kind: 'text',
      anchor: backward ? b : a,
      focus: backward ? a : b,
      root,
    });
    tx.setStoredMarks(null);
  }
  return true;
}

type CapitalizeWordState = 'apostrophe-after-word' | 'other' | 'word';

type FormattingCapitalizeMode =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

const CAPITALIZE_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function stepCapitalizeWordState(
  char: string,
  state: CapitalizeWordState
): CapitalizeWordState {
  if (CAPITALIZE_WORD_CHAR_RE.test(char)) return 'word';
  if (char === "'" || char === '\u2019') {
    return state === 'word' ? 'apostrophe-after-word' : 'other';
  }
  return 'other';
}

function transformCapitalizationSlice(
  text: string,
  mode: FormattingCapitalizeMode,
  locales: Intl.LocalesArgument | undefined,
  initial: CapitalizeWordState
): Readonly<{ next: string; wordState: CapitalizeWordState }> {
  if (mode === 'none') return { next: text, wordState: initial };
  if (mode === 'lowercase') {
    return { next: text.toLocaleLowerCase(locales), wordState: initial };
  }
  if (mode === 'uppercase') {
    return { next: text.toLocaleUpperCase(locales), wordState: initial };
  }

  let state = initial;
  let next = '';
  for (const char of text) {
    if (CAPITALIZE_WORD_CHAR_RE.test(char)) {
      next +=
        state === 'other'
          ? char.toLocaleUpperCase(locales)
          : mode === 'title'
            ? char.toLocaleLowerCase(locales)
            : char;
    } else {
      next += char;
    }
    state = stepCapitalizeWordState(char, state);
  }
  return { next, wordState: state };
}

function collectCapitalizeEdits(
  block: ElementNode,
  blockPath: Path,
  params: Readonly<{
    blockSelection: boolean;
    isVoid: (type: string) => boolean;
    locales: Intl.LocalesArgument | undefined;
    mode: FormattingCapitalizeMode;
    rangeEnd: Point;
    rangeStart: Point;
  }>
): Array<{ end: number; next: string; path: Path; start: number }> {
  const { blockSelection, isVoid, locales, mode, rangeEnd, rangeStart } =
    params;
  const edits: Array<{ end: number; next: string; path: Path; start: number }> =
    [];
  let wordState: CapitalizeWordState = 'other';
  const advance = (slice: string) => {
    for (const char of slice) {
      wordState = stepCapitalizeWordState(char, wordState);
    }
  };
  const tracksWordStart = mode === 'title' || mode === 'capitalize';

  const visit = (children: readonly Descendant[], parentPath: Path) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const path: Path = [...parentPath, i];

      if (isElementNode(child)) {
        if (isVoid(child.type)) wordState = 'other';
        else visit(child.children, path);
        continue;
      }
      if (!isTextNode(child)) continue;

      if (!blockSelection) {
        if (pathCompare(path, rangeStart.path) < 0) {
          if (tracksWordStart) advance(child.text);
          continue;
        }
        if (pathCompare(path, rangeEnd.path) > 0) continue;
      }

      const start =
        !blockSelection && pathEquals(path, rangeStart.path)
          ? Math.max(0, Math.min(rangeStart.offset, child.text.length))
          : 0;
      const end =
        !blockSelection && pathEquals(path, rangeEnd.path)
          ? Math.max(0, Math.min(rangeEnd.offset, child.text.length))
          : child.text.length;

      if (!blockSelection && tracksWordStart && start > 0) {
        advance(child.text.slice(0, start));
      }
      if (start >= end) continue;

      const current = child.text.slice(start, end);
      const { next, wordState: nextState } = transformCapitalizationSlice(
        current,
        mode,
        locales,
        wordState
      );
      wordState = nextState;
      if (next !== current) {
        edits.push({ end, next, path, start });
      }
    }
  };

  visit(block.children, blockPath);
  return edits;
}

function capitalizeInTx(
  tx: Transaction,
  editor: Editor,
  mode: FormattingCapitalizeMode,
  options: Readonly<{
    at?: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    };
    locales?: Intl.LocalesArgument;
  }> = {}
): boolean {
  if (mode === 'none') return false;
  const rawSel = tx.selection() ?? editor.read.selection();
  const blockSelection = !options.at && rawSel?.kind === 'node';
  const target = options.at ?? (rawSel?.kind === 'text' ? rawSel : null);
  if (!blockSelection && !target) return false;

  const root = options.at?.root ?? rawSel?.root;
  const isVoid = (type: string) => tx.schema.isVoid(type);
  const dummyPoint: Point = { offset: 0, path: [0] };
  let rangeStart = dummyPoint;
  let rangeEnd = dummyPoint;
  let blocks: Array<readonly [ElementNode, Path]> = [];

  if (blockSelection && rawSel?.kind === 'node') {
    const selectedPaths = [...rawSel.paths].toSorted(pathCompare);
    for (const selectedPath of selectedPaths) {
      const node = getNodeAtDoc(tx.getValue(), selectedPath, root);
      if (node && isElementNode(node) && !isVoid(node.type)) {
        blocks.push([node, selectedPath]);
      }
    }
  } else if (target) {
    const cmp = pathCompare(target.anchor.path, target.focus.path);
    if (cmp === 0 && target.anchor.offset === target.focus.offset) {
      return false;
    }
    const backward =
      cmp > 0 || (cmp === 0 && target.anchor.offset > target.focus.offset);
    rangeStart = backward ? target.focus : target.anchor;
    rangeEnd = backward ? target.anchor : target.focus;
    const rawBlocks = editor.read.nodes.blocks({
      at: {
        anchor: rangeStart,
        focus: rangeEnd,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      },
      mode: 'lowest',
      root,
    });
    blocks = rawBlocks.filter(
      (entry): entry is readonly [ElementNode, Path] =>
        isElementNode(entry[0]) && !isVoid(entry[0].type)
    );
  }

  if (blocks.length === 0) return false;

  const doc = tx.getValue();
  blocks = blocks.filter(([, path]) =>
    writableFormatTarget(editor, doc, path, root)
  );
  const edits = blocks.flatMap(([block, blockPath]) =>
    collectCapitalizeEdits(block, blockPath, {
      blockSelection,
      isVoid,
      locales: options.locales,
      mode,
      rangeEnd,
      rangeStart,
    })
  );
  if (edits.length === 0) return false;

  let anchorOffset = target?.anchor.offset ?? 0;
  let focusOffset = target?.focus.offset ?? 0;

  tx.history.newBatch();
  for (const { end, next, path, start } of edits) {
    // Insert at `end` (> 0) before deleting `[start, end)` so the leaf
    // never empties and keeps its exact marks and inline wrappers.
    tx.insertText(path, end, next, root);
    tx.deleteText(path, start, end - start, root);

    const delta = next.length - (end - start);
    if (delta === 0 || !target) continue;
    if (pathEquals(target.anchor.path, path) && anchorOffset >= end) {
      anchorOffset += delta;
    }
    if (pathEquals(target.focus.path, path) && focusOffset >= end) {
      focusOffset += delta;
    }
  }

  if (!options.at && !blockSelection && target) {
    tx.setSelection({
      anchor: { ...target.anchor, offset: anchorOffset },
      focus: { ...target.focus, offset: focusOffset },
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  }

  return true;
}

/** Core plugin for clearing formatting and transforming text capitalization. */
export const BaseFormattingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    key: 'formatting',
    read: ({ editor }) => ({
      capture: (opts?: FormatOptions) => captureFormat(editor, opts),
    }),
    shortcuts: {
      clear: {
        keys: 'mod+\\',
        handler: ({ editor }) =>
          editor.plugin({ key: 'formatting' }).update.clear(),
      },
    },
    update: ({ editor, tx }) => ({
      apply: (format: CapturedFormat | undefined, opts?: FormatOptions) =>
        !!format &&
        applyFormat(tx as Transaction, editor as Editor, format, opts),
      capitalize: (
        mode: FormattingCapitalizeMode,
        options?: Readonly<{
          at?: {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          };
          locales?: Intl.LocalesArgument;
        }>
      ): boolean =>
        capitalizeInTx(tx as Transaction, editor as Editor, mode, options),
      clear: (opts?: FormatOptions): boolean =>
        applyFormat(tx as Transaction, editor as Editor, undefined, opts),
      clearFormatting: (): boolean =>
        applyFormat(tx as Transaction, editor as Editor),
    }),
  });
