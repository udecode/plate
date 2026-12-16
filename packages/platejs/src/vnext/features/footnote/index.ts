import {
  type AnyPluginHandle,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  type ElementNode,
  escapeHtmlAttr,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  type Path,
  type ReadView,
  pluginNodeType,
} from '../../core';

/** Controls how footnote references and definitions derive their displayed label. */
export type FootnoteNumbering = 'document' | 'literal' | 'page';

/** Formatting style applied to derived sequential footnote ordinals. */
export type FootnoteNumberingFormat =
  | 'decimal'
  | 'lower-alpha'
  | 'lower-roman'
  | 'symbol'
  | 'upper-alpha'
  | 'upper-roman';

/** Configurable plugin store state for `BaseFootnotePlugin`. */
export type FootnotePluginState = {
  numbering: FootnoteNumbering;
  numberingFormat: FootnoteNumberingFormat;
};

/** Options for renumbering footnotes. */
export type RenumberFootnotesOptions = {
  allowSynced?: boolean;
  preserveNamed?: boolean;
  reorderDefinitions?: boolean;
};

const FOOTNOTE_SYMBOLS = ['*', '†', '‡', '§', '‖', '¶'] as const;

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

function formatAlphaOrdinal(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  let remaining = ordinal;
  let result = '';
  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCharCode(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }
  return result;
}

function formatRomanOrdinal(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';
  for (const [value, numeral] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }
  return result;
}

/** Format a 1-based footnote ordinal using the configured typographic format. */
export function formatFootnoteOrdinal(
  ordinal: number,
  format: FootnoteNumberingFormat
): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  switch (format) {
    case 'lower-alpha': {
      return formatAlphaOrdinal(ordinal);
    }
    case 'upper-alpha': {
      return formatAlphaOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanOrdinal(ordinal).toUpperCase();
    }
    case 'symbol': {
      const idx = (ordinal - 1) % FOOTNOTE_SYMBOLS.length;
      const repeat = Math.floor((ordinal - 1) / FOOTNOTE_SYMBOLS.length) + 1;
      return FOOTNOTE_SYMBOLS[idx].repeat(repeat);
    }
    default: {
      return String(ordinal);
    }
  }
}

export interface BaseFootnotePluginOptions {
  readonly component?: unknown;
  readonly initialState?: Partial<FootnotePluginState>;
  readonly numbering?: FootnoteNumbering;
  readonly numberingFormat?: FootnoteNumberingFormat;
  readonly slots?: Readonly<Record<string, unknown>>;
}

export type FootnoteAnchor = Readonly<{
  id: string;
  target?: string;
}>;

export type FootnoteInsertInput = Readonly<{
  focusDefinition?: boolean;
  ref?: string;
}>;

const defaultFootnoteOptions: BaseFootnotePluginOptions = {};

