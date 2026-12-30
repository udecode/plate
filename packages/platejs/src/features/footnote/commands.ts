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
import { getPagedFootnoteOrdinals } from './paged';

function encodeFootnoteFragment(value: string): string {
  let encoded = '';
  for (const character of value) {
    const code = character.charCodeAt(0);
    encoded +=
      character.length === 1 && code >= 0xd8_00 && code <= 0xdf_ff
        ? [
            0xe0 | (code >> 12),
            0x80 | ((code >> 6) & 0x3f),
            0x80 | (code & 0x3f),
          ]
            .map((byte) => `%${byte.toString(16).toUpperCase()}`)
            .join('')
        : encodeURIComponent(character);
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
    const storeState = getPluginStore(
      editor,
      'footnote'
    ).get() as Partial<FootnotePluginState>;
    if (storeState) return storeState;
  }
  const opts = pluginOptions<FootnotePluginOptions>(editor, 'footnote');
  return {
    numbering: opts?.initialState?.numbering ?? opts?.numbering,
    numberingFormat:
      opts?.initialState?.numberingFormat ?? opts?.numberingFormat,
  };
}

function footnoteActions(tx: Transaction, editor: Editor) {
  const createDefinition = ({
    focus = true,
    fragment,
    ref,
    root,
  }: {
    focus?: boolean;
    fragment?: readonly NodeJSON[];
    ref: string;
    root?: string;
  }): NodeKey | false => {
    checkRef(ref);
    const existing = collectFootnoteIndex(tx, root).definitions.find(
      (d) => extractFootnoteRef(d.node) === ref
    );
    if (existing) {
      if (focus) caretInto(tx, existing.pos + 1, existing.root, 1);
      return existing.key;
    }
    const dissolve = (node: NodeJSON): NodeJSON[] => {
      if (!isElementNode(node)) return [node];
      const children = node.children.flatMap(dissolve);
      return isFootnoteDefinitionType(node.type)
        ? children
        : [{ ...node, children }];
    };
    const blocks = fragment?.flatMap(dissolve);
    const def: FootnoteDefinitionElement = {
      children:
        blocks && blocks.length > 0
          ? blocks
          : [{ children: [], type: 'paragraph' }],
      ref,
      type: 'footnoteDefinition',
    };
    const insertPos = tx.state.doc.size(root);
    replace(tx, insertPos, insertPos, root, [def]);
    const created = collectFootnoteIndex(tx, root).definitions.find(
      (d) => extractFootnoteRef(d.node) === ref
    );
    if (focus && created) {
      caretInto(tx, created.pos + 1, created.root, 1);
    }
    return created?.key ?? false;
  };

  return {
    createDefinition,
    insert: (
      input?: FootnoteInsertInput,
      options?: Readonly<{ at?: Point | Span; select?: boolean }>
    ): boolean => {
      if (editor.readOnly) return false;
      const sel = rangeOf(selectionOf(tx));
      const root =
        options?.at && 'anchor' in options.at
          ? selectionRoot(options.at)
          : options?.at && 'pos' in options.at
            ? options.at.root
            : sel
              ? selectionRoot(sel)
              : undefined;
      const index = collectFootnoteIndex(tx, root);
      const ref = input?.ref ?? nextFootnoteRef(index.used);
      checkRef(ref);
      const hasDef = index.definitions.some(
        (d) => extractFootnoteRef(d.node) === ref
      );

      let insertPoint: Point;
      let fragment: NodeJSON[] | undefined;
      const targetRange =
        options?.at && 'anchor' in options.at ? options.at : sel;
      if (options?.at && 'pos' in options.at) {
        insertPoint = options.at;
      } else if (targetRange) {
        const { from, to, root: rRoot } = ends(targetRange);
        insertPoint = point(from, rRoot);
        if (!hasDef && !isCollapsed(targetRange)) {
          const selectedText = textOf(tx, targetRange);
          if (selectedText) {
            fragment = [
              { children: [{ text: selectedText }], type: 'paragraph' },
            ];
          }
          replace(tx, from, to, rRoot, []);
        }
      } else {
        insertPoint = point(tx.state.doc.size(root), root);
      }

      const refNode: FootnoteElement = {
        children: [],
        ref,
        type: 'footnoteReference',
      };
      replace(tx, insertPoint.pos, insertPoint.pos, insertPoint.root, [
        refNode,
      ]);
      if (options?.select !== false && !input?.focusDefinition) {
        select(tx, point(insertPoint.pos + 1, insertPoint.root));
      }
      createDefinition({
        focus: input?.focusDefinition ?? false,
        fragment,
        ref,
        root: insertPoint.root,
      });
      return true;
    },
    normalizeDuplicateDefinition: ({
      key,
      ref,
    }: Readonly<{ key: NodeKey; ref?: string }>): string | false => {
      const index = collectFootnoteIndex(tx);
      const item = index.definitions.find((d) => d.key === key);
      if (!item) return false;
      const first = index.definitions.find(
        (d) => extractFootnoteRef(d.node) === extractFootnoteRef(item.node)
      );
      if (first?.key === item.key) return false;
      const next = ref ?? nextFootnoteRef(index.used);
      if (!isNonBlankFootnoteRef(next) || index.used.has(next)) return false;
      setProps(tx, item.key, { ref: next });
      return next;
    },
    renumber: (options?: RenumberFootnotesOptions): boolean => {
      const { definitions, orderedRefs, references, used } =
        collectFootnoteIndex(tx);
      const entries = [...references, ...definitions];
      const pinned = new Set<string>();
      for (const ref of used) {
        if (!orderedRefs.includes(ref)) pinned.add(ref);
      }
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
    selectDefinition: ({ ref }: Readonly<{ ref: string }>): boolean => {
      const match = collectFootnoteIndex(tx).definitions.find(
        (d) => extractFootnoteRef(d.node) === ref
      );
      if (!match) return false;
      return caretInto(tx, match.pos + 1, match.root, 1);
    },
    selectReference: ({
      index = 0,
      ref,
    }: Readonly<{ index?: number; ref: string }>): boolean => {
      const matches = collectFootnoteIndex(tx).references.filter(
        (r) => extractFootnoteRef(r.node) === ref
      );
      const match = matches[index];
      if (!match) return false;
      select(tx, point(match.pos + 1, match.root));
      return true;
    },
  };
}

function runFootnoteTxOp<T>(
  target: Editor | Transaction,
  fn: (actions: ReturnType<typeof footnoteActions>) => T,
  fallback: T
): T {
  const editor = editorOf(target);
  if (isTx(target)) return fn(footnoteActions(target, editor));
  const res = editor.updateResult((tx) => fn(footnoteActions(tx, editor)));
  return res.status !== 'refused' ? res.value : fallback;
}

/** Lists footnote definition entries in `editor`, optionally filtered by `ref`. */
export const footnoteDefinitions = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): ReadonlyArray<FootnoteIndexEntry<FootnoteDefinitionElement>> => {
  const all = collectFootnoteIndex(editor).definitions;
  if (!input?.ref) return all;
  return all.filter((def) => extractFootnoteRef(def.node) === input.ref);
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
  if (!input?.ref) return all;
  return all.filter((item) => extractFootnoteRef(item.node) === input.ref);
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
  stateOverride?: Partial<FootnotePluginState>
): string | undefined => {
  const { ref } = input;
  if (!ref) return undefined;
  const { definitions, orderedRefs } = collectFootnoteIndex(editor);
  const orderedIndex = orderedRefs.indexOf(ref);
  if (orderedIndex === -1) return undefined;
  const st = stateOverride ?? resolveFootnoteState(editor);
  const numbering = st.numbering ?? 'literal';
  const numberingFormat = st.numberingFormat ?? 'decimal';
  if (numbering === 'literal') return ref;
  if (numbering === 'page') {
    const ordinals = getPagedFootnoteOrdinals(editor);
    if (ordinals !== null) {
      const canonicalDef = definitions.find(
        (def) => extractFootnoteRef(def.node) === ref
      );
      if (canonicalDef) {
        const pageOrdinal = ordinals.get(canonicalDef.key);
        if (pageOrdinal !== undefined) {
          return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
        }
      }
      return ref;
    }
  }
  return formatFootnoteOrdinal(orderedIndex + 1, numberingFormat);
};

