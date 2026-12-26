import {
  AuthoredPolicyPort,
  childrenGet,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPluginStore,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodeGet,
  nodeKey,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
  type Path,
  pathEquals,
  pluginOptions,
  type Point,
  pointsAfter,
  pointsEnd,
  pointsStart,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
  selectionRoot,
  SyncPolicyPort,
  textDeleteAt,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getEditorViewAuthored } from '../../core/scope';
import {
  collectFootnoteIndex,
  collectFootnoteIndexFromNodes,
  extractFootnoteRef,
  type FootnoteAnchor,
  type FootnoteDefinitionElement,
  type FootnoteElement,
  type FootnoteInsertInput,
  type FootnotePluginOptions,
  type FootnotePluginState,
  formatFootnoteOrdinal,
  isFootnoteDefinitionType,
  isNonBlankFootnoteRef,
  nextFootnoteRef,
  type RenumberFootnotesOptions,
  resolveFootnoteTxEditor,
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

function resolveDefinitionInsertIndex(nodes: readonly Descendant[]): number {
  const index = collectFootnoteIndexFromNodes(nodes);
  const topDefs = index.definitions.filter(([, path]) => path.length === 1);
  const lastDef = topDefs.at(-1);
  if (!lastDef) return nodes.length;
  return lastDef[1][0] + 1;
}

function resolveFirstLeafPathFromNode(
  node: Descendant | null | undefined,
  basePath: Path
): Path {
  if (!isElementNode(node)) return basePath;
  let cur: ElementNode = node;
  const path = [...basePath];
  while (cur.children.length > 0) {
    const first = cur.children[0];
    path.push(0);
    if (!isElementNode(first)) return path;
    cur = first;
  }
  return path;
}

function checkRef(ref: string): void {
  if (!isNonBlankFootnoteRef(ref)) {
    throw new Error('Footnote ref must be a non-empty string');
  }
}

function footnoteActions(tx: Transaction, editor: Editor) {
  const resolveRoot = () => {
    const current = tx.selection();
    return selectionRoot(current) ?? editor.state.root;
  };
  const select = (path: Path, offset = 0) => {
    const root = resolveRoot();
    const point = {
      path,
      offset,
      ...(root ? { root } : {}),
    };
    tx.setSelection({
      kind: 'text',
      anchor: point,
      focus: point,
      ...(root ? { root } : {}),
    });
  };
  const createDefinition = ({
    ref,
    fragment,
    focus = true,
  }: {
    ref: string;
    fragment?: readonly Descendant[];
    focus?: boolean;
  }): Path => {
    checkRef(ref);
    const nodes = tx.children(resolveRoot());
    const existing = collectFootnoteIndexFromNodes(nodes).definitions.find(
      ([node]) => node.ref === ref
    );
    if (existing) {
      if (focus) select(resolveFirstLeafPathFromNode(...existing));
      return existing[1];
    }
    const at = resolveDefinitionInsertIndex(nodes);
    const dissolve = (node: Descendant): Descendant[] => {
      if (!isElementNode(node)) return [node];
      const children = node.children.flatMap(dissolve);
      return node.type === 'footnoteDefinition'
        ? children
        : [{ ...node, children }];
    };
    const blocks = fragment?.flatMap(dissolve);
    const def = {
      type: 'footnoteDefinition',
      ref,
      children: blocks?.length
        ? blocks
        : [{ type: 'paragraph', children: [{ text: '' }] }],
    };
    nodesInsert(tx, [def], { at: [at], root: resolveRoot() });
    if (focus) select(resolveFirstLeafPathFromNode(def, [at]));
    return [at];
  };
  return {
    createDefinition,
    insert: (
      input?: FootnoteInsertInput,
      options?: { at?: Point | Path | Range; select?: boolean }
    ) => {
      if (editor.getPort(SyncPolicyPort)?.isReadOnly()) return false;
      const nodes = tx.children(resolveRoot());
      const index = collectFootnoteIndexFromNodes(nodes);
      const ref = input?.ref ?? nextFootnoteRef(index.used);
      checkRef(ref);
      const hasDef = index.definitions.some(([node]) => node.ref === ref);
      const at = options?.at;
      const selection = tx.selection();
      const range = at
        ? 'anchor' in at
          ? at
          : null
        : selection?.kind === 'text'
          ? selection
          : null;
      const point =
        at && !('anchor' in at)
          ? 'path' in at
            ? at
            : pointsStart(tx, at)
          : range
            ? rangeEdges(range)[0]
            : pointsEnd(tx, [nodes.length - 1]);
      if (!point) return false;
      const { path, offset, root = resolveRoot() } = point;
      const leaf = getNodeAtDoc(tx.getValue(), path, root);
      if (!isTextNode(leaf)) return false;
      let end = offset;
      let fragment: Descendant[] | undefined;
      if (!hasDef && range && !rangeIsCollapsed(range)) {
        const last = rangeEdges(range)[1];
        end = pathEquals(path, last.path) ? last.offset : leaf.text.length;
        fragment = [
          {
            type: 'paragraph',
            children: [{ ...leaf, text: leaf.text.slice(offset, end) }],
          },
        ];
      }
      if (end > offset) {
        textDeleteAt(tx, { offset, path }, end - offset, root);
      }
      nodesInsert(
        tx,
        { type: 'footnoteReference', ref, children: [{ text: '' }] },
        {
          at: { offset, path },
          ...(root !== undefined ? { root } : {}),
          ...(options?.select === false ? { select: false } : {}),
        }
      );
      createDefinition({ ref, fragment, focus: input?.focusDefinition });
      return true;
    },
    normalizeDuplicateDefinition: ({
      path,
      ref,
    }: {
      path: Path;
      ref?: string;
    }): string | false => {
      const index = collectFootnoteIndexFromNodes(tx.children(resolveRoot()));
      const item = index.definitions.find(([, p]) => pathEquals(path, p));
      if (
        !item ||
        index.definitions.find(([node]) => node.ref === item[0].ref) === item
      ) {
        return false;
      }
      const next = ref ?? nextFootnoteRef(index.used);
      if (!isNonBlankFootnoteRef(next) || index.used.has(next)) return false;
      nodesSet(tx, { ref: next }, { at: path });
      return next;
    },
    renumber: (options?: RenumberFootnotesOptions) => {
      const viewAuthored = getEditorViewAuthored(editor);
      const authoredPort = editor.getPort(AuthoredPolicyPort) as
        | {
            readonly getMode: () => 'editing' | 'suggesting';
            readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
          }
        | undefined;
      const viewMode = authoredPort?.getViewMode?.() ?? 'raw';
      const authoredIntent = viewAuthored
        ? 'intent' in viewAuthored
          ? viewAuthored.intent
          : undefined
        : viewMode === 'raw' && authoredPort?.getMode() === 'suggesting'
          ? 'propose'
          : undefined;
      if (authoredIntent === 'propose') {
        return false;
      }
      const syncOpts = pluginOptions<{
        readonly room?: unknown;
        readonly transport?: unknown;
      }>(editor, 'sync');
      if (
        !options?.allowSynced &&
        syncOpts &&
        (syncOpts.transport || syncOpts.room)
      ) {
        return false;
      }
      const nodes = tx.children(resolveRoot());
      const { definitions, references, orderedRefs, used } =
        collectFootnoteIndexFromNodes(nodes, editor);
      const entries = [...references, ...definitions];
      const unfiltered = collectFootnoteIndexFromNodes(nodes, editor, true);
      const live = new Set(entries.map(([node]) => node));
      const pinned = new Set(
        [...used].filter((ref) => !orderedRefs.includes(ref))
      );
      for (const [node] of [
        ...unfiltered.references,
        ...unfiltered.definitions,
      ]) {
        if (!live.has(node)) pinned.add(extractFootnoteRef(node));
      }
      for (const [node, path] of entries) {
        const ref = extractFootnoteRef(node);
        if (
          (options?.preserveNamed && !/^\d+$/u.test(ref)) ||
          path.some(
            (_, i) => getNodeAtDoc(tx.getValue(), path.slice(0, i + 1))?.locked
          )
        ) {
          pinned.add(ref);
        }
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
      for (const [node, path] of entries) {
        const old = extractFootnoteRef(node);
        const ref = mapping.get(old);
        if (ref && ref !== old) {
          nodesSet(tx, { ref }, { at: path });
          changed = true;
        }
      }
      if (options?.reorderDefinitions) {
        const nested = new Set(
          definitions.filter(([, p]) => p.length > 1).map(([d]) => d.ref)
        );
        const movable = definitions.filter(
          ([d, p]) =>
            p.length === 1 &&
            !nested.has(d.ref) &&
            !pinned.has(extractFootnoteRef(d))
        );
        const ordered = [...movable].sort(
          ([a], [b]) =>
            orderedRefs.indexOf(extractFootnoteRef(a)) -
            orderedRefs.indexOf(extractFootnoteRef(b))
        );
        const current = tx.children(resolveRoot());
        for (const [i, entry] of ordered.entries()) {
          if (entry === movable[i]) continue;
          const slot = movable[i][1][0];
          nodesReplaceChildren(tx, [], { at: [], count: 1, index: slot });
          nodesInsert(tx, [current[entry[1][0]]], { at: [slot] });
          changed = true;
        }
      }
      return changed;
    },
    selectReference: ({ ref, index = 0 }: { ref: string; index?: number }) => {
      const match = collectFootnoteIndexFromNodes(
        tx.children(resolveRoot())
      ).references.filter(([r]) => r.ref === ref)[index];
      if (!match) return false;
      const after = pointsAfter(tx, match[1]);
      if (!after) return false;
      select(after.path, after.offset);
      return true;
    },
    selectDefinition: ({ ref }: { ref: string }) => {
      const match = collectFootnoteIndexFromNodes(
        tx.children(resolveRoot())
      ).definitions.find(([d]) => d.ref === ref);
      if (!match) return false;
      select(resolveFirstLeafPathFromNode(...match));
      return true;
    },
  };
}

function resolveFootnoteState(editor: Editor): Partial<FootnotePluginState> {
  if (hasPlugin(editor, 'footnote')) {
    const storeState = getPluginStore<FootnotePluginState>(
      editor,
      'footnote'
    ).get();
    if (storeState) return storeState;
  }
  const opts = pluginOptions<FootnotePluginOptions>(editor, 'footnote');
  return {
    numbering: opts?.initialState?.numbering ?? opts?.numbering,
    numberingFormat:
      opts?.initialState?.numberingFormat ?? opts?.numberingFormat,
  };
}

function runFootnoteTxOp<T>(
  target: Editor | Transaction,
  name: string,
  fn: (actions: ReturnType<typeof footnoteActions>) => T,
  fallback: T
): T {
  if (!('tx' in target)) {
    const editor = resolveFootnoteTxEditor(target);
    if (!editor) return fallback;
    return fn(footnoteActions(target, editor));
  }
  let result: T = fallback;
  const commit = target.tx(
    (tx) => {
      result = fn(footnoteActions(tx, target));
    },
    { origin: `footnote:${name}` }
  );
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return fallback;
  }
  return result;
}

/** Lists footnote definition entries in `editor`, optionally filtered by `ref`. */
export const footnoteDefinitions = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): Array<readonly [FootnoteDefinitionElement, Path]> => {
  const all = collectFootnoteIndex(editor).definitions;
  if (!input?.ref) return all;
  return all.filter(([def]) => extractFootnoteRef(def) === input.ref);
};

