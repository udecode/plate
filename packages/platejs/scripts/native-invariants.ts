import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Window } from 'happy-dom';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import {
  blocksIn,
  correctionFacet,
  createEditor,
  decorationFacet,
  definePlugin,
  draw,
  getPluginStore,
  inject,
  insertText,
  invariantFacet,
  isElementNode,
  keymap,
  lifecycleFacet,
  pluginStoreFacet,
  point,
  provide,
  removeNode,
  safeUrl,
  setProps,
  span,
  textOf,
} from '../src/core';
import { getActiveElement } from '../src/dom/active';
import { domEvents } from '../src/dom/facets';
import {
  blurEditor,
  focusEditor,
  getEditableElement,
  isEditorFocused,
  mountedOf,
  resolveDOMNode,
} from '../src/dom/focus';
import { createForeignSurfaces } from '../src/dom/foreign';
import {
  ariaKeyShortcuts,
  combosOf,
  isComposingKeyEvent,
  isHotkey,
} from '../src/dom/hotkeys';
import { mountEditor, mountsOf } from '../src/dom/mount';
import { ParagraphPlugin } from '../src/subpaths/root/base';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

if (seedFlag && !Number.isFinite(selectedSeed)) {
  console.error(`Invalid --seed value: ${seedFlag}`);
  process.exit(2);
}

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;
  return {
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) % maxExclusive;
    },
  };
};

let casesRun = 0;

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && !name.includes(selectedCase)) return;
  casesRun += 1;
  fn();
};

const withHappyDom = (fn: (win: Window) => void) => {
  const win = new Window({ innerHeight: 600, innerWidth: 800 });
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  const prevEl = globalThis.Element;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEvent = globalThis.Event;
  const prevKeyboardEvent = globalThis.KeyboardEvent;
  const prevMutationObserver = globalThis.MutationObserver;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  Object.assign(globalThis, {
    document: win.document,
    Element: win.Element,
    Event: win.Event,
    getComputedStyle: win.getComputedStyle.bind(win),
    HTMLElement: win.HTMLElement,
    KeyboardEvent: win.KeyboardEvent,
    MutationObserver: win.MutationObserver,
    Node: win.Node,
    window: win,
  });
  try {
    fn(win);
  } finally {
    Object.assign(globalThis, {
      document: prevDoc,
      Element: prevEl,
      Event: prevEvent,
      getComputedStyle: prevGetComputedStyle,
      HTMLElement: prevHtmlEl,
      KeyboardEvent: prevKeyboardEvent,
      MutationObserver: prevMutationObserver,
      Node: prevNode,
      window: prevWin,
    });
    win.happyDOM?.close();
  }
};

runCase('mount-rendering-inject-and-safe-url', () => {
  withHappyDom((win) => {
    const InjectPlugin = definePlugin({
      build: () => [
        inject(
          (el) => ({
            attrs: {
              'data-tag': typeof el.tag === 'string' ? el.tag : 'default',
            },
            className: 'injected-para',
            style: { letterSpacing: '1px' },
          }),
          ['paragraph']
        ),
      ],
      key: 'nativeInject',
    });

    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'Hello' }], tag: 'intro', type: 'paragraph' },
      ],
      plugins: [ParagraphPlugin, InjectPlugin],
    });
    const host = win.document.createElement('div') as unknown as HTMLElement;
    win.document.body.append(host);

    const mounted = mountEditor(host, editor);
    try {
      assert.equal(mountsOf(editor).size, 1);
      assert.equal(mountedOf(editor), mounted);
      assert.equal(getEditableElement(editor), host);
      assert.equal(host.getAttribute('contenteditable'), 'true');

      const pKey = blocksIn(editor, span(0, editor.doc.size()))[0].key;
      const pDom = resolveDOMNode(editor, pKey);
      assert.ok(pDom, 'resolveDOMNode must resolve mounted paragraph');
      assert.equal(pDom.getAttribute('data-tag'), 'intro');
      assert.equal(pDom.classList.contains('injected-para'), true);
      assert.equal(pDom.style.letterSpacing, '1px');

      // Toggling readOnly via mounted.update preserves the host DOM node identity.
      mounted.update({ readOnly: true });
      assert.equal(getEditableElement(editor), host);
      assert.equal(host.getAttribute('contenteditable'), 'false');
      mounted.update({ readOnly: false });
      assert.equal(host.getAttribute('contenteditable'), 'true');

      // safeUrl blocks script-capable schemes and permits safe https/mailto URLs.
      const jsScheme = 'javascript';
      for (const bad of [
        `${jsScheme}:alert(1)`,
        `${jsScheme.toUpperCase()}:alert(1)`,
        'vbscript:msgbox(1)',
        'data:text/html,<script>alert(1)</script>',
      ]) {
        assert.equal(
          safeUrl(bad),
          null,
          `safeUrl must reject dangerous URL: ${bad}`
        );
      }
      assert.equal(
        safeUrl('https://platejs.org/docs'),
        'https://platejs.org/docs'
      );
      assert.equal(
        safeUrl('mailto:team@platejs.org'),
        'mailto:team@platejs.org'
      );

      assertCalibration('safe-url-rejects-javascript', 'safe-url', () => {
        if (safeUrl(`${jsScheme}:alert(1)`) === null) {
          throw new Error('safe-url rejected javascript scheme');
        }
      });
    } finally {
      mounted.destroy();
      editor.destroy();
    }
    assert.equal(mountsOf(editor).size, 0);
    assert.equal(mountedOf(editor), null);
  });
});

