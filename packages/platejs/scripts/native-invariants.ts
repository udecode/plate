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
  childrenGet,
  type Commit,
  createEditor,
  createView,
  decorationFacet,
  definePlugin,
  type Descendant,
  DOMHostPort,
  nodeKey,
  type Path,
  type Point,
  provide,
  type TextSelection,
} from '../src/core';
import {
  preserveRuntimeStyles,
  type RuntimeStyleLayer,
  setRuntimeStyle,
} from '../src/dom/dom-tree';
import {
  classifyEditableTarget,
  type EditableTargetKind,
  isEditableActiveTarget,
  isEditableFocusedElement,
} from '../src/dom/editing-host';
import { createForeignSurfaceRegistry } from '../src/dom/foreign-surface';
import {
  createCompositionLease,
  mapCompositionCommit,
  setCompositionLease,
  syncCompositionPin,
} from '../src/dom/ime-runtime';
import { mountEditor } from '../src/dom/mount';
import {
  getInlineDecorationHostStore,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
} from '../src/dom/mount-decorators';
import { registerClosedShadowRoot } from '../src/dom/platform';
import { createSlotPinRegistry } from '../src/dom/reconciler';
import {
  descOwned,
  isAnyMountedRootEditableFocused,
  registerMountedRootEditable,
} from '../src/dom/roots/state';
import {
  adjustVirtualHideSuppress,
  isVirtualHideSuppressed,
  resetVirtualHideSuppress,
  restoreUnlockedInlineVoids,
  writeEditableDOMSelection,
} from '../src/dom/selection-writes';
import { ParagraphPlugin } from '../src/features/basic';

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

const withHappyDom = (fn: (win: Window, doc: Document) => void) => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  try {
    fn(win, doc);
  } finally {
    win.happyDOM?.close();
  }
};

const p = (text: string): Descendant => ({ children: [{ text }], type: 'p' });

runCase('style-layers', () => {
  const rng = createRng(selectedSeed ?? 20_261_226);
  const ops = isLight ? 80 : 300;
  const layers: readonly RuntimeStyleLayer[] = [
    'chrome',
    'pagination',
    'virtual',
  ];
  const propPool = [
    'position',
    '--editor-page-gap',
    'top',
    'transform',
    'inset-inline',
  ] as const;
  const valuesByProp: Record<(typeof propPool)[number], readonly string[]> = {
    '--editor-page-gap': ['16px', '24px', '48px'],
    'inset-inline': ['0px', '4px'],
    position: ['relative', 'absolute'],
    top: ['0px', '12px'],
    transform: ['translateY(0px)', 'translateY(64px)'],
  };

  withHappyDom((_win, doc) => {
    const el = doc.createElement('div');
    doc.body.appendChild(el);
    // Independent reference oracle: prop -> [chrome, pagination, virtual]
    const ref = new Map<
      string,
      [string | undefined, string | undefined, string | undefined]
    >();
    let reachedOverride = false;
    let reachedRestore = false;
    let reachedAuthoredWin = false;

    const refEff = (prop: string) => {
      const s = ref.get(prop);
      return s?.[2] ?? s?.[1] ?? s?.[0] ?? '';
    };

    for (let step = 0; step < ops; step += 1) {
      const li = rng.int(3);
      const layer = layers[li];
      const prop = propPool[rng.int(propPool.length)];
      const clear = rng.int(3) === 0;
      const val = clear
        ? null
        : valuesByProp[prop][rng.int(valuesByProp[prop].length)];

      const prevStack = ref.get(prop);
      if (li === 2 && val && (prevStack?.[0] || prevStack?.[1])) {
        reachedOverride = true;
      }
      if (
        li === 2 &&
        clear &&
        prevStack?.[2] &&
        (prevStack[0] || prevStack[1])
      ) {
        reachedRestore = true;
      }

      setRuntimeStyle(el, layer, { [prop]: val });
      const stack = ref.get(prop) ?? [undefined, undefined, undefined];
      stack[li] = val ?? undefined;
      if (stack[0] || stack[1] || stack[2]) ref.set(prop, stack);
      else ref.delete(prop);

      for (const k of propPool) {
        assert.equal(
          el.style.getPropertyValue(k),
          refEff(k),
          `[LAW-STYLE-LAYER-PRECEDENCE] step=${step} prop=${k}`
        );
      }

      // Check reconciliation preservation against both authored and clean `next` elements.
      const next = doc.createElement('div');
      const virtual = step % 2 === 0;
      if (!virtual) next.style.setProperty('position', 'sticky');
      preserveRuntimeStyles(el, next, virtual);

      for (const k of propPool) {
        const s = ref.get(k);
        const eff = refEff(k);
        if (!eff) continue;
        if (!virtual && k === 'position' && !s?.[2]) {
          reachedAuthoredWin = true;
          assert.equal(
            next.style.getPropertyValue('position'),
            'sticky',
            `[LAW-STYLE-RECONCILE-SURVIVAL] authored position must win over non-virtual layer`
          );
        } else {
          assert.equal(
            next.style.getPropertyValue(k),
            eff,
            `[LAW-STYLE-RECONCILE-SURVIVAL] step=${step} virtual=${virtual} prop=${k}`
          );
        }
      }
    }

    assertReached('style-layers:virtual-override', reachedOverride);
    assertReached('style-layers:virtual-restore', reachedRestore);
    assertReached('style-layers:authored-win', reachedAuthoredWin);

    // Live linear virtualize: must preserve pagination `--editor-page-gap` across redraws.
    const checkLinearVirtualize = (corruptCssText: boolean) => {
      const editor = createEditor({
        plugins: [ParagraphPlugin],
        value: { children: Array.from({ length: 40 }, (_, i) => p(`b${i}`)) },
      });
      const host = doc.createElement('div');
      doc.body.appendChild(host);
      const view = mountEditor(host, editor, {
        estimatedBlockSize: 32,
        overscan: 2,
        viewportHeightPx: 160,
        virtualize: true,
      });
      try {
        const blk = view.getBlockElement(0);
        assert.ok(blk, '[LAW-STYLE-LINEAR-VIRTUALIZE] mounted block 0');
        setRuntimeStyle(blk, 'pagination', { '--editor-page-gap': '24px' });
        setRuntimeStyle(blk, 'chrome', { position: 'relative' });
        assert.equal(
          blk.style.position,
          'absolute',
          '[LAW-STYLE-LINEAR-VIRTUALIZE] virtual position:absolute must beat chrome position:relative'
        );
        setRuntimeStyle(blk, 'chrome', { position: null });
        assert.equal(
          blk.style.position,
          'absolute',
          '[LAW-STYLE-LINEAR-VIRTUALIZE] clearing chrome position must preserve virtual position:absolute'
        );
        if (corruptCssText) {
          blk.style.cssText = 'position:absolute;top:0';
        } else {
          view.flush({ blockIndices: [0] });
        }
        assert.equal(
          blk.style.getPropertyValue('--editor-page-gap'),
          '24px',
          '[LAW-STYLE-LINEAR-VIRTUALIZE] --editor-page-gap must survive virtual redraw'
        );
      } finally {
        view.destroy();
        host.remove();
        editor.destroy();
      }
    };

    checkLinearVirtualize(false);
    assertCalibration(
      'style-layers:cssText-clobber-mutant',
      'LAW-STYLE-LINEAR-VIRTUALIZE',
      () => checkLinearVirtualize(true)
    );
  });
});

