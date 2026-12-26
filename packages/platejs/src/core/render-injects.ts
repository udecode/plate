import { isSafeObjectKey } from './clone';
import { editOnly } from './edit-only';
import type {
  DOMElementSpecHint,
  DOMLeafSpecHint,
  InjectFacetEntry,
} from './facets';
import { injectedAnchors } from './injected-anchor';
import { getFacetByName } from './plugin-core';
import type { CompiledPlugins } from './plugin-core';
import { failErr, isFunction, isNumber, isObj, isString } from './plugin-utils';
import type { CompiledSchema } from './schema';
import type { Descendant, ElementNode, Path } from './types';

const joinCls = (a: string, b?: string): string =>
  b ? (a ? `${a} ${b}` : b) : a;
const mergeClassName = (prev: string | undefined, next: string): string =>
  !prev || next === prev || next.startsWith(`${prev} `)
    ? next
    : prev.includes(next)
      ? prev
      : `${prev} ${next}`;

const runSafe = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

/** Visit the props that installed plugins contribute to a rendered element or text leaf. */
export function forEachInjectProp(
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  node: Descendant,
  path: Path,
  isEl: boolean,
  readOnly: boolean | undefined,
  editor: unknown,
  getBaseProps: () => Record<string, unknown>,
  onEntry: (k: string, v: unknown) => void
): void {
  const injects = getFacetByName<readonly InjectFacetEntry[]>(
    plugins,
    'platejs:inject'
  );
  if (!injects?.length) return;
  const eoMap = getFacetByName<
    ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>
  >(plugins, 'platejs:editOnly');
  const elType = isEl ? (node as ElementNode).type : '';
  for (const e of injects) {
    const inj = e.inject;
    if (readOnly && e.pluginKey && editOnly(eoMap, e.pluginKey, 'inject')) {
      continue;
    }
    if (isEl ? inj.isLeaf === true : inj.isElement === true) continue;
    if (inj.isBlock === true && (!isEl || schema.isInline(elType))) continue;
    const tp =
      e.targetPlugins ?? (inj.targetPlugins as readonly string[] | undefined);
    if (Array.isArray(tp) && tp.length && (!isEl || !tp.includes(elType))) {
      continue;
    }
    const cfg = inj.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly styleKey?: string;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!cfg) continue;
    const obj = isObj(cfg) ? cfg : undefined;
    const nk = isString(obj?.nodeKey) ? obj.nodeKey : undefined;
    const nodeValue = nk ? (node as Record<string, unknown>)[nk] : undefined;
    if (nk && nodeValue === undefined) continue;
    const props = getBaseProps();
    const role = isEl ? { element: node } : { leaf: node, text: node };
    const ctx: Record<string, unknown> = {
      ...(editor !== undefined && { editor }),
      ...role,
      node,
      nodeProps: { ...props, ...role, node, path },
      nodeValue,
      ...(e.options && { options: e.options }),
      path,
      props,
      schema,
    };
    const q = obj?.query;
    if (isFunction(q) && !runSafe(() => q(ctx))) continue;
    if (obj?.styleKey && nodeValue != null && !obj.transformProps) {
      onEntry('style', { [obj.styleKey]: nodeValue });
    }
    const fn = isFunction(cfg) ? cfg : obj?.transformProps;
    const extra = isFunction(fn) ? runSafe(() => fn(ctx)) : null;
    if (!isObj(extra) || Array.isArray(extra)) continue;
    for (const [k, v] of Object.entries(extra)) {
      if (v == null || !isSafeObjectKey(k.toLowerCase())) continue;
      if (v === false && k !== 'contentEditable' && k !== 'spellCheck') {
        continue;
      }
      if (/^data-editor-(selected|selection-mode)$/i.test(k)) {
        failErr(`${k} is reserved by the editor`);
      }
      onEntry(k, v === false ? 'false' : v);
    }
  }
}

