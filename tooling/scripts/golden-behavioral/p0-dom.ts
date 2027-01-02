import assert from 'node:assert/strict';

import {
  decorationFacet,
  definePlugin,
  isElementNode,
  type NodeKey,
  provide,
  replace,
  select,
  span,
  valueOf,
} from 'platejs';
import { virtual } from 'platejs/dom';

import {
  createEditor,
  mountEditor,
  mustPoint,
  p,
  type RegisterP0Case,
} from './p0-shared';
import { GoldenSchemaPlugin } from './vnext-driver';

function keyAt(
  ed: ReturnType<typeof createEditor>,
  path: readonly number[]
): NodeKey {
  const pt = ed.doc.point(path, 0);
  assert.ok(pt);
  for (const [key, nodeAt] of ed.doc.nodes(span(pt.pos, pt.pos + 1))) {
    if (nodeAt.pos === pt.pos) return key;
  }
  throw new Error(`missing key at [${path.join(',')}]`);
}

export function registerP0DomCases(test: RegisterP0Case): void {
  test('Nested blockquote paragraphs patch without corrupting sibling', () => {
    const host = document.createElement('div');
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [
        { children: [p('First'), p('Second')], type: 'blockquote' },
      ],
    });
    const m = mountEditor(host, ed);
    ed.update((tx) => {
      const pt = mustPoint(tx.state.doc, [0, 1, 0], 6);
      replace(tx, pt.pos, pt.pos, undefined, [{ text: '!' }]);
    });
    const ps = m.host.querySelectorAll('p');
    assert.equal(ps[0]?.textContent, 'First');
    assert.equal(ps[1]?.textContent, 'Second!');
    m.destroy();
    ed.destroy();
  });

  test('Inline element inside <p> renders as <span> without breaking paragraph text', () => {
    const host = document.createElement('div');
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [
        {
          children: [
            { text: 'hi ' },
            { children: [{ text: '@alice' }], type: 'mention' },
            { text: ' bye' },
          ],
          type: 'paragraph',
        },
      ],
    });
    const m = mountEditor(host, ed);
    const para = m.host.querySelector('p');
    assert.ok(para);
    assert.equal(para.textContent, 'hi @alice bye');
    assert.ok(para.querySelector('span'));
    m.destroy();
    ed.destroy();
  });

  test('NodeKey portal preserves host + contentDOM across splice above it', () => {
    const host = document.createElement('div');
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [
        {
          children: [{ children: [{ text: 'inner' }], type: 'inner-widget' }],
          type: 'card',
        },
      ],
    });
    const portals = new Map<
      NodeKey,
      { readonly host: HTMLElement; readonly contentDOM: HTMLElement | null }
    >();
    const pendingAdopt: Array<{
      readonly wrap: HTMLElement;
      readonly content: HTMLElement;
    }> = [];
    let mountedRef: ReturnType<typeof mountEditor> | null = null;
    const m = mountEditor(host, ed, {
      spec: (node) => {
        if (
          isElementNode(node) &&
          (node.type === 'card' || node.type === 'inner-widget')
        ) {
          return {
            tag: 'div',
            children: [{ tag: 'div', children: [0] as const }],
          };
        }
        return null;
      },
      portal: (slot) => {
        if (typeof slot.key !== 'string') return null;
        const node = ed.doc.node(slot.key)?.value;
        if (
          !node ||
          !isElementNode(node) ||
          (node.type !== 'card' && node.type !== 'inner-widget')
        ) {
          return null;
        }
        const { key } = slot;
        portals.set(key, { host: slot.host, contentDOM: slot.contentDOM });
        if (slot.contentDOM) {
          const wrap = document.createElement('div');
          slot.host.appendChild(wrap);
          if (mountedRef) mountedRef.view.adopt(wrap, slot.contentDOM);
          else pendingAdopt.push({ wrap, content: slot.contentDOM });
        }
        return {
          destroy: () => {
            portals.delete(key);
          },
          update: () => {},
        };
      },
    });
    mountedRef = m;
    for (const { wrap, content } of pendingAdopt) {
      m.view.adopt(wrap, content);
    }
    const cardKey = keyAt(ed, [0]);
    const before = portals.get(cardKey);
    assert.ok(before);
    assert.ok(before.contentDOM !== null);

    // Insert paragraph above card -> card shifts to [1] while keeping exact NodeKey & portal host
    ed.update((tx) => {
      replace(tx, 0, 0, undefined, [p('above')]);
    });
    const after = portals.get(cardKey);
    assert.equal(after?.host, before.host);
    assert.equal(after?.contentDOM, before.contentDOM);
    assert.equal(keyAt(ed, [1]), cardKey);
    m.destroy();
    ed.destroy();
  });

  test('Editable-scoped selection write gate syncs inside editable and refuses focus steal from external input or foreign surface', () => {
    const host = document.createElement('div');
    const outsideInput = document.createElement('input');
    document.body.appendChild(host);
    document.body.appendChild(outsideInput);

    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [p('Hello world')],
    });
    const m = mountEditor(host, ed);
    try {
      const para = m.host.querySelector('p');
      const textNode = para?.firstChild ?? null;
      assert.ok(textNode);

      m.host.focus();
      ed.update((tx) => {
        const a = mustPoint(tx.state.doc, [0, 0], 1);
        const f = mustPoint(tx.state.doc, [0, 0], 5);
        select(tx, { anchor: a, focus: f });
      });
      const sel = document.defaultView?.getSelection?.();
      assert.equal(sel?.anchorNode, textNode);
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);

      // Focus an external input -> model selection update must not steal DOM selection
      outsideInput.focus();
      ed.update((tx) => {
        const a = mustPoint(tx.state.doc, [0, 0], 0);
        const f = mustPoint(tx.state.doc, [0, 0], 2);
        select(tx, { anchor: a, focus: f });
      });
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);

      // Focus a registered foreign surface inside editable -> must not overwrite DOM selection
      const foreign = document.createElement('input');
      m.host.appendChild(foreign);
      const unregister = m.foreign.register(foreign, keyAt(ed, [0]));
      foreign.focus();
      ed.update((tx) => {
        const a = mustPoint(tx.state.doc, [0, 0], 2);
        const f = mustPoint(tx.state.doc, [0, 0], 4);
        select(tx, { anchor: a, focus: f });
      });
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);
      unregister();
    } finally {
      m.destroy();
      ed.destroy();
      host.remove();
      outsideInput.remove();
    }
  });

  test('Virtualized mount bounds DOM rows and scrolling shifts window', () => {
    const host = document.createElement('div');
    host.style.height = '360px';
    host.style.overflowY = 'auto';
    document.body.appendChild(host);
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: Array.from({ length: 200 }, (_, i) => p(`row-${i}`)),
    });
    const m = mountEditor(host, ed, {
      virtual: virtual({ estimate: 24, overscan: 6 }),
    });
    try {
      const mountedCount = m.view.rows.visible + m.view.rows.overscan;
      assert.ok(
        mountedCount < 80,
        `expected bounded virtualized rows, got ${mountedCount}`
      );
      const firstPt = mustPoint(ed.doc, [0, 0], 0);
      assert.ok(m.view.toDOM(firstPt));
      const lastPt = mustPoint(ed.doc, [199, 0], 0);
      assert.equal(m.view.toDOM(lastPt), null);
    } finally {
      m.destroy();
      ed.destroy();
      host.remove();
    }
  });

  test('Multi-instance CSS.highlights preserves Editor A highlights when Editor B is destroyed', async () => {
    const fakeReg = new Map<string, { readonly ranges?: unknown[] }>();
    let setCalls = 0;
    const origSet = fakeReg.set.bind(fakeReg);
    fakeReg.set = (key, value) => {
      setCalls += 1;
      return origSet(key, value);
    };
    const prevCssDesc = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    const prevHlDesc = Object.getOwnPropertyDescriptor(globalThis, 'Highlight');
    const prevSrDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      'StaticRange'
    );
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { highlights: fakeReg },
      writable: true,
    });
    Object.defineProperty(globalThis, 'Highlight', {
      configurable: true,
      value: class {
        readonly ranges: unknown[];
        constructor(...ranges: unknown[]) {
          this.ranges = ranges;
        }
        add(range: unknown) {
          this.ranges.push(range);
        }
        delete(range: unknown) {
          const i = this.ranges.indexOf(range);
          if (i !== -1) this.ranges.splice(i, 1);
        }
        // The one of a browser is a set.
        [Symbol.iterator]() {
          return this.ranges.values();
        }
        get size() {
          return this.ranges.length;
        }
      },
      writable: true,
    });
    Object.defineProperty(globalThis, 'StaticRange', {
      configurable: true,
      value: class {
        readonly init: unknown;
        constructor(init: unknown) {
          this.init = init;
        }
      },
      writable: true,
    });
    // Every browser with highlights has this too.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: new EventTarget(),
    });
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.appendChild(hostA);
    document.body.appendChild(hostB);
    const FindHighlightPlugin = definePlugin({
      key: 'find-hl',
      build: () => [
        provide(decorationFacet, {
          pluginKey: 'find-hl',
          block: () => [
            { channel: 'find', from: 0, key: 'f1', kind: 'highlight', to: 2 },
            { channel: 'find', from: 3, key: 'f2', kind: 'highlight', to: 5 },
          ],
          isPaint: true,
        }),
      ],
    });
    const edA = createEditor({
      initialValue: [p('hello')],
      plugins: [FindHighlightPlugin],
    });
    const edB = createEditor({
      initialValue: [p('world')],
      plugins: [FindHighlightPlugin],
    });
    const mA = mountEditor(hostA, edA);
    const mB = mountEditor(hostB, edB);
    try {
      // A view colors its text right before the browser paints.
      await new Promise<number>((resolve) => {
        requestAnimationFrame(resolve);
      });
      const hl = fakeReg.get('editor-find') as { size?: number } | undefined;
      assert.ok(hl);
      assert.equal(hl.size, 4);
      assert.equal(setCalls, 1);
      mB.destroy();
      assert.ok(fakeReg.has('editor-find'));
      assert.equal((fakeReg.get('editor-find') as { size?: number })?.size, 2);
      mA.destroy();
      assert.equal(fakeReg.has('editor-find'), false);
    } finally {
      edA.destroy();
      edB.destroy();
      hostA.remove();
      hostB.remove();
      delete (document as { fonts?: unknown }).fonts;
      if (prevCssDesc) Object.defineProperty(globalThis, 'CSS', prevCssDesc);
      else delete (globalThis as Record<string, unknown>).CSS;
      if (prevHlDesc) {
        Object.defineProperty(globalThis, 'Highlight', prevHlDesc);
      } else delete (globalThis as Record<string, unknown>).Highlight;
      if (prevSrDesc) {
        Object.defineProperty(globalThis, 'StaticRange', prevSrDesc);
      } else delete (globalThis as Record<string, unknown>).StaticRange;
    }
  });

  test('Editing text in mounted editor keeps model and DOM synchronized', () => {
    const host = document.createElement('div');
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [p('ab')],
    });
    const m = mountEditor(host, ed);
    ed.update((tx) => {
      const pt = mustPoint(tx.state.doc, [0, 0], 2);
      replace(tx, pt.pos, pt.pos, undefined, [{ text: 'cd' }]);
    });
    assert.equal(m.host.querySelector('p')?.textContent, 'abcd');
    const first = valueOf(ed).children[0];
    assert.ok(first && isElementNode(first));
    assert.equal(
      'text' in first.children[0] ? first.children[0].text : '',
      'abcd'
    );
    m.destroy();
    ed.destroy();
  });
}
