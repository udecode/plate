import {
  caretInto,
  type Editor,
  editorOf,
  elementOf,
  ends,
  getPluginStore,
  hasPlugin,
  isCollapsed,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  pluginOptions,
  point,
  type Point,
  rangeOf,
  replace,
  select,
  selectionOf,
  setProps,
  type Span,
  textOf,
  type Transaction,
} from '../../core';
import { getPagedFootnoteOrdinals } from '../../core/page-flow';
import { selectionRoot } from '../../core/tree-selection';
import {
  collectFootnoteIndex,
  extractFootnoteRef,
  type FootnoteAnchor,
  type FootnoteDefinitionElement,
  type FootnoteElement,
  type FootnoteIndexEntry,
  type FootnoteInsertInput,
  type FootnotePluginOptions,
  type FootnotePluginState,
  formatFootnoteOrdinal,
  isFootnoteDefinitionType,
  isNonBlankFootnoteRef,
  isTx,
  nextFootnoteRef,
  type RenumberFootnotesOptions,
} from './model';

function encodeFootnoteFragment(value: string): string {
  let encoded = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    encoded +=
      ch.length === 1 && code >= 0xd8_00 && code <= 0xdf_ff
        ? [
            0xe0 | (code >> 12),
            0x80 | ((code >> 6) & 0x3f),
            0x80 | (code & 0x3f),
          ]
            .map((b) => `%${b.toString(16).toUpperCase()}`)
            .join('')
        : encodeURIComponent(ch);
  }
  return encoded;
}

function checkRef(ref: string): void {
  if (!isNonBlankFootnoteRef(ref)) {
    throw new Error('Footnote ref must be a non-empty string');
  }
}

function resolveFootnoteState(editor: Editor): Partial<FootnotePluginState> {
  if (hasPlugin(editor, 'footnote')) {
    const st = getPluginStore(
      editor,
      'footnote'
    ).get() as Partial<FootnotePluginState>;
    if (st) return st;
  }
  const opts = pluginOptions<FootnotePluginOptions>(editor, 'footnote');
  return {
    numbering: opts?.initialState?.numbering ?? opts?.numbering,
    numberingFormat:
      opts?.initialState?.numberingFormat ?? opts?.numberingFormat,
  };
}

function runTx<T>(
  target: Editor | Transaction,
  fn: (tx: Transaction, editor: Editor) => T,
  fallback: T
): T {
  const editor = editorOf(target);
  if (isTx(target)) return fn(target, editor);
  const res = editor.updateResult((tx) => fn(tx, editor));
  return res.status !== 'refused' ? res.value : fallback;
}

function dissolveDefinitions(node: NodeJSON): NodeJSON[] {
  if (!isElementNode(node)) return [node];
  const children = node.children.flatMap(dissolveDefinitions);
  return isFootnoteDefinitionType(node.type)
    ? children
    : [{ ...node, children }];
}

const byRef =
  (ref: string) =>
  (entry: { readonly node: FootnoteElement | FootnoteDefinitionElement }) =>
    extractFootnoteRef(entry.node) === ref;

function createDefinitionInTx(
  tx: Transaction,
  {
    focus = true,
    fragment,
    ref,
    root,
  }: Readonly<{
    focus?: boolean;
    fragment?: readonly NodeJSON[];
    ref: string;
    root?: string;
  }>
): NodeKey | false {
  checkRef(ref);
  const existing = collectFootnoteIndex(tx, root).definitions.find(byRef(ref));
  if (existing) {
    if (focus) caretInto(tx, existing.pos + 1, existing.root, 1);
    return existing.key;
  }
  const blocks = fragment?.flatMap(dissolveDefinitions);
  const def: FootnoteDefinitionElement = {
    children: blocks?.length ? blocks : [{ children: [], type: 'paragraph' }],
    ref,
    type: 'footnoteDefinition',
  };
  const pos = tx.state.doc.size(root);
  replace(tx, pos, pos, root, [def]);
  const created = collectFootnoteIndex(tx, root).definitions.find(byRef(ref));
  if (focus && created) caretInto(tx, created.pos + 1, created.root, 1);
  return created?.key ?? false;
}

/** Lists footnote definition entries in `editor`, optionally filtered by `ref`. */
export const footnoteDefinitions = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): ReadonlyArray<FootnoteIndexEntry<FootnoteDefinitionElement>> => {
  const all = collectFootnoteIndex(editor).definitions;
  return input?.ref ? all.filter(byRef(input.ref)) : all;
};

/** Returns the first matching footnote definition entry for `ref` in `editor`. */
export const footnoteDefinition = (
  editor: Editor,
  input: Readonly<{ ref: string }>
): FootnoteIndexEntry<FootnoteDefinitionElement> | undefined =>
  footnoteDefinitions(editor, input)[0];

