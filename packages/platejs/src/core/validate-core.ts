import { getOwn } from './clone';
import { getDocRootNodes, nextSiblingPath } from './commit-pipeline';
import {
  parseContentExpression,
  type ParsedContentRule,
} from './content-expression';
import type { SchemaContribution } from './facets';
import * as U from './plugin-utils';
import { words } from './render-values';
import {
  assertValidRootKey,
  type CompiledSchema,
  type CompiledSchemaIdentity,
  computeSchemaFingerprint,
  contentExpression,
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
import { getNodeAtDoc } from './steps';
import type { Descendant, DocumentValue, ElementNode, Path } from './types';
import { isElementNode, isTextNode } from './types';

const { entries, freeze, fromEntries, keys } = Object;
const STRUCTURAL =
  /*#__PURE__*/
  words('column summary tableCell tableHeader tableRow td th tr');

const probeDsl = (v: unknown): SchemaDslHook | undefined => {
  if (!U.isObj(v)) return undefined;
  const h = (v as Record<PropertyKey, unknown>)[SCHEMA_DSL_HOOK] as
    | SchemaDslHook
    | undefined;
  if (h) return h;
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = probeDsl(x);
      if (s) return s;
    }
  }
  return undefined;
};

const pVal = (r: Record<string, unknown>) =>
  r.placement === 'element' || r.placement === 'text'
    ? (U.asObject(r.value) ?? r)
    : r;

const exprRule = (raw: unknown): ParsedContentRule | null => {
  const e = U.isString(raw)
    ? raw
    : U.isObj(raw) && !U.asArr(raw.prefix).length
      ? contentExpression(U.asObject(raw.allowed) ?? raw)
      : undefined;
  return e === undefined ? null : parseContentExpression(e);
};

