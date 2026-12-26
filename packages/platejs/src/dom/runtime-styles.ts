import {
  getAttr,
  RUNTIME_STYLE_HOOK,
  type RuntimeStyleLayer,
  syncAttr,
} from './dom-tree';

const VIRT_PROPS =
  /*#__PURE__*/
  'position --editor-page-gap left right top margin-top margin-bottom transform inset-inline'.split(
    ' '
  );
const RUNTIME_STYLES =
  /*#__PURE__*/
  new WeakMap<HTMLElement, Record<string, Array<string | undefined>>>();
const topStyle = (s: Array<string | undefined> | undefined) =>
  s?.[2] ?? s?.[1] ?? s?.[0];

const collectRuntimeStyles = (
  el: HTMLElement,
  virtual: boolean,
  onEntry: (p: string, v: string, force: boolean) => void
) => {
  const m = RUNTIME_STYLES.get(el);
  const st = el.style;
  for (let i = 0; i < (virtual ? 9 : 2); i += 1) {
    const p = VIRT_PROPS[i];
    const v = !m?.[p] && st.getPropertyValue(p);
    if (v) onEntry(p, v, virtual);
  }
  if (m) {
    for (const [p, s] of Object.entries(m)) {
      const v = topStyle(s);
      if (v) onEntry(p, v, virtual || Boolean(s[2]));
    }
  }
};

function preserveRuntimeStyles(
  el: HTMLElement,
  next: HTMLElement,
  virtual: boolean
): void {
  const ns = next.style;
  collectRuntimeStyles(el, virtual, (p, v, force) => {
    if (force || !ns.getPropertyValue(p)) ns.setProperty(p, v);
  });
}

function syncRuntimeStyle(
  el: HTMLElement,
  virtual: boolean,
  spec?: string
): boolean {
  const st = el.style;
  let n = 0;
  let same = !spec;
  collectRuntimeStyles(el, virtual, (p, v) => {
    n += 1;
    if (same && st.getPropertyValue(p) !== v) same = false;
  });
  if (!n) {
    if (spec !== undefined) syncAttr(el, 'style', spec);
    return false;
  }
  if (same && st.length === n) return true;
  const s = el.ownerDocument.createElement('div');
  if (spec) s.setAttribute('style', spec);
  preserveRuntimeStyles(el, s, virtual);
  syncAttr(el, 'style', getAttr(s, 'style'));
  return true;
}

export function setRuntimeStyle(
  el: HTMLElement,
  layer: RuntimeStyleLayer,
  props: Readonly<Record<string, string | null | undefined>>
): void {
  RUNTIME_STYLE_HOOK.preserve ??= preserveRuntimeStyles;
  RUNTIME_STYLE_HOOK.sync ??= syncRuntimeStyle;
  const li = layer === 'virtual' ? 2 : layer === 'pagination' ? 1 : 0;
  let m = RUNTIME_STYLES.get(el);
  const st = el.style;
  if (layer !== 'virtual' && getAttr(el, 'data-virtual-slot') === 'true') {
    for (const vp of ['position', 'top', 'inset-inline', 'transform']) {
      const cur = !m?.[vp]?.[2] && st.getPropertyValue(vp);
      if (cur) {
        if (!m) {
          m = {};
          RUNTIME_STYLES.set(el, m);
        }
        m[vp] ??= [];
        m[vp][2] = cur;
      }
    }
  }
  for (const [p, raw] of Object.entries(props)) {
    let s = m?.[p];
    if (raw) {
      if (!m) {
        m = {};
        RUNTIME_STYLES.set(el, m);
      }
      if (!s) {
        s = [];
        m[p] = s;
      }
      s[li] = raw;
    } else if (s) s[li] = undefined;
    const eff = topStyle(s);
    if (eff) st.setProperty(p, eff);
    else {
      st.removeProperty(p);
      if (m) delete m[p];
    }
  }
}