runCase('focus-target-authority', () => {
  withHappyDom((_win, doc) => {
    const editable = doc.createElement('div');
    editable.setAttribute('data-editor', 'true');
    editable.setAttribute('contenteditable', 'true');
    doc.body.appendChild(editable);

    const textSpan = doc.createElement('span');
    textSpan.textContent = 'hello';
    editable.appendChild(textSpan);

    const ceFalse = doc.createElement('div');
    ceFalse.setAttribute('contenteditable', 'false');
    const ceFalseLabel = doc.createElement('span');
    const nestedInput = doc.createElement('input');
    const nestedButton = doc.createElement('button');
    const nestedRoleBtn = doc.createElement('div');
    nestedRoleBtn.setAttribute('role', 'button');
    ceFalse.append(ceFalseLabel, nestedInput, nestedButton, nestedRoleBtn);
    editable.appendChild(ceFalse);

    const directSelect = doc.createElement('select');
    const directTextarea = doc.createElement('textarea');
    editable.append(directSelect, directTextarea);

    const foreignEl = doc.createElement('div');
    foreignEl.setAttribute('data-foreign-surface', 'external-text');
    const foreignInner = doc.createElement('span');
    const foreignCeFalse = doc.createElement('div');
    foreignCeFalse.setAttribute('contenteditable', 'false');
    const foreignCeFalseInner = doc.createElement('span');
    foreignCeFalse.appendChild(foreignCeFalseInner);
    foreignEl.append(foreignInner, foreignCeFalse);
    editable.appendChild(foreignEl);

    const nestedEditor = doc.createElement('div');
    nestedEditor.setAttribute('data-editor', 'true');
    const nestedEditorText = doc.createElement('span');
    const nestedEditorCeFalse = doc.createElement('div');
    nestedEditorCeFalse.setAttribute('contenteditable', 'false');
    const nestedEditorCeFalseInner = doc.createElement('span');
    nestedEditorCeFalse.appendChild(nestedEditorCeFalseInner);
    nestedEditor.append(nestedEditorText, nestedEditorCeFalse);
    editable.appendChild(nestedEditor);

    const outside = doc.createElement('div');
    doc.body.appendChild(outside);

    // Owned block-void content inside a registered foreign-widget remains editable.
    const foreignSurfaces = createForeignSurfaceRegistry();
    const voidHost = doc.createElement('div');
    voidHost.setAttribute('data-editor-void', 'true');
    const voidContent = doc.createElement('div');
    voidContent.setAttribute('data-widget-content', 'true');
    const voidInner = doc.createElement('span');
    voidContent.appendChild(voidInner);
    voidHost.appendChild(voidContent);
    editable.appendChild(voidHost);
    foreignSurfaces.register({ element: voidHost, kind: 'foreign-widget' });

    const expected: ReadonlyArray<
      readonly [EventTarget | null, EditableTargetKind]
    > = [
      [editable, 'editable'],
      [textSpan, 'editable'],
      [textSpan.firstChild, 'editable'],
      [ceFalseLabel, 'non-editable-child'],
      [nestedInput, 'nested-control'],
      [nestedButton, 'nested-control'],
      [nestedRoleBtn, 'nested-control'],
      [directSelect, 'nested-control'],
      [directTextarea, 'nested-control'],
      [foreignEl, 'foreign'],
      [foreignInner, 'foreign'],
      [foreignCeFalseInner, 'foreign'],
      [nestedEditor, 'nested-editor'],
      [nestedEditorText, 'nested-editor'],
      [nestedEditorCeFalseInner, 'nested-editor'],
      [outside, 'outside'],
      [null, 'outside'],
      [voidInner, 'editable'],
    ];

    for (const [target, want] of expected) {
      assert.equal(
        classifyEditableTarget(editable, target, foreignSurfaces),
        want,
        `[LAW-FOCUS-CLASSIFY-MATRIX] unexpected classification for ${want}`
      );
      if (target && (target as Node).nodeType === 1) {
        assert.equal(
          isEditableActiveTarget(editable, target as Element, foreignSurfaces),
          want === 'editable',
          `[LAW-FOCUS-CLASSIFY-MATRIX] isEditableActiveTarget mismatch for ${want}`
        );
      }
    }

    assert.equal(
      descOwned(editable, ceFalseLabel),
      true,
      '[LAW-FOCUS-DESC-OWNED] non-editable void descendant stays owned for nested plugin events'
    );
    assert.equal(
      descOwned(editable, nestedButton),
      true,
      '[LAW-FOCUS-DESC-OWNED] nested button stays owned for nested plugin events'
    );
    assert.equal(
      descOwned(editable, nestedInput),
      false,
      '[LAW-FOCUS-DESC-OWNED] form control inside editable is not descOwned'
    );
    assert.equal(
      descOwned(editable, nestedEditorText),
      false,
      '[LAW-FOCUS-DESC-OWNED] nested editor descendant is not descOwned'
    );
    assert.equal(
      descOwned(editable, foreignInner),
      false,
      '[LAW-FOCUS-DESC-OWNED] foreign surface descendant is not descOwned'
    );

    // Closed Shadow DOM piercing via registerClosedShadowRoot + isAnyMountedRootEditableFocused.
    const shadowHost = doc.createElement('div');
    doc.body.appendChild(shadowHost);
    const closedShadow = shadowHost.attachShadow({ mode: 'closed' });
    registerClosedShadowRoot(shadowHost, closedShadow);
    const shadowEditable = doc.createElement('div');
    shadowEditable.setAttribute('data-editor', 'true');
    shadowEditable.setAttribute('contenteditable', 'true');
    shadowEditable.tabIndex = 0;
    closedShadow.appendChild(shadowEditable);
    const editor = createEditor({
      plugins: [ParagraphPlugin],
      value: { children: [p('shadow')] },
    });
    const unregRoot = registerMountedRootEditable(editor, 'main', {
      dom: shadowEditable,
    } as Parameters<typeof registerMountedRootEditable>[2]);
    try {
      shadowEditable.focus();
      assert.equal(
        isEditableFocusedElement(shadowEditable),
        true,
        '[LAW-FOCUS-SHADOW-PIERCE] closed shadow editable must be recognized as focused'
      );
      assert.equal(
        isAnyMountedRootEditableFocused(editor),
        true,
        '[LAW-FOCUS-SHADOW-PIERCE] mounted root focus must pierce closed shadow DOM'
      );
      const shadowInput = doc.createElement('input');
      shadowEditable.appendChild(shadowInput);
      shadowInput.focus();
      assert.equal(
        isEditableFocusedElement(shadowEditable),
        false,
        '[LAW-FOCUS-SHADOW-PIERCE] nested input inside shadow editable must not count as editor focus'
      );
      assert.equal(
        isAnyMountedRootEditableFocused(editor),
        false,
        '[LAW-FOCUS-SHADOW-PIERCE] nested input inside shadow root must not count as mounted root focus'
      );
    } finally {
      unregRoot();
      editor.destroy();
    }

    const assertFocusPredicate = (check: (hostEl: HTMLElement) => boolean) => {
      editable.focus();
      assert.equal(
        check(editable),
        true,
        '[LAW-FOCUS-CLASSIFY-MATRIX] focused editable must pass focus check'
      );
      nestedInput.focus();
      assert.equal(
        check(editable),
        false,
        '[LAW-FOCUS-CLASSIFY-MATRIX] nested input must not pass editor focus check'
      );
    };
    assertFocusPredicate((hostEl) => isEditableFocusedElement(hostEl));
    assertCalibration(
      'focus-target-authority:naive-contains-mutant',
      'LAW-FOCUS-CLASSIFY-MATRIX',
      () =>
        assertFocusPredicate((hostEl) =>
          Boolean(doc.activeElement && hostEl.contains(doc.activeElement))
        )
    );

    // Selection write intent split: resetRanges:true does NOT detach/re-attach end Text node,
    // while resetRanges:'repaint' DOES cycle end Text node for WebKit interior-span repaint.
    const selHost = doc.createElement('div');
    selHost.setAttribute('data-editor', 'true');
    selHost.setAttribute('contenteditable', 'true');
    selHost.tabIndex = 0;
    const spanA = doc.createElement('span');
    const txtA = doc.createTextNode('alpha');
    spanA.appendChild(txtA);
    const spanB = doc.createElement('span');
    const txtB = doc.createTextNode('beta');
    spanB.appendChild(txtB);
    selHost.append(spanA, spanB);
    doc.body.appendChild(selHost);
    selHost.focus();

    let endRemovals = 0;
    const origRemove = txtB.remove.bind(txtB);
    txtB.remove = () => {
      endRemovals += 1;
      origRemove();
    };

    writeEditableDOMSelection(selHost, txtA, 1, txtB, 3);
    assert.equal(
      endRemovals,
      0,
      '[LAW-FOCUS-REPAINT-INTENT] initial write must not cycle end text node'
    );
    writeEditableDOMSelection(selHost, txtA, 1, txtB, 3, { resetRanges: true });
    assert.equal(
      endRemovals,
      0,
      '[LAW-FOCUS-REPAINT-INTENT] resetRanges:true (focus) must not cycle end text node'
    );
    writeEditableDOMSelection(selHost, txtA, 1, txtB, 3, {
      resetRanges: 'repaint',
    });
    assert.equal(
      endRemovals,
      1,
      '[LAW-FOCUS-REPAINT-INTENT] resetRanges:"repaint" must cycle end text node once'
    );

    // Live decorator refresh must not steal focus from nested widget <input>.
    const refEditor = createEditor({
      plugins: [ParagraphPlugin],
      value: { children: [p('hello world')] },
    });
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const view = mountEditor(host, refEditor);
    try {
      const widget = doc.createElement('div');
      widget.setAttribute('contenteditable', 'false');
      const input = doc.createElement('input');
      widget.appendChild(input);
      view.dom.appendChild(widget);
      input.focus();
      assert.equal(doc.activeElement, input);
      view.flush({ blockIndices: [0] });
      assert.equal(
        doc.activeElement,
        input,
        '[LAW-FOCUS-DECORATOR-REFRESH] decorator refresh must not steal focus from nested input'
      );
    } finally {
      view.destroy();
      host.remove();
      refEditor.destroy();
    }
  });
});