/** Returns the first matching footnote definition entry for `ref` in `editor`. */
export const footnoteDefinition = (
  editor: Editor,
  input: Readonly<{ ref: string }>
): readonly [FootnoteDefinitionElement, Path] | undefined =>
  footnoteDefinitions(editor, input)[0];

/** Lists inline footnote reference entries in `editor`, optionally filtered by `ref`. */
export const footnoteReferences = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): Array<readonly [FootnoteElement, Path]> => {
  const all = collectFootnoteIndex(editor).references;
  if (!input?.ref) return all;
  return all.filter(([node]) => extractFootnoteRef(node) === input.ref);
};

/** Lists unique footnote reference identifiers that have definitions in `editor`. */
export const footnoteRefs = (editor: Editor): string[] => [
  ...new Set(footnoteDefinitions(editor).map(([d]) => extractFootnoteRef(d))),
];

/** Returns the next unused numeric footnote reference identifier for `editor`. */
export const footnoteNextRef = (editor: Editor): string =>
  nextFootnoteRef(collectFootnoteIndexFromNodes(childrenGet(editor)).used);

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
        ([def]) => extractFootnoteRef(def) === ref
      );
      if (canonicalDef && canonicalDef[1].length === 1) {
        const defKey = nodeKey(editor, canonicalDef[1]);
        const pageOrdinal = defKey ? ordinals.get(defKey) : undefined;
        if (pageOrdinal !== undefined) {
          return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
        }
      }
      return ref;
    }
  }
  return formatFootnoteOrdinal(orderedIndex + 1, numberingFormat);
};