runCase('focus-shadow-dom-and-foreign-surfaces', () => {
  withHappyDom((win) => {
    const doc = win.document as unknown as Document;

    // 1. Nested open Shadow DOM activeElement piercing.
    const outerHost = doc.createElement('div');
    doc.body.append(outerHost);
    const outerShadow = outerHost.attachShadow({ mode: 'open' });
    const innerHost = doc.createElement('div');
    outerShadow.append(innerHost);
    const innerShadow = innerHost.attachShadow({ mode: 'open' });
    const deepInput = doc.createElement('input');
    innerShadow.append(deepInput);
    deepInput.focus();
    assert.equal(getActiveElement(doc), deepInput);

    // 2. Foreign surface ownership & active block resolution.
    const surfaces = createForeignSurfaces(doc.body);
    const foreignBox = doc.createElement('div');
    const foreignInput = doc.createElement('input');
    foreignBox.append(foreignInput);
    doc.body.append(foreignBox);
    const attrBox = doc.createElement('div');
    attrBox.setAttribute('data-foreign-surface', 'true');
    doc.body.append(attrBox);

    const stopForeign = surfaces.register(foreignBox, 'block-1' as never);
    assert.equal(surfaces.owns([foreignInput, foreignBox, doc.body]), true);
    assert.equal(surfaces.owns([attrBox, doc.body]), true);
    assert.equal(surfaces.owns([doc.body]), false);

    foreignInput.focus();
    assert.deepEqual([...surfaces.active()], ['block-1']);

    stopForeign();
    assert.equal(surfaces.owns([foreignInput, foreignBox, doc.body]), false);
    assert.deepEqual([...surfaces.active()], []);

    // 3. focusEditor / blurEditor / isEditorFocused + keymap isolation inside foreign/input targets.
    let keyHits = 0;
    const SpyKeyPlugin = definePlugin({
      build: () => [
        keymap('spy', {
          Ping: {
            handler: () => {
              keyHits += 1;
              return true;
            },
            keys: 'mod+k',
          },
        }),
      ],
      key: 'spy',
    });

    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'Focus target' }], type: 'paragraph' },
      ],
      plugins: [ParagraphPlugin, SpyKeyPlugin],
    });
    const host = doc.createElement('div');
    doc.body.append(host);
    const mounted = mountEditor(host, editor);

    try {
      assert.equal(focusEditor(editor), true);
      assert.equal(isEditorFocused(editor), true);

      // Direct Mod+K on host fires keymap and prevents default.
      const ownEv = new win.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key: 'k',
      }) as unknown as KeyboardEvent;
      host.dispatchEvent(ownEv);
      assert.equal(keyHits, 1);
      assert.equal(ownEv.defaultPrevented, true);

      // Mod+K originating inside a nested <input> must NOT fire editor keymap.
      const nestedInput = doc.createElement('input');
      host.append(nestedInput);
      const inputEv = new win.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key: 'k',
      }) as unknown as KeyboardEvent;
      nestedInput.dispatchEvent(inputEv);
      assert.equal(keyHits, 1);
      assert.equal(inputEv.defaultPrevented, false);

      // Mod+K originating inside a [data-foreign-surface] must NOT fire editor keymap.
      const nestedForeign = doc.createElement('div');
      nestedForeign.setAttribute('data-foreign-surface', 'true');
      host.append(nestedForeign);
      const foreignEv = new win.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key: 'k',
      }) as unknown as KeyboardEvent;
      nestedForeign.dispatchEvent(foreignEv);
      assert.equal(keyHits, 1);
      assert.equal(foreignEv.defaultPrevented, false);

      // Composing IME event must NOT fire editor keymap.
      const imeEv = new win.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        isComposing: true,
        key: 'k',
      }) as unknown as KeyboardEvent;
      host.dispatchEvent(imeEv);
      assert.equal(keyHits, 1);

      blurEditor(editor);
      assert.equal(isEditorFocused(editor), false);
    } finally {
      mounted.destroy();
      editor.destroy();
    }
  });
});