runCase('ime-fsm-and-pins', () => {
  const rng = createRng(selectedSeed ?? 20_261_227);
  const steps = isLight ? 60 : 200;

  withHappyDom((_win, doc) => {
    const editable = doc.createElement('div');
    doc.body.appendChild(editable);
    const pins = createSlotPinRegistry();
    const slotView = {
      clearPins: pins.clearPins,
      getBlockElement: () => null,
      getMountedCount: () => 0,
      isPinned: pins.isPinned,
      mountAll: () => {},
      patchBlock: () => {},
      pinBlock: pins.pinBlock,
      unpinBlock: pins.unpinBlock,
    };

    const lease = createCompositionLease();
    const range = (a: Point, f = a): TextSelection => ({
      anchor: a,
      focus: f,
      kind: 'text',
    });

    let reachedLeafDelete = false;
    let reachedBlockDelete = false;
    let reachedBlockShift = false;
    let reachedRejected = false;
    let reachedNodePhase = false;

    const assertLeaseInvariants = (ctx: string) => {
      assert.equal(
        lease.active,
        lease.phase === 'text' || lease.phase === 'node',
        `[LAW-IME-FSM-TRANSITIONS] active/phase mismatch (${ctx})`
      );
      if (lease.active && lease.parentPath) {
        assert.ok(
          lease.blockIndex >= 0,
          `[LAW-IME-FSM-TRANSITIONS] active lease with live parentPath must have non-negative blockIndex (${ctx})`
        );
      } else {
        assert.equal(
          lease.blockIndex,
          -1,
          `[LAW-IME-FSM-TRANSITIONS] inactive or detached lease must clear blockIndex (${ctx})`
        );
      }
    };

    for (let i = 0; i < steps; i += 1) {
      const action = rng.int(7);
      if (action === 0) {
        const blk = rng.int(4);
        setCompositionLease(lease, slotView, true, {
          offset: 2,
          path: [blk, 0],
        });
        assert.equal(lease.phase, 'text');
        assert.equal(pins.isPinned(blk, 'composition'), true);
      } else if (action === 1) {
        const blk = rng.int(4);
        setCompositionLease(
          lease,
          slotView,
          true,
          { offset: 0, path: [blk, 0] },
          'node'
        );
        reachedNodePhase = true;
        assert.equal(lease.phase, 'node');
        assert.equal(pins.isPinned(blk, 'composition'), true);
      } else if (action === 2 && !lease.active) {
        lease.phase = 'rejected';
        reachedRejected = true;
        setCompositionLease(lease, slotView, false);
        assert.equal(
          lease.phase,
          'rejected',
          '[LAW-IME-FSM-TRANSITIONS] rejected phase stays rejected across inactive sync'
        );
      } else if (action === 3 && lease.active && lease.blockIndex > 0) {
        const before = lease.blockIndex;
        const commit = {
          steps: [
            {
              index: 0,
              insert: [p('inserted')],
              kind: 'spliceChildren',
              path: [],
              removed: [],
            },
          ],
        } as unknown as Commit;
        mapCompositionCommit(lease, null, commit, undefined, range);
        syncCompositionPin(slotView, lease.blockIndex);
        reachedBlockShift = true;
        assert.equal(
          lease.blockIndex,
          before + 1,
          '[LAW-IME-FSM-TRANSITIONS] remote insert before must shift blockIndex +1'
        );
        assert.equal(pins.isPinned(before + 1, 'composition'), true);
      } else if (action === 4 && lease.active && lease.startPoint) {
        const blk = lease.blockIndex;
        const commit = {
          steps: [
            {
              index: 0,
              insert: [],
              kind: 'spliceChildren',
              path: [blk],
              removed: [{ text: 'old' }],
            },
          ],
        } as unknown as Commit;
        mapCompositionCommit(lease, null, commit, undefined, range);
        reachedLeafDelete = true;
        assert.equal(
          lease.startPoint,
          null,
          '[LAW-IME-LEAF-DELETE-PIN] leaf deletion must map startPoint to null'
        );
        assert.equal(
          lease.blockIndex,
          blk,
          '[LAW-IME-LEAF-DELETE-PIN] deleting text leaf must keep composing block pinned via parentPath'
        );
      } else if (action === 5 && lease.active) {
        const blk = lease.blockIndex;
        const commit = {
          steps: [
            {
              index: blk,
              insert: [],
              kind: 'spliceChildren',
              path: [],
              removed: [p('gone')],
            },
          ],
        } as unknown as Commit;
        mapCompositionCommit(lease, null, commit, undefined, range);
        syncCompositionPin(slotView, lease.blockIndex);
        reachedBlockDelete = true;
        assert.equal(
          lease.active,
          true,
          '[LAW-IME-FSM-TRANSITIONS] remote full-block deletion keeps active browser IME session until compositionend'
        );
        assert.equal(
          lease.blockIndex,
          -1,
          '[LAW-IME-FSM-TRANSITIONS] remote full-block deletion clears pinned blockIndex'
        );
        assert.equal(pins.firstPin('composition'), -1);
      } else {
        lease.phase = 'idle';
        setCompositionLease(lease, slotView, false);
        assert.equal(pins.firstPin('composition'), -1);
      }
      assertLeaseInvariants(`step=${i} action=${action}`);
    }

    assertReached('ime-fsm:leaf-delete-pin', reachedLeafDelete);
    assertReached('ime-fsm:block-delete-deactivate', reachedBlockDelete);
    assertReached('ime-fsm:block-shift', reachedBlockShift);
    assertReached('ime-fsm:rejected-phase', reachedRejected);
    assertReached('ime-fsm:node-phase', reachedNodePhase);

    const checkLeafDeletePin = (
      resolveBlockIndex: (l: typeof lease) => number
    ) => {
      const target = createCompositionLease();
      setCompositionLease(target, slotView, true, {
        offset: 1,
        path: [2, 0],
      });
      const commit = {
        steps: [
          {
            index: 0,
            insert: [],
            kind: 'spliceChildren',
            path: [2],
            removed: [{ text: 'y' }],
          },
        ],
      } as unknown as Commit;
      mapCompositionCommit(target, null, commit, undefined, range);
      assert.equal(
        resolveBlockIndex(target),
        2,
        '[LAW-IME-LEAF-DELETE-PIN] expected block 2 to stay pinned'
      );
    };
    checkLeafDeletePin((l) => l.blockIndex);
    assertCalibration(
      'ime-fsm:leaf-delete-drops-pin-mutant',
      'LAW-IME-LEAF-DELETE-PIN',
      () =>
        checkLeafDeletePin((l) => (l.startPoint ? l.startPoint.path[0] : -1))
    );

    let nodeDecoSyncCalls = 0;
    const decoPlugin = definePlugin({
      build: () => [
        provide(decorationFacet, {
          decorate: (node: Descendant, nodePath: Path) =>
            'type' in node && node.type === 'p'
              ? [
                  {
                    attributes: { 'data-ime-sync': 'ok' },
                    kind: 'node',
                    path: nodePath,
                  },
                ]
              : [],
          pluginKey: 'testImeNodeDeco',
        }),
      ],
      key: 'testImeNodeDeco',
    });
    const ed = createEditor({
      plugins: [ParagraphPlugin, decoPlugin],
      value: { children: [p('abc')] },
    });
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const view = mountEditor(host, ed, {
      runtimeDecoratorOps: {
        ...runtimeDecoratorOps,
        createNodeSync(ctx) {
          const inner = runtimeDecoratorOps.createNodeSync(ctx);
          return {
            clear: inner.clear,
            sync(dirty) {
              nodeDecoSyncCalls += 1;
              inner.sync(dirty);
            },
          };
        },
      },
    });
    try {
      const before = nodeDecoSyncCalls;
      view.dom.dispatchEvent(new _win.Event('compositionstart'));
      view.dom.dispatchEvent(
        new _win.CompositionEvent('compositionend', { data: '' })
      );
      assert.ok(
        nodeDecoSyncCalls > before,
        '[LAW-IME-REPAIR-DECORATOR-SYNC] compositionend repair must re-sync node decorators'
      );
      assert.equal(
        view.getBlockElement(0)?.getAttribute('data-ime-sync'),
        'ok',
        '[LAW-IME-REPAIR-DECORATOR-SYNC] node decorator attribute must survive IME repair'
      );
    } finally {
      view.destroy();
      host.remove();
      ed.destroy();
    }
  });
});

