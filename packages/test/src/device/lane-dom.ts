import type { BrowserHandle } from 'platejs/testing';

import type { EditorRoot, SelectionPoint } from '../playwright/types';
import {
  type DeviceEditableDomSnapshot,
  type DeviceFocusRegion,
  type DeviceFocusSnapshot,
  type DeviceRectSnapshot,
  type DeviceScrollSnapshot,
  type DeviceToolbar,
  type DeviceViewportSnapshot,
  TOOLBAR_SELECTORS,
} from './lane-types';

export {
  measureQueryTapTarget,
  resolveEditorTextPoint,
} from './lane-dom-targets';

export const readEditorPointRect = (
  editorRoot: EditorRoot,
  point: SelectionPoint
): Promise<DeviceRectSnapshot | null> =>
  editorRoot.evaluate(
    (element, { offset, path }) => {
      const handle = (
        element as Element & {
          readonly __EDITOR_BROWSER_HANDLE__?: BrowserHandle;
        }
      ).__EDITOR_BROWSER_HANDLE__;
      const nodeKey = handle?.getNodeKey?.(path);
      const host =
        (nodeKey
          ? [
              ...element.querySelectorAll(
                `[data-editor-node="text"][data-editor-node-key="${nodeKey}"]`
              ),
            ].find((text) => text.closest('[data-editor="true"]') === element)
          : undefined) ??
        [
          ...element.querySelectorAll(
            `[data-editor-node="text"][data-editor-path="${path.join(',')}"]`
          ),
        ].find((text) => text.closest('[data-editor="true"]') === element);

      if (!host) return null;

      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let remaining = offset;
      let node = walker.nextNode() as Text | null;

      while (node && remaining > node.data.length) {
        remaining -= node.data.length;
        node = walker.nextNode() as Text | null;
      }

      let rect: DOMRect;

      if (!node || node.data.length === 0) {
        rect = host.getBoundingClientRect();
      } else {
        const range = document.createRange();

        if (remaining === 0) {
          range.setStart(node, 0);
          range.setEnd(node, 1);
        } else {
          range.setStart(node, remaining - 1);
          range.setEnd(node, remaining);
        }
        rect = range.getBoundingClientRect();
      }

      return {
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        width: rect.width,
      };
    },
    { offset: point.offset, path: point.path }
  );

export const readCaretRect = (
  body: EditorRoot
): Promise<DeviceRectSnapshot | null> =>
  body.evaluate(() => {
    const selection = document.getSelection();

    if (!selection || selection.rangeCount === 0 || !selection.focusNode) {
      return null;
    }

    const focusRange = document.createRange();
    focusRange.setStart(selection.focusNode, selection.focusOffset);
    focusRange.collapse(true);

    const usable = (rect: DOMRect) =>
      rect.width > 0 ||
      rect.height > 0 ||
      rect.top !== 0 ||
      rect.left !== 0 ||
      rect.bottom !== 0 ||
      rect.right !== 0;
    const rangeRect = focusRange.getBoundingClientRect();
    const focusEl =
      selection.focusNode instanceof Element
        ? selection.focusNode
        : selection.focusNode.parentElement;
    const rect = usable(rangeRect)
      ? rangeRect
      : focusEl?.getBoundingClientRect();

    if (!rect || !usable(rect)) return null;

    return {
      bottom: rect.bottom,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      width: rect.width,
    };
  }, undefined);

export const readEditableDomSnapshot = (
  body: EditorRoot
): Promise<DeviceEditableDomSnapshot> =>
  body.evaluate(() => {
    const clean = (value: string | null | undefined) =>
      (value ?? '').replaceAll('\uFEFF', '');
    let active: Element | null = document.activeElement;

    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }

    const activeEditable = active?.closest('[contenteditable="true"]') ?? null;
    const editable =
      activeEditable ??
      [...document.querySelectorAll('[contenteditable="true"]')].find(
        (element) => element.getClientRects().length > 0
      ) ??
      document.querySelector('[contenteditable="true"]');
    const readSelection = () => {
      const selection = window.getSelection();

      if (!selection || selection.rangeCount === 0) return null;

      return {
        anchorOffset: selection.anchorOffset,
        anchorText: clean(selection.anchorNode?.textContent),
        collapsed: selection.isCollapsed,
        focusOffset: selection.focusOffset,
        focusText: clean(selection.focusNode?.textContent),
        selectedText: clean(selection.toString()),
      };
    };

    if (!editable) {
      return {
        blocks: [],
        focused: false,
        selection: readSelection(),
        text: null,
      };
    }

    let blockEls = [
      ...editable.querySelectorAll(
        '[data-slate-node="element"], [data-editor-node="element"]'
      ),
    ].filter((element) => {
      const parent = element.parentElement?.closest(
        '[data-slate-node="element"], [data-editor-node="element"]'
      );

      return !parent || !editable.contains(parent);
    });

    if (blockEls.length === 0) {
      blockEls =
        editable.children.length > 0 ? [...editable.children] : [editable];
    }

    const blocks = blockEls.map((element) => clean(element.textContent));

    return {
      blocks,
      focused: Boolean(activeEditable),
      selection: readSelection(),
      text: blocks.join('\n'),
    };
  }, undefined);

