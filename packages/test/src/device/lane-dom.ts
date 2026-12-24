import type { BrowserHandle } from 'platejs/testing';

import type { EditorRoot, SelectionPoint } from '../playwright/types';
import {
  type DeviceEditableDomSnapshot,
  type DeviceFocusRegion,
  type DeviceFocusSnapshot,
  type DevicePoint,
  type DeviceRectSnapshot,
  type DeviceScrollSnapshot,
  type DeviceToolbar,
  type DeviceViewportSnapshot,
  TOOLBAR_SELECTORS,
} from './lane-types';

export const resolveEditorTextPoint = (
  editorRoot: EditorRoot,
  path: number[],
  target: number | 'past-end',
  ios: boolean
): Promise<DevicePoint | null> =>
  editorRoot.evaluate(
    async (element, { ios: isIos, path: textPath, target: textTarget }) => {
      const renderedHere = (text: Element) =>
        text.closest('[data-editor="true"]') === element;
      const handle = (
        element as Element & {
          readonly __EDITOR_BROWSER_HANDLE__?: BrowserHandle;
        }
      ).__EDITOR_BROWSER_HANDLE__;
      const nodeKey = handle?.getNodeKey?.(textPath);
      const host =
        (nodeKey
          ? [
              ...element.querySelectorAll(
                `[data-editor-node="text"][data-editor-node-key="${nodeKey}"]`
              ),
            ].find(renderedHere)
          : undefined) ??
        [
          ...element.querySelectorAll(
            `[data-editor-node="text"][data-editor-path="${textPath.join(',')}"]`
          ),
        ].find(renderedHere);

      const block = host?.closest('[data-editor-node="element"]');

      if (!host || !block) return null;

      const measure = () => {
        if (textTarget === 'past-end') {
          const contents = document.createRange();

          contents.selectNodeContents(host);

          const line = [...contents.getClientRects()].at(-1);

          if (!line) return null;

          const { right } = block.getBoundingClientRect();

          if (right - line.right < 16) {
            throw new Error(
              `The text at ${textPath.join(',')} fills its line.`
            );
          }
          return {
            x: (line.right + right) / 2,
            y: line.top + line.height / 2,
          };
        }

        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        let remaining = textTarget;
        let node = walker.nextNode() as Text | null;

        while (node && remaining > node.data.length) {
          remaining -= node.data.length;
          node = walker.nextNode() as Text | null;
        }

        if (!node || node.data.length === 0) {
          const rect = host.getBoundingClientRect();
          return { x: rect.left + 2, y: rect.top + rect.height / 2 };
        }

        const range = document.createRange();

        if (remaining === 0) {
          range.setStart(node, 0);
          range.setEnd(node, 1);
          const rect = range.getBoundingClientRect();
          return { x: rect.left + 1, y: rect.top + rect.height / 2 };
        }

        range.setStart(node, remaining - 1);
        range.setEnd(node, remaining);
        const rect = range.getBoundingClientRect();
        return { x: rect.right - 1, y: rect.top + rect.height / 2 };
      };
      const coveredBy = (point: { x: number; y: number }) => {
        const view = window.visualViewport;
        // Safari's client rects already follow the keyboard's scroll.
        const top = isIos ? 0 : (view?.offsetTop ?? 0);

        if (point.y < top || point.y > top + (view?.height ?? innerHeight)) {
          return 'the edge of the visual viewport';
        }

        const hit = document.elementFromPoint(point.x, point.y);

        if (block.contains(hit)) return null;
        return hit ? hit.outerHTML.slice(0, 120) : 'nothing';
      };
      let point = measure();

      if (point && coveredBy(point)) {
        host.scrollIntoView({ block: 'center' });
        await new Promise((resolveScroll) => {
          setTimeout(resolveScroll, 400);
        });
        point = measure();
      }

      const covered = point && coveredBy(point);

      if (covered) {
        throw new Error(
          `The text at ${textPath.join(',')} is under ${covered}.`
        );
      }
      return point;
    },
    { ios, path, target }
  );