/** Computes deterministic DOM anchor ID and jump target for a footnote node at `path`. */
export const footnoteAnchor = (
  editor: Editor,
  input: Readonly<{ path: Path; root?: string }>
): FootnoteAnchor | undefined => {
  const { path, root } = input;
  const activeRoot = root ?? editor?.state.root;
  const node = nodeGet(editor, path, root);
  if (!isElementNode(node)) return undefined;
  const ref = extractFootnoteRef(node);
  if (!ref) return undefined;
  const isDef = isFootnoteDefinitionType(node.type);
  const index = collectFootnoteIndex(editor, root);
  const matchingDefs = index.definitions.filter(
    ([def]) => extractFootnoteRef(def) === ref
  );
  const matchingRefs = index.references.filter(
    ([item]) => extractFootnoteRef(item) === ref
  );
  const sameKind = isDef ? matchingDefs : matchingRefs;
  const foundIdx = sameKind.findIndex(([, p]) => pathEquals(p, path));
  if (foundIdx === -1) return undefined;
  const occurrence = foundIdx + 1;
  const encodedRoot =
    !activeRoot || activeRoot === 'main'
      ? undefined
      : encodeFootnoteFragment(activeRoot);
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

/** Returns whether the footnote definition at `path` duplicates an earlier definition with the same ref. */
export const footnoteIsDuplicateDefinition = (
  editor: Editor,
  input: Readonly<{ path: Path }>
): boolean => {
  const { path } = input;
  const node = nodeGet(editor, path);
  if (!isElementNode(node)) return false;
  const ref = extractFootnoteRef(node);
  if (!ref) return false;
  const matches = footnoteDefinitions(editor, { ref });
  if (matches.length <= 1) return false;
  return !pathEquals(matches[0][1], path);
};

/** Creates or selects a footnote definition block for `ref` in `target`. */
export const footnoteCreateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{
    focus?: boolean;
    fragment?: readonly Descendant[];
    ref: string;
  }>
): Path | false =>
  runFootnoteTxOp<Path | false>(
    target,
    'createDefinition',
    (actions) => actions.createDefinition(input),
    false
  );