runCase('hotkeys-and-ime-composition-guards', () => {
  withHappyDom((win) => {
    const makeKey = (init: Record<string, unknown>) =>
      new win.KeyboardEvent('keydown', init) as unknown as KeyboardEvent;

    // Apple vs non-Apple mod normalization.
    const macModB = makeKey({ key: 'b', metaKey: true });
    assert.ok(combosOf(macModB, true).includes('mod+b'));
    assert.equal(isHotkey('mod+b', macModB, { platform: 'apple' }), true);
    assert.equal(isHotkey('mod+b', macModB, { platform: 'standard' }), false);

    const winModB = makeKey({ ctrlKey: true, key: 'b' });
    assert.ok(combosOf(winModB, false).includes('mod+b'));
    assert.equal(isHotkey('mod+b', winModB, { platform: 'standard' }), true);
    assert.equal(isHotkey('mod+b', winModB, { platform: 'apple' }), false);

    // IME guards: isComposing, key === 'Process', keyCode === 229.
    assert.equal(
      isComposingKeyEvent(makeKey({ isComposing: true, key: 'a' })),
      true
    );
    assert.equal(isComposingKeyEvent(makeKey({ key: 'Process' })), true);
    const key229 = makeKey({ key: 'a' });
    Object.defineProperty(key229, 'keyCode', { value: 229 });
    assert.equal(isComposingKeyEvent(key229), true);
    assert.equal(isComposingKeyEvent(makeKey({ key: 'a' })), false);

    // ariaKeyShortcuts produces standard ARIA strings.
    const aria = ariaKeyShortcuts(['mod+b'], { platform: 'standard' });
    assert.ok(aria && aria.includes('Control+B'));
  });
});

