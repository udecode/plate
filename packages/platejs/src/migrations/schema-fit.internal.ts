import type { ElementNode } from '../core';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isNodeSelection,
  isRange,
  isSafeObjectKey,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  pathEquals,
  type Point,
  type Range,
  hasSameLeafMarks,
  visitElements,
  type Selection,
  selectionRoot,
} from './detached.internal';
import { fnv1a64, isPlainRecord, rootChildrenOf } from './envelope.internal';
import {
  collectAncestorTypes,
  isValidProperty,
  matchPropertyKey,
  matchesTarget,
  validateProperty,
  type MigrationSchema,
  type ModelBinding,
  type PropertyQuery,
  type PropertyRule,
  type RecordSetRule,
  type SchemaIndex,
} from './schema-builtins.internal';

export const assertUniqueElementIds = (value: DocumentValue): void => {
  const seen = new Map<string, string>();
  visitElements(value, (n, root, p) => {
    if (typeof n.id !== 'string' || !n.id) return;
    const loc = `${root}:[${p}]`;
    const prev = seen.get(n.id);
    if (prev) {
      throw new Error(`Duplicate element ID "${n.id}" at ${prev} and ${loc}.`);
    }

    seen.set(n.id, loc);
  });
};

const pruneRecords = (
  records: DocumentValue['records'],
  sets: ReadonlyMap<string, RecordSetRule>
) => {
  if (!records) return { pruned: false, records };
  let pruned = false;
  const out: Record<
    string,
    Record<string, Readonly<Record<string, unknown>>>
  > = {};
  for (const [name, entries] of Object.entries(records)) {
    const nb = sets.get(name)?.namedBy;
    if (!nb) {
      out[name] = entries;
      continue;
    }
    const kept = new Set<string>();
    for (const rec of Object.values(records[nb.set] ?? {})) {
      for (const n of nb.names(rec)) kept.add(n);
    }
    const all = Object.entries(entries);
    const retained = all.filter(([id]) => kept.has(id));
    if (retained.length !== all.length) pruned = true;
    out[name] = Object.fromEntries(retained);
  }
  return pruned ? { pruned: true, records: out } : { pruned: false, records };
};