export function injectProps(
  spec: DOMLeafSpecHint,
  node: Descendant,
  path: Path,
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  editor: unknown,
  readOnly: boolean | undefined,
  leafAttr?: (key: string, value: unknown) => boolean
) {
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let modified = false;
  const isEl = !('text' in node);
  forEachInjectProp(
    plugins,
    schema,
    node,
    path,
    isEl,
    readOnly,
    editor,
    () => ({
      ...spec.attrs,
      ...attrs,
      ...(className && { className }),
      ...((spec.style || style) && { style: { ...spec.style, ...style } }),
    }),
    (k, v) => {
      if (leafAttr && isFunction(v)) {
        leafAttr(k, v);
        modified = true;
        return;
      }
      if (k === 'className' || k === 'class') {
        if (isString(v) && v) {
          className = leafAttr
            ? joinCls(className ?? '', v)
            : mergeClassName(className, v);
          modified = true;
        }
      } else if (k === 'style') {
        if (isString(v)) {
          attrs ??= { ...spec.attrs };
          attrs.style = attrs.style ? `${attrs.style};${v}` : v;
          modified = true;
        } else if (isObj(v) && !Array.isArray(v)) {
          for (const [sk, sv] of Object.entries(v)) {
            if (isSafeObjectKey(sk) && (isString(sv) || isNumber(sv))) {
              (style ??= { ...spec.style })[sk] = sv;
              modified = true;
            }
          }
        }
      } else if (v === true || isString(v) || isNumber(v)) {
        if (leafAttr?.(k, v)) return;
        (attrs ??= { ...spec.attrs })[k] = String(v);
        if (isEl && !leafAttr && k === 'id') {
          if (isString(v) && /^[a-zA-Z]\w{0,31}-[\w-]{1,80}$/.test(v)) {
            injectedAnchors.set(attrs, v);
          } else injectedAnchors.delete(attrs);
        }
        modified = true;
      }
    }
  );
  return { attrs, className, modified, style };
}

/** Applies plugin inject `nodeProps.transformProps` and `wrapNodeChildren` slots to a DOMElementSpecHint safely. */
export function applyInjectsToSpec(
  spec: DOMElementSpecHint,
  el: ElementNode,
  path: Path,
  plugins?: CompiledPlugins,
  schema?: CompiledSchema,
  editor?: unknown,
  readOnly?: boolean
): DOMElementSpecHint {
  if (!plugins || !schema) return spec;
  const wrapSlots = getFacetByName<
    ReadonlyMap<
      string,
      ReadonlyArray<{ readonly component: unknown; readonly pluginKey: string }>
    >
  >(plugins, 'platejs:slot')?.get('wrapNodeChildren');
  const inj = injectProps(spec, el, path, plugins, schema, editor, readOnly);
  let { modified } = inj;
  let wrappers:
    | Array<NonNullable<DOMElementSpecHint['wrappers']>[number]>
    | undefined;
  if (wrapSlots?.length && editor !== undefined) {
    const eoMap = getFacetByName<
      ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>
    >(plugins, 'platejs:editOnly');
    for (let i = wrapSlots.length - 1; i >= 0; i -= 1) {
      const { component, pluginKey } = wrapSlots[i];
      if (readOnly && pluginKey && editOnly(eoMap, pluginKey, 'slots')) {
        continue;
      }
      const fn = (component as { readonly domSpec?: unknown } | undefined)
        ?.domSpec;
      const res = isFunction(fn)
        ? runSafe(() => fn({ editor, element: el, path }))
        : null;
      if (!Array.isArray(res)) continue;
      for (const w of res) {
        if (isObj(w) && isString(w.tag)) {
          (wrappers ??= spec.wrappers ? [...spec.wrappers] : []).push(
            w as unknown as NonNullable<DOMElementSpecHint['wrappers']>[number]
          );
          modified = true;
        }
      }
    }
  }
  return modified
    ? {
        ...spec,
        ...(inj.attrs !== undefined && { attrs: inj.attrs }),
        ...(inj.className !== undefined && { className: inj.className }),
        ...(inj.style !== undefined && { style: inj.style }),
        ...(wrappers !== undefined && { wrappers }),
      }
    : spec;
}

const AUTHORED_RE = /^data-editor-authored-/i;
const SEMANTIC_RE = /^data-(comment|authored|suggestion)(?:-|$)/i;