runCase('selection-gate-and-pointer', () => {
  const rng = createRng(selectedSeed ?? 20_261_228);
  const ops = isLight ? 80 : 250;

  withHappyDom((win, doc) => {
    const editable = doc.createElement('div');
    doc.body.appendChild(editable);

    let refCount = 0;
    let reachedMultiDepth = false;
    let reachedReset = false;

    const assertNoVirtualHideExpando = (el: HTMLElement) => {
      assert.equal(
        Object.hasOwn(el, '__edVirtualHideSuppress'),
        false,
        '[LAW-VIRTUAL-HIDE-NO-EXPANDO] must never attach __edVirtualHideSuppress expando'
      );
      assert.equal(
        Object.hasOwn(el, '__edVirtualHideSuppressCount'),
        false,
        '[LAW-VIRTUAL-HIDE-NO-EXPANDO] must never attach __edVirtualHideSuppressCount expando'
      );
    };

    for (let i = 0; i < ops; i += 1) {
      const r = rng.int(5);
      if (r < 2) {
        adjustVirtualHideSuppress(editable, 1);
        refCount += 1;
        if (refCount >= 2) reachedMultiDepth = true;
      } else if (r < 4) {
        adjustVirtualHideSuppress(editable, -1);
        refCount = Math.max(0, refCount - 1);
      } else {
        resetVirtualHideSuppress(editable);
        refCount = 0;
        reachedReset = true;
      }
      assert.equal(
        isVirtualHideSuppressed(editable),
        refCount > 0,
        `[LAW-VIRTUAL-HIDE-NO-EXPANDO] ref-count mismatch at op=${i}`
      );
      assertNoVirtualHideExpando(editable);
    }

    assertReached('selection-gate:multi-depth', reachedMultiDepth);
    assertReached('selection-gate:reset', reachedReset);

    assertCalibration(
      'selection-gate:expando-leak-mutant',
      'LAW-VIRTUAL-HIDE-NO-EXPANDO',
      () => {
        const probe = doc.createElement('div');
        (probe as unknown as Record<string, unknown>).__edVirtualHideSuppress =
          true;
        assertNoVirtualHideExpando(probe);
      }
    );

    const edHost = doc.createElement('div');
    edHost.setAttribute('data-editor', 'true');
    edHost.setAttribute('contenteditable', 'true');
    const inlineVoid = doc.createElement('span');
    inlineVoid.setAttribute('data-editor-void', 'true');
    inlineVoid.setAttribute('data-editor-inline', 'true');
    inlineVoid.setAttribute('contenteditable', 'false');
    const portal = doc.createElement('span');
    portal.setAttribute('data-widget-portal', 'true');
    portal.setAttribute('contenteditable', 'false');
    const content = doc.createElement('span');
    content.setAttribute('data-widget-content', 'true');
    content.setAttribute('contenteditable', 'false');
    const t0 = doc.createTextNode('x');
    const t1 = doc.createTextNode('y');
    content.appendChild(t0);
    inlineVoid.append(portal, content);
    edHost.append(inlineVoid, t1);
    doc.body.appendChild(edHost);
    edHost.focus();
    const domSel = doc.getSelection();
    assert.ok(domSel, '[LAW-INLINE-VOID-UNLOCK-RESTORE] document selection');
    const origSetBaseAndExtent = domSel.setBaseAndExtent?.bind(domSel);
    domSel.setBaseAndExtent = (aN, aO, fN, fO) => {
      // Simulate Chromium refusing endpoints inside contenteditable="false" inline voids.
      if (inlineVoid.getAttribute('contenteditable') === 'false') {
        origSetBaseAndExtent?.(t1, 0, t1, 1);
        return;
      }
      origSetBaseAndExtent?.(aN, aO, fN, fO);
    };
    try {
      writeEditableDOMSelection(edHost, t0, 0, t1, 1, { resetRanges: true });
      assert.equal(
        inlineVoid.hasAttribute('contenteditable'),
        false,
        '[LAW-INLINE-VOID-UNLOCK-RESTORE] spanning selection must unlock inline void'
      );
      assert.equal(
        content.hasAttribute('contenteditable'),
        false,
        '[LAW-INLINE-VOID-UNLOCK-RESTORE] spanning selection must unlock inline void content'
      );
      restoreUnlockedInlineVoids(edHost, null, null);
      assert.equal(
        inlineVoid.getAttribute('contenteditable'),
        'false',
        '[LAW-INLINE-VOID-UNLOCK-RESTORE] collapsed inline void must restore contenteditable="false"'
      );
      assert.equal(
        content.getAttribute('contenteditable'),
        'false',
        '[LAW-INLINE-VOID-UNLOCK-RESTORE] collapsed inline void content must restore contenteditable="false"'
      );
    } finally {
      if (origSetBaseAndExtent) domSel.setBaseAndExtent = origSetBaseAndExtent;
    }

    const editor = createEditor({
      plugins: [ParagraphPlugin],
      value: { children: [p('hello world')] },
    });
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const view = mountEditor(host, editor);
    try {
      const blk = view.getBlockElement(0);
      assert.ok(blk, '[LAW-DESKTOP-DRAGSTART-PREVENT] mounted block 0');
      const origCaret = (doc as unknown as Record<string, unknown>)
        .caretPositionFromPoint;
      (doc as unknown as Record<string, unknown>).caretPositionFromPoint =
        () => ({
          offset: 1,
          offsetNode: blk.firstChild,
        });
      try {
        if (!blk.isContentEditable) {
          Object.defineProperty(blk, 'isContentEditable', {
            configurable: true,
            value: true,
          });
        }
        blk.dispatchEvent(
          new win.PointerEvent('pointerdown', {
            bubbles: true,
            button: 0,
            buttons: 1,
            clientX: 10,
            clientY: 10,
            pointerType: 'mouse',
          })
        );
        const drag = new win.Event('dragstart', {
          bubbles: true,
          cancelable: true,
        });
        blk.dispatchEvent(drag);
        assert.equal(
          drag.defaultPrevented,
          true,
          '[LAW-DESKTOP-DRAGSTART-PREVENT] active desktop drag must cancel native dragstart'
        );
      } finally {
        (doc as unknown as Record<string, unknown>).caretPositionFromPoint =
          origCaret;
      }
    } finally {
      view.destroy();
      assert.equal(
        view.dom.isConnected,
        false,
        '[LAW-DESTROY-HYGIENE] non-adopted mount must detach editable on destroy'
      );
      host.remove();
      editor.destroy();
    }
  });
});