export const createSchemaRuntime = (
  index: SchemaIndex,
  hasAuthored: boolean,
  modelBindings: ReadonlyMap<string, ModelBinding>
): MigrationSchema => {
  const {
    elementProperties,
    elements,
    recordSets,
    schemaConfig,
    schemaIdentity,
    textProperties,
    unknownPolicy,
  } = index;
  const typeOf = (v: ElementNode | string) =>
    typeof v === 'string' ? v : v.type;
  const isInline = (v: ElementNode | string) =>
    elements.get(typeOf(v))?.behavior.inline === true;
  const isVoid = (v: ElementNode | string) =>
    elements.get(typeOf(v))?.behavior.void === true;
  const isOpaqueUnknownElement = (el: ElementNode) => !elements.has(el.type);
  const queryProperty = (q: PropertyQuery): PropertyRule | null => {
    const list = q.placement === 'text' ? textProperties : elementProperties;
    const el = q.type ? elements.get(q.type) : undefined;
    const groups = el?.groups ?? new Set(['element']);
    const noMarks =
      q.placement === 'text' && el?.behavior.contentMarks === false;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const p = list[i];
      if (!matchPropertyKey(p.key, q.key)) continue;
      if (noMarks && p.role !== 'metadata' && p.target === null) continue;
      if (
        matchesTarget(
          p.target,
          q.type,
          groups,
          q.ancestors ?? [],
          q.root ?? null,
          elements
        )
      ) {
        return p;
      }
    }
    return null;
  };
  function property(q: PropertyQuery): PropertyRule | null;
  function property(name: string): boolean;
  function property(q: PropertyQuery | string): PropertyRule | null | boolean {
    return typeof q === 'string'
      ? isSafeObjectKey(q) && q !== 'children' && q !== 'text'
      : queryProperty(q);
  }

  const assertTextProperties: MigrationSchema['assertTextProperties'] = (
    marks,
    [type, ...ancestors],
    root,
    leaf = false
  ) => {
    for (const [key, value] of Object.entries(marks)) {
      if (leaf && key === 'text') continue;
      const rule = queryProperty({
        ancestors,
        key,
        placement: 'text',
        root,
        type,
      });
      if (rule) validateProperty(rule, value, key, 'text');
      else if (unknownPolicy === 'reject') {
        throw new Error(
          `Unknown text property "${key}" in closed editor schema.`
        );
      }
    }
  };

  const assertDocument = (doc: DocumentValue): DocumentValue => {
    if (isPlainRecord(doc.meta) && Object.hasOwn(doc.meta, '__proto__')) {
      throw new Error('Document metadata cannot hold the key "__proto__".');
    }

    if (isPlainRecord(doc.roots)) {
      let ok: Set<string> | null = null;
      if (unknownPolicy === 'reject') {
        ok = new Set<string>();
        visitElements(doc, (n) => {
          const def = elements.get(n.type);
          const cr = (n as Record<string, unknown>).childRoots;
          if (!def || !isPlainRecord(cr)) return;
          for (const [slot, rk] of Object.entries(cr)) {
            if (
              typeof rk === 'string' &&
              Object.hasOwn(def.contentRoots, slot)
            ) {
              ok?.add(rk);
            }
          }
        });
      }
      for (const rk of Object.keys(doc.roots)) {
        if (!rk || !isSafeObjectKey(rk)) {
          throw new Error(`Invalid document root key ${rk}.`);
        }

        if (ok && !ok.has(rk)) {
          throw new Error(`Undeclared editor root "${rk}".`);
        }
      }
    }
    const uniq = new Map<string, Set<unknown>>();
    const check = (
      nodes: readonly Descendant[],
      anc: readonly string[],
      root: string | null
    ) => {
      for (const node of nodes) {
        if (isTextNode(node)) {
          assertTextProperties(node, anc, root, true);
          continue;
        }
        if (!isElementNode(node)) throw new Error('Invalid document node.');
        const def = elements.get(node.type);
        if (!def && unknownPolicy === 'reject') {
          throw new Error(`Unknown element type "${node.type}".`);
        }

        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' || k === 'children' || k === 'id') continue;
          if (
            k === 'childRoots' &&
            def &&
            Object.keys(def.contentRoots).length > 0
          ) {
            continue;
          }

          const p = queryProperty({
            ancestors: anc,
            key: k,
            placement: 'element',
            root,
            type: node.type,
          });
          if (p) {
            validateProperty(p, v, k, 'element');
            if (p.unique) {
              let seen = uniq.get(p.id);
              if (!seen) {
                seen = new Set();
                uniq.set(p.id, seen);
              }
              if (seen.has(v)) {
                const desc =
                  typeof v === 'string' ||
                  typeof v === 'number' ||
                  typeof v === 'boolean'
                    ? String(v)
                    : JSON.stringify(v);
                throw new Error(
                  `Duplicate unique element property "${k}" value "${desc}".`
                );
              }
              seen.add(v);
            }
          } else if (unknownPolicy === 'reject') {
            throw new Error(
              `Unknown element property "${k}" on "${node.type}".`
            );
          }
        }
        if (def) {
          for (const p of elementProperties) {
            if (
              p.value.required &&
              typeof p.key === 'string' &&
              !Object.hasOwn(node, p.key) &&
              matchesTarget(
                p.target,
                node.type,
                def.groups,
                anc,
                root,
                elements
              )
            ) {
              throw new Error(
                `Missing required element property "${p.key}" on "${node.type}".`
              );
            }
          }
        }
        check(node.children, [node.type, ...anc], root);
      }
    };
    check(doc.children, [], null);
    for (const [rk, rc] of Object.entries(doc.roots ?? {})) check(rc, [], rk);
    return doc;
  };

  const tType = elements.has('table') ? 'table' : undefined;
  const rType = elements.has('tableRow') ? 'tableRow' : undefined;
  const cType = elements.has('tableCell') ? 'tableCell' : undefined;

  const fit: MigrationSchema['fitDocumentAndMapPositions'] = (
    doc,
    opts = {}
  ) => {
    const rCfg = isPlainRecord(schemaConfig?.root) ? schemaConfig.root : null;
    const defBlk =
      Array.isArray(rCfg?.types) && typeof rCfg.types[0] === 'string'
        ? rCfg.types[0]
        : 'paragraph';
    const rootMin =
      typeof rCfg?.min === 'number' && rCfg.min > 0 ? rCfg.min : 1;
    let ensureId = (el: ElementNode) => el;
    if ((opts.elementIds ?? 'fill') === 'mint') {
      const used = new Set<string>();
      visitElements(doc, (n) => {
        if (typeof n.id === 'string' && n.id) used.add(n.id);
      });
      const pre = fnv1a64(
        `${schemaIdentity.id ?? 'doc'}:${schemaIdentity.version ?? 1}:${doc.children.length}`
      )
        .toString(36)
        .padStart(8, '0');
      let seq = 0;
      ensureId = (el: ElementNode) => {
        const raw = (el as Record<string, unknown>).id;
        if (typeof raw === 'string' && raw && !/^fill\.\d+$/.test(raw)) {
          return el;
        }

        let id = `${pre}.${seq}`;
        while (used.has(id)) {
          seq += 1;
          id = `${pre}.${seq}`;
        }
        used.add(id);
        seq += 1;
        return { ...el, id };
      };
    }

    const leafMap = new Map<
      string,
      Readonly<{ offsetDelta: number; path: Path }>
    >();
    const elemMap = new Map<string, Path>();
    const pk = (r: string, p: Path) => `${r}:${p.join('.')}`;

    const normInline = (
      items: ReadonlyArray<Readonly<{ fp: Path; node: Descendant }>>,
      toP: Path,
      root: string,
      anc: readonly string[]
    ): Descendant[] => {
      if (!items.length) return [{ text: '' }];
      const out: Descendant[] = [];
      for (const { fp, node } of items) {
        const prev = out.at(-1);
        if (isTextNode(node)) {
          if (
            prev &&
            isTextNode(prev) &&
            hasSameLeafMarks(prev, node, undefined, false)
          ) {
            out[out.length - 1] = { ...prev, text: prev.text + node.text };
            leafMap.set(pk(root, fp), {
              offsetDelta: prev.text.length,
              path: [...toP, out.length - 1],
            });
            continue;
          }
          const tp = [...toP, out.length];
          if (!pathEquals(fp, tp)) {
            leafMap.set(pk(root, fp), { offsetDelta: 0, path: tp });
          }
          out.push(node);
          continue;
        }
        if (!prev || !isTextNode(prev)) {
          out.push({ text: '' });
        }
        out.push(fitEl(node, fp, [...toP, out.length], root, anc));
      }
      const last = out.at(-1);
      if (last !== undefined && !isTextNode(last)) {
        out.push({ text: '' });
      }
      return out;
    };

    const fitEl = (
      el: ElementNode,
      fp: Path,
      tp: Path,
      root: string,
      anc: readonly string[]
    ): ElementNode => {
      const def = elements.get(el.type);
      const cAnc = [el.type, ...anc];
      const inlOnly = el.children.every(
        (c) => isTextNode(c) || (isElementNode(c) && isInline(c))
      );
      const blocks =
        def !== undefined &&
        !def.behavior.void &&
        !def.behavior.inline &&
        !def.content.allowsText;
      const dDef = def?.content.default;
      const inline =
        !blocks && (def?.content.allowsText || inlOnly || !el.children.length);
      const wrap =
        blocks && dDef && typeof dDef === 'object' ? dDef.type : defBlk;
      const kids = inline
        ? normInline(
            el.children.map((node, i) => ({ fp: [...fp, i], node })),
            tp,
            root,
            cAnc
          )
        : fitBlocks(
            el.children,
            fp,
            tp,
            root,
            cAnc,
            wrap,
            blocks ? def.content.min : 0
          );
      let cur: ElementNode =
        kids === el.children ? el : { ...el, children: kids };
      if (def) {
        let patched: Record<string, unknown> | null = null;
        const rk = root === MAIN_ROOT_KEY ? null : root;
        for (const p of elementProperties) {
          if (
            typeof p.key === 'string' &&
            p.value.omitDefault !== true &&
            Object.hasOwn(p.value, 'default') &&
            p.value.default !== undefined &&
            !Object.hasOwn(cur, p.key) &&
            matchesTarget(p.target, cur.type, def.groups, anc, rk, elements)
          ) {
            patched ??= { ...cur };
            patched[p.key] = p.value.default;
          }
        }
        if (patched) cur = patched as ElementNode;
      }
      if (!pathEquals(fp, tp)) elemMap.set(pk(root, fp), tp);
      return ensureId(cur);
    };

    const fitBlock = (
      n: ElementNode,
      fp: Path,
      tp: Path,
      root: string,
      anc: readonly string[]
    ): ElementNode => {
      if (
        !anc.length &&
        tType &&
        rType &&
        (n.type === cType || n.type === rType)
      ) {
        const row =
          n.type === rType
            ? fitEl(n, fp, [...tp, 0], root, [tType])
            : ensureId({
                type: rType,
                children: [fitEl(n, fp, [...tp, 0, 0], root, [rType, tType])],
              });
        return ensureId({ children: [row], type: tType });
      }
      return fitEl(n, fp, tp, root, anc);
    };

    const fitBlocks = (
      nodes: readonly Descendant[],
      fromP: Path,
      toP: Path,
      root: string,
      anc: readonly string[],
      wrapT: string,
      min: number
    ): Descendant[] => {
      const out: Descendant[] = [];
      let pend: Array<{ fp: Path; node: Descendant }> = [];
      const flush = () => {
        if (!pend.length) return;
        const kids = normInline(pend, [...toP, out.length], root, [
          wrapT,
          ...anc,
        ]);
        out.push(ensureId({ children: kids, type: wrapT }));
        pend = [];
      };
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (isTextNode(n) || (isElementNode(n) && isInline(n))) {
          pend.push({ fp: [...fromP, i], node: n });
          continue;
        }
        flush();
        const fp = [...fromP, i];
        const tp = [...toP, out.length];
        out.push(fitBlock(n, fp, tp, root, anc));
      }
      flush();
      while (out.length < min) {
        out.push(ensureId({ children: [{ text: '' }], type: wrapT }));
      }
      return out;
    };

    const fitRoot = (nodes: readonly Descendant[], root: string, min = 0) =>
      fitBlocks(nodes, [], [], root, [], defBlk, min);
    const nextChildren = fitRoot(doc.children, MAIN_ROOT_KEY, rootMin);
    const nextRoots =
      doc.roots &&
      Object.fromEntries(
        Object.entries(doc.roots).map(([rk, rc]) => [rk, fitRoot(rc, rk)])
      );
    const pruned = pruneRecords(doc.records, recordSets);
    const fittedDoc: DocumentValue = {
      children: nextChildren,
      ...(doc.meta !== undefined ? { meta: doc.meta } : {}),
      ...(pruned.records !== undefined
        ? { records: pruned.records as DocumentValue['records'] }
        : {}),
      ...(nextRoots !== undefined ? { roots: nextRoots } : {}),
    };
    assertDocument(fittedDoc);

    const mapPt = (pt: Point): Point => {
      const hit = leafMap.get(pk(pt.root ?? MAIN_ROOT_KEY, pt.path));
      return hit
        ? {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: pt.offset + hit.offsetDelta,
            path: [...hit.path],
          }
        : pt;
    };
    const ranges: Array<Range | null> = (opts.ranges ?? []).map((r) => ({
      anchor: mapPt(r.anchor),
      focus: mapPt(r.focus),
    }));
    let selection: NonNullable<Selection> | undefined;
    if (opts.selection) {
      const sel = opts.selection;
      if (isRange(sel)) {
        selection = {
          ...sel,
          anchor: mapPt(sel.anchor),
          focus: mapPt(sel.focus),
        };
      } else if (isNodeSelection(sel)) {
        const root = selectionRoot(sel) ?? MAIN_ROOT_KEY;
        const mapN = (p: Path) => elemMap.get(pk(root, p)) ?? p;
        selection = {
          ...sel,
          ...(sel.anchorPath !== undefined
            ? { anchorPath: mapN(sel.anchorPath) }
            : {}),
          ...(sel.focusPath !== undefined
            ? { focusPath: mapN(sel.focusPath) }
            : {}),
          paths: sel.paths.map(mapN),
        };
      } else selection = sel;
    }
    return {
      document: fittedDoc,
      ranges,
      lossy: pruned.pruned,
      ...(selection !== undefined ? { selection } : {}),
    };
  };

  return {
    assertDocument,
    declaresText: (key) =>
      textProperties.some((p) => matchPropertyKey(p.key, key)),
    element: (type) => elements.get(type),
    fitDocument: (doc, opts) => fit(doc, opts ?? {}).document,
    fitDocumentAndMapPositions: fit,
    hasAuthored,
    identity: () => schemaIdentity,
    isInline,
    isOpaqueUnknownElement,
    isVoid,
    landTextPropertiesAt: (marks, at) => {
      const [pt, ...rest] = collectAncestorTypes(
        rootChildrenOf(at.value, at.root) ?? [],
        at.path
      );
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(marks)) {
        const p = queryProperty({
          ancestors: rest,
          key: k,
          placement: 'text',
          root: at.root === MAIN_ROOT_KEY ? null : at.root,
          type: pt,
        });
        if (!p) {
          if (!textProperties.some((c) => matchPropertyKey(c.key, k))) {
            out[k] = v;
          }
        } else if (isValidProperty(p, v)) out[k] = v;
      }
      return Object.freeze(out);
    },
    modelBindings,
    property,
    assertTextProperties,
  };
};