export const readFocusSnapshot = (
  body: EditorRoot
): Promise<DeviceFocusSnapshot> =>
  body.evaluate(() => {
    let active: Element | null = document.activeElement;

    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }

    const menuOpen = [
      ...document.querySelectorAll('[role="menu"],[role="listbox"]'),
    ].some(
      (menu) =>
        !menu.hasAttribute('hidden') &&
        menu.getAttribute('data-state') !== 'closed' &&
        !menu.hasAttribute('data-closed') &&
        menu.getClientRects().length > 0
    );
    const editorFocused = Boolean(
      active?.closest('[data-editor="true"][contenteditable="true"]')
    );
    const regions = [
      ['keyboard-toolbar', '[data-slot="keyboard-toolbar"]'],
      ['fixed-toolbar', '[data-slot="fixed-toolbar"]'],
      ['menu', '[role="menu"]'],
    ] as const;
    const region: DeviceFocusRegion =
      !active || active === document.body || active === document.documentElement
        ? 'body'
        : editorFocused
          ? 'editor'
          : (regions.find(([, selector]) => active.closest(selector))?.[0] ??
            'other');

    return { editorFocused, menuOpen, region };
  }, undefined);

export const readScrollSnapshot = (
  body: EditorRoot
): Promise<DeviceScrollSnapshot> =>
  body.evaluate(() => {
    const editor = document.querySelector('[data-editor="true"]');
    let container: Element | null = null;

    for (
      let el = editor?.parentElement ?? null;
      el && el !== document.scrollingElement;
      el = el.parentElement
    ) {
      if (
        /(?:auto|scroll|overlay)/.test(getComputedStyle(el).overflowY) &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        container = el;
        break;
      }
    }

    return {
      containerTop: container?.scrollTop ?? 0,
      scrollY: window.scrollY,
    };
  }, undefined);

export const scrollDevicePage = (
  body: EditorRoot,
  dy: number,
  target: 'container' | 'page'
): Promise<DeviceScrollSnapshot> =>
  body.evaluate(
    (_element, { delta, scrollTarget }) => {
      const editor = document.querySelector('[data-editor="true"]');
      let container: Element | null = null;

      for (
        let el = editor?.parentElement ?? null;
        el && el !== document.scrollingElement;
        el = el.parentElement
      ) {
        if (
          /(?:auto|scroll|overlay)/.test(getComputedStyle(el).overflowY) &&
          el.scrollHeight > el.clientHeight + 1
        ) {
          container = el;
          break;
        }
      }

      if (scrollTarget === 'container' && container) {
        container.scrollBy({ behavior: 'instant', top: delta });
      } else {
        window.scrollBy({ behavior: 'instant', top: delta });
      }

      return {
        containerTop: container?.scrollTop ?? 0,
        scrollY: window.scrollY,
      };
    },
    { delta: dy, scrollTarget: target }
  );

export const readToolbarRect = (
  body: EditorRoot,
  toolbar: DeviceToolbar
): Promise<DeviceRectSnapshot | null> =>
  body.evaluate((_element, selector) => {
    const element = document.querySelector(selector);

    if (!element) return null;

    const rect = element.getBoundingClientRect();

    return {
      bottom: rect.bottom,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      width: rect.width,
    };
  }, TOOLBAR_SELECTORS[toolbar]);

export const readViewportMetrics = (
  body: EditorRoot
): Promise<Omit<DeviceViewportSnapshot, 'keyboardShown'>> =>
  body.evaluate(() => {
    const visual = window.visualViewport;

    return {
      devicePixelRatio: window.devicePixelRatio || 1,
      height: visual?.height ?? innerHeight,
      innerHeight,
      innerWidth,
      offsetLeft: visual?.offsetLeft ?? 0,
      offsetTop: visual?.offsetTop ?? 0,
      pageTop: visual?.pageTop ?? scrollY,
      scale: visual?.scale ?? 1,
      screenHeight: window.screen.height,
      scrollY,
      width: visual?.width ?? innerWidth,
    };
  }, undefined);
