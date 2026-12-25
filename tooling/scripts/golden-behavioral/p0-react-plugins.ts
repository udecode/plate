import assert from 'node:assert/strict';

import {
  childrenGet,
  compilePlugins,
  keymap,
  keymapFacet,
  metaGet,
  nodeSchema,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
} from 'platejs';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

import {
  bindWidget,
  createDocumentSession,
  createEditor,
  definePlugin,
  getBoundWidget,
  getBoundWidgetMap,
  mountEditor,
  p,
  Plate,
  PlateView,
  type RegisterP0Case,
  serializeToHtml,
  usePluginState,
} from './p0-shared';

// Section 3b: React Portals/Selectors, PlateView & Plugin API Contracts
export function registerP0ReactPluginCases(test: RegisterP0Case): void {
  test('Stable read singletons, usePluginState derived selector, reactive PlateView props, scoped bindWidget + renderStatic', () => {
    const ed = createEditor({ plugins: [], value: [p('stable')] });
    assert.strictEqual(childrenGet(ed, 'missing'), childrenGet(ed, 'missing'));
    assert.strictEqual(metaGet(ed), metaGet(ed));

    const StatePlug = definePlugin({
      build: () => [
        provide(pluginStoreFacet, {
          initialState: { count: 1 },
          key: 'state-plug',
        }),
      ],
      key: 'state-plug',
    });
    const WidgetPlug = bindWidget(
      definePlugin({ build: () => [], key: 'scoped-widget' }),
      () => React.createElement('span', { 'data-scoped-w': '1' }, 'W'),
      { renderStatic: () => '<aside data-static-w="1">W</aside>' }
    );
    const edWithWidget = createEditor({
      plugins: [StatePlug, WidgetPlug],
      value: [{ children: [{ text: '' }], type: 'scoped-widget' }],
    });
    assert.equal(
      serializeToHtml(edWithWidget),
      '<aside data-static-w="1">W</aside>'
    );

    // Editor WITHOUT WidgetPlug must NOT leak WidgetPlug via global map
    const edWithout = createEditor({
      plugins: [],
      value: [{ children: [{ text: 'plain' }], type: 'scoped-widget' }],
    });
    const hostWithout = document.createElement('div');
    const rWithout = createReactRoot(hostWithout);
    flushSync(() => {
      rWithout.render(
        React.createElement(
          Plate,
          { editor: edWithout },
          React.createElement(PlateView, {})
        )
      );
    });
    assert.equal(hostWithout.querySelector('[data-scoped-w="1"]'), null);
    rWithout.unmount();

    // Derived selector in usePluginState must not infinite-loop
    let renderCount = 0;
    const onDerivedRender = () => {
      renderCount += 1;
    };
    function DerivedView({ onRender }: { readonly onRender: () => void }) {
      const derived = usePluginState(StatePlug, (s) => ({
        doubled: s.count * 2,
      }));
      React.useEffect(() => {
        onRender();
      });
      return React.createElement('div', { 'data-d': String(derived.doubled) });
    }
    const hostDerived = document.createElement('div');
    const rDerived = createReactRoot(hostDerived);
    let mountCount = 0;
    flushSync(() => {
      rDerived.render(
        React.createElement(
          Plate,
          { editor: edWithWidget },
          React.createElement(DerivedView, { onRender: onDerivedRender }),
          React.createElement(PlateView, {
            className: 'c1',
            onMounted: (h) => {
              if (h) mountCount += 1;
            },
          })
        )
      );
    });
    flushSync(() => {
      rDerived.render(
        React.createElement(
          Plate,
          { editor: edWithWidget },
          React.createElement(DerivedView, { onRender: onDerivedRender }),
          React.createElement(PlateView, {
            className: 'c2',
            onMounted: (h) => {
              if (h) mountCount += 1;
            },
            readOnly: true,
          })
        )
      );
    });
    assert.ok(renderCount < 5, `derived selector looped: ${renderCount}`);
    assert.equal(
      mountCount,
      1,
      'PlateView remounted on className/readOnly update'
    );
    assert.equal(
      hostDerived.querySelector('.c2')?.getAttribute('contenteditable'),
      'false'
    );
    rDerived.unmount();

    ed.destroy();
    edWithWidget.destroy();
    edWithout.destroy();
  });

  test('Plugin API: cycle rejection, duplicate node owner refusal, fail-fast validation, and frozen descriptors', () => {
    // Fail-fast runtime validation (missing build() or key fails loudly)
    assert.throws(
      () =>
        definePlugin({
          key: 'bad-spec',
          withComponent: () => null,
        } as any),
      TypeError
    );
    const valid = definePlugin({
      build: () => [],
      key: 'valid-plugin',
      options: { count: 1 },
    });
    assert.equal(Object.isFrozen(valid), true);
    assert.throws(() => valid.configure('nope' as any), TypeError);
    assert.throws(() => definePlugin(new Date() as any), TypeError);
    assert.throws(() => valid.configure(new Map() as any), TypeError);
    assert.throws(
      () =>
        compilePlugins([
          definePlugin({
            build: () => [
              keymap('bad-shortcut', {
                'Mod+k': { handler: () => true, readOnly: 'yes' } as any,
              }),
            ],
            key: 'bad-shortcut',
          }),
        ]).getFacet(keymapFacet),
      TypeError
    );
    assert.throws(
      () =>
        compilePlugins([
          definePlugin({
            build: () => [
              keymap('malformed-shortcut', {
                'Mod+Mod+k': () => true,
              }),
            ],
            key: 'malformed-shortcut',
          }),
        ]).getFacet(keymapFacet),
      TypeError
    );
    const configured = valid.configure({ count: 2 });
    assert.equal(Object.isFrozen(configured), true);

    // Dependency cycle rejection
    const cycBRef: { handle?: any } = {};
    const cycA = definePlugin({
      build: () => [],
      key: 'cycle-a',
      get requires() {
        return cycBRef.handle ? [cycBRef.handle] : [];
      },
    });
    const cycB = definePlugin({
      build: () => [],
      key: 'cycle-b',
      requires: [cycA],
    });
    cycBRef.handle = cycB;
    assert.throws(
      () => compilePlugins([cycA]),
      /Circular plugin dependency: cycle-a -> cycle-b -> cycle-a/
    );

    // Duplicate node.type owner rejection
    const ownerOne = definePlugin({
      build: () => [nodeSchema({ type: 'callout' }, 'callout-one')],
      key: 'callout-one',
    });
    const ownerTwo = definePlugin({
      build: () => [nodeSchema({ type: 'callout' }, 'callout-two')],
      key: 'callout-two',
    });
    assert.throws(
      () => createEditor({ plugins: [ownerOne, ownerTwo] }),
      /Duplicate node type "callout"/
    );

    const compiled = compilePlugins([valid]);
    assert.equal(Object.isFrozen(compiled), true);
  });

  test('Plugin API: bindWidget + renderStatic override, and readOnly shortcuts stay isolated', () => {
    const BaseCard = definePlugin({
      build: ({ options }) => [
        nodeSchema({ type: 'card', void: true }, 'card'),
        provide(renderStaticFacet, {
          options,
          render: (_node, _html, opts) =>
            `<span class="v2">${String(opts?.badge)}</span>`,
          type: 'card',
        }),
      ],
      key: 'card',
      options: { badge: 'v1' },
    });
    const CardWidget = () =>
      React.createElement('span', { className: 'card-widget' }, 'CARD');
    const BoundCard = bindWidget(BaseCard, CardWidget, {
      renderStatic: (_node, _html, opts) =>
        `<span class="v2">${String(opts?.badge)}</span>`,
    });
    const extBound = getBoundWidget(BoundCard);
    assert.equal(extBound?.component, CardWidget);

    let viewerHits = 0;
    let chordHits = 0;
    let mutatingHits = 0;
    const ShortcutPlugin = definePlugin({
      build: () => [
        keymap('viewer-shortcuts', {
          'Mod+b': () => {
            mutatingHits += 1;
            return true;
          },
          'Mod+l': {
            handler: () => {
              viewerHits += 1;
              return true;
            },
            readOnly: true,
          },
          'Shift+Mod+M': {
            handler: () => {
              chordHits += 1;
              return true;
            },
            readOnly: true,
          },
        }),
      ],
      key: 'viewer-shortcuts',
    });
    const compiled = compilePlugins([
      BoundCard,
      BaseCard.configure({ badge: 'v3' }),
      ShortcutPlugin,
    ]);
    assert.equal(
      getBoundWidgetMap(compiled)
        .get('card')
        ?.renderStatic?.({ children: [{ text: '' }], type: 'card' }, ''),
      '<span class="v2">v3</span>',
      'getBoundWidgetMap did not bind configured options onto renderStatic'
    );

    const ed = createEditor({
      plugins: [BoundCard, BaseCard.configure({ badge: 'v3' }), ShortcutPlugin],
      session: createDocumentSession([
        { children: [{ text: 'hello' }], type: 'paragraph' },
      ]),
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountEditor(host, ed, { readOnly: true });

    const fireMod = (
      target: EventTarget,
      key: string,
      extra: Partial<KeyboardEventInit> = {}
    ) => {
      const ev = new window.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key,
        ...extra,
      });
      target.dispatchEvent(ev);
      return ev;
    };

    const roEv = fireMod(handle.dom, 'l');
    assert.equal(viewerHits, 1, 'readOnly: true shortcut did not run');
    assert.equal(roEv.defaultPrevented, true);

    const chordEv = fireMod(handle.dom, 'M', { shiftKey: true });
    assert.equal(
      chordHits,
      1,
      'reordered uppercase shortcut did not normalize'
    );
    assert.equal(chordEv.defaultPrevented, true);

    // Selection-scoped document keydown fires readOnly: true shortcuts on non-focusable read-only roots
    const textNode = handle.dom.querySelector(
      '[data-node-type="paragraph"], p'
    )?.firstChild;
    assert.ok(textNode, 'expected rendered paragraph text node');
    const domSel = window.getSelection();
    domSel?.removeAllRanges();
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 5);
    domSel?.addRange(range);
    const docRoEv = fireMod(document.body, 'l');
    assert.equal(
      viewerHits,
      2,
      'selection-scoped readOnly shortcut did not run'
    );
    assert.equal(docRoEv.defaultPrevented, true);

    // External interactive controls and composing events must never be hijacked
    const externalInput = document.createElement('input');
    const externalFocusable = document.createElement('div');
    externalFocusable.setAttribute('tabindex', '0');
    document.body.appendChild(externalInput);
    document.body.appendChild(externalFocusable);
    assert.equal(fireMod(externalInput, 'l').defaultPrevented, false);
    assert.equal(fireMod(externalFocusable, 'l').defaultPrevented, false);
    assert.equal(
      fireMod(document.body, 'l', { isComposing: true }).defaultPrevented,
      false
    );
    assert.equal(
      viewerHits,
      2,
      'external control or composing keydown hijacked'
    );
    externalInput.remove();
    externalFocusable.remove();

    const mutEv = fireMod(handle.dom, 'b');
    assert.equal(mutatingHits, 0, 'default shortcut ran in readOnly mode');
    assert.equal(mutEv.defaultPrevented, false);

    // Overriding 'Mod+l' via uppercase 'Mod+L' resets readOnly to false, and sibling [data-editor-root] is isolated
    let overriddenHits = 0;
    const Overridden = definePlugin({
      build: () => [
        keymap('viewer-shortcuts', {
          'Mod+L': () => {
            overriddenHits += 1;
            return true;
          },
        }),
      ],
      key: 'viewer-shortcuts-override',
      requires: [ShortcutPlugin],
    });
    const ed2 = createEditor({
      plugins: [Overridden],
      session: createDocumentSession([
        { children: [{ text: 'hello' }], type: 'paragraph' },
      ]),
    });
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const handle2 = mountEditor(host2, ed2, { readOnly: true });
    const ev2 = fireMod(handle2.dom, 'l');
    assert.equal(
      overriddenHits,
      0,
      'overridden bare shortcut leaked readOnly: true'
    );
    assert.equal(
      viewerHits,
      2,
      'sibling read-only editor hijacked keydown from second [data-editor-root]'
    );
    assert.equal(ev2.defaultPrevented, false);

    // Destroy cleans up document keydown listener
    handle.destroy();
    const afterDestroyEv = fireMod(document.body, 'l');
    assert.equal(
      viewerHits,
      2,
      'destroyed editor still handled document keydown'
    );
    assert.equal(afterDestroyEv.defaultPrevented, false);

    domSel?.removeAllRanges();
    handle2.destroy();
    ed.destroy();
    ed2.destroy();
    host.remove();
    host2.remove();
  });
}
