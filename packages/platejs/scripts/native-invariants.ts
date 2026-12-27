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
  inputRuleFacet,
  nodeKey,
  override,
  type Path,
  type Point,
  provide,
  type TextSelection,
} from '../src/core';
import { InsertText } from '../src/core/commands';
import { capabilityFacet } from '../src/core/facets';
import { HOOK_BEFORE_COMMIT } from '../src/core/ports';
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
import { getDocumentHostDispatcher } from '../src/dom/host/dispatcher';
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
        initialValue: {
          children: Array.from({ length: 40 }, (_, i) => p(`b${i}`)),
        },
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
      initialValue: { children: [p('shadow')] },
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
      initialValue: { children: [p('hello world')] },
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
      initialValue: { children: [p('abc')] },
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
      initialValue: { children: [p('hello world')] },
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
      initialValue: {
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
      initialValue: { children: [p('one')] },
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
          initialValue: { children: [p(sampleText)] },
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

runCase('host-dispatcher-and-witness', () => {
  withHappyDom((win, doc) => {
    const trackListeners = (target: EventTarget) => {
      const live = new Set<string>();
      const ids = new WeakMap<object, number>();
      let seq = 0;
      const keyOf = (
        type: string,
        fn: EventListenerOrEventListenerObject | null,
        opts?: boolean | AddEventListenerOptions
      ) => {
        const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        let id = 0;
        if (fn && (typeof fn === 'object' || typeof fn === 'function')) {
          const prev = ids.get(fn);
          if (prev) id = prev;
          else {
            seq += 1;
            ids.set(fn, seq);
            id = seq;
          }
        }
        return `${type}:${cap ? 1 : 0}:${id}`;
      };
      const origAdd = target.addEventListener.bind(target);
      const origRem = target.removeEventListener.bind(target);
      target.addEventListener = (type, fn, opts) => {
        if (fn) live.add(keyOf(type, fn, opts));
        origAdd(type, fn, opts);
      };
      target.removeEventListener = (type, fn, opts) => {
        if (fn) live.delete(keyOf(type, fn, opts));
        origRem(type, fn, opts);
      };
      return {
        count: () => live.size,
        restore: () => {
          target.addEventListener = origAdd;
          target.removeEventListener = origRem;
        },
      };
    };

    const docTrack = trackListeners(doc);
    const winTrack = trackListeners(win);
    const count = isLight ? 40 : 300;
    const mounted: Array<{
      ed: ReturnType<typeof createEditor>;
      host: HTMLElement;
      view: ReturnType<typeof mountEditor>;
    }> = [];
    const disp = getDocumentHostDispatcher(doc);
    try {
      for (let i = 0; i < count; i += 1) {
        const ed = createEditor({
          plugins: [ParagraphPlugin],
          initialValue: { children: [p(`cell ${i}`)] },
        });
        const host = doc.createElement('div');
        doc.body.appendChild(host);
        const view = mountEditor(host, ed);
        mounted.push({ ed, host, view });
      }
      assert.equal(
        disp.targetCount(),
        count,
        '[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] dispatcher must track every mounted editor'
      );
      assert.ok(
        docTrack.count() <= 12,
        `[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] expected <=12 doc listeners across ${count} editors, got ${docTrack.count()}`
      );
      assert.equal(
        winTrack.count(),
        0,
        '[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] idle editors must attach 0 window listeners at mount'
      );
      for (let i = 0; i < Math.min(5, count); i += 1) {
        mounted[i].view.dom.dispatchEvent(
          new win.PointerEvent('pointerdown', {
            bubbles: true,
            button: 0,
            pointerType: 'mouse',
          })
        );
      }
      assert.ok(
        winTrack.count() <= 3,
        `[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] waking multiple editors must share O(1) window listeners, got ${winTrack.count()}`
      );
    } finally {
      for (const item of mounted) {
        item.view.destroy();
        item.host.remove();
        item.ed.destroy();
      }
    }
    assert.equal(
      disp.targetCount(),
      0,
      '[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] all editors unmounted must drop targetCount to 0'
    );
    assert.equal(
      docTrack.count(),
      0,
      '[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] all editors unmounted must leak 0 document listeners'
    );
    assert.equal(
      winTrack.count(),
      0,
      '[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] all editors unmounted must leak 0 window listeners'
    );
    docTrack.restore();
    winTrack.restore();

    assertCalibration(
      'host-dispatcher:leaked-listener-mutant',
      'LAW-HOST-DISPATCHER-CAP-AND-CLEANUP',
      () => {
        const probe = trackListeners(doc);
        try {
          const noop = () => {};
          doc.addEventListener('selectionchange', noop);
          assert.equal(
            probe.count(),
            0,
            '[LAW-HOST-DISPATCHER-CAP-AND-CLEANUP] expected leak detection'
          );
          doc.removeEventListener('selectionchange', noop);
        } finally {
          probe.restore();
        }
      }
    );

    // First-event synchronous delivery without prior focus.
    const checkFirstEvents = (dropFirstClick: boolean) => {
      // 1. First semantic click on unwoken editor
      let clicks = 0;
      const ed1 = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('comment target')] },
      });
      const host1 = doc.createElement('div');
      doc.body.appendChild(host1);
      const view1 = mountEditor(host1, ed1, {
        onSemanticClick: () => {
          if (!dropFirstClick) clicks += 1;
        },
      });
      try {
        const mark = doc.createElement('span');
        mark.setAttribute('data-comment-id', 'c-1');
        view1.getBlockElement(0)?.appendChild(mark);
        mark.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        assert.equal(
          clicks,
          1,
          '[LAW-HOST-FIRST-EVENT-SYNC] first click on unwoken editor must fire once'
        );
      } finally {
        view1.destroy();
        host1.remove();
        ed1.destroy();
      }

      // 2. First unfocused block drag/drop on unwoken editor
      const ed2 = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('first'), p('second')] },
      });
      const host2 = doc.createElement('div');
      doc.body.appendChild(host2);
      const view2 = mountEditor(host2, ed2);
      try {
        const b0 = view2.getBlockElement(0);
        const b1 = view2.getBlockElement(1);
        assert.ok(b0 && b1);
        b1.dispatchEvent(new win.Event('dragstart', { bubbles: true }));
        const over = new win.Event('dragover', {
          bubbles: true,
          cancelable: true,
        });
        b0.dispatchEvent(over);
        assert.equal(
          over.defaultPrevented,
          true,
          '[LAW-HOST-FIRST-EVENT-SYNC] first unfocused dragover must be accepted'
        );
        b0.dispatchEvent(
          new win.Event('drop', { bubbles: true, cancelable: true })
        );
        assert.equal(
          (childrenGet(ed2)[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'second',
          '[LAW-HOST-FIRST-EVENT-SYNC] first unfocused drop must reorder block once'
        );
      } finally {
        view2.destroy();
        host2.remove();
        ed2.destroy();
      }

      // 3. First keydown (Mod+A select all) on unwoken editor
      const ed3 = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('alpha'), p('omega')] },
      });
      const host3 = doc.createElement('div');
      doc.body.appendChild(host3);
      const view3 = mountEditor(host3, ed3);
      try {
        view3.dom.dispatchEvent(
          new win.KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            key: 'a',
          })
        );
        const s3 = ed3.state.selection;
        assert.equal(
          s3?.kind,
          'text',
          '[LAW-HOST-FIRST-EVENT-SYNC] first Mod+A keydown must set text selection'
        );
        assert.deepEqual(
          [s3.anchor.path, s3.focus.path],
          [
            [0, 0],
            [1, 0],
          ],
          '[LAW-HOST-FIRST-EVENT-SYNC] first Mod+A keydown must select full document'
        );
      } finally {
        view3.destroy();
        host3.remove();
        ed3.destroy();
      }

      // 4. First spellcheck insertReplacementText on unwoken editor
      const ed4 = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('teh')] },
      });
      ed4.tx(
        (tx) =>
          tx.setSelection({
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
            kind: 'text',
          }),
        { save: false }
      );
      const host4 = doc.createElement('div');
      doc.body.appendChild(host4);
      const view4 = mountEditor(host4, ed4);
      try {
        const bi = new win.InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data: 'the',
          inputType: 'insertReplacementText',
        });
        view4.dom.dispatchEvent(bi);
        assert.equal(
          (childrenGet(ed4)[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'the',
          '[LAW-HOST-FIRST-EVENT-SYNC] first spellcheck replacement must apply synchronously'
        );
      } finally {
        view4.destroy();
        host4.remove();
        ed4.destroy();
      }

      // 5. First IME composition on unwoken editor
      const ed5 = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('hi')] },
      });
      ed5.tx(
        (tx) =>
          tx.setSelection({
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
            kind: 'text',
          }),
        { save: false }
      );
      const host5 = doc.createElement('div');
      doc.body.appendChild(host5);
      const view5 = mountEditor(host5, ed5);
      try {
        view5.dom.dispatchEvent(new win.Event('compositionstart'));
        const compUpd = new win.Event('compositionupdate', { bubbles: true });
        Object.defineProperty(compUpd, 'data', { value: '漢' });
        view5.dom.dispatchEvent(compUpd);
        const compEnd = new win.Event('compositionend', { bubbles: true });
        Object.defineProperty(compEnd, 'data', { value: '漢' });
        view5.dom.dispatchEvent(compEnd);
        assert.equal(
          (childrenGet(ed5)[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'hi漢',
          '[LAW-HOST-FIRST-EVENT-SYNC] first IME composition on unwoken editor must commit once'
        );
      } finally {
        view5.destroy();
        host5.remove();
        ed5.destroy();
      }

      // 6. First readOnly document Mod+A and copy on unwoken editor
      const ed6 = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('readonly copy')] },
      });
      const host6 = doc.createElement('div');
      doc.body.appendChild(host6);
      const view6 = mountEditor(host6, ed6, { readOnly: true });
      try {
        const blk6 = view6.getBlockElement(0);
        const tn6 = blk6?.firstChild?.firstChild ?? blk6?.firstChild;
        assert.ok(tn6 && tn6.nodeType === 3);
        const domSel = doc.getSelection();
        assert.ok(domSel);
        domSel.setBaseAndExtent(tn6, 0, tn6, 8);
        doc.dispatchEvent(
          new win.KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            key: 'a',
          })
        );
        assert.equal(
          ed6.state.selection?.kind,
          'text',
          '[LAW-HOST-FIRST-EVENT-SYNC] first readOnly doc Mod+A must wake and select all'
        );
        const copied = new Map<string, string>();
        const copyEv = new win.Event('copy', {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(copyEv, 'clipboardData', {
          value: {
            getData: (k: string) => copied.get(k) ?? '',
            setData: (k: string, v: string) => {
              copied.set(k, v);
            },
          },
        });
        view6.dom.dispatchEvent(copyEv);
        assert.equal(
          copied.get('text/plain'),
          'readonly copy',
          '[LAW-HOST-FIRST-EVENT-SYNC] first readOnly copy must populate clipboard'
        );
      } finally {
        view6.destroy();
        host6.remove();
        ed6.destroy();
      }
    };
    checkFirstEvents(false);
    assertCalibration(
      'host-first-event:dropped-first-click-mutant',
      'LAW-HOST-FIRST-EVENT-SYNC',
      () => checkFirstEvents(true)
    );

    // Quill-style plain-text witness fast lane + veto + mismatch/override repair.
    const makeTrustedInput = (
      type: 'beforeinput' | 'input',
      data: string,
      tn?: Text,
      off?: number
    ) => {
      const ev = new win.InputEvent(type, {
        bubbles: true,
        cancelable: true,
        data,
        inputType: 'insertText',
      });
      Object.defineProperty(ev, 'isTrusted', {
        configurable: true,
        value: true,
      });
      if (tn !== undefined && off !== undefined) {
        (
          ev as unknown as { getTargetRanges: () => unknown[] }
        ).getTargetRanges = () => [
          {
            collapsed: true,
            endContainer: tn,
            endOffset: off,
            startContainer: tn,
            startOffset: off,
          },
        ];
      }
      return ev;
    };

    const findTextNode = (rootEl: Node): Text | null => {
      if (rootEl.nodeType === 3) return rootEl as Text;
      for (let c = rootEl.firstChild; c; c = c.nextSibling) {
        const hit = findTextNode(c);
        if (hit) return hit;
      }
      return null;
    };

    let reachedWitnessPreserve = false;
    let reachedWitnessVeto = false;
    let reachedWitnessMismatchRepair = false;
    let reachedWitnessOverrideReject = false;
    let reachedWitnessOverrideTransform = false;

    const verifyWitnessPreserve = (breakTextIdentity: boolean) => {
      const ed = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: { children: [p('hello')] },
      });
      const host = doc.createElement('div');
      doc.body.appendChild(host);
      const view = mountEditor(host, ed);
      try {
        view.dom.focus();
        ed.tx(
          (tx) =>
            tx.setSelection({
              anchor: { offset: 5, path: [0, 0] },
              focus: { offset: 5, path: [0, 0] },
              kind: 'text',
            }),
          { save: false }
        );
        const blkEl = view.getBlockElement(0);
        assert.ok(blkEl);
        const tnBefore = findTextNode(blkEl);
        assert.ok(tnBefore);
        const bi = makeTrustedInput('beforeinput', '!', tnBefore, 5);
        view.dom.dispatchEvent(bi);
        assert.equal(
          bi.defaultPrevented,
          false,
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] plain ASCII insert must arm witness without preventDefault'
        );
        tnBefore.data = 'hello!';
        doc.getSelection()?.setBaseAndExtent(tnBefore, 6, tnBefore, 6);
        view.dom.dispatchEvent(makeTrustedInput('input', '!'));
        if (breakTextIdentity && tnBefore.parentNode) {
          tnBefore.parentNode.replaceChild(
            doc.createTextNode('hello!'),
            tnBefore
          );
        }
        const tnAfter = findTextNode(blkEl);
        assert.equal(
          tnAfter,
          tnBefore,
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] witness fast lane must preserve exact Text DOM node'
        );
        assert.equal(
          (childrenGet(ed)[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'hello!',
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] witness commit must update model text'
        );
        assert.equal(
          ed.state.selection?.kind === 'text'
            ? ed.state.selection.focus.offset
            : -1,
          6,
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] witness commit must advance model caret'
        );
        if (!breakTextIdentity) reachedWitnessPreserve = true;

        // Mismatch repair: browser mutates unexpectedly during armed witness.
        const bi2 = makeTrustedInput('beforeinput', '?', tnBefore, 6);
        view.dom.dispatchEvent(bi2);
        assert.equal(bi2.defaultPrevented, false);
        tnBefore.data = 'hello!CORRUPT';
        doc.getSelection()?.setBaseAndExtent(tnBefore, 13, tnBefore, 13);
        view.dom.dispatchEvent(makeTrustedInput('input', '?'));
        assert.equal(
          (childrenGet(ed)[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'hello!?',
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] mismatched DOM mutation must fall back cleanly to model insert'
        );
        assert.equal(
          findTextNode(blkEl)?.data,
          'hello!?',
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] mismatched DOM mutation must repair DOM before paint'
        );
        if (!breakTextIdentity) reachedWitnessMismatchRepair = true;

        // Stored marks must bypass witness via preventDefault.
        ed.tx((tx) => tx.setStoredMarks({ bold: true }), { save: false });
        const tnMarked = findTextNode(blkEl);
        assert.ok(tnMarked);
        const biMark = makeTrustedInput('beforeinput', 'b', tnMarked, 7);
        view.dom.dispatchEvent(biMark);
        assert.equal(
          biMark.defaultPrevented,
          true,
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] active stored marks must bypass witness'
        );
        ed.tx((tx) => tx.setStoredMarks(null), { save: false });
      } finally {
        view.destroy();
        host.remove();
        ed.destroy();
      }
    };

    verifyWitnessPreserve(false);
    assertCalibration(
      'witness:replaced-text-node-mutant',
      'LAW-WITNESS-PLAIN-TEXT-AND-VETO',
      () => verifyWitnessPreserve(true)
    );

    // beforeCommit veto capability must bypass witness via preventDefault.
    const vetoPlugin = definePlugin({
      build: () => [
        provide(capabilityFacet, {
          createSessionState: () => ({
            beforeCommit: (draft) =>
              draft.steps.some((s) => s.kind !== 'setSelection')
                ? { allow: false as const, reason: 'veto' }
                : { allow: true as const },
            state: null,
          }),
          hookMask: HOOK_BEFORE_COMMIT,
          id: Symbol('testWitnessVeto'),
        }),
      ],
      key: 'testWitnessVeto',
    });
    const vetoEd = createEditor({
      plugins: [ParagraphPlugin, vetoPlugin],
      initialValue: { children: [p('hi')] },
    });
    const vetoHost = doc.createElement('div');
    doc.body.appendChild(vetoHost);
    const vetoView = mountEditor(vetoHost, vetoEd);
    try {
      vetoView.dom.focus();
      vetoEd.tx(
        (tx) =>
          tx.setSelection({
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
            kind: 'text',
          }),
        { save: false }
      );
      assert.equal(vetoEd.state.selection?.kind, 'text');
      const vetoBlk = vetoView.getBlockElement(0);
      assert.ok(vetoBlk);
      const tnVeto = findTextNode(vetoBlk);
      assert.ok(tnVeto);
      const biVeto = makeTrustedInput('beforeinput', 'z', tnVeto, 2);
      vetoView.dom.dispatchEvent(biVeto);
      assert.equal(
        biVeto.defaultPrevented,
        true,
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] beforeCommit capability must bypass witness'
      );
      assert.equal(
        (childrenGet(vetoEd)[0] as { children: Array<{ text: string }> })
          .children[0].text,
        'hi',
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] vetoed insert must leave model unchanged'
      );
      reachedWitnessVeto = true;
    } finally {
      vetoView.destroy();
      vetoHost.remove();
      vetoEd.destroy();
    }

    // InputRule trigger bypasses witness.
    const rulePlugin = definePlugin({
      build: () => [
        provide(inputRuleFacet, {
          dispatch: () => {},
          target: 'insertText',
          trigger: ' ',
        } as unknown as Parameters<typeof provide<typeof inputRuleFacet>>[1]),
      ],
      key: 'testWitnessRule',
    });
    const ruleEd = createEditor({
      plugins: [ParagraphPlugin, rulePlugin],
      initialValue: { children: [p('hi')] },
    });
    const ruleHost = doc.createElement('div');
    doc.body.appendChild(ruleHost);
    const ruleView = mountEditor(ruleHost, ruleEd);
    try {
      ruleView.dom.focus();
      ruleEd.tx(
        (tx) =>
          tx.setSelection({
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
            kind: 'text',
          }),
        { save: false }
      );
      const ruleBlk = ruleView.getBlockElement(0);
      assert.ok(ruleBlk);
      const tn = findTextNode(ruleBlk);
      assert.ok(tn);
      const biSpace = makeTrustedInput('beforeinput', ' ', tn, 2);
      ruleView.dom.dispatchEvent(biSpace);
      assert.equal(
        biSpace.defaultPrevented,
        true,
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] matching inputRule trigger must bypass witness'
      );
    } finally {
      ruleView.destroy();
      ruleHost.remove();
      ruleEd.destroy();
    }

    // InsertText command override: reject repairs DOM; transform reconciles DOM.
    let mode: 'pass' | 'reject' | 'transform' = 'reject';
    const overridePlugin = definePlugin({
      build: () => [
        override(InsertText, ({ input, next }) => {
          if (mode === 'reject') return false;
          if (mode === 'transform') {
            return next({ ...input, text: `${input.text}${input.text}` });
          }
          return next();
        }),
      ],
      key: 'testWitnessOverride',
    });
    const ovEd = createEditor({
      plugins: [ParagraphPlugin, overridePlugin],
      initialValue: { children: [p('hi')] },
    });
    const ovHost = doc.createElement('div');
    doc.body.appendChild(ovHost);
    const ovView = mountEditor(ovHost, ovEd);
    try {
      ovView.dom.focus();
      ovEd.tx(
        (tx) =>
          tx.setSelection({
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
            kind: 'text',
          }),
        { save: false }
      );
      const blk = ovView.getBlockElement(0);
      assert.ok(blk);
      const tn0 = findTextNode(blk);
      assert.ok(tn0);
      const biRej = makeTrustedInput('beforeinput', 'x', tn0, 2);
      ovView.dom.dispatchEvent(biRej);
      assert.equal(biRej.defaultPrevented, false);
      tn0.data = 'hix';
      doc.getSelection()?.setBaseAndExtent(tn0, 3, tn0, 3);
      ovView.dom.dispatchEvent(makeTrustedInput('input', 'x'));
      assert.equal(
        (childrenGet(ovEd)[0] as { children: Array<{ text: string }> })
          .children[0].text,
        'hi',
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] rejected InsertText override must keep model unchanged'
      );
      assert.equal(
        findTextNode(blk)?.data,
        'hi',
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] rejected InsertText override must repair DOM back to model'
      );
      reachedWitnessOverrideReject = true;

      mode = 'transform';
      const tn1 = findTextNode(blk);
      assert.ok(tn1);
      const biTr = makeTrustedInput('beforeinput', 'y', tn1, 2);
      ovView.dom.dispatchEvent(biTr);
      assert.equal(biTr.defaultPrevented, false);
      tn1.data = 'hiy';
      doc.getSelection()?.setBaseAndExtent(tn1, 3, tn1, 3);
      ovView.dom.dispatchEvent(makeTrustedInput('input', 'y'));
      assert.equal(
        (childrenGet(ovEd)[0] as { children: Array<{ text: string }> })
          .children[0].text,
        'hiyy',
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] transforming InsertText override must commit transformed text'
      );
      assert.equal(
        findTextNode(blk)?.data,
        'hiyy',
        '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] transforming InsertText override must reconcile DOM'
      );
      reachedWitnessOverrideTransform = true;
    } finally {
      ovView.destroy();
      ovHost.remove();
      ovEd.destroy();
    }

    assertReached('witness:preserve-text-node', reachedWitnessPreserve);
    assertReached('witness:veto-bypass', reachedWitnessVeto);
    assertReached('witness:mismatch-repair', reachedWitnessMismatchRepair);
    assertReached(
      'witness:override-reject-repair',
      reachedWitnessOverrideReject
    );
    assertReached(
      'witness:override-transform-reconcile',
      reachedWitnessOverrideTransform
    );
  });
});

assert.ok(
  casesRun > 0,
  `No native invariant cases matched --case=${selectedCase ?? '<all>'}`
);
console.log(
  `native-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