runCase('decorator-commit-barrier-and-points', () => {
  const rng = createRng(selectedSeed ?? 20_261_229);

  withHappyDom((_win, doc) => {
    // Multi-root resolveDecoratorRefreshBlocks defaults root to editor.state.root ?? 'main'.
    const mainBlock1 = p('main-1');
    const sideBlock0 = p('side-0');
    const multiEd = createEditor({
      plugins: [ParagraphPlugin],
      value: {
        children: [p('main-0'), mainBlock1],
        roots: { side: [sideBlock0, p('side-1')] },
      },
    });
    const mainKey1 = nodeKey(multiEd, childrenGet(multiEd)[1]);
    assert.ok(mainKey1, '[LAW-DECO-MULTIROOT-DEFAULT] main block 1 key');
    const dirtyMain = resolveDecoratorRefreshBlocks(multiEd, undefined, {
      keys: [mainKey1],
    });
    assert.deepEqual(
      dirtyMain,
      [1],
      '[LAW-DECO-MULTIROOT-DEFAULT] undefined root must resolve against main root'
    );
    const sideNodes = childrenGet(multiEd, 'side');
    const sideKey0 = nodeKey(multiEd, sideNodes[0], 'side');
    assert.ok(sideKey0, '[LAW-DECO-MULTIROOT-DEFAULT] side block 0 key');
    const dirtySide = resolveDecoratorRefreshBlocks(multiEd, 'side', {
      keys: [sideKey0],
    });
    assert.deepEqual(
      dirtySide,
      [0],
      '[LAW-DECO-MULTIROOT-DEFAULT] explicit side root must resolve side keys'
    );
    const sideView = createView(multiEd, { root: 'side' });
    const dirtySideFromView = resolveDecoratorRefreshBlocks(
      sideView,
      undefined,
      { keys: [sideKey0] }
    );
    assert.deepEqual(
      dirtySideFromView,
      [0],
      '[LAW-DECO-MULTIROOT-DEFAULT] undefined root on scoped view must default to view editor.state.root'
    );
    sideView.destroy();
    multiEd.destroy();

    let decoVersion = 0;
    let observedBeforeReconcile: string | null = null;
    let notifyDeco: (() => void) | null = null;
    const obsPlugin = definePlugin({
      build: () => [
        provide(decorationFacet, {
          decorate: {
            read: ({
              entry: [node, nodePath],
            }: {
              readonly entry: readonly [Descendant, Path];
            }) =>
              'type' in node && node.type === 'p'
                ? [
                    {
                      attributes: { 'data-v': String(decoVersion) },
                      kind: 'node',
                      path: nodePath,
                    },
                  ]
                : [],
            subscribe: (cb: () => void) => {
              notifyDeco = cb;
              return () => {
                notifyDeco = null;
              };
            },
          },
          pluginKey: 'testBarrierDeco',
        }),
      ],
      key: 'testBarrierDeco',
    });
    const barrierEd = createEditor({
      plugins: [ParagraphPlugin, obsPlugin],
      value: { children: [p('one')] },
    });
    const barrierHost = doc.createElement('div');
    doc.body.appendChild(barrierHost);
    let barrierView: ReturnType<typeof mountEditor> | null = null;
    const unsubPre = barrierEd.subscribe(() => {
      decoVersion += 1;
      notifyDeco?.();
      observedBeforeReconcile =
        barrierView?.getBlockElement(0)?.getAttribute('data-v') ?? null;
    });
    barrierView = mountEditor(barrierHost, barrierEd, {
      runtimeDecoratorOps,
    });
    try {
      barrierEd.tx((tx) => tx.insertText([0, 0], 3, '!'));
      assert.equal(
        observedBeforeReconcile,
        '0',
        '[LAW-DECO-COMMIT-BARRIER] pre-reconcile refresh must defer instead of painting stale DOM'
      );
      assert.equal(
        barrierView.getBlockElement(0)?.getAttribute('data-v'),
        String(decoVersion),
        '[LAW-DECO-COMMIT-BARRIER] pre-reconcile refresh must coalesce and flush post-reconcile'
      );
    } finally {
      unsubPre();
      barrierView.destroy();
      barrierHost.remove();
      barrierEd.destroy();
    }

    const verifyInlineRoundTrip = (corruptOffset: boolean) => {
      const sampleText = 'abcdefghij';
      const trials = isLight ? 6 : 20;
      let sawPortalHost = false;
      for (let t = 0; t < trials; t += 1) {
        const a = rng.int(4);
        const b = a + 1 + rng.int(4);
        const inlinePlugin = definePlugin({
          build: () => [
            provide(decorationFacet, {
              decorate: (node: Descendant, nodePath: Path) =>
                'text' in node
                  ? [
                      {
                        anchor: { offset: a, path: nodePath },
                        attrs: { 'data-hl': '1' },
                        focus: { offset: b, path: nodePath },
                        kind: 'mark',
                      },
                      {
                        at: { offset: a, path: nodePath },
                        key: `w-${t}`,
                        kind: 'widget',
                        render: () => 'badge',
                        side: -1,
                      },
                      ...(b + 1 < sampleText.length
                        ? [
                            {
                              anchor: { offset: b, path: nodePath },
                              focus: { offset: b + 1, path: nodePath },
                              key: `r-${t}`,
                              kind: 'replace' as const,
                              toDOM: (d: Document) => {
                                const s = d.createElement('span');
                                s.textContent = '#';
                                return s;
                              },
                            },
                          ]
                        : []),
                    ]
                  : [],
              pluginKey: `testInlineDeco${t}`,
            }),
          ],
          key: `testInlineDeco${t}`,
        });
        const ed = createEditor({
          plugins: [ParagraphPlugin, inlinePlugin],
          value: { children: [p(sampleText)] },
        });
        const host = doc.createElement('div');
        doc.body.appendChild(host);
        const view = mountEditor(host, ed, { runtimeDecoratorOps });
        try {
          const port = ed.getPort(DOMHostPort);
          assert.ok(
            port,
            '[LAW-DECO-INLINE-ROUNDTRIP] DOMHostPort must be bound'
          );
          const store = getInlineDecorationHostStore(view.dom);
          const snap = store.getSnapshot();
          if (snap.length > 0) sawPortalHost = true;
          for (const h of snap) {
            assert.equal(
              h.element.isConnected,
              true,
              '[LAW-DECO-HOST-STORE-CLEAN] inline decoration host must remain connected'
            );
          }
          for (let off = 0; off <= sampleText.length; off += 1) {
            const domPt = port.resolveDOMPoint({ offset: off, path: [0, 0] });
            assert.ok(
              domPt,
              `[LAW-DECO-INLINE-ROUNDTRIP] resolveDOMPoint failed for off=${off} (mark ${a}..${b})`
            );
            const [domNode, domOff] = domPt;
            const probeOff = corruptOffset ? domOff + 1 : domOff;
            const back = port.resolvePoint(domNode, probeOff);
            assert.ok(
              back,
              `[LAW-DECO-INLINE-ROUNDTRIP] resolvePoint failed for off=${off}`
            );
            assert.equal(
              back.offset,
              off,
              `[LAW-DECO-INLINE-ROUNDTRIP] offset round-trip mismatch at off=${off} (mark ${a}..${b})`
            );
          }
        } finally {
          view.destroy();
          host.remove();
          ed.destroy();
        }
      }
      if (!corruptOffset) {
        assertReached('decorator-points:inline-portal-host', sawPortalHost);
      }
    };

    verifyInlineRoundTrip(false);
    assertCalibration(
      'decorator-points:offset-drift-mutant',
      'LAW-DECO-INLINE-ROUNDTRIP',
      () => verifyInlineRoundTrip(true)
    );
  });
});

