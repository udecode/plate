import type { CompiledPlugins, DOMElementSpecHint } from '../core';
import {
  getRenderSpecRunner,
  sanitizeLiteTag,
  VOID_TAGS_RE,
} from '../core/render-spec-lite';
import { applyAttrs } from './create-leaf';
import {
  ATTR_TYPE,
  ATTR_WRAPPERS,
  getAttr,
  hasAttr,
  isEditorElementHost,
  isElDom,
  isOutsideContent,
  isReparentedCellContent,
  syncAttr,
  WIDGET_DOM_HOOKS,
} from './dom-tree';
import { syncExtraAttrs } from './render/tiles';

const TABLE_SECTIONS =
  /*#__PURE__*/
  new Set(['TBODY', 'TFOOT', 'THEAD']);

const isRootChrome = (el: Element) =>
  getAttr(el, 'data-editor-root-chrome-ignore') === 'true';

const isIgnoredWrapperSibling = (el: Element): boolean =>
  el.tagName === 'COLGROUP' ||
  isRootChrome(el) ||
  hasAttr(el, 'data-table-overlay') ||
  hasAttr(el, 'data-table-floating-toolbar') ||
  hasAttr(el, 'data-editor-ignore');

function findDescendantEl(
  parent: HTMLElement,
  skip: (el: HTMLElement) => boolean,
  match: (el: HTMLElement) => boolean
): HTMLElement | null {
  for (const sub of parent.children as Iterable<HTMLElement>) {
    if (skip(sub)) continue;
    if (match(sub)) return sub;
    const nested = findDescendantEl(sub, skip, match);
    if (nested) return nested;
  }
  return null;
}

const findContent = (parent: HTMLElement, wrapped: boolean) =>
  findDescendantEl(
    parent,
    (c) =>
      isEditorElementHost(c) ||
      (wrapped ? isIgnoredWrapperSibling(c) : isOutsideContent(c)),
    (c) =>
      wrapped
        ? getAttr(c, 'data-dom-content') === 'true'
        : isReparentedCellContent(c)
  );

function nonWidgetContentContainer(el: HTMLElement): HTMLElement {
  if (hasAttr(el, ATTR_WRAPPERS)) return findContent(el, true) ?? el;
  if (el.tagName === 'TABLE') {
    for (const c of el.children as unknown as Iterable<HTMLElement>) {
      if (!isIgnoredWrapperSibling(c)) return c.tagName === 'TBODY' ? c : el;
    }
  }
  return /^(?:TD|TH)$/i.test(el.tagName || getAttr(el, ATTR_TYPE) || '') &&
    isElDom(el) &&
    !isReparentedCellContent(el)
    ? (findContent(el, false) ?? el)
    : el;
}

function openWrappedPatch(
  el: HTMLElement,
  shell: HTMLElement,
  content: HTMLElement,
  target: HTMLElement
): boolean {
  for (
    let f: HTMLElement | null = content, t: HTMLElement | null = target;
    f !== shell || t !== el;
    f = f.parentElement, t = t.parentElement
  ) {
    if (!f || !t || f === shell || t === el || f.tagName !== t.tagName) {
      return false;
    }
    for (const { name, value } of f.attributes) {
      syncAttr(t, name, value);
    }
  }
  return true;
}

function buildRichContainer(
  doc: Document,
  el: HTMLElement,
  hostTag: string,
  spec: DOMElementSpecHint,
  figure: boolean,
  plugins: CompiledPlugins | undefined
): HTMLElement {
  const mk = (t: string) => doc.createElement(t);
  let container = el;
  if (figure) {
    const image = mk('img');
    applyAttrs(image, spec, undefined, undefined, plugins);
    el.append(image, (container = mk('figcaption')));
    return container;
  }
  if (!VOID_TAGS_RE.test(hostTag) && spec.wrappers) {
    const sanTag = getRenderSpecRunner(plugins)?.sanitizeTag ?? sanitizeLiteTag;
    for (const w of spec.wrappers) {
      const tag = sanTag(w.tag);
      if (VOID_TAGS_RE.test(tag)) continue;
      const child = mk(tag);
      applyAttrs(child, w, undefined, undefined, plugins);
      syncExtraAttrs(child, w.attrs);
      container.append(child);
      container = child;
    }
    if (container !== el) {
      el.setAttribute(ATTR_WRAPPERS, 'true');
      container.setAttribute('data-dom-content', 'true');
    }
  }
  return container;
}

export function installRichDomHooks(): void {
  if (WIDGET_DOM_HOOKS.nonWidgetContentContainer) return;
  WIDGET_DOM_HOOKS.buildRichContainer = buildRichContainer;
  WIDGET_DOM_HOOKS.isTableSection = (tag) => TABLE_SECTIONS.has(tag);
  WIDGET_DOM_HOOKS.nonWidgetContentContainer = nonWidgetContentContainer;
  WIDGET_DOM_HOOKS.openWrappedPatch = openWrappedPatch;
}