/** Computes deterministic DOM anchor ID and jump target for a footnote node key. */
export const footnoteAnchor = (
  editor: Editor,
  input: Readonly<{ key: NodeKey; root?: string }>
): FootnoteAnchor | undefined => {
  const { key, root } = input;
  const blk = elementOf(editor, key);
  if (!blk) return undefined;
  const ref = extractFootnoteRef(blk.node);
  if (!ref) return undefined;
  const isDef = isFootnoteDefinitionType(blk.node.type);
  const index = collectFootnoteIndex(editor, root);
  const matchingDefs = index.definitions.filter(
    (def) => extractFootnoteRef(def.node) === ref
  );
  const matchingRefs = index.references.filter(
    (item) => extractFootnoteRef(item.node) === ref
  );
  const sameKind = isDef ? matchingDefs : matchingRefs;
  const foundIdx = sameKind.findIndex((item) => item.key === key);
  if (foundIdx === -1) return undefined;
  const occurrence = foundIdx + 1;
  const encodedRoot =
    !root || root === 'main' ? undefined : encodeFootnoteFragment(root);
  const encodedRef = encodeFootnoteFragment(ref);
  const idPrefix =
    encodedRoot === undefined
      ? `${isDef ? 'fn' : 'fnref'}-${encodedRef}`
      : `${isDef ? 'fn' : 'fnref'}@${encodedRoot}@${encodedRef}`;
  const targetId =
    encodedRoot === undefined
      ? `${isDef ? 'fnref' : 'fn'}-${encodedRef}`
      : `${isDef ? 'fnref' : 'fn'}@${encodedRoot}@${encodedRef}`;
  const hasTarget = isDef
    ? occurrence === 1 && matchingRefs.length > 0
    : matchingDefs.length > 0;
  return {
    id: occurrence > 1 ? `${idPrefix}:${occurrence}` : idPrefix,
    ...(hasTarget ? { target: targetId } : {}),
  };
};

