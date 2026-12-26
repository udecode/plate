import { getOwn } from './clone';
import { visitAllRootRefs } from './commit-pipeline';
import { parseContentExpression } from './content-expression';
import { asObject, getOrInit } from './plugin-utils';
import type * as S from './schema';
import {
  canonicalTargetKey,
  computeSchemaPropertyId,
  type SchemaTarget,
} from './schema-targets';
import { RAW_ROOT_PATH, rawChild } from './scope-coords';
import { resolveSelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import { findEdgeTextPoint } from './tx-operations';
import type { TxDraft } from './tx-types';
import { optRoot, setContentRootsCache } from './tx-utils';
import type { Point, Selection } from './types';

export const isSetRootInDoc = (
  schema: S.CompiledSchema,
  doc: Pick<TxDraft['curValue'], 'children' | 'roots'>,
  root: string | undefined
): boolean => {
  if (!root || root === 'main' || !doc.roots) return false;
  if (!Object.hasOwn(doc.roots, root)) return false;
  const byS = getOrInit(
    setContentRootsCache,
    doc as TxDraft['curValue'],
    () => new WeakMap()
  );
  return getOrInit(byS, schema, () => {
    const set = new Set<string>();
    visitAllRootRefs(doc.children, doc.roots, (ref, n, slot) => {
      const cfg = asObject(getOwn(schema.getElementContentRoots(n.type), slot));
      if (ref && asObject(cfg?.structure)?.kind === 'set') set.add(ref);
    });
    return set;
  }).has(root);
};
export const isSetContentRoot = (d: TxDraft, r: string | undefined) =>
  isSetRootInDoc(d.activeSchema, d.curValue, r);
const selRoot = (s: Selection | null) =>
  !s || s.kind === 'record'
    ? undefined
    : normalizeRoot(resolveSelectionRoot(s));
const selMember = (s: Selection | null): number | null => {
  if (!s || s.kind === 'record') return null;
  if (s.kind === 'grid') return s.tablePath[0] ?? null;
  const slots =
    s.kind === 'node'
      ? s.paths.map((p) => p[0])
      : s.kind === 'multi-range'
        ? s.ranges.flatMap((r) => [r.anchor.path[0], r.focus.path[0]])
        : [s.anchor.path[0], s.focus.path[0]];
  const f = slots[0];
  return f !== undefined && slots.every((x) => x === f) ? f : null;
};
/** Clamps cross-member selections inside `structure: { kind: 'set' }` content roots. */
export function settleSetRootSelection(
  draft: TxDraft,
  next: Selection | null,
  prev: Selection | null
): Selection | null {
  if (!next || next.kind === 'record' || next.kind === 'grid') return next;
  const root = selRoot(next);
  if (!root || !isSetContentRoot(draft, root)) return next;
  const prevM = selRoot(prev) === root ? selMember(prev) : null;
  if (next.kind === 'node') {
    if (!next.paths.length) return next;
    if (next.paths.every((p) => p.length === 1)) return next;
    const slots = new Set(next.paths.map((p) => p[0]).filter((s) => s != null));
    if (slots.size <= 1) return next;
    const keep =
      prevM !== null && slots.has(prevM)
        ? prevM
        : (next.anchorPath?.[0] ?? next.paths[0][0]);
    const paths = next.paths.filter((p) => p[0] === keep);
    if (!paths.length) return prev;
    return {
      ...next,
      anchorPath: next.anchorPath?.[0] === keep ? next.anchorPath : paths[0],
      focusPath:
        next.focusPath?.[0] === keep
          ? next.focusPath
          : (paths.at(-1) ?? paths[0]),
      mode: paths.length === 1 ? next.mode : 'block',
      paths,
    };
  }
  const pri = next.kind === 'multi-range' ? next.ranges[0] : next;
  if (!pri) return next;
  const [aS, fS] = [pri.anchor.path[0], pri.focus.path[0]];
  if (next.kind === 'text' && (aS == null || fS == null || aS === fS)) {
    return next;
  }
  const inSpan =
    prevM !== null &&
    aS != null &&
    fS != null &&
    prevM >= Math.min(aS, fS) &&
    prevM <= Math.max(aS, fS);
  const keep = inSpan ? prevM : (aS ?? 0);
  const kp = rawChild(RAW_ROOT_PATH, keep);
  const start = findEdgeTextPoint(draft, kp, false, root);
  const end = start && findEdgeTextPoint(draft, kp, true, root);
  if (!start || !end) {
    return {
      anchorPath: [keep],
      focusPath: [keep],
      kind: 'node',
      mode: 'block',
      paths: [[keep]],
      root,
    };
  }
  const clamp = (pt: Point): Point => {
    const at = pt.path[0] ?? keep;
    if (at === keep) return pt;
    const e = at < keep ? start : end;
    return { offset: e.offset, path: e.path, ...optRoot(pt.root) };
  };
  const clampR = (r: { readonly anchor: Point; readonly focus: Point }) => ({
    anchor: clamp(r.anchor),
    focus: clamp(r.focus),
  });
  return next.kind === 'multi-range'
    ? { ...next, ranges: next.ranges.map(clampR) }
    : { ...next, ...clampR(next) };
}

type Slot = {
  content?: {
    allowed?: { kind: string; types?: string[] };
    max?: number;
    min?: number;
  };
  ownership?: string;
  structure?: { kind: string };
};
type Prop = {
  default?: unknown;
  generate?: unknown;
  key?: string;
  kind?: string;
  omitDefault?: boolean;
  placement?: string;
  required?: boolean;
  role?: string;
  target?: SchemaTarget;
  typeChange?: string;
  unique?: boolean;
  validate?: unknown;
  validationVersion?: number;
  value?: Prop;
  values?: string[];
};
const mkC = (
  types: string[],
  text: boolean,
  def: string | undefined,
  min = 1,
  max: number | null = null
) => ({
  allowedElementTypes: types,
  allowsText: text,
  allowsUnknownElements: false,
  defaultPlan: text
    ? { kind: 'text' }
    : def
      ? { kind: 'element', type: def }
      : null,
  max,
  min,
});
function mkProp(key: string, target: SchemaTarget, p: Prop) {
  const d = p.value ?? p;
  const gen = typeof d.generate === 'function';
  const pol = gen ? 'drop' : 'preserve';
  const vVer =
    d.validationVersion ?? (d.validate && d.kind !== 'enum' ? 1 : undefined);
  return {
    descriptor: {
      default: d.default,
      ...(gen && { generated: true }),
      kind: d.kind,
      omitDefault: d.omitDefault ?? false,
      required: d.required ?? false,
      validationVersion: vVer,
      values: d.values?.slice().sort(),
    },
    exclusiveGroupIds: [],
    id: computeSchemaPropertyId({ key, placement: 'element', target }),
    key: { exact: key },
    lifecycle: {
      copy: pol,
      inclusive: null,
      split: pol,
      typeChange: p.typeChange ?? 'drop',
      ...(p.unique && { unique: true }),
    },
    merge: 'replace',
    placement: 'element',
    role: p.role ?? 'content',
    target: canonicalTargetKey(target),
  };
}
type StoredProp = ReturnType<typeof mkProp>;
const GROUPS =
  /*#__PURE__*/
  (() =>
    'all block core:block-content element inline text textBlock'.split(' '))();

// Field order is part of the Revision 4 storage fingerprint.
export function setRootStorageContract(
  nodes: ReadonlyMap<string, S.NodeSchema>,
  cfg: S.SchemaIdentityConfig,
  flat = false
): string | undefined {
  if (cfg.root || cfg.roots || cfg.unknown || !Array.isArray(cfg.properties)) {
    return undefined;
  }
  if (
    !cfg.properties.every(
      (p) => p.placement === 'element' && p.target?.kind === 'types'
    )
  ) {
    return undefined;
  }
  const members = new Set<string>();
  const slots = new Map<string, Map<string, Slot>>();
  for (const [type, n] of nodes) {
    if (n.inline || n.contentPrefix || n.excludedChildren) return undefined;
    if (n.slice || n.readOnly || n.selectable === false) return undefined;
    if (!n.contentRoots) continue;
    const es = new Map(Object.entries(n.contentRoots) as Array<[string, Slot]>);
    for (const s of es.values()) {
      const a = s.content?.allowed;
      if (s.structure?.kind !== 'set' || a?.kind !== 'types' || !a.types) {
        return undefined;
      }
      for (const c of a.types) members.add(c);
    }
    slots.set(type, es);
  }
  if (!slots.size && (!flat || !cfg.properties.length)) return undefined;
  const types = [...new Set(['paragraph', ...nodes.keys()])].sort();
  const decls: StoredProp[] = [];
  const idsByT = new Map<string, string[]>();
  if (!slots.size) {
    for (const p of cfg.properties) {
      if (
        typeof p.key !== 'string' ||
        !Array.isArray(p.target.types) ||
        !p.typeChange
      ) {
        return undefined;
      }
      if (p.value?.kind !== 'enum' || !Array.isArray(p.value.values)) {
        return undefined;
      }
      if (p.value.default !== undefined || p.value.required) return undefined;
      const tgts = types.filter((t) => p.target.types.includes(t));
      const decl = mkProp(
        p.key,
        { kind: 'types', types: tgts },
        { kind: 'enum', typeChange: p.typeChange, values: p.value.values }
      );
      decls.push(decl);
      for (const t of tgts) getOrInit(idsByT, t, () => []).push(decl.id);
    }
  }
  const props = new Map<string, StoredProp>();
  const elements: Array<{
    groups: string[];
    type: string;
    [k: string]: unknown;
  }> = [];
  for (const type of types) {
    const n: S.NodeSchema = (slots.size ? nodes.get(type) : undefined) ?? {
      type,
    };
    const pIds = idsByT.get(type) ?? [];
    const mIds: string[] = [];
    for (const [k, raw] of Object.entries(n.properties ?? {})) {
      const p = raw as Prop;
      const d = p.value ?? p;
      if (!d.kind) return undefined;
      const decl = mkProp(k, p.target ?? { kind: 'type', type }, p);
      pIds.push(decl.id);
      if (decl.descriptor.generated || d.default !== undefined) {
        mIds.push(decl.id);
      }
      props.set(decl.id, decl);
    }
    const [atom, object] = [Boolean(n.void), Boolean(n.object)];
    const r = parseContentExpression(n.content ?? 'text');
    if (r.allowBlocks) return undefined;
    const text = r.allowText || r.allowInline;
    const groups = [
      'all',
      'block',
      ...(members.has(type) ? [] : ['core:block-content']),
      'element',
      ...(!atom && text ? ['textBlock'] : []),
    ];
    const allowed = r.explicitTokens.size
      ? types.filter((c) => r.explicitTokens.has(c))
      : [];
    elements.push({
      behavior: {
        atom,
        editableIsland: false,
        inline: false,
        isolating: object,
        markableVoid: false,
        object,
        readOnly: false,
        selectable: true,
        void: atom,
        voidKind: atom ? 'block' : null,
      },
      construction: {
        materializedPropertyIds: mIds.sort(),
        propertyIds: pIds.sort(),
      },
      content: mkC(
        allowed,
        text,
        n.defaultChild,
        n.contentMin ?? r.min,
        atom ? 1 : (n.contentMax ?? r.max)
      ),
      contentRoots: [...(slots.get(type) ?? [])].map(([slot, def]) => ({
        content: mkC(
          def.content?.allowed?.types?.slice().sort() ?? [],
          false,
          undefined,
          def.content?.min,
          def.content?.max
        ),
        ownership: def.ownership,
        slot,
        structure: def.structure,
      })),
      groups,
      slice: { preserveContext: false, replaceWhenCovered: true },
      type,
    });
  }
  return JSON.stringify({
    elements,
    groups: GROUPS.map((group) => ({
      group,
      members: elements
        .filter((e) => e.groups.includes(group))
        .map((e) => e.type),
    })),
    properties: (slots.size ? [...props.values()] : decls).sort((a, b) =>
      a.id.localeCompare(b.id)
    ),
    root: mkC(
      types.filter((t) => !members.has(t)),
      false,
      'paragraph'
    ),
    roots: [],
    storageRevision: 4,
    unknown: 'reject',
  });
}
