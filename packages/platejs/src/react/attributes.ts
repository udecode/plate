import {
  createElement,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from 'react';

import {
  editOnlyFacet,
  facet,
  type NodeKey,
  type Path,
  type Range,
  resolveDOMNode,
} from '../core';
import { editOnly as isEditOnly } from '../core/edit-only';
import {
  isUnsafeCssValue,
  isUnsafeReactAttr,
  RESERVED_EDITOR_HOST_ATTRS,
} from '../core/render-spec';
import { isObj, UNITLESS_CSS, useIsomorphicLayoutEffect } from './dom-state';
import { ViewAttributesContext } from './plate-view-shared';
import { reactRenderFacet } from './react-facets';
import type { Editor } from './types';

/** Target location, duration, and styling options for flashing a navigated document element. */
export type NavigationFlashTargetOptions = Readonly<{
  attributes?: Readonly<{
    className?: string;
    style?: Readonly<Record<string, string | number | undefined>>;
    readonly [key: string]: unknown;
  }>;
  duration?: number;
  key?: NodeKey | string;
  path?: Path;
  range?: Range;
}>;

export type NavigationAppliedSnapshot = {
  readonly addedClasses: string[];
  readonly el: HTMLElement;
  readonly prevAttrs: Array<readonly [string, string | null]>;
  readonly prevStyles: Array<readonly [string, string]>;
};

export const NAV_RESERVED_ATTRS =
  /*#__PURE__*/
  new Set([
    ...RESERVED_EDITOR_HOST_ATTRS,
    ...'decoration inactive-selection inactive-selection-caret length placeholder spacer view-selection'
      .split(' ')
      .map((s) => `data-editor-${s}`),
  ]);

export function restoreViewAttributes(snapshots: NavigationAppliedSnapshot[]) {
  for (const { addedClasses, el, prevAttrs, prevStyles } of snapshots) {
    for (const cls of addedClasses) el.classList.remove(cls);
    for (const [k, v] of prevAttrs) {
      if (v === null) el.removeAttribute(k);
      else el.setAttribute(k, v);
    }
    for (const [p, v] of prevStyles) {
      if (v) el.style.setProperty(p, v);
      else el.style.removeProperty(p);
    }
  }
}

export function applyViewAttributes(
  el: HTMLElement,
  extraAttrs: NavigationFlashTargetOptions['attributes'],
  pulse?: number,
  duration?: number,
  kind?: 'element' | 'range'
): NavigationAppliedSnapshot {
  const prevAttrs: Array<readonly [string, string | null]> = [];
  const prevStyles: Array<readonly [string, string]> = [];
  const addedClasses: string[] = [];
  const setA = (k: string, v: string) => {
    prevAttrs.push([k, el.getAttribute(k)]);
    el.setAttribute(k, v);
  };
  const setS = (p: string, v: string) => {
    const css = p.startsWith('--')
      ? p
      : p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    prevStyles.push([css, el.style.getPropertyValue(css)]);
    el.style.setProperty(css, v);
  };

  for (const [k, raw] of Object.entries(extraAttrs ?? {})) {
    if (raw === undefined || NAV_RESERVED_ATTRS.has(k.toLowerCase())) continue;
    if (k === 'className' && typeof raw === 'string') {
      for (const t of raw.split(/\s+/)) {
        if (t && !el.classList.contains(t)) {
          el.classList.add(t);
          addedClasses.push(t);
        }
      }
    } else if (k === 'style' && isObj(raw) && !Array.isArray(raw)) {
      for (const [sk, sv] of Object.entries(raw)) {
        if (sv == null) continue;
        const formatted =
          typeof sv === 'number' && !UNITLESS_CSS.has(sk)
            ? `${sv}px`
            : typeof sv === 'string' ||
                typeof sv === 'number' ||
                typeof sv === 'boolean'
              ? String(sv)
              : '';
        if (formatted && isUnsafeCssValue(formatted)) continue;
        setS(sk, formatted);
      }
    } else if (
      (k === 'placeholder' || /^(aria|data)-/.test(k)) &&
      (typeof raw === 'string' ||
        typeof raw === 'number' ||
        typeof raw === 'boolean')
    ) {
      setA(k, String(raw));
    }
  }

  if (pulse !== undefined) {
    setA('data-nav-target', 'true');
    setA('data-nav-pulse', String(pulse));
    setA('data-nav-cycle', String(pulse % 2));
    if (kind === 'range') setA('data-nav-target-kind', 'range');
    setS('--editor-nav-feedback-duration', `${duration}ms`);
  }
  return { addedClasses, el, prevAttrs, prevStyles };
}

type ViewAttributeHook = (ctx: {
  view: Editor;
}) => ReadonlyArray<{ attributes: Record<string, unknown>; key: NodeKey }>;

function ViewAttributeSource({
  editor,
  hook: useAttributes,
  set,
}: {
  editor: Editor;
  hook: ViewAttributeHook;
  set: (value: ReturnType<ViewAttributeHook>) => void;
}) {
  const values = useAttributes({ view: editor });
  for (const { attributes } of values) {
    for (const name of Object.keys(attributes)) {
      if (
        NAV_RESERVED_ATTRS.has(name.toLowerCase()) ||
        name === 'ref' ||
        isUnsafeReactAttr(name)
      ) {
        throw new TypeError(`${name} is reserved by the editor`);
      }
    }
  }
  useIsomorphicLayoutEffect(() => {
    set(values);
    return () => set([]);
  }, [set, values]);
  return null;
}

function ViewAttributeLayer({
  children,
  disabled,
  editor,
  hook,
}: {
  children?: ReactNode;
  disabled: boolean;
  editor: Editor;
  hook: ViewAttributeHook;
}) {
  const parent = useContext(ViewAttributesContext);
  const [entries, set] = useState<ReturnType<ViewAttributeHook>>([]);
  const source = useMemo(
    () =>
      disabled
        ? null
        : createElement(ViewAttributeSource, { editor, hook, set }),
    [disabled, editor, hook]
  );
  const map = useMemo(() => {
    const m = new Map(parent);
    if (!disabled) {
      for (const { attributes, key } of entries) m.set(key, attributes);
    }
    return m;
  }, [parent, entries, disabled]);
  useIsomorphicLayoutEffect(() => {
    if (disabled) return undefined;
    const applied: NavigationAppliedSnapshot[] = [];
    for (const { attributes, key } of entries) {
      const node = resolveDOMNode(editor, key);
      if (
        node instanceof HTMLElement &&
        !node.closest('[data-editor-widget]')
      ) {
        applied.push(applyViewAttributes(node, attributes));
      }
    }
    return () => restoreViewAttributes(applied);
  }, [editor, entries, disabled]);
  return createElement(
    ViewAttributesContext.Provider,
    { value: map },
    children,
    source
  );
}

export function wrapViewAttributes(
  editor: Editor,
  readOnly: boolean,
  node: ReactNode
): ReactNode {
  let out = node;
  const editOnlyMap = facet(editor, editOnlyFacet);
  const hooks = new Map<string, ViewAttributeHook>();
  for (const entry of facet(editor, reactRenderFacet)) {
    const hook = entry.render?.useViewElementAttributes as
      | ViewAttributeHook
      | undefined;
    if (hook) hooks.set(entry.pluginKey, hook);
  }
  for (const [pluginKey, hook] of hooks) {
    out = createElement(
      ViewAttributeLayer,
      {
        disabled: readOnly && isEditOnly(editOnlyMap, pluginKey, 'render'),
        editor,
        hook,
        key: pluginKey,
      },
      out
    );
  }
  return out;
}