runCase('structural-ast-guards', () => {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const srcRoot = path.resolve(scriptDir, '../src');

  const bannedPatterns: ReadonlyArray<readonly [RegExp, string]> = [
    [
      /\b(?:function|const)\s+isElFocused\b/u,
      'duplicate focus helper isElFocused (use isEditableFocusedElement from dom/editing-host.ts)',
    ],
    [
      /\b(?:function|const)\s+isEditableFocusTarget\b/u,
      'duplicate focus target helper isEditableFocusTarget (use classifyEditableTarget from dom/editing-host.ts)',
    ],
    [
      /\b(?:function|const)\s+inNonEditableChild\b/u,
      'duplicate non-editable helper inNonEditableChild (use isInsideNonEditableDescendant from dom/editing-host.ts)',
    ],
    [
      /\bisDomElementEditorFocused\b/u,
      'legacy alias isDomElementEditorFocused (use isEditableFocusedElement from dom/editing-host.ts)',
    ],
    [
      /\bVIRTUAL_STYLE_PROPS\b/u,
      'magic positional slice VIRTUAL_STYLE_PROPS (use setRuntimeStyle/preserveRuntimeStyles in dom/dom-tree.ts)',
    ],
    [
      /\b__edVirtualHideSuppress(?:Count)?\b/u,
      'DOM expando __edVirtualHideSuppress (use isVirtualHideSuppressed/adjustVirtualHideSuppress in dom/selection-writes.ts)',
    ],
    [
      /\bgetEventTargetElement\b/u,
      'duplicate alias getEventTargetElement (use elOf from dom/dom-tree.ts)',
    ],
  ];

  const scanSource = (rel: string, source: string): string[] => {
    const out: string[] = [];
    for (const [re, msg] of bannedPatterns) {
      if (re.test(source)) out.push(`${rel}: ${msg}`);
    }
    return out;
  };

  const violations: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        /\.(?:ts|tsx)$/u.test(entry.name) &&
        !/\.(?:spec|test)\.(?:ts|tsx)$/u.test(entry.name)
      ) {
        const rel = path.relative(srcRoot, full).replaceAll('\\', '/');
        violations.push(...scanSource(rel, fs.readFileSync(full, 'utf-8')));
      }
    }
  };
  walk(srcRoot);

  assert.equal(
    violations.length,
    0,
    `[LAW-NATIVE-SINGLE-AUTHORITY-AST] violations:\n${violations.join('\n')}`
  );

  assertCalibration(
    'structural-ast-guards:banned-focus-helper-mutant',
    'LAW-NATIVE-SINGLE-AUTHORITY-AST',
    () => {
      const found = scanSource(
        'synthetic.ts',
        'const isElFocused = (el: HTMLElement) => el.contains(document.activeElement);'
      );
      assert.equal(
        found.length,
        0,
        `[LAW-NATIVE-SINGLE-AUTHORITY-AST] ${found.join('; ')}`
      );
    }
  );
});

assert.ok(
  casesRun > 0,
  `No native invariant cases matched --case=${selectedCase ?? '<all>'}`
);
console.log(
  `native-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
