import { getOwn, isSafeObjectKey, visitAllRootRefs } from './clone';
import * as CP from './commit-pipeline';
import type { SchemaContribution } from './facets';
import { normalizeInitialRecords } from './persistence';
import * as U from './plugin-utils';
import * as S from './schema';
import { getNodeAtDoc } from './steps';
import type { TxDraft } from './tx-types';
import type * as T from './types';
import { isElementNode } from './types';
import { collectSchemaContributions, compileSchema } from './validate';

const { hasOwn, keys } = Object;
const { asObject: asO, isFunction: isFn, isObj, isString: isS } = U;
type Obj = Record<string, unknown>;
type PMap = Readonly<Obj>;

const EXTRA_ALIASES =
  /*#__PURE__*/
  U.parsePairs(
    'a:link|codeLine:codeBlock|footnoteReference:footnote|hr:horizontalRule|image:img|img:image|p:paragraph|tableCell:td th|tableHeaderCell:th td|tableRow:tr|td:tableCell|th:tableHeaderCell tableCell td|tr:tableRow',
    '|'
  );

function hasNamedAlias(s: S.CompiledSchema, t: string) {
  if (/^h[1-6]$/.test(t)) return Boolean(s.element('heading'));
  const alt = t.includes('_')
    ? t.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    : t.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  const ex = getOwn(EXTRA_ALIASES, t) ?? getOwn(EXTRA_ALIASES, alt);
  return Boolean(
    ex?.split(' ').some((a) => s.element(a)) || (alt !== t && s.element(alt))
  );
}

/** Says whether a named schema refuses new content of a type. */
export const isUndeclaredType = (schema: S.CompiledSchema, type: string) =>
  type !== 'paragraph' &&
  type !== 'p' &&
  !schema.element(type) &&
  !hasNamedAlias(schema, type);

function validateCommitSchemaSteps(
  schema: S.CompiledSchema,
  cfg: S.SchemaIdentityConfig | undefined,
  after: T.DocumentValue,
  steps: readonly T.Step[],
  origin: string | undefined,
  isHistory: boolean,
  isRemote = false
): Error | null {
  const id = schema.identity();
  const chkNamed =
    id.kind === 'named' &&
    !isRemote &&
    origin !== 'migrations:load' &&
    !isHistory;
  const findForb = schema.findForbiddenContentRootType;
  const roots = cfg?.roots;
  for (const s of steps) {
    if (
      findForb &&
      roots &&
      s.kind === 'rootOp' &&
      s.op === 'create' &&
      !hasOwn(roots, s.root) &&
      !CP.findRootOwner(after, s.root)
    ) {
      return new Error(`Unowned content root ${s.root}`);
    }
    if (s.kind !== 'spliceChildren' || !s.insert.length) continue;
    if (chkNamed) {
      const u = S.findElement(s.insert, ({ type }) =>
        isUndeclaredType(schema, type) ? type : null
      );
      if (u !== null) {
        return new Error(
          `Undeclared element type "${u}" is not permitted in named schema "${id.id}".`
        );
      }
    }
    if (findForb && isS(s.root)) {
      const o = CP.findRootOwner(after, s.root);
      const bad = o && findForb(o.ownerType, o.slot, s.insert, s.path.length);
      if (bad) {
        return new S.EditorSchemaValidationError(
          `Content root "${o.slot}" of "${o.ownerType}" cannot contain "${bad}"`
        );
      }
    }
  }
  return null;
}

const pickPolicy = (r: Obj, k: string) => {
  const v = asO(r.value);
  return (
    r[k] ??
    asO(r.lifecycle)?.[k] ??
    v?.[k] ??
    asO(v?.opts)?.[k] ??
    asO(r.opts)?.[k]
  );
};

export function applyCopyPropertyPolicies(
  d: TxDraft,
  list: readonly T.Descendant[]
): T.Descendant[] {
  return list.map((n) => {
    if (!isElementNode(n)) return n;
    const copy = { ...n };
    const ps = (
      d.activeSchema.element(n.type) as { properties?: Obj } | undefined
    )?.properties;
    for (const k of new Set([...keys(ps ?? {}), ...keys(n)])) {
      if (k === 'type' || k === 'children') continue;
      if (ps && hasOwn(ps, k)) {
        const rec = asO(ps[k]);
        if (!rec || !isSafeObjectKey(k) || pickPolicy(rec, 'copy') !== 'drop') {
          continue;
        }
        const gen = pickPolicy(rec, 'generate');
        if (isFn(gen)) copy[k] = gen();
        else delete copy[k];
      } else if (
        d.activeSchema.property({ key: k, placement: 'element', type: n.type })
          ?.lifecycle?.copy === 'drop'
      ) {
        delete copy[k];
      }
    }
    copy.children = applyCopyPropertyPolicies(d, n.children);
    return copy;
  });
}