runCase('decorations-lifecycle-invariants-and-position-mapping', () => {
  withHappyDom((win) => {
    const order: string[] = [];
    let unmounted = false;

    const LifecyclePlugin = definePlugin({
      build: () => [
        provide(pluginStoreFacet, {
          initialState: { highlighted: false },
          key: 'nativeDeco',
        }),
        provide(decorationFacet, {
          *nodes(state, { editor, readOnly }) {
            if (
              readOnly ||
              !getPluginStore(editor, 'nativeDeco').get('highlighted')
            ) {
              return;
            }
            const first = blocksIn(state, span(0, state.doc.size()))[0];
            if (!first) return;
            yield [
              first.key,
              {
                from: 0,
                kind: 'mark',
                spec: draw({
                  attrs: { 'data-native-deco': 'yes' },
                  tag: 'span',
                }),
                to: first.end - first.start,
              },
            ];
          },
          observe: ({ editor, refresh }) =>
            getPluginStore(editor, 'nativeDeco').subscribe(() => refresh([])),
          pluginKey: 'nativeDeco',
        }),
        provide(lifecycleFacet, {
          before: () => {
            order.push('before');
          },
          key: 'nativeDeco',
          mount: () => {
            order.push('mount');
            return () => {
              unmounted = true;
            };
          },
          onCommit: () => {
            order.push('onCommit');
          },
        }),
        provide(invariantFacet, {
          check: (_start, next) => {
            const first = blocksIn(next, span(0, next.doc.size()))[0];
            if (first && textOf(next, first.key).includes('FORBIDDEN')) {
              return 'forbidden-text';
            }
            return null;
          },
          pluginKey: 'nativeDeco',
        }),
        provide(correctionFacet, {
          check: (_old, next) => {
            const steps: Array<{
              at: ReturnType<typeof point>;
              kind: 'props';
              set: Record<string, boolean>;
              unset: string[];
            }> = [];
            for (const [, at, node] of next.nodes(span(0, next.size()))) {
              if (isElementNode(node) && node.needsRepair === true) {
                steps.push({
                  at,
                  kind: 'props',
                  set: { repaired: true },
                  unset: ['needsRepair'],
                });
              }
            }
            return steps;
          },
          id: 'nativeAutoTag',
          type: '*',
        }),
      ],
      key: 'nativeDeco',
    });

    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'hello world' }], type: 'paragraph' },
      ],
      plugins: [ParagraphPlugin, LifecyclePlugin],
    });
    const host = win.document.createElement('div') as unknown as HTMLElement;
    win.document.body.append(host);
    const mounted = mountEditor(host, editor);

    try {
      assert.deepEqual(order, ['mount']);

      // Invariant refusal prevents commit and preserves document.
      const refused = editor.updateResult((tx) => {
        insertText(tx, 'FORBIDDEN', span(1, 1));
      });
      assert.equal(refused.status, 'refused');
      assert.equal(
        textOf(editor, blocksIn(editor, span(0, editor.doc.size()))[0].key),
        'hello world'
      );

      // Valid edit fires before -> onCommit, and receipt.map maps points accurately.
      const rng = createRng(selectedSeed ?? 20_261_221);
      const trials = isLight ? 25 : 100;
      let reachedInsertMap = false;
      let reachedDeleteMap = false;

      const receipt = editor.update((tx) => {
        insertText(tx, 'XYZ', span(2, 2));
      });
      assert.ok(receipt);
      // First 'before' came from the refused edit (no onCommit); second pair is the valid edit.
      assert.deepEqual(order, ['mount', 'before', 'before', 'onCommit']);

      // Point at pos 7 ('w' in 'hello world', before insert at pos 2) shifts by +3 -> 10.
      const mapped = receipt.map(point(7));
      assert.equal(mapped.pieces[0]?.anchor.pos, 10);
      reachedInsertMap = true;

      for (let i = 0; i < trials; i += 1) {
        const block = blocksIn(editor, span(0, editor.doc.size()))[0];
        const len = block.end - block.start;
        if (len > 4 && rng.int(2) === 0) {
          const cutPos = block.start + 1 + rng.int(len - 2);
          const delReceipt = editor.update((tx) => {
            tx.step({
              fit: 'precise',
              insert: { openEnd: 0, openStart: 0, value: { children: [] } },
              kind: 'replace',
              range: span(cutPos, cutPos + 1),
            });
          });
          if (delReceipt) {
            const afterEnd = delReceipt.map(point(block.end)).pieces[0]?.anchor
              .pos;
            assert.equal(afterEnd, block.end - 1);
            reachedDeleteMap = true;
          }
        } else {
          const insPos = block.start + rng.int(len + 1);
          const insReceipt = editor.update((tx) => {
            insertText(tx, 'a', span(insPos, insPos));
          });
          if (insReceipt) {
            const afterEnd = insReceipt.map(point(block.end)).pieces[0]?.anchor
              .pos;
            assert.equal(afterEnd, block.end + 1);
          }
        }
      }

      assertReached('position-map-insert', reachedInsertMap);
      assertReached('position-map-delete', reachedDeleteMap);

      // Correction facet runs automatically on commit.
      editor.update((tx) => {
        setProps(tx, blocksIn(editor, span(0, editor.doc.size()))[0].key, {
          needsRepair: true,
        });
      });
      const blockAfter = blocksIn(editor, span(0, editor.doc.size()))[0];
      assert.equal(blockAfter.node.needsRepair, undefined);
      assert.equal(blockAfter.node.repaired, true);

      // Store-driven mark decoration mounts and clears cleanly.
      assert.equal(host.querySelector('[data-native-deco="yes"]'), null);
      getPluginStore(editor, 'nativeDeco').set({ highlighted: true });
      assert.ok(host.querySelector('[data-native-deco="yes"]'));
      getPluginStore(editor, 'nativeDeco').set({ highlighted: false });
      assert.equal(host.querySelector('[data-native-deco="yes"]'), null);
    } finally {
      mounted.destroy();
      editor.destroy();
    }
    assert.equal(unmounted, true);
  });
});

