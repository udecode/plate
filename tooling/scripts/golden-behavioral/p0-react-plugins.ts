import assert from 'node:assert/strict';

import {
  compilePlugins,
  keymap,
  keymapFacet,
  nodeSchema,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
} from 'platejs';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

import {
  createEditor,
  definePlugin,
  mountEditor,
  nodeView,
  p,
  Plate,
  PlateView,
  type RegisterP0Case,
  renderStaticHtml,
  usePluginStore,
} from './p0-shared';

// Section 3b: React Portals/Selectors, PlateView & Plugin API Contracts
export function registerP0ReactPluginCases(test: RegisterP0Case): void {
  test('usePluginStore selector, reactive PlateView props without remount, scoped nodeView + renderStatic', async () => {
    const StatePlug = definePlugin({
      build: () => [
        provide(pluginStoreFacet, {
          initialState: { count: 1 },
          key: 'state-plug',
        }),
      ],
      key: 'state-plug',
    });
    const WidgetPlug = definePlugin({
      key: 'scoped-widget',
      build: () => [
        ...nodeSchema({ type: 'scoped-widget', void: true }, 'scoped-widget'),
        nodeView({
          component: () =>
            React.createElement('span', { 'data-scoped-w': '1' }, 'W'),
          type: 'scoped-widget',
        }),
        provide(renderStaticFacet, {
          options: {},
          render: () => '<aside data-static-w="1">W</aside>',
          type: 'scoped-widget',
        }),
      ],
    });
    const StaticOnlyPlug = definePlugin({
      key: 'static-only-widget',
      build: () => [
        ...nodeSchema(
          { type: 'static-only-widget', void: true },
          'static-only-widget'
        ),
        provide(renderStaticFacet, {
          options: {},
          render: () => '<aside data-static-w="1">W</aside>',
          type: 'static-only-widget',
        }),
      ],
    });
    const edWithWidget = createEditor({
      plugins: [StatePlug, WidgetPlug, StaticOnlyPlug],
      initialValue: [
        { children: [{ text: '' }], type: 'scoped-widget' },
        { children: [{ text: '' }], type: 'static-only-widget' },
      ],
    });
    const widgetHtml = await renderStaticHtml(edWithWidget);
    assert.ok(
      widgetHtml.data.includes('<span data-scoped-w="1">W</span>'),
      widgetHtml.data
    );
    assert.ok(
      widgetHtml.data.includes('<aside data-static-w="1">W</aside>'),
      widgetHtml.data
    );

    // Editor WITHOUT WidgetPlug must NOT leak WidgetPlug
    const edWithout = createEditor({
      plugins: [],
      initialValue: [{ children: [{ text: 'plain' }], type: 'paragraph' }],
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

    // Primitive selector in usePluginStore must not loop, and PlateView updates without remounting
    let renderCount = 0;
    const onDerivedRender = () => {
      renderCount += 1;
    };
    function DerivedView({ onRender }: { readonly onRender: () => void }) {
      const doubled = usePluginStore(StatePlug, (s) => s.count * 2);
      React.useEffect(() => {
        onRender();
      });
      return React.createElement('div', { 'data-d': String(doubled) });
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
            onMount: (h) => {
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
            onMount: (h) => {
              if (h) mountCount += 1;
            },
            readOnly: true,
          })
        )
      );
    });
    assert.ok(renderCount < 5, `selector looped: ${renderCount}`);
    assert.equal(
      mountCount,
      1,
      'PlateView remounted on className/readOnly update'
    );
    const editableEl = hostDerived.querySelector<HTMLElement>('.c2');
    assert.ok(editableEl);
    assert.equal(editableEl.getAttribute('contenteditable'), 'false');
    assert.equal(editableEl.ariaReadOnly, 'true');
    rDerived.unmount();

    edWithWidget.destroy();
    edWithout.destroy();
  });

  test('Plugin API: empty key rejected, duplicate key refused, malformed shortcut rejected', () => {
    assert.throws(() => definePlugin({ key: '', build: () => [] }), TypeError);
    const p1 = definePlugin({ key: 'dup-key', build: () => [] });
    const p2 = definePlugin({ key: 'dup-key', build: () => [] });
    assert.throws(
      () => compilePlugins([p1, p2]),
      /Two plugins use the key "dup-key"/
    );
    assert.throws(
      () =>
        compilePlugins([
          definePlugin({
            build: () => [
              ...keymap('malformed-shortcut', {
                'mod+': () => true,
              }),
            ],
            key: 'malformed-shortcut',
          }),
        ]).getFacet(keymapFacet),
      TypeError
    );
  });

  test('Plugin API: configured renderStatic options and isolated readOnly shortcuts', async () => {
    const BaseCard = definePlugin({
      build: ({ options }) => [
        ...nodeSchema({ type: 'card', void: true }, 'card'),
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

    let viewerHits = 0;
    let chordHits = 0;
    let mutatingHits = 0;
    const ShortcutPlugin = definePlugin({
      build: () => [
        ...keymap('viewer-shortcuts', {
          'mod+b': () => {
            mutatingHits += 1;
            return true;
          },
          'mod+l': {
            handler: () => {
              viewerHits += 1;
              return true;
            },
            readOnly: true,
          },
          'shift+mod+m': {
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

    const ed = createEditor({
      initialValue: [p('hello'), { children: [{ text: '' }], type: 'card' }],
      plugins: [BaseCard.configure({ badge: 'v3' }), ShortcutPlugin],
    });
    const staticOut = await renderStaticHtml(ed);
    assert.ok(
      staticOut.data.includes('<span class="v2">v3</span>'),
      staticOut.data
    );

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

    const roEv = fireMod(handle.host, 'l');
    assert.equal(viewerHits, 1, 'readOnly: true shortcut did not run');
    assert.equal(roEv.defaultPrevented, true);

    const chordEv = fireMod(handle.host, 'M', { shiftKey: true });
    assert.equal(
      chordHits,
      1,
      'reordered uppercase shortcut did not normalize'
    );
    assert.equal(chordEv.defaultPrevented, true);

    // External interactive controls and composing events must never be hijacked
    const externalInput = document.createElement('input');
    document.body.appendChild(externalInput);
    assert.equal(fireMod(externalInput, 'l').defaultPrevented, false);
    assert.equal(
      fireMod(handle.host, 'l', { isComposing: true }).defaultPrevented,
      false
    );
    assert.equal(viewerHits, 1);
    externalInput.remove();

    const mutEv = fireMod(handle.host, 'b');
    assert.equal(mutatingHits, 0, 'default shortcut ran in readOnly mode');
    assert.equal(mutEv.defaultPrevented, false);

    // Destroy cleans up listeners
    handle.destroy();
    const afterDestroyEv = fireMod(handle.host, 'l');
    assert.equal(viewerHits, 1);
    assert.equal(afterDestroyEv.defaultPrevented, false);

    ed.destroy();
    host.remove();
  });
}
