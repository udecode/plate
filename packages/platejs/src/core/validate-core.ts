import type { SchemaContribution } from './facets';
import * as U from './plugin-utils';
import {
  assertValidRootKey,
  type CompiledSchema,
  type CompiledSchemaIdentity,
  computeSchemaFingerprint,
  EditorSchemaValidationError,
  findElement,
  fnv1a64SchemaHex,
  INLINE_REPAIR_HOOKS,
  type InlineRepairHooks,
  isNamedSchemaConfig,
  type NodeSchema,
  resolveTypeName,
  SCHEMA_DSL_HOOK,
  type SchemaBorderResult,
  type SchemaDslHook,
  type SchemaIdentity,
  type SchemaIdentityConfig,
  schemaError,
  schemaVersion,
} from './schema';
import type { Descendant, DocumentValue, ElementNode } from './types';
import { isElementNode, isTextNode } from './types';

const { entries, freeze, fromEntries } = Object;
const STRUCT =
  /*#__PURE__*/
  new Set('column summary tableCell tableHeader tableRow td th tr'.split(' '));

const probe = (v: unknown): SchemaDslHook | undefined => {
  if (!U.isObj(v)) return undefined;
  const h = (v as Record<PropertyKey, unknown>)[SCHEMA_DSL_HOOK] as
    | SchemaDslHook
    | undefined;
  if (h) return h;
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = probe(x);
      if (s) return s;
    }
  }
  return undefined;
};