function fillMissingContentRoots(
  doc: T.DocumentValue | readonly T.Descendant[],
  schema: S.CompiledSchema
): T.DocumentValue | readonly T.Descendant[] {
  const empty = (): readonly T.Descendant[] => [
    { children: [{ text: '' }], type: 'paragraph' },
  ];
  const base: T.DocumentValue = Array.isArray(doc)
    ? { children: doc as readonly T.Descendant[] }
    : isObj(doc) && 'children' in doc
      ? (doc as T.DocumentValue)
      : { children: empty() };
  const existing = base.roots ?? {};
  const missing: Record<string, readonly T.Descendant[]> = {};
  visitAllRootRefs(base.children, existing, (k, n, sl) => {
    if (
      isSafeObjectKey(k) &&
      hasOwn(schema.getElementContentRoots(n.type), sl) &&
      !hasOwn(existing, k) &&
      !hasOwn(missing, k)
    ) {
      missing[k] = empty();
    }
    return false;
  });
  return keys(missing).length
    ? { ...base, roots: { ...existing, ...missing } }
    : doc;
}

function validateStepsSchemaProps(
  steps: readonly T.Step[],
  after: T.DocumentValue,
  schema: S.CompiledSchema,
  report?: (property: string) => void
): boolean {
  const val = schema.hasPropertyValidators
    ? schema.validateNodeProps
    : undefined;
  if (!val) return true;
  const dirty: Array<[T.Path, string | undefined, boolean]> = [];
  for (const s of steps) {
    const sub = CP.mapDirtyTargetsAcrossStep(dirty, s);
    if (s.kind === 'setProps') dirty.push([s.path, s.root, false]);
    else if (s.kind === 'spliceChildren') {
      for (let j = 0; j < s.insert.length; j += 1) {
        dirty.push([[...s.path, s.index + j], s.root, true]);
      }
    } else if (s.kind === 'splitNode') {
      dirty.push([CP.nextSiblingPath(s.path), s.root, false]);
    } else if (s.kind === 'moveNode' && (s.fromRoot !== s.toRoot || sub)) {
      dirty.push([s.to, s.toRoot, true]);
    } else if (s.kind === 'rootOp' && s.op === 'create') {
      dirty.push([[], s.root, true]);
    }
  }
  const seen = new Set<T.ElementNode>();
  const bad = (n: T.ElementNode) =>
    seen.has(n) ? null : (seen.add(n), val(n, report) ? null : n);
  for (const [p, r, sub] of dirty) {
    if (!p.length) {
      if (S.findElement(CP.getDocRootNodes(after, r), bad)) return false;
      continue;
    }
    const n = getNodeAtDoc(after, p, r);
    if (
      isElementNode(n) &&
      (bad(n) || (sub && S.findElement(n.children, bad)))
    ) {
      return false;
    }
  }
  return true;
}

/** Canonical schema compiler shared by all editors and compilers. */
export function compileBorderSchema(
  items: readonly SchemaContribution[],
  explicitSchema?: S.SchemaIdentityConfig,
  pluginKeys?: ReadonlySet<string>,
  pluginOptions?: ReadonlyMap<string, PMap>,
  pluginDefs?: ReadonlyMap<string, unknown>
): S.SchemaBorderResult {
  const r = collectSchemaContributions(
    items,
    explicitSchema,
    pluginKeys,
    pluginOptions,
    pluginDefs
  );
  const s = compileSchema(
    r.defs,
    r.schemaConfig,
    r.aliases,
    undefined,
    r.inlineRepair
  );
  return {
    aliases: r.aliases,
    ...(r.authoringError !== undefined && { authoringError: r.authoringError }),
    fillMissingContentRoots,
    normalizeInitialRecords: (d, u) =>
      normalizeInitialRecords(d, r.recordSetNames, r.recordSetPrefixes, u),
    schema: s,
    ...(r.schemaConfig !== undefined && { schemaConfig: r.schemaConfig }),
    validateCommitSteps: (a, st, o, h, rem) =>
      validateCommitSchemaSteps(s, r.schemaConfig, a, st, o, h, rem),
    validateStepsProps: (st, a, rep) => validateStepsSchemaProps(st, a, s, rep),
  };
}