function checkVal(raw: unknown, v: unknown): boolean {
  if (!U.isObj(raw)) return true;
  const d = pVal(raw);
  const o = U.asObject(d.opts) ?? d;
  if (v === undefined) return !(o.required === true || d.required === true);
  const k = d.kind;
  if (
    (k === 'string' && !U.isString(v)) ||
    (k === 'number' && !Number.isFinite(v)) ||
    (k === 'boolean' && typeof v !== 'boolean') ||
    (k === 'array' && !Array.isArray(v)) ||
    (k === 'object' && !U.isPlainObj(v)) ||
    (k === 'enum' && Array.isArray(d.values) && !d.values.includes(v))
  ) {
    return false;
  }
  const fn = U.isFunction(d.opts)
    ? d.opts
    : U.isFunction(o.validate)
      ? o.validate
      : U.isFunction(d.validate)
        ? d.validate
        : undefined;
  return !fn || Boolean(fn(v));
}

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
    probeDsl(items) ??
    (explicit &&
      probeDsl([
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
  const rules = new Map<string, ParsedContentRule>();
  const props = new Map<string, Readonly<Record<string, unknown>>>();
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
    inlRep ??= (
      it as unknown as Record<PropertyKey, InlineRepairHooks | undefined>
    )[INLINE_REPAIR_HOOKS];
    if (it.kind !== 'node') continue;
    const d = it.node;
    const pk = it.pluginKey ?? d.type;
    const prev = owners.get(d.type);
    if (prev !== undefined && prev !== pk) {
      U.failErr(`Duplicate node type "${d.type}" ("${prev}" / "${pk}")`);
    }
    owners.set(d.type, pk);
    aliases.set(pk, d.type);
    map.set(d.type, d);
    const isSt =
      d.blockContent === false ||
      (d.blockContent !== true && STRUCTURAL.has(d.type));
    if (isSt) struct.add(d.type);
    if (d.inline === true) {
      hasInl = true;
      addG('inline', d.type);
    } else {
      addG('block', d.type);
      if (!isSt) addG('core:block-content', d.type);
      if (d.void !== true && !d.content) addG('textBlock', d.type);
    }
    for (const g of [
      ...(U.isString(d.group) ? d.group.split(/\s+/) : []),
      ...U.asArr(d.groups),
    ]) {
      if (U.isString(g) && g) addG(g, d.type);
    }
    if (
      U.isString(d.content) ||
      d.contentMin !== undefined ||
      d.contentMax !== undefined
    ) {
      const r = parseContentExpression(d.content ?? 'block inline');
      rules.set(d.type, {
        ...r,
        max: d.contentMax ?? r.max,
        min: d.contentMin ?? r.min,
      });
      if (
        !d.inline &&
        !d.void &&
        (r.allowText || r.allowInline) &&
        !r.allowBlocks &&
        !r.explicitTokens.size
      ) {
        addG('textBlock', d.type);
      }
    }
    if (d.properties && keys(d.properties).length) {
      props.set(d.type, d.properties);
    }
  }
  if (!map.has('paragraph')) {
    for (const g of ['block', 'core:block-content', 'textBlock']) {
      addG(g, 'paragraph');
    }
  }

  const tOf = (x: ElementNode | string) => (U.isString(x) ? x : x.type);
  const isInl = (x: ElementNode | string) => map.get(tOf(x))?.inline === true;
  const isVd = (x: ElementNode | string) => map.get(tOf(x))?.void === true;

  const matchR = (r: ParsedContentRule, t: string): boolean => {
    if (t === 'text') return r.allowText;
    const d = map.get(t);
    const inl = d?.inline === true;
    return (
      r.explicitTokens.has(t) ||
      (r.allowBlocks && !inl && !struct.has(t)) ||
      (r.allowInline && inl) ||
      Boolean(d?.group?.split(/\s+/).some((g) => r.explicitTokens.has(g)))
    );
  };

  const rootRule = exprRule(explicit?.root);
  const allows = (p: string, c: string): boolean => {
    if (p === 'root') return rootRule ? matchR(rootRule, c) : !struct.has(c);
    const d = map.get(p);
    if (!d) return true;
    if (d.void === true || d.excludedChildren?.includes(c)) return false;
    if (d.contentPrefix?.some((s) => s.type === c)) return true;
    const r = rules.get(p);
    return !r || matchR(r, c);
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
    const d = map.get(tOf(x));
    const v = d?.void === true;
    const inl = d?.inline === true;
    const mv = d?.markableVoid === true;
    return {
      atom: v,
      inline: inl,
      markableVoid: mv,
      readOnly: d?.readOnly === true,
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

  const isBlkC = (x?: ElementNode | string): boolean => {
    if (x === undefined) return true;
    const t = tOf(x);
    const d = map.get(t);
    if (!d) return true;
    if (d.blockContent === false || d.void === true) return false;
    const r = rules.get(t);
    return !r
      ? !isInl(t)
      : r.allowBlocks ||
          [...r.explicitTokens].some((tok) => {
            const e = map.get(tok);
            return e ? e.inline !== true : tok !== 'inline';
          });
  };

  const defChildT = (p: string): string | null => {
    const d = map.get(p);
    if (d?.defaultChild === 'text') return null;
    let t = d?.defaultChild;
    if (!t) {
      const r = rules.get(p);
      if (!r || (r.allowText && !r.allowBlocks)) return null;
      const tok = r.firstConcreteToken;
      if (tok) t = groups.get(tok)?.values().next().value ?? tok;
    }
    return t || 'paragraph';
  };

  const mkEl = (
    t: string,
    p: Readonly<Record<string, unknown>>,
    anc: readonly string[]
  ): ElementNode => {
    if (anc.includes(t)) schemaError(`Recursive default child "${t}".`);
    const nx = [...anc, t];
    const ch: Descendant[] = (map.get(t)?.contentPrefix ?? []).map((s) =>
      mkEl(s.type, s.properties, nx)
    );
    for (
      let i = 0, m = rules.get(t)?.min ?? (ch.length ? 0 : 1);
      i < m;
      i += 1
    ) {
      const ct = defChildT(t);
      ch.push(ct ? mkEl(ct, {}, nx) : { text: '' });
    }
    return { ...p, children: ch, type: t };
  };

  const hasPV = props.size > 0;
  const valProps = (
    n: ElementNode,
    rep?: (p: string, kind?: string) => void
  ): boolean => {
    const pm = props.get(n.type);
    if (!pm) return true;
    for (const [k, d] of entries(pm)) {
      if (!checkVal(d, getOwn(n, k))) {
        rep?.(k, U.isObj(d) ? U.asString(pVal(d).kind) : undefined);
        return false;
      }
    }
    return true;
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
    const pol = (v: unknown) => U.asObject(v)?.elements ?? v;
    const up = pol(explicit?.unknown);
    const allowU =
      opts?.unknown !== 'reject' &&
      opts?.unknownElements !== 'reject' &&
      up !== 'reject' &&
      (up === 'preserve' ||
        pol(opts?.unknown) === 'preserve' ||
        opts?.unknownElements === 'preserve' ||
        !map.size);
    const sp = opts?.strictParagraph === true;
    const valid = c as unknown as DocumentValue;
    const st: number[] = [];
    const chk = (
      nodes: readonly Descendant[],
      pt: string,
      rk: string | null = null
    ): void => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (!isElementNode(n)) continue;
        const { children, type } = n;
        const d = map.get(type);
        if (!allowU && (sp || type !== 'paragraph') && !d) {
          const path = [...st, i];
          const msg = `Unknown editor element type "${type}" at [${path.join(',')}].`;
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
        if (hasPV) {
          valProps(n, (p, k) =>
            schemaError(
              `Editor element property "${p}" fails custom property validation.${k ? ` Expected ${k}.` : ''}`
            )
          );
        }
        const pre = d?.contentPrefix ?? [];
        const r = rules.get(type);
        const min = pre.length + (r?.min ?? 0);
        if (children.length < min) {
          schemaError(`"${type}" requires at least ${min} children.`);
        }
        if (r?.max !== undefined && children.length > pre.length + r.max) {
          schemaError(
            `"${type}" allows at most ${pre.length + r.max} children.`
          );
        }
        const ex = d?.excludedChildren;
        if (
          frag ||
          d?.slice?.plainText ||
          pre.length ||
          ex ||
          d?.contentMin !== undefined
        ) {
          for (let j = 0; j < children.length; j += 1) {
            const ch = children[j];
            const ct = isElementNode(ch) ? ch.type : 'text';
            const isEx = ex?.includes(ct);
            if (
              allowU &&
              (d?.contentMin === undefined || r?.allowInline) &&
              j >= pre.length &&
              !isEx &&
              isElementNode(ch) &&
              !map.has(ct)
            ) {
              continue;
            }
            const sl = pre[j];
            if (sl ? sl.type !== ct : isEx || (r && !matchR(r, ct))) {
              schemaError(`"${type}" cannot contain "${ct}" at ${j}.`);
            }
          }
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

  const vocab = freeze({
    elements: freeze(
      map.has('paragraph') ? [...map.keys()] : ['paragraph', ...map.keys()]
    ),
    groups: freeze(
      fromEntries([...groups].map(([k, v]) => [k, freeze([...v])]))
    ),
    nodes: map,
  });
  const named = isNamedSchemaConfig(explicit);
  let fp = U.nonEmptyString(explicit?.fingerprint);
  if (!fp) {
    const base = computeSchemaFingerprint(vocab.elements, explicit);
    const objs = [...map.values()]
      .filter((d) => d.object === true)
      .map((d) => d.type)
      .sort();
    fp = objs.length ? fnv1a64SchemaHex(`${base}|obj:${objs.join(',')}`) : base;
  }
  const idVal: SchemaIdentity = freeze(
    named
      ? {
          fingerprint: fp,
          id: explicit.id,
          kind: 'named' as const,
          version: schemaVersion(explicit),
        }
      : {
          elements: vocab.elements,
          fingerprint: fp,
          id: 'default',
          kind: 'derived' as const,
          version: 1,
        }
  );
  const identity: CompiledSchemaIdentity = Object.assign(() => idVal, idVal);
  const info = new Map<string, Record<string, unknown>>();

  const schema: CompiledSchema = {
    allowsElementType: allows,
    assertDocument: valDoc,
    assertFragment: (n) => {
      valDoc(n, undefined, true);
    },
    canInsert: allows,
    canPlace: (nodes, o) => {
      const pt = resolveTypeName(o?.parentType ?? o?.parent);
      if (!pt) return true;
      const list = U.asArr(nodes);
      const r = rules.get(pt);
      const par = isElementNode(o?.parent) ? o.parent : null;
      if (r && par) {
        const len = par.children.length;
        const nx = len - (o?.replace ? 1 : 0) + list.length;
        if (
          (r.max !== undefined && nx > r.max) ||
          (r.min !== undefined && nx < len && nx < r.min)
        ) {
          return false;
        }
      }
      return list.every((x) => {
        if (isTextNode(x)) return !r || r.allowText || r.allowInline;
        const ct = resolveTypeName(x);
        return !(ct || U.isString(x)) || allows(pt, ct ?? '');
      });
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
      return mkEl(t, p, []);
    },
    createDefaultChild: (pt) => {
      const p = resolveTypeName(pt);
      const ct = !p || p === 'root' ? 'paragraph' : defChildT(p);
      if (!ct) return { text: '' };
      if (p && p !== 'root' && map.has(ct) && ct !== p) {
        try {
          return mkEl(ct, {}, [p]);
        } catch {
          // Fall back to an empty element when default-child expansion recurses.
        }
      }
      return { children: [{ text: '' }], type: ct };
    },
    element: (x) => {
      const t = rKey(x);
      const d = t ? map.get(t) : undefined;
      if (!t || !d) return undefined;
      return U.getOrInit(info, t, () =>
        freeze({
          ...d,
          behavior: beh(t),
          content: freeze({
            allowedElementTypes: freeze([
              ...(d.defaultChild === 'paragraph' && !map.has('paragraph')
                ? ['paragraph']
                : []),
              ...[...map.keys()].filter((k) => allows(t, k)),
            ]),
            allowsText: rules.get(t)?.allowText ?? !isBlkC(t),
            ...(d.defaultChild && { default: { type: d.defaultChild } }),
            ...(d.content !== undefined && { expression: d.content }),
            ...(d.contentMax !== undefined && { max: d.contentMax }),
            ...(d.contentMin !== undefined && { min: d.contentMin }),
          }),
          groups: freeze(byType.get(t) ?? []),
        })
      );
    },
    getElementBehavior: beh,
    getElementContentRoots: ((x: ElementNode | string) => {
      const cr = map.get(tOf(x))?.contentRoots;
      const out: Record<string, unknown> = Array.isArray(cr)
        ? fromEntries(cr.map((s) => [s, s]))
        : U.isObj(cr)
          ? { ...cr }
          : {};
      if (U.isObj(x) && U.isObj(x.childRoots)) {
        for (const [k, v] of entries(x.childRoots)) {
          if (v !== undefined) out[k] = v;
        }
      }
      return out;
    }) as CompiledSchema['getElementContentRoots'],
    getElementSlicePolicy: (x) => {
      const s = map.get(tOf(x))?.slice;
      const pc = s?.preserveContext === true;
      return {
        endMatter: s?.endMatter === true,
        plainText: s?.plainText === true,
        preserveContext: pc,
        replaceWhenCovered: s?.replaceWhenCovered ?? !pc,
      };
    },
    getVocabulary: () => vocab,
    hasPropertyDefaults: false,
    hasPropertyValidators: hasPV,
    identity,
    ...(hasInl && inlRep && { inlineRepair: inlRep }),
    isBlock: (x) => !isInl(x),
    isBlockContent: isBlkC,
    isElementTypeInGroup: (t, g) => groups.get(g)?.has(t) ?? false,
    isInline: isInl,
    isObject: (x) => map.get(tOf(x))?.object === true,
    isVoid: isVd,
    nodes: map,
    property: (q, pn) => {
      if (U.isString(q) && pn !== undefined) return getOwn(props.get(q), pn);
      const k = U.isString(q) ? q : U.nonEmptyString(q?.key);
      if (!k) return undefined;
      if (!U.isString(q) && q?.placement === 'element' && U.isString(q.type)) {
        return getOwn(props.get(q.type), k) ?? null;
      }
      for (const pm of props.values()) {
        const v = getOwn(pm, k);
        if (v !== undefined) return v;
      }
      return undefined;
    },
    ...(explicit?.unknown !== undefined && { unknown: explicit.unknown }),
    validateNodeProps: valProps,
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
    ...(hasPV && {
      validateStepsProps: (steps, after, rep) => {
        const ck = (
          path: Path,
          root: string | undefined,
          sub: boolean
        ): boolean => {
          if (!path.length) {
            return !findElement(getDocRootNodes(after, root), (n) =>
              valProps(n, rep) ? null : n
            );
          }
          const n = getNodeAtDoc(after, path, root);
          return (
            !isElementNode(n) ||
            (valProps(n, rep) &&
              (!sub ||
                !findElement(n.children, (c) => (valProps(c, rep) ? null : c))))
          );
        };
        for (const s of steps) {
          if (s.kind === 'setProps' && !ck(s.path, s.root, false)) return false;
          if (s.kind === 'spliceChildren') {
            for (let j = 0; j < s.insert.length; j += 1) {
              if (!ck([...s.path, s.index + j], s.root, true)) return false;
            }
          }
          if (
            s.kind === 'splitNode' &&
            !ck(nextSiblingPath(s.path), s.root, false)
          ) {
            return false;
          }
          if (s.kind === 'moveNode' && !ck(s.to, s.toRoot, true)) return false;
          if (
            s.kind === 'rootOp' &&
            s.op === 'create' &&
            !ck([], s.root, true)
          ) {
            return false;
          }
        }
        return true;
      },
    }),
  };
}