/** Inserts a footnote reference and accompanying definition in `target`. */
export const footnoteInsert = (
  target: Editor | Transaction,
  input?: FootnoteInsertInput,
  options?: Readonly<{ at?: Point | Path | Range; select?: boolean }>
): boolean =>
  runFootnoteTxOp(
    target,
    'insert',
    (actions) => actions.insert(input, options),
    false
  );

/** Assigns a unique ref to a duplicate footnote definition at `path` in `target`. */
export const footnoteNormalizeDuplicateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ path: Path; ref?: string }>
): string | false =>
  runFootnoteTxOp<string | false>(
    target,
    'normalizeDuplicateDefinition',
    (actions) => actions.normalizeDuplicateDefinition(input),
    false
  );

/** Sequentially renumbers footnote references and definitions in `target`. */
export const footnoteRenumber = (
  target: Editor | Transaction,
  options?: RenumberFootnotesOptions
): boolean =>
  runFootnoteTxOp(
    target,
    'renumber',
    (actions) => actions.renumber(options),
    false
  );

/** Moves selection into the footnote definition matching `ref` in `target`. */
export const footnoteSelectDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ ref: string }>
): boolean =>
  runFootnoteTxOp(
    target,
    'selectDefinition',
    (actions) => actions.selectDefinition(input),
    false
  );

/** Moves selection immediately after the footnote reference matching `ref` in `target`. */
export const footnoteSelectReference = (
  target: Editor | Transaction,
  input: Readonly<{ index?: number; ref: string }>
): boolean =>
  runFootnoteTxOp(
    target,
    'selectReference',
    (actions) => actions.selectReference(input),
    false
  );