runCase('dom-events-and-multi-mount-isolation', () => {
  withHappyDom((win) => {
    let clicks = 0;
    const ClickPlugin = definePlugin({
      build: () => [
        domEvents({
          click: () => {
            clicks += 1;
          },
        }),
      ],
      key: 'nativeClick',
    });

    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'one' }], type: 'paragraph' },
        { children: [{ text: 'two' }], type: 'paragraph' },
      ],
      plugins: [ParagraphPlugin, ClickPlugin],
    });
    const hostA = win.document.createElement('div') as unknown as HTMLElement;
    const hostB = win.document.createElement('div') as unknown as HTMLElement;
    win.document.body.append(hostA, hostB);

    const mountA = mountEditor(hostA, editor);
    const mountB = mountEditor(hostB, editor);

    try {
      assert.equal(mountsOf(editor).size, 2);

      hostA.dispatchEvent(new win.Event('click', { bubbles: true }));
      hostB.dispatchEvent(new win.Event('click', { bubbles: true }));
      assert.equal(clicks, 2);

      // Destroying mountB leaves mountA intact and removes mountB listeners.
      mountB.destroy();
      assert.equal(mountsOf(editor).size, 1);
      assert.equal(mountedOf(editor), mountA);

      hostB.dispatchEvent(new win.Event('click', { bubbles: true }));
      assert.equal(clicks, 2);

      hostA.dispatchEvent(new win.Event('click', { bubbles: true }));
      assert.equal(clicks, 3);

      // Removing a block updates surviving mountA without throwing.
      const secondKey = blocksIn(editor, span(0, editor.doc.size()))[1].key;
      editor.update((tx) => {
        removeNode(tx, secondKey);
      });
      assert.equal(blocksIn(editor, span(0, editor.doc.size())).length, 1);
      assert.equal(
        isElementNode(blocksIn(editor, span(0, editor.doc.size()))[0].node),
        true
      );
    } finally {
      mountA.destroy();
      editor.destroy();
    }
    assert.equal(mountsOf(editor).size, 0);
  });
});

runCase('structural-dom-safety-guards', () => {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const domRoot = path.resolve(scriptDir, '../src/dom');
  const violations: string[] = [];

  for (const entry of fs.readdirSync(domRoot, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith('.ts') ||
      entry.name.endsWith('.spec.ts')
    ) {
      continue;
    }
    const source = fs.readFileSync(path.join(domRoot, entry.name), 'utf-8');
    if (
      entry.name !== 'active.ts' &&
      /\bdocument\.activeElement\b/.test(source)
    ) {
      violations.push(
        `dom/${entry.name}: reads document.activeElement directly instead of getActiveElement()`
      );
    }
    if (entry.name !== 'trusted-html.ts' && /\.innerHTML\s*=/.test(source)) {
      violations.push(
        `dom/${entry.name}: assigns innerHTML directly instead of trusted-html helper`
      );
    }
  }

  assert.equal(
    violations.length,
    0,
    `DOM structural safety violations:\n${violations.join('\n')}`
  );
});

assert.ok(
  casesRun > 0,
  `No native invariant cases matched --case=${selectedCase ?? '<all>'}`
);
console.log(
  `native-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