/** Returns whether the footnote definition `key` duplicates an earlier definition with the same ref. */
export const footnoteIsDuplicateDefinition = (
  editor: Editor,
  input: Readonly<{ key: NodeKey }>
): boolean => {
  const blk = elementOf(editor, input.key);
  if (!blk) return false;
  const ref = extractFootnoteRef(blk.node);
  if (!ref) return false;
  const matches = footnoteDefinitions(editor, { ref });
  return matches.length > 1 && matches[0].key !== input.key;
};

/** Creates or selects a footnote definition block for `ref` in `target`. */
export const footnoteCreateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{
    focus?: boolean;
    fragment?: readonly NodeJSON[];
    ref: string;
    root?: string;
  }>
): NodeKey | false =>
  runFootnoteTxOp<NodeKey | false>(
    target,
    (actions) => actions.createDefinition(input),
    false
  );

/** Inserts a footnote reference and accompanying definition in `target`. */
export const footnoteInsert = (
  target: Editor | Transaction,
  input?: FootnoteInsertInput,
  options?: Readonly<{ at?: Point | Span; select?: boolean }>
): boolean =>
  runFootnoteTxOp(target, (actions) => actions.insert(input, options), false);

/** Assigns a unique ref to a duplicate footnote definition in `target`. */
export const footnoteNormalizeDuplicateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ key: NodeKey; ref?: string }>
): string | false =>
  runFootnoteTxOp<string | false>(
    target,
    (actions) => actions.normalizeDuplicateDefinition(input),
    false
  );

/** Sequentially renumbers footnote references and definitions in `target`. */
export const footnoteRenumber = (
  target: Editor | Transaction,
  options?: RenumberFootnotesOptions
): boolean =>
  runFootnoteTxOp(target, (actions) => actions.renumber(options), false);

/** Moves selection into the footnote definition matching `ref` in `target`. */
export const footnoteSelectDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ ref: string }>
): boolean =>
  runFootnoteTxOp(target, (actions) => actions.selectDefinition(input), false);

/** Moves selection immediately after the footnote reference matching `ref` in `target`. */
export const footnoteSelectReference = (
  target: Editor | Transaction,
  input: Readonly<{ index?: number; ref: string }>
): boolean =>
  runFootnoteTxOp(target, (actions) => actions.selectReference(input), false);