/** Lists inline footnote reference entries in `editor`, optionally filtered by `ref`. */
export const footnoteReferences = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): ReadonlyArray<FootnoteIndexEntry<FootnoteElement>> => {
  const all = collectFootnoteIndex(editor).references;
  return input?.ref ? all.filter(byRef(input.ref)) : all;
};

/** Lists unique footnote reference identifiers that have definitions in `editor`. */
export const footnoteRefs = (editor: Editor): string[] => [
  ...new Set(
    footnoteDefinitions(editor).map((d) => extractFootnoteRef(d.node))
  ),
];

/** Returns the next unused numeric footnote reference identifier for `editor`. */
export const footnoteNextRef = (editor: Editor): string =>
  nextFootnoteRef(collectFootnoteIndex(editor).used);

/** Computes the formatted display label for a footnote `ref` in `editor`. */
export const footnoteLabel = (
  editor: Editor,
  input: Readonly<{ ref: string }>,
  stateOverride?: Partial<FootnotePluginState> &
    Readonly<{ ordinals?: ReadonlyMap<string, number> | null }>
): string | undefined => {
  const { ref } = input;
  if (!ref) return undefined;
  const { definitions, orderedRefs } = collectFootnoteIndex(editor);
  const orderedIndex = orderedRefs.indexOf(ref);
  if (orderedIndex === -1) return undefined;
  const st = stateOverride ?? resolveFootnoteState(editor);
  const { ordinals = getPagedFootnoteOrdinals(editor) } = stateOverride ?? {};
  const numbering = st.numbering ?? 'literal';
  const format = st.numberingFormat ?? 'decimal';
  if (numbering === 'literal') return ref;
  if (numbering === 'page' && ordinals) {
    const def = definitions.find(byRef(ref));
    const ord = def ? ordinals.get(def.key) : undefined;
    return ord !== undefined ? formatFootnoteOrdinal(ord, format) : ref;
  }
  return formatFootnoteOrdinal(orderedIndex + 1, format);
};

/** Computes deterministic DOM anchor ID and jump target for a footnote node key. */
export const footnoteAnchor = (
  editor: Editor,
  input: Readonly<{ key: NodeKey; root?: string }>
): FootnoteAnchor | undefined => {
  const { key, root } = input;
  const blk = elementOf(editor, key);
  const ref = blk ? extractFootnoteRef(blk.node) : '';
  if (!blk || !ref) return undefined;
  const isDef = isFootnoteDefinitionType(blk.node.type);
  const index = collectFootnoteIndex(editor, root);
  const defs = index.definitions.filter(byRef(ref));
  const refs = index.references.filter(byRef(ref));
  const foundIdx = (isDef ? defs : refs).findIndex((item) => item.key === key);
  if (foundIdx === -1) return undefined;
  const occurrence = foundIdx + 1;
  const encRoot =
    !root || root === 'main' ? undefined : encodeFootnoteFragment(root);
  const encRef = encodeFootnoteFragment(ref);
  const makeId = (prefix: string) =>
    encRoot === undefined
      ? `${prefix}-${encRef}`
      : `${prefix}@${encRoot}@${encRef}`;
  const idPrefix = makeId(isDef ? 'fn' : 'fnref');
  const target = makeId(isDef ? 'fnref' : 'fn');
  const hasTarget = isDef
    ? occurrence === 1 && refs.length > 0
    : defs.length > 0;
  return {
    id: occurrence > 1 ? `${idPrefix}:${occurrence}` : idPrefix,
    ...(hasTarget ? { target } : {}),
  };
};

/** Returns whether the footnote definition `key` duplicates an earlier definition with the same ref. */
export const footnoteIsDuplicateDefinition = (
  editor: Editor,
  input: Readonly<{ key: NodeKey }>
): boolean => {
  const blk = elementOf(editor, input.key);
  const ref = blk ? extractFootnoteRef(blk.node) : '';
  if (!ref) return false;
  const matches = footnoteDefinitions(editor, { ref });
  return matches.length > 1 && matches[0].key !== input.key;
};

/** Creates or selects a footnote definition block for `ref` in `target`. */
export function footnoteCreateDefinition(
  target: Editor | Transaction,
  input: Readonly<{
    focus?: boolean;
    fragment?: readonly NodeJSON[];
    ref: string;
    root?: string;
  }>
): NodeKey | false {
  return runTx<NodeKey | false>(
    target,
    (tx) => createDefinitionInTx(tx, input),
    false
  );
}

