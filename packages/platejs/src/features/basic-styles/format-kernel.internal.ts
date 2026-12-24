import {
  contributionFacet,
  type Editor,
  type ElementNode,
  facet,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  marksGet,
  nodeGet,
  nodesBlocks,
  nodesSet,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  pointsEnd,
  pointsStart,
  schemaFacet,
  selectionGet,
  selectionRoot,
  type TextNode,
  type Transaction,
} from '../../core';
import { collectSchemaContributions } from '../../core/validate';
import {
  calcFlatOffsetInParent,
  collectBlockTextLeaves,
  mergeAdjacentEqualMarkLeaves,
  resolveFlatOffsetInParent,
  writableFormatTarget,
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

export type FormatOptions = {
  readonly at?: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  };
};

type FormatValues = Readonly<Record<string, unknown>>;

/** Opaque captured formatting snapshot applied by formatting and format painter. */
export type CapturedFormat = {
  readonly text: FormatValues;
  readonly block?: FormatValues;
};

export type ApplyFormattingOptions = FormatOptions & {
  readonly keepSelection?: 'collapsed-caret' | 'none' | 'preserve-range';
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
  const properties = (collectSchemaContributions(
    facet(editor, schemaFacet),
    undefined,
    editor.state.plugins.pluginKeys,
    editor.state.plugins.pluginOptions
  ).schemaConfig?.properties ?? []) as readonly FormatProperty[];
  const blockKeys = new Set<string>(CLEARABLE_BLOCK_FORMAT_KEYS);
  const vetoes: Array<(write: { kind: string; node: ElementNode }) => boolean> =
    [];
  for (const contribution of facet(editor, contributionFacet)) {
    if (contribution.id === 'formatting') {
      const keys = (contribution.value as { block?: readonly string[] })?.block;
      for (const key of keys ?? []) blockKeys.add(key);
    }
    if (
      contribution.id === 'node.write.veto' &&
      typeof contribution.value === 'function'
    ) {
      vetoes.push(contribution.value as (typeof vetoes)[number]);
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
    root: selectionRoot({ ...sel, kind: 'text' }),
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

export function captureFormattingSnapshot(
  editor: Editor,
  opts?: FormatOptions & { readonly allowCollapsed?: boolean }
): CapturedFormat | undefined {
  const selection = selectionGet(editor);
  const sel = opts?.at ?? (selection?.kind === 'text' ? selection : null);
  if (!sel) return undefined;
  const { start, end, root, collapsed } = formatRange(sel);
  const policy = formattingPolicy(editor);
  if (collapsed) {
    if (!opts?.allowCollapsed) return undefined;
    const leaf = nodeGet(editor, start.path, root);
    if (!leaf || !isTextNode(leaf)) return undefined;
    const blockPath = start.path.slice(0, -1);
    const block = nodeGet(editor, blockPath, root);
    const blockType = block && isElementNode(block) ? block.type : 'paragraph';
    const marks = marksGet(editor) ?? leaf;
    const text = Object.fromEntries(
      Object.entries(marks).filter(
        ([key, value]) =>
          value !== undefined &&
          value !== false &&
          policy.content(key, blockType)
      )
    );
    return { text };
  }
  const blocks = nodesBlocks(editor, {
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
      Object.entries(first[0]).filter(
        ([key, value]) =>
          value !== undefined &&
          value !== false &&
          policy.content(key, block.type)
      )
    );
    const nonEmptyBlock = collectBlockTextLeaves(block, path).some(
      ([leaf]) => leaf.text.length > 0
    );
    if (!nonEmptyBlock || !coversBlock(block, path, start, end)) {
      return { text };
    }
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

export function applyFormattingSnapshot(
  tx: Transaction,
  editor: Editor,
  format?: CapturedFormat,
  opts?: ApplyFormattingOptions
): boolean {
  const selection = tx.selection();
  const sel = opts?.at ?? (selection?.kind === 'text' ? selection : null);
  const doc = tx.getValue();
  if (!sel) {
    if (selection?.kind !== 'node') return false;
    let changed = false;
    for (const path of selection.paths.toSorted((a, b) => pathCompare(b, a))) {
      const anchor = pointsStart(tx, path, selection.root);
      const focus = pointsEnd(tx, path, selection.root);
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
      ...marksGet(editor),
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
  return applyFormatRange(
    tx,
    editor,
    sel,
    format,
    false,
    opts?.keepSelection ?? (format ? 'none' : 'preserve-range')
  );
}

function applyFormatRange(
  tx: Transaction,
  editor: Editor,
  sel: NonNullable<FormatOptions['at']>,
  format: CapturedFormat | undefined,
  nodeSelection: boolean,
  keepSelection: 'collapsed-caret' | 'none' | 'preserve-range' = format
    ? 'none'
    : 'preserve-range'
) {
  const { start, end, root, backward } = formatRange(sel);
  const policy = formattingPolicy(editor);
  const doc = tx.getValue();
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  const startFlat = calcFlatOffsetInParent(doc, startParent, start, root);
  const endFlat = calcFlatOffsetInParent(doc, endParent, end, root);
  const originalSel = tx.selection();
  const caretParent =
    keepSelection === 'collapsed-caret' && originalSel?.kind === 'text'
      ? originalSel.anchor.path.slice(0, -1)
      : null;
  const caretFlat =
    caretParent && originalSel?.kind === 'text'
      ? calcFlatOffsetInParent(doc, caretParent, originalSel.anchor, root)
      : null;
  let changed = false;
  const blocks = nodesBlocks(tx, {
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
        nodesSet(tx, patch, { at: path, root });
        changed = true;
      }
    }
    for (const [leaf, p] of collectBlockTextLeaves(block, path)) {
      if (pathCompare(p, start.path) < 0 || pathCompare(p, end.path) > 0) {
        continue;
      }
      if (!writableFormatTarget(editor, doc, p, root)) continue;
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
  const sortedParents = [...parents.values()].sort(
    (a, b) => b.length - a.length || pathCompare(b, a)
  );
  for (const path of sortedParents) {
    mergeAdjacentEqualMarkLeaves(tx, path, root);
  }
  if (!changed && !parents.size) return false;
  if (
    !nodeSelection &&
    keepSelection === 'collapsed-caret' &&
    caretParent &&
    caretFlat !== null
  ) {
    const caret = resolveFlatOffsetInParent(
      tx.getValue(),
      caretParent,
      caretFlat,
      'start',
      root
    );
    if (caret) {
      tx.setSelection({
        kind: 'text',
        anchor: caret,
        focus: caret,
        ...(root !== undefined ? { root } : {}),
      });
    }
  } else if (!nodeSelection && keepSelection === 'preserve-range') {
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
      ...(root !== undefined ? { root } : {}),
    });
    if (!format) tx.setStoredMarks(null);
  }
  return true;
}