export const BaseFootnotePlugin = definePlugin({
  __nodeType: pluginNodeType<FootnoteElement>(),
  api: () => ({
    anchor: (_input: Readonly<{ path: Path }>): FootnoteAnchor | undefined =>
      undefined,
    definition: (
      _input: Readonly<{ ref: string }>
    ): readonly [FootnoteDefinitionElement, Path] | undefined => undefined,
    definitions: (
      _input?: Readonly<{ ref?: string }>
    ): Array<readonly [FootnoteDefinitionElement, Path]> => [],
    isDuplicateDefinition: (_input: Readonly<{ path: Path }>): boolean => false,
    label: (_input: Readonly<{ ref: string }>): string | undefined => undefined,
    nextRef: (): string => '1',
    references: (
      _input?: Readonly<{ ref?: string }>
    ): Array<readonly [FootnoteElement, Path]> => [],
    refs: (): string[] => [],
  }),
  commands: () => ({
    insert: (
      _input?: FootnoteInsertInput,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => false,
    refs: (): string[] => [],
    renumber: (_options?: RenumberFootnotesOptions): boolean => false,
    selectDefinition: (_input: Readonly<{ ref: string }>): boolean => false,
  }),
  dom: {
    element: (el) => ({
      attrs: {
        'data-footnote-id':
          typeof el.footnoteId === 'string'
            ? el.footnoteId
            : typeof el.ref === 'string'
              ? el.ref
              : undefined,
      },
      tag: 'sup',
      void: true,
    }),
  },
  key: 'footnote',
  node: { inline: true, type: 'footnote', void: true },
  options: defaultFootnoteOptions,
  renderStatic: (node) => {
    const id = isElementNode(node)
      ? typeof node.footnoteId === 'string'
        ? node.footnoteId
        : typeof node.ref === 'string'
          ? node.ref
          : ''
      : '';
    return `<sup data-footnote-id="${escapeHtmlAttr(id)}"></sup>`;
  },
  stateFields: (): FootnotePluginState => ({
    numbering: 'document',
    numberingFormat: 'decimal',
  }),
});

export interface BaseFootnoteDefinitionPluginOptions {
  readonly component?: unknown;
  readonly initialState?: Readonly<Record<string, unknown>>;
  readonly slots?: Readonly<Record<string, unknown>>;
}

const defaultFootnoteDefinitionOptions: BaseFootnoteDefinitionPluginOptions =
  {};

export const BaseFootnoteDefinitionPlugin = definePlugin({
  __nodeType: pluginNodeType<FootnoteDefinitionElement>(),
  dom: {
    element: (el) => ({
      attrs: {
        'data-footnote-def':
          typeof el.footnoteId === 'string'
            ? el.footnoteId
            : typeof el.ref === 'string'
              ? el.ref
              : undefined,
      },
      tag: 'div',
    }),
  },
  key: 'footnote_definition',
  node: { content: 'block+', type: 'footnote_definition' },
  options: defaultFootnoteDefinitionOptions,
  renderStatic: (node, childrenHtml) => {
    const id = isElementNode(node)
      ? typeof node.footnoteId === 'string'
        ? node.footnoteId
        : typeof node.ref === 'string'
          ? node.ref
          : ''
      : '';
    return `<div data-footnote-def="${escapeHtmlAttr(id)}">${childrenHtml}</div>`;
  },
});

export type PageFootnotesLensOptions = Readonly<{
  name?: string;
  readOnly?: boolean;
  root?: string;
}>;

type PageFootnotesEditorLens = EditorLensPort & {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition: Readonly<{
    blocks: Readonly<{
      select: (
        blocks: readonly Descendant[],
        ctx: Readonly<{ root: string }>
      ) => readonly number[];
    }>;
    name: string;
    readOnly: boolean;
  }>;
  readonly name: string;
  readonly plugin: AnyPluginHandle;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
};

let nextFootnoteLensUid = 1;

export function createPageFootnotesLens(
  refs: readonly string[],
  options?: PageFootnotesLensOptions
): PageFootnotesEditorLens;
export function createPageFootnotesLens(
  nodes: readonly Descendant[]
): PageFootnotesEditorLens & {
  readonly getDefinition: (id: string) => Descendant | null;
  readonly listIds: () => string[];
};
export function createPageFootnotesLens(
  refsOrNodes: readonly string[] | readonly Descendant[],
  options?: PageFootnotesLensOptions
): PageFootnotesEditorLens & {
  readonly getDefinition: (id: string) => Descendant | null;
  readonly listIds: () => string[];
} {
  const isRefs = refsOrNodes.length === 0 || typeof refsOrNodes[0] === 'string';
  const refSet = isRefs
    ? new Set(refsOrNodes as readonly string[])
    : new Set<string>();
  const definitions = new Map<string, Descendant>();

  if (!isRefs) {
    const walk = (list: readonly Descendant[]) => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const id =
          typeof n.footnoteId === 'string'
            ? n.footnoteId
            : typeof n.ref === 'string'
              ? n.ref
              : null;
        if (
          (n.type === 'footnote_definition' ||
            n.type === 'footnoteDefinition') &&
          id !== null
        ) {
          definitions.set(id, n);
          refSet.add(id);
        }
        walk(n.children);
      }
    };
    walk(refsOrNodes as readonly Descendant[]);
  }

  const targetRoot = options?.root ?? 'main';
  const lensName = options?.name ?? 'footnote:page';
  const isReadOnly = options?.readOnly === true;
  const uid = nextFootnoteLensUid;
  nextFootnoteLensUid += 1;

  const selectBlocks = (
    children: readonly Descendant[],
    ctx: Readonly<{ root: string }>
  ): readonly number[] => {
    if (refSet.size === 0 || ctx.root !== targetRoot) return [];
    const seen = new Set<string>();
    const indices: number[] = [];
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!isElementNode(child)) continue;
      const isDef =
        child.type === 'footnote_definition' ||
        child.type === 'footnoteDefinition';
      const ref =
        typeof child.ref === 'string'
          ? child.ref
          : typeof child.footnoteId === 'string'
            ? child.footnoteId
            : null;
      if (!isDef || !ref || !refSet.has(ref) || seen.has(ref)) continue;
      seen.add(ref);
      indices.push(i);
    }
    return indices;
  };

  const projectNodes = (
    nodes: readonly Descendant[],
    root = 'main'
  ): readonly Descendant[] => {
    const indices = selectBlocks(nodes, { root });
    return indices.map((idx) => nodes[idx]);
  };

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = projectNodes(value.children, 'main');
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        nextRoots[key] = projectNodes(value.roots[key], key);
      }
    }
    return {
      children: nextChildren,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(value.records ? { records: value.records } : {}),
      ...(value.meta ? { meta: value.meta } : {}),
    };
  };

  const checkWrite = (draft: CommitDraft): CommitAdmission => {
    if (
      isReadOnly &&
      !draft.steps.every((step) => step.kind === 'setSelection')
    ) {
      return { allow: false, reason: `lens-read-only:${lensName}` };
    }
    return { allow: true };
  };

  const definition = Object.freeze({
    blocks: Object.freeze({ select: selectBlocks }),
    name: lensName,
    readOnly: isReadOnly,
  });

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: () => ({
      beforeCommit: isReadOnly ? checkWrite : undefined,
      projectRead: (view: ReadView): ReadView => {
        const projected = projectValue({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        return {
          ...view,
          children: projected.children,
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: projected.roots ?? {},
        };
      },
      state: {},
    }),
    hookMask: HOOK_PROJECT_READ | (isReadOnly ? HOOK_BEFORE_COMMIT : 0),
    id: Symbol(`platejs.vnext.footnote.lens.${lensName}.${uid}`),
    priority: 25,
  };

  const plugin = definePlugin({
    capabilities: [capability],
    key: `lens:${lensName}:${uid}`,
  });

  return {
    capability,
    checkWrite,
    definition,
    getDefinition: (id: string) => definitions.get(id) ?? null,
    listIds: () => [...definitions.keys()],
    name: lensName,
    plugin,
    project: projectNodes,
    projectValue,
    readOnly: isReadOnly,
  };
}

export type FootnoteElement = ElementNode & {
  readonly footnoteId?: string;
  readonly ref?: string;
  readonly type: 'footnote';
};

export type FootnoteDefinitionElement = ElementNode & {
  readonly footnoteId?: string;
  readonly ref?: string;
  readonly type: 'footnote_definition';
};