/** Border-only structural schema compiler; delegates to `validate.ts` when DSL hooks are present. */
export function compileBorderSchema(
  items: readonly SchemaContribution[],
  explicit?: SchemaIdentityConfig,
  pluginKeys?: ReadonlySet<string>,
  pluginOptions?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  pluginDefs?: ReadonlyMap<string, unknown>,
  skipRootCheck = false
): SchemaBorderResult {
  const dsl =
    probe(items) ??
    (explicit &&
      probe([
        explicit,
        explicit.root,
        explicit.properties,
        explicit.overrides,
        explicit.records,
        explicit.roots,
      ]));
  if (dsl) {
    return dsl.compile(items, explicit, pluginKeys, pluginOptions, pluginDefs);
  }

  const map = new Map<string, NodeSchema>();
  const aliases = new Map<string, string>();
  const owners = new Map<string, string>();
  const groups = new Map<string, Set<string>>();
  const byType = new Map<string, string[]>();
  const struct = new Set<string>();
  let inlRep: InlineRepairHooks | undefined;
  let hasInl = false;

  const addG = (g: string, t: string) => {
    const s = U.getOrInit(groups, g, () => new Set());
    if (!s.has(t)) {
      s.add(t);
      U.getOrInit(byType, t, () => []).push(g);
    }
  };

  for (const it of items) {
    inlRep ??= (it as Record<PropertyKey, any>)[INLINE_REPAIR_HOOKS];
    if (it.kind !== 'node') continue;
    const d = it.node;
    const t = d.type;
    const pk = it.pluginKey ?? t;
    const prev = owners.get(t);
    if (prev !== undefined && prev !== pk) {
      U.failErr(`Duplicate node type "${t}" ("${prev}" / "${pk}")`);
    }
    owners.set(t, pk);
    aliases.set(pk, t);
    map.set(t, d);
    const isSt =
      d.blockContent === false || (d.blockContent !== true && STRUCT.has(t));
    if (isSt) struct.add(t);
    if (d.inline === true) {
      hasInl = true;
      addG('inline', t);
    } else {
      addG('block', t);
      if (!isSt) addG('core:block-content', t);
      if (d.void !== true && !d.content) addG('textBlock', t);
    }
    for (const g of [
      ...(U.isString(d.group) ? d.group.split(/\s+/) : []),
      ...U.asArr(d.groups),
    ]) {
      if (U.isString(g) && g) addG(g, t);
    }
  }
  if (!map.has('paragraph')) {
    for (const g of ['block', 'core:block-content', 'textBlock']) {
      addG(g, 'paragraph');
    }
  }

  const dOf = (x: ElementNode | string) =>
    map.get(U.isString(x) ? x : (x?.type ?? ''));
  const isInl = (x: ElementNode | string) => dOf(x)?.inline === true;
  const isVd = (x: ElementNode | string) => dOf(x)?.void === true;
  const allows = (p: string, c: string) =>
    p === 'root' ? !struct.has(c) : !isVd(p);
  const isBlkC = (x?: ElementNode | string) => {
    const d = x === undefined ? undefined : dOf(x);
    return (
      !d || (d.blockContent !== false && d.void !== true && d.inline !== true)
    );
  };
  const rKey = (x: unknown): string | undefined => {
    const d = resolveTypeName(x);
    if (U.isString(x)) return map.has(x) ? x : (aliases.get(x) ?? x);
    if (d && map.has(d)) return d;
    if (!U.isObj(x)) return undefined;
    const k = U.asString(x.key);
    return (k ? aliases.get(k) : undefined) ?? (rKey(x.handle) || k);
  };
  const beh: CompiledSchema['getElementBehavior'] = (x) => {
    const d = dOf(x);
    const v = Boolean(d?.void);
    const inl = Boolean(d?.inline);
    const mv = Boolean(d?.markableVoid);
    return {
      atom: v,
      inline: inl,
      markableVoid: mv,
      readOnly: Boolean(d?.readOnly),
      selectable: d?.selectable !== false,
      void: v,
      voidKind: v
        ? mv
          ? 'markable-inline'
          : inl
            ? 'inline'
            : 'block'
        : undefined,
    };
  };

  const valDoc = (
    doc: unknown,
    opts?: Readonly<Record<string, unknown>>,
    frag = false
  ): DocumentValue => {
    const c = Array.isArray(doc)
      ? { children: doc }
      : U.isObj(doc) && U.isObj(doc.document) && !Array.isArray(doc.children)
        ? doc.document
        : doc;
    if (!U.isPlainObj(c) || !Array.isArray(c.children)) {
      U.failErr('Invalid document: expected "children" array');
    }
    const ps = new Set(
      [opts?.unknown, opts?.unknownElements, explicit?.unknown].map(
        (v) => U.asObject(v)?.elements ?? v
      )
    );
    const allowU = !ps.has('reject') && (ps.has('preserve') || !map.size);
    const sp = opts?.strictParagraph === true;
    const valid = c as unknown as DocumentValue;
    const st: number[] = [];
    const chk = (
      nodes: readonly Descendant[],
      pt: string,
      rk: string | null = null
    ) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (!isElementNode(n)) continue;
        const { children, type } = n;
        const d = map.get(type);
        if (!allowU && (sp || type !== 'paragraph') && !d) {
          const path = [...st, i];
          const hint =
            type === 'p'
              ? ' Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).'
              : type === 'paragraph'
                ? ' Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.'
                : '';
          const msg = `Unknown editor element type "${type}" at [${path}].${hint}`;
          throw new EditorSchemaValidationError(
            `Persisted document does not match current schema: ${msg}`,
            [
              {
                code: 'unknown-element',
                message: msg,
                nodeType: type,
                path,
                root: rk,
              },
            ]
          );
        }
        if (!skipRootCheck && pt === 'root' && d && !allows('root', type)) {
          schemaError(`Root cannot contain "${type}".`);
        }
        if (children.length) {
          st.push(i);
          chk(children, type, rk);
          st.pop();
        }
      }
    };
    chk(valid.children, frag ? 'fragment' : 'root');
    if (U.isObj(valid.roots)) {
      for (const [k, v] of entries(valid.roots)) {
        assertValidRootKey(k);
        if (Array.isArray(v)) chk(v, 'root', k);
      }
    }
    return valid;
  };

  const els = freeze(
    map.has('paragraph') ? [...map.keys()] : ['paragraph', ...map.keys()]
  );
  const vocab = freeze({
    elements: els,
    groups: freeze(
      fromEntries([...groups].map(([k, v]) => [k, freeze([...v])]))
    ),
    nodes: map,
  });
  const named = isNamedSchemaConfig(explicit);
  let fp = U.nonEmptyString(explicit?.fingerprint);
  if (!fp) {
    const base = computeSchemaFingerprint(els, explicit);
    const objs = [...map.values()]
      .filter((d) => d.object === true)
      .map((d) => d.type)
      .sort();
    fp = objs.length ? fnv1a64SchemaHex(`${base}|obj:${objs}`) : base;
  }
  const idVal: SchemaIdentity = freeze(
    named
      ? {
          fingerprint: fp,
          id: explicit.id,
          kind: 'named',
          version: schemaVersion(explicit),
        }
      : {
          elements: els,
          fingerprint: fp,
          id: 'default',
          kind: 'derived',
          version: 1,
        }
  );
  const identity: CompiledSchemaIdentity = Object.assign(() => idVal, idVal);
  const info = new Map<string, Record<string, unknown>>();
  const defP = () => ({ children: [{ text: '' }], type: 'paragraph' });

  const schema: CompiledSchema = {
    allowsElementType: allows,
    assertDocument: valDoc,
    assertFragment: (n) => {
      valDoc(n, undefined, true);
    },
    canInsert: allows,
    canPlace: (nodes, o) => {
      const pt = resolveTypeName(o?.parentType ?? o?.parent);
      return (
        !pt ||
        U.asArr(nodes).every((x) => {
          if (isTextNode(x)) return true;
          const ct = resolveTypeName(x);
          return !(ct || U.isString(x)) || allows(pt, ct ?? '');
        })
      );
    },
    canWrap: (w, c) => {
      const wt = resolveTypeName(w);
      return Boolean(
        wt &&
        !isVd(wt) &&
        (c === undefined
          ? !isInl(wt)
          : U.asArr(c).every((x) => {
              const ct = resolveTypeName(x);
              return !ct || allows(wt, ct);
            }))
      );
    },
    create: (x, p = {}) => {
      const t = rKey(x);
      if (!t || (!map.has(t) && t !== 'paragraph')) {
        schemaError('Unknown element type');
      }
      return { ...p, children: [{ text: '' }], type: t };
    },
    createDefaultChild: (pt) => {
      const p = resolveTypeName(pt);
      return !p || p === 'root' ? defP() : { text: '' };
    },
    element: (x) => {
      const t = rKey(x);
      const d = t ? map.get(t) : undefined;
      return t && d
        ? U.getOrInit(info, t, () =>
            freeze({
              ...d,
              behavior: beh(t),
              content: freeze({
                allowedElementTypes: freeze(
                  [...map.keys()].filter((k) => allows(t, k))
                ),
                allowsText: !isBlkC(t),
              }),
              groups: freeze(byType.get(t) ?? []),
            })
          )
        : undefined;
    },
    getElementBehavior: beh,
    getElementContentRoots: ((x: ElementNode | string) =>
      U.isObj(x) && U.isObj(x.childRoots)
        ? fromEntries(entries(x.childRoots).filter(([, v]) => v !== undefined))
        : {}) as CompiledSchema['getElementContentRoots'],
    getElementSlicePolicy: (x) => {
      const s = dOf(x)?.slice;
      const pc = Boolean(s?.preserveContext);
      return {
        endMatter: Boolean(s?.endMatter),
        plainText: Boolean(s?.plainText),
        preserveContext: pc,
        replaceWhenCovered: s?.replaceWhenCovered ?? !pc,
      };
    },
    getVocabulary: () => vocab,
    hasPropertyDefaults: false,
    hasPropertyValidators: false,
    identity,
    ...(hasInl && inlRep && { inlineRepair: inlRep }),
    isBlock: (x) => !isInl(x),
    isBlockContent: isBlkC,
    isElementTypeInGroup: (t, g) => groups.get(g)?.has(t) ?? false,
    isInline: isInl,
    isObject: (x) => dOf(x)?.object === true,
    isVoid: isVd,
    nodes: map,
    property: () => undefined,
    ...(explicit?.unknown !== undefined && { unknown: explicit.unknown }),
    validateNodeProps: () => true,
  };

  return {
    aliases,
    schema,
    ...(explicit !== undefined && { schemaConfig: explicit }),
    ...(named && {
      validateCommitSteps: (_a, steps, origin, hist, rem) => {
        if (rem || origin === 'migrations:load' || hist) return null;
        for (const s of steps) {
          if (s.kind !== 'spliceChildren' || !s.insert.length) continue;
          const bad = findElement(s.insert, ({ type }) =>
            type === 'paragraph' || type === 'p' || map.has(type) ? null : type
          );
          if (bad !== null) {
            return new Error(
              `Undeclared element type "${bad}" is not permitted in named schema "${idVal.id}".`
            );
          }
        }
        return null;
      },
    }),
  };
}