function injectLeafProps(
  spec: DOMLeafSpecHint,
  leaf: Descendant,
  path: Path,
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  editor: unknown,
  readOnly: boolean | undefined,
  ids: ReadonlySet<string>,
  authored: Record<string, string | undefined>,
  semantic: Record<string, string | undefined>
) {
  let placement: string | undefined;
  const res = injectProps(
    spec,
    leaf,
    path,
    plugins,
    schema,
    editor,
    readOnly,
    (key, value) => {
      if (isFunction(value)) return ((placement ??= 'custom-leaf'), true);
      let v = String(value);
      if (AUTHORED_RE.test(key)) return ((authored[key] = v), true);
      const m = SEMANTIC_RE.exec(key);
      if (!m) return false;
      if (ids.size && m[1].toLowerCase() === 'comment') {
        if (!/^data-comment-ids?$/i.test(key)) return true;
        v = v
          .split(/\s+/)
          .filter((id) => id && !ids.has(id))
          .join(' ');
        if (!v) return true;
      }
      semantic[key] = v;
      return true;
    }
  );
  return { ...res, placement };
}

const KIT_FLAGS =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, number>();

function computeKitInjectFlags(plugins: CompiledPlugins): number {
  let f = KIT_FLAGS.get(plugins);
  if (f !== undefined) return f;
  f = 0;
  for (const { inject } of getFacetByName<readonly InjectFacetEntry[]>(
    plugins,
    'platejs:inject'
  ) ?? []) {
    const cfg = isObj(inject.nodeProps)
      ? (inject.nodeProps as {
          readonly dependsOnPath?: boolean;
          readonly dependsOnSiblings?: boolean;
          readonly nodeKey?: string;
        })
      : undefined;
    const dp =
      (inject as { readonly dependsOnPath?: boolean }).dependsOnPath ||
      cfg?.dependsOnPath;
    const ds = cfg?.dependsOnSiblings;
    if (dp) f |= 1;
    if (ds) f |= 2;
    if (cfg && !isString(cfg.nodeKey)) f |= 16;
    if (!inject.isElement && !inject.isBlock) {
      f |= dp || ds ? 8 : isString(cfg?.nodeKey) ? 0 : 4;
    }
  }
  KIT_FLAGS.set(plugins, f);
  return f;
}

function canRenderPlainTextInjects(
  plugins: CompiledPlugins,
  schema: CompiledSchema | undefined,
  editor: unknown,
  readOnly: boolean
): boolean {
  const f = computeKitInjectFlags(plugins);
  if (f & 8) return false;
  if (!(f & 4)) return true;
  if (!schema) return false;
  const mod = injectProps(
    {},
    { text: 'a' },
    [0, 0],
    plugins,
    schema,
    editor,
    readOnly,
    () => false
  ).modified;
  KIT_FLAGS.set(plugins, (f & ~4) | (mod ? 8 : 0));
  return !mod;
}

function refreshFocusPlaceholders(
  editor: unknown,
  root: string | undefined,
  textSel: () => {
    readonly anchor: { readonly path: Path };
    readonly focus: { readonly path: Path };
  } | null,
  comparePoints: (a: any, b: any) => number,
  getBlockElement: (i: number) => any,
  nodeGet: (ed: any, p: Path, r?: string) => any,
  hasAttr: (el: any, k: string) => boolean,
  widgetKeyAttr: string,
  refresh: (opts: {
    readonly filter: (i: number, b: Descendant) => boolean;
  }) => void
): void {
  const s = textSel();
  const p = s && !comparePoints(s.anchor, s.focus) ? s.anchor.path : null;
  refresh({
    filter: (i, b) => {
      const el = getBlockElement(i);
      const n = (p?.[0] === i ? nodeGet(editor, p.slice(0, -1), root) : b) as {
        readonly children?: ReadonlyArray<{ readonly text?: string }>;
      } | null;
      return Boolean(
        el &&
        !hasAttr(el, widgetKeyAttr) &&
        (hasAttr(el, 'placeholder') ||
          el.querySelector('[placeholder]') ||
          (n?.children?.length === 1 && n.children[0].text === ''))
      );
    },
  });
}

export const INJECT_RUNNER =
  /*#__PURE__*/
  Object.freeze({
    applyInjectsToSpec,
    canRenderPlainTextInjects,
    computeKitInjectFlags,
    injectLeafProps,
    injectProps,
    refreshFocusPlaceholders,
  });

export type InjectRunner = typeof INJECT_RUNNER;
