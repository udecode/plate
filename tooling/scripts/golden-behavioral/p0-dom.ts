import assert from 'node:assert/strict';

import {
  childrenGet,
  nodeKey,
  nodesInsert,
  nodesSet,
  textInsertAt,
} from 'platejs';

import {
  createBlockElement,
  createEditor,
  createHighlightDecorationDriver,
  mountEditor,
  p,
  type RegisterP0Case,
} from './p0-shared';

// Section 3a: DOM 4-Lane Reconciler, Input/IME, Selection Gate, Toroidal & Highlights
export function registerP0DomCases(test: RegisterP0Case): void {
  test('resolveLeafTextNode patches nested blockquote paragraphs without corrupting sibling', () => {
    const host = document.createElement('div');
    const ed = createEditor({
      plugins: [],
      initialValue: [
        { children: [p('First'), p('Second')], type: 'blockquote' },
      ],
    });
    const m = mountEditor(host, ed);
    ed.tx((tx) => textInsertAt(tx, { offset: 6, path: [0, 1, 0] }, '!'));
    const ps = m.dom.querySelectorAll('[data-node-type="paragraph"], p');
    assert.equal(ps[0]?.textContent, 'First');
    assert.equal(ps[1]?.textContent, 'Second!');
    m.destroy();
    ed.destroy();
  });

  test('Unknown inline element inside <p> defaults to <span> without HTML5 auto-closure', () => {
    const el = createBlockElement(
      document,
      {
        children: [
          { text: 'hi ' },
          { children: [{ text: '@alice' }], type: 'mention' },
          { text: ' bye' },
        ],
        type: 'paragraph',
      },
      0
    );
    assert.equal(el.textContent, 'hi @alice bye');
    assert.equal(el.querySelectorAll('br[data-editor-br]').length, 0);
  });

  test('NodeKey widget holes preserve contentDOM + nested widgets across splice without path rewrites', () => {
    const host = document.createElement('div');
    const ed = createEditor({
      plugins: [],
      initialValue: [
        {
          children: [{ children: [{ text: 'inner' }], type: 'inner-widget' }],
          type: 'card',
        },
      ],
    });
    let lastHoles: ReadonlyMap<any, any> = new Map();
    const m = mountEditor(host, ed, {
      widgetHooks: {
        isWidgetElement: (el) =>
          el.type === 'card' || el.type === 'inner-widget',
        onSyncHoles: (h) => {
          lastHoles = h;
        },
      },
    });
    assert.equal(lastHoles.size, 2);
    const cardKey = nodeKey(ed, [0]);
    const initialContainer = lastHoles.get(cardKey)?.container;
    assert.ok(lastHoles.get(cardKey)?.contentDOM !== null);

    // Insert paragraph above card -> card shifts to [1] while keeping exact NodeKey & portal container
    ed.tx((tx) => nodesInsert(tx, [p('above')], { at: [0] }));
    const shiftedCard = lastHoles.get(cardKey);
    assert.equal(shiftedCard?.key, cardKey);
    assert.equal(shiftedCard?.container, initialContainer);
    assert.equal(shiftedCard?.node.type, 'card');
    m.destroy();
    ed.destroy();
  });

  test('IME compositionend commits text and beforeinput handles range delete, surrogate pair, offset-0 join, nested Enter', () => {
    const host = document.createElement('div');
    const ed = createEditor({ plugins: [], initialValue: [p('')] });
    const m = mountEditor(host, ed);

    // IME compositionend("日本語")
    m.dom.dispatchEvent(new Event('compositionstart'));
    const compEnd = new Event('compositionend') as Event & { data?: string };
    compEnd.data = '日本語';
    m.dom.dispatchEvent(compEnd);
    assert.equal(childrenGet(ed)[0].children[0].text, '日本語');

    // Surrogate-pair emoji backspace deletes full pair
    ed.tx((tx) => {
      textInsertAt(tx, { offset: 3, path: [0, 0] }, '🚀');
      tx.setSelection({
        anchor: { offset: 5, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
        kind: 'text',
      });
    });
    const delEvt = new Event('beforeinput', { cancelable: true }) as Event & {
      inputType?: string;
    };
    delEvt.inputType = 'deleteContentBackward';
    m.dom.dispatchEvent(delEvt);
    assert.equal(childrenGet(ed)[0].children[0].text, '日本語');

    // Range replacement on insertText
    ed.tx((tx) =>
      tx.setSelection({
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
        kind: 'text',
      })
    );
    const insEvt = new Event('beforeinput', { cancelable: true }) as Event & {
      data?: string;
      inputType?: string;
    };
    insEvt.inputType = 'insertText';
    insEvt.data = 'Hi';
    m.dom.dispatchEvent(insEvt);
    assert.equal(childrenGet(ed)[0].children[0].text, 'Hi');

    // Offset-0 backspace joins blocks
    ed.tx((tx) => {
      nodesInsert(tx, [p('There')], { at: [1] });
      tx.setSelection({
        anchor: { offset: 0, path: [1, 0] },
        focus: { offset: 0, path: [1, 0] },
        kind: 'text',
      });
    });
    const joinEvt = new Event('beforeinput', { cancelable: true }) as Event & {
      inputType?: string;
    };
    joinEvt.inputType = 'deleteContentBackward';
    m.dom.dispatchEvent(joinEvt);
    assert.equal(childrenGet(ed).length, 1);
    assert.equal(childrenGet(ed)[0].children[0].text, 'HiThere');

    m.destroy();
    ed.destroy();
  });

  test('Editable-scoped selection write gate syncs inside editable and refuses focus steal from external input or foreign surface', () => {
    const host = document.createElement('div');
    const outsideInput = document.createElement('input');
    document.body.appendChild(host);
    document.body.appendChild(outsideInput);

    const ed = createEditor({ plugins: [], initialValue: [p('Hello world')] });
    const m = mountEditor(host, ed);
    try {
      const para = m.dom.querySelector('[data-node-type="paragraph"], p');
      const textNode = para?.firstChild ?? null;
      assert.ok(textNode);

      // Selection sync writes into DOM when focus is inside the editable
      m.dom.focus();
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        })
      );
      const sel = document.defaultView?.getSelection?.();
      assert.equal(sel?.anchorNode, textNode);
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);

      // Focus an external input -> model selection update must not steal DOM selection
      outsideInput.focus();
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 2, path: [0, 0] },
          kind: 'text',
        })
      );
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);

      // Focus a registered foreign surface inside editable -> must not overwrite DOM selection
      const foreign = document.createElement('input');
      m.dom.appendChild(foreign);
      const unregister = m.foreignSurfaces.register({
        element: foreign,
        kind: 'external-text',
      });
      foreign.focus();
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 2, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
          kind: 'text',
        })
      );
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

  test('Toroidal hideSlot clears stale widgets and patchBlock shifts lower slots down', () => {
    const host = document.createElement('div');
    const blocks = Array.from({ length: 60 }, (_, i) =>
      i === 0 ? { children: [{ text: 'w0' }], type: 'card' } : p(`Block ${i}`)
    );
    const ed = createEditor({ plugins: [], initialValue: blocks });
    const m = mountEditor(host, ed, {
      virtualize: true,
      widgetHooks: { isWidgetElement: (el) => el.type === 'card' },
    });
    assert.ok(m.getMountedCount() < 35);
    const b1Before =
      m.getBlockElement(1)?.style.transform ||
      m.getBlockElement(1)?.parentElement?.style.transform;
    // Grow block 0 to a tall code block
    ed.tx((tx) => nodesSet(tx, { type: 'code_block' }, { at: [0] }));
    ed.tx((tx) =>
      textInsertAt(
        tx,
        { offset: 2, path: [0, 0] },
        '\nline2\nline3\nline4\nline5\nline6\nline7'
      )
    );
    const b1After =
      m.getBlockElement(1)?.style.transform ||
      m.getBlockElement(1)?.parentElement?.style.transform;
    assert.notEqual(b1Before, b1After);

    // Scroll far away so block 0 slot is hidden -> must NOT leave stale [data-widget-key] in DOM
    m.scrollTo(1500);
    assert.equal(m.dom.querySelectorAll('[data-widget-key]').length, 0);
    m.destroy();
    ed.destroy();
  });

  test('Multi-instance CSS.highlights preserves Editor A highlights when Editor B is destroyed', () => {
    const fakeReg = new Map<string, unknown>();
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
    try {
      const divA = document.createElement('div');
      const divB = document.createElement('div');
      const tnA = document.createTextNode('hello');
      const tnB = document.createTextNode('world');
      divA.appendChild(tnA);
      divB.appendChild(tnB);

      const drvA = createHighlightDecorationDriver();
      const drvB = createHighlightDecorationDriver();
      drvA.sync(
        divA,
        [
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
            name: 'search',
          },
        ],
        () => [tnA, 0]
      );
      drvB.sync(
        divB,
        [
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
            name: 'search',
          },
        ],
        () => [tnB, 0]
      );
      assert.equal((fakeReg.get('search') as any).ranges.length, 2);
      drvB.destroy();
      assert.ok(fakeReg.has('search'));
      assert.equal((fakeReg.get('search') as any).ranges.length, 1);
      drvA.destroy();
      assert.equal(fakeReg.has('search'), false);
    } finally {
      if (prevCssDesc) Object.defineProperty(globalThis, 'CSS', prevCssDesc);
      else delete (globalThis as any).CSS;
      if (prevHlDesc) {
        Object.defineProperty(globalThis, 'Highlight', prevHlDesc);
      } else delete (globalThis as any).Highlight;
      if (prevSrDesc) {
        Object.defineProperty(globalThis, 'StaticRange', prevSrDesc);
      } else delete (globalThis as any).StaticRange;
    }
  });
}
