import {
  type ReactNode,
  useContext,
  useState,
  useMemo,
  createElement,
} from 'react';

import type { NodeKey, Path, Range } from '../../core';
import { ViewAttributesContext } from '../../react/plate-view-shared';
import { isObj, UNITLESS_CSS, useIsomorphicLayoutEffect } from './dom-state';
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

export const NAV_RESERVED_ATTRS = new Set([
  'data-editor-decoration',
  'data-editor-inactive-selection',
  'data-editor-inactive-selection-caret',
  'data-editor-inline',
  'data-editor-leaf',
  'data-editor-length',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-placeholder',
  'data-editor-spacer',
  'data-editor-string',
  'data-editor-view-selection',
  'data-editor-void',
  'data-editor-zero-width',
]);

export function restoreViewAttributes(snapshots: NavigationAppliedSnapshot[]) {
  for (const snap of snapshots) {
    for (const cls of snap.addedClasses) {
      snap.el.classList.remove(cls);
    }
    for (const [attrName, prevVal] of snap.prevAttrs) {
      if (prevVal === null) {
        snap.el.removeAttribute(attrName);
      } else {
        snap.el.setAttribute(attrName, prevVal);
      }
    }
    for (const [prop, prevVal] of snap.prevStyles) {
      if (prevVal) {
        snap.el.style.setProperty(prop, prevVal);
      } else {
        snap.el.style.removeProperty(prop);
      }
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

  const setTrackedAttr = (name: string, val: string) => {
    prevAttrs.push([name, el.getAttribute(name)]);
    el.setAttribute(name, val);
  };
  const setTrackedStyle = (prop: string, val: string) => {
    const cssProp = prop.startsWith('--')
      ? prop
      : prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
    prevStyles.push([cssProp, el.style.getPropertyValue(cssProp)]);
    el.style.setProperty(cssProp, val);
  };

  if (extraAttrs) {
    for (const [name, raw] of Object.entries(extraAttrs)) {
      if (raw === undefined || NAV_RESERVED_ATTRS.has(name)) continue;
      if (name === 'className' && typeof raw === 'string') {
        for (const token of raw.split(/\s+/)) {
          if (token && !el.classList.contains(token)) {
            el.classList.add(token);
            addedClasses.push(token);
          }
        }
        continue;
      }
      if (name === 'style' && isObj(raw) && !Array.isArray(raw)) {
        for (const [sKey, sVal] of Object.entries(raw)) {
          if (sVal === undefined || sVal === null) continue;
          const formatted =
            typeof sVal === 'number' && !UNITLESS_CSS.has(sKey)
              ? `${sVal}px`
              : typeof sVal === 'string' ||
                  typeof sVal === 'number' ||
                  typeof sVal === 'boolean'
                ? String(sVal)
                : '';
          setTrackedStyle(sKey, formatted);
        }
        continue;
      }
      if (
        (name.startsWith('aria-') || name.startsWith('data-')) &&
        (typeof raw === 'string' ||
          typeof raw === 'number' ||
          typeof raw === 'boolean')
      ) {
        setTrackedAttr(name, String(raw));
      }
    }
  }

  if (pulse !== undefined) {
    setTrackedAttr('data-nav-target', 'true');
    setTrackedAttr('data-nav-pulse', String(pulse));
    setTrackedAttr('data-nav-cycle', String(pulse % 2));
    if (kind === 'range') {
      setTrackedAttr('data-nav-target-kind', 'range');
    }
    setTrackedStyle('--editor-nav-feedback-duration', `${duration}ms`);
  }

  return { addedClasses, el, prevAttrs, prevStyles };
}

export type ViewAttributeHook = (ctx: {
  view: Editor;
}) => ReadonlyArray<{ key: NodeKey; attributes: Record<string, unknown> }>;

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
      if (NAV_RESERVED_ATTRS.has(name)) {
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

export function ViewAttributeLayer({
  editor,
  hook,
  disabled,
  children,
}: {
  editor: Editor;
  hook: ViewAttributeHook;
  disabled: boolean;
  children?: ReactNode;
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
    const values = new Map(parent);
    if (!disabled) {
      for (const { key, attributes } of entries) values.set(key, attributes);
    }
    return values;
  }, [parent, entries, disabled]);
  useIsomorphicLayoutEffect(() => {
    if (disabled) return undefined;
    const applied: NavigationAppliedSnapshot[] = [];
    for (const { key, attributes } of entries) {
      const node = editor.api.dom.resolveDOMNode(key);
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