// The soft keyboard shrinks and scrolls the visual viewport, so a target in
// the layout viewport can still sit under the browser toolbar.
export const measureQueryTapTarget = (
  found: EditorRoot,
  edge: 'center' | 'end',
  ios: boolean
) =>
  found.evaluate(
    async (element, { edge: targetEdge, ios: isIos }) => {
      const container = element.closest(
        '[data-slot="keyboard-toolbar"],[data-slot="fixed-toolbar"],[role="menu"]'
      );
      const holders: HTMLElement[] = [];

      for (
        let current = element.parentElement;
        current && container?.contains(current);
        current = current.parentElement
      ) {
        holders.push(current);
      }

      const clipBounds = () => {
        const view = window.visualViewport;
        // Safari's client rects already follow the keyboard's scroll.
        let top = isIos ? 0 : (view?.offsetTop ?? 0);
        let left = isIos ? 0 : (view?.offsetLeft ?? 0);
        let bottom = top + (view?.height ?? innerHeight);
        let right = left + (view?.width ?? innerWidth);

        for (const holder of holders) {
          const style = getComputedStyle(holder);
          const box = holder.getBoundingClientRect();

          if (/(?:auto|scroll|clip|hidden)/.test(style.overflowX)) {
            left = Math.max(left, box.left);
            right = Math.min(right, box.right);
          }
          if (/(?:auto|scroll|clip|hidden)/.test(style.overflowY)) {
            top = Math.max(top, box.top);
            bottom = Math.min(bottom, box.bottom);
          }
        }
        return { bottom, left, right, top };
      };

      const measure = () => {
        const rect = element.getBoundingClientRect();
        const bounds = clipBounds();

        if (targetEdge === 'end') {
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT
          );
          let lastText: Text | null = null;
          let lastEnd = 0;

          for (
            let node = walker.nextNode() as Text | null;
            node;
            node = walker.nextNode() as Text | null
          ) {
            const trimmed = node.data.replace(/\uFEFF+$/, '');

            if (trimmed.length > 0) {
              lastText = node;
              lastEnd = trimmed.length;
            }
          }

          let targetRect = Array.from(element.getClientRects()).at(-1) ?? rect;

          if (lastText && lastEnd > 0) {
            const range = document.createRange();

            range.setStart(lastText, lastEnd - 1);
            range.setEnd(lastText, lastEnd);

            const charRect = range.getBoundingClientRect();

            if (charRect.width > 0 && charRect.height > 0) {
              targetRect = charRect;
            }
          }

          const y = targetRect.top + targetRect.height / 2;
          const owner =
            element.closest('[contenteditable="true"]') ??
            element.parentElement ??
            element;
          const pastRight = Math.min(targetRect.right + 1, bounds.right - 1);
          const insideRight = Math.max(
            targetRect.left + 1,
            targetRect.right - 1
          );
          const x = owner.contains(document.elementFromPoint(pastRight, y))
            ? pastRight
            : insideRight;

          return {
            reachable:
              targetRect.width > 0 &&
              targetRect.height > 0 &&
              targetRect.top >= bounds.top - 1 &&
              targetRect.bottom <= bounds.bottom + 1 &&
              x >= bounds.left - 1 &&
              x <= bounds.right + 1 &&
              owner.contains(document.elementFromPoint(x, y)),
            x,
            y,
          };
        }

        const widestLine =
          Array.from(element.getClientRects()).toSorted(
            (a, b) => b.width - a.width
          )[0] ?? rect;
        const x = widestLine.left + widestLine.width / 2;
        const y = widestLine.top + widestLine.height / 2;

        return {
          reachable:
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top >= bounds.top - 1 &&
            rect.bottom <= bounds.bottom + 1 &&
            rect.left >= bounds.left - 1 &&
            rect.right <= bounds.right + 1 &&
            element.contains(document.elementFromPoint(x, y)),
          x,
          y,
        };
      };

      if (!measure().reachable) {
        if (container) {
          for (const holder of holders) {
            const style = getComputedStyle(holder);
            const box = holder.getBoundingClientRect();
            const target = element.getBoundingClientRect();

            if (
              /(?:auto|scroll)/.test(style.overflowX) &&
              holder.scrollWidth > holder.clientWidth + 1
            ) {
              holder.scrollLeft +=
                target.left + target.width / 2 - (box.left + box.width / 2);
            }
            if (
              /(?:auto|scroll)/.test(style.overflowY) &&
              holder.scrollHeight > holder.clientHeight + 1
            ) {
              holder.scrollTop +=
                target.top + target.height / 2 - (box.top + box.height / 2);
            }
          }
          await new Promise((resolveScroll) => {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolveScroll(undefined))
            );
          });
          if (
            !measure().reachable &&
            container.matches('[data-slot="fixed-toolbar"]')
          ) {
            const view = window.visualViewport;
            const viewTop = isIos ? 0 : (view?.offsetTop ?? 0);
            const box = container.getBoundingClientRect();
            const delta =
              box.top < viewTop
                ? box.top - viewTop - 8
                : Math.max(
                    0,
                    box.bottom - (viewTop + (view?.height ?? innerHeight)) + 8
                  );

            if (delta) {
              window.scrollBy(0, delta);
              await new Promise((resolveScroll) => {
                setTimeout(resolveScroll, 400);
              });
            }
          }
        } else {
          element.scrollIntoView({ block: 'center', inline: 'nearest' });
          await new Promise((resolveScroll) => {
            setTimeout(resolveScroll, 400);
          });
        }
      }

      return measure();
    },
    { edge, ios }
  );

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