/** Inserts a footnote reference and accompanying definition in `target`. */
export const footnoteInsert = (
  target: Editor | Transaction,
  input?: FootnoteInsertInput,
  options?: Readonly<{ at?: Point | Span; select?: boolean }>
): boolean =>
  runTx(
    target,
    (tx, editor) => {
      if (editor.readOnly) return false;
      const sel = rangeOf(selectionOf(tx));
      const at = options?.at;
      const root =
        at && 'anchor' in at
          ? selectionRoot(at)
          : at && 'pos' in at
            ? at.root
            : sel
              ? selectionRoot(sel)
              : undefined;
      const index = collectFootnoteIndex(tx, root);
      const ref = input?.ref ?? nextFootnoteRef(index.used);
      checkRef(ref);
      const hasDef = index.definitions.some(byRef(ref));
      const targetRange = at && 'anchor' in at ? at : sel;
      let insertPoint = point(tx.state.doc.size(root), root);
      let fragment: NodeJSON[] | undefined;
      if (at && 'pos' in at) {
        insertPoint = at;
      } else if (targetRange) {
        const { from, to, root: rRoot } = ends(targetRange);
        insertPoint = point(from, rRoot);
        if (!hasDef && !isCollapsed(targetRange)) {
          const text = textOf(tx, targetRange);
          if (text) fragment = [{ children: [{ text }], type: 'paragraph' }];
          replace(tx, from, to, rRoot, []);
        }
      }
      replace(tx, insertPoint.pos, insertPoint.pos, insertPoint.root, [
        { children: [], ref, type: 'footnoteReference' },
      ]);
      if (options?.select !== false && !input?.focusDefinition) {
        select(tx, point(insertPoint.pos + 1, insertPoint.root));
      }
      createDefinitionInTx(tx, {
        focus: input?.focusDefinition ?? false,
        fragment,
        ref,
        root: insertPoint.root,
      });
      return true;
    },
    false
  );

/** Assigns a unique ref to a duplicate footnote definition in `target`. */
export const footnoteNormalizeDuplicateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ key: NodeKey; ref?: string }>
): string | false =>
  runTx<string | false>(
    target,
    (tx) => {
      const index = collectFootnoteIndex(tx);
      const item = index.definitions.find((d) => d.key === input.key);
      if (!item) return false;
      const first = index.definitions.find(
        byRef(extractFootnoteRef(item.node))
      );
      if (first?.key === item.key) return false;
      const next = input.ref ?? nextFootnoteRef(index.used);
      if (!isNonBlankFootnoteRef(next) || index.used.has(next)) return false;
      setProps(tx, item.key, { ref: next });
      return next;
    },
    false
  );

/** Sequentially renumbers footnote references and definitions in `target`. */
export const footnoteRenumber = (
  target: Editor | Transaction,
  options?: RenumberFootnotesOptions
): boolean =>
  runTx(
    target,
    (tx) => {
      const { definitions, orderedRefs, references, used } =
        collectFootnoteIndex(tx);
      const entries = [...references, ...definitions];
      const pinned = new Set<string>();
      for (const ref of used) if (!orderedRefs.includes(ref)) pinned.add(ref);
      for (const entry of entries) {
        const ref = extractFootnoteRef(entry.node);
        if (options?.preserveNamed && !/^\d+$/u.test(ref)) pinned.add(ref);
        if (entry.node.locked === true) pinned.add(ref);
      }
      const mapping = new Map<string, string>();
      let n = 1;
      for (const ref of orderedRefs) {
        if (pinned.has(ref)) continue;
        while (pinned.has(String(n))) n += 1;
        mapping.set(ref, String(n));
        n += 1;
      }
      let changed = false;
      for (const entry of entries) {
        const old = extractFootnoteRef(entry.node);
        const nextRef = mapping.get(old);
        if (nextRef && nextRef !== old) {
          setProps(tx, entry.key, { ref: nextRef });
          changed = true;
        }
      }
      return changed;
    },
    false
  );

/** Moves selection into the footnote definition matching `ref` in `target`. */
export const footnoteSelectDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ ref: string }>
): boolean =>
  runTx(
    target,
    (tx) => {
      const match = collectFootnoteIndex(tx).definitions.find(
        (d) => extractFootnoteRef(d.node) === input.ref
      );
      return match ? caretInto(tx, match.pos + 1, match.root, 1) : false;
    },
    false
  );

/** Moves selection immediately after the footnote reference matching `ref` in `target`. */
export const footnoteSelectReference = (
  target: Editor | Transaction,
  input: Readonly<{ index?: number; ref: string }>
): boolean =>
  runTx(
    target,
    (tx) => {
      const matches = collectFootnoteIndex(tx).references.filter(
        (r) => extractFootnoteRef(r.node) === input.ref
      );
      const match = matches[input.index ?? 0];
      if (!match) return false;
      select(tx, point(match.pos + 1, match.root));
      return true;
    },
    false
  );
