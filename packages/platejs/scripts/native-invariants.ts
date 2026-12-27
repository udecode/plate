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
  createEditor,
  createView,
  decorationFacet,
  definePlugin,
  type Descendant,
  DOMHostPort,
  inputRuleFacet,
  mapPath,
  mapPoint,
  nodeKey,
  override,
  type Path,
  type Point,
  provide,
  setEditorReadOnly,
  type Step,
} from '../src/core';
import { InsertText } from '../src/core/commands';
import { capabilityFacet } from '../src/core/facets';
import { HOOK_BEFORE_COMMIT } from '../src/core/ports';
import { createMountDecorationEngine } from '../src/dom/decorations';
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
import { mountEditor } from '../src/dom/mount';
import {
  createDOMObserver,
  ignoreEditableDomMutations,
  subscribeEditableDomMutations,
} from '../src/dom/observer';
import { registerClosedShadowRoot } from '../src/dom/platform';
import { createSlotPinRegistry } from '../src/dom/render/reconciler-core';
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
const pendingMicrotaskChecks: Array<() => void> = [];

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

    // Live linear mount: must preserve pagination `--editor-page-gap` across redraws.
    const checkLinearStylePreservation = (corruptCssText: boolean) => {
      const editor = createEditor({
        plugins: [ParagraphPlugin],
        initialValue: {
          children: Array.from({ length: 40 }, (_, i) => p(`b${i}`)),
        },
      });
      const host = doc.createElement('div');
      doc.body.appendChild(host);
      const view = mountEditor(host, editor);
      try {
        const blk = view.getBlockElement(0);
        assert.ok(blk, '[LAW-STYLE-LINEAR-VIRTUALIZE] mounted block 0');
        setRuntimeStyle(blk, 'pagination', { '--editor-page-gap': '24px' });
        setRuntimeStyle(blk, 'chrome', { position: 'relative' });
        assert.equal(
          blk.style.position,
          'relative',
          '[LAW-STYLE-LINEAR-VIRTUALIZE] chrome position:relative applies cleanly'
        );
        setRuntimeStyle(blk, 'chrome', { position: null });
        assert.equal(
          blk.style.position,
          '',
          '[LAW-STYLE-LINEAR-VIRTUALIZE] clearing chrome position restores empty position'
        );
        if (corruptCssText) {
          blk.style.cssText = 'position:relative;top:0';
        } else {
          view.flush({ blockIndices: [0] });
        }
        assert.equal(
          blk.style.getPropertyValue('--editor-page-gap'),
          '24px',
          '[LAW-STYLE-LINEAR-VIRTUALIZE] --editor-page-gap must survive redraw'
        );
      } finally {
        view.destroy();
        host.remove();
        editor.destroy();
      }
    };

    checkLinearStylePreservation(false);
    assertCalibration(
      'style-layers:cssText-clobber-mutant',
      'LAW-STYLE-LINEAR-VIRTUALIZE',
      () => checkLinearStylePreservation(true)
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
  const steps = isLight ? 40 : 120;

  withHappyDom((_win, doc) => {
    // 1. DOMObserver ignore() suppresses reconciler writes while preserving pre-existing queue mutations
    //    and notifying browser subscribers (`seenFromBrowser > 0`).
    const obsHost = doc.createElement('div');
    obsHost.textContent = 'seed';
    doc.body.appendChild(obsHost);
    const observer = createDOMObserver();
    let seenFromReconciler = 0;
    let seenFromBrowser = 0;
    const stopSub = subscribeEditableDomMutations(
      obsHost,
      (records, fromReconciler) => {
        if (!records.length) return;
        if (fromReconciler) seenFromReconciler += records.length;
        else seenFromBrowser += records.length;
      }
    );
    observer.connect(obsHost);
    try {
      const checkIgnore = (useIgnore: boolean) => {
        const textNode = obsHost.firstChild as Text;
        if (useIgnore) {
          observer.ignore(() => {
            textNode.data = 'reconciled';
          });
        } else {
          textNode.data = 'reconciled';
        }
        const leaked = observer.takeMutations();
        assert.equal(
          leaked.length,
          0,
          '[LAW-DOM-OBSERVER-IGNORE] reconciler writes inside ignore() must never leak into takeMutations()'
        );
      };
      checkIgnore(true);
      assert.equal(
        seenFromReconciler,
        0,
        '[LAW-DOM-OBSERVER-IGNORE] reconciler notifications must defer to microtask like native MutationObserver'
      );
      assertCalibration(
        'ime-fsm:ignore-leak-mutant',
        'LAW-DOM-OBSERVER-IGNORE',
        () => checkIgnore(false)
      );

      // Regression: pre-existing browser mutations before ignore() must survive in queue.
      const textNode = obsHost.firstChild as Text;
      textNode.data = 'before-ignore';
      observer.ignore(() => {
        obsHost.setAttribute('data-ignored-chrome', '1');
      });
      const surviving = observer.takeMutations();
      assert.ok(
        surviving.length > 0 &&
          surviving.every((r) => r.type === 'characterData'),
        '[LAW-DOM-OBSERVER-IGNORE-QUEUE] mutations queued before ignore() must survive while ignored writes are dropped'
      );

      textNode.data = 'typed';
      const browserRecs = observer.takeMutations();
      assert.ok(
        browserRecs.length > 0,
        '[LAW-DOM-OBSERVER-JOURNAL] real DOM text mutation must journal into takeMutations()'
      );
      pendingMicrotaskChecks.push(() => {
        assert.ok(
          seenFromBrowser > 0,
          '[LAW-DOM-OBSERVER-SUBSCRIBER] browser mutations must notify subscribeEditableDomMutations with fromReconciler=false'
        );
        stopSub();
      });
      assertReached('dom-observer:ignore-and-journal', true);
    } finally {
      observer.disconnect();
      obsHost.remove();
    }

    // 2. Randomized IME FSM invariants on live mountEditor (text/node/rejected phases,
    //    remote edit preservation, block shift, leaf delete pin survival, block delete pin clearing).
    let nodeDecoReadCalls = 0;
    const decoPlugin = definePlugin({
      build: () => [
        provide(decorationFacet, {
          decorate: (node: Descendant, nodePath: Path) => {
            if ('type' in node && node.type === 'p') {
              nodeDecoReadCalls += 1;
              return [
                {
                  attributes: { 'data-ime-sync': 'ok' },
                  kind: 'node',
                  path: nodePath,
                },
              ];
            }
            return [];
          },
          pluginKey: 'testImeNodeDeco',
        }),
      ],
      key: 'testImeNodeDeco',
    });
    const ed = createEditor({
      plugins: [ParagraphPlugin, decoPlugin],
      initialValue: { children: [p('abc'), p('def'), p('ghi'), p('jkl')] },
    });
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const view = mountEditor(host, ed);
    try {
      // [LAW-SINGLE-DOM-OBSERVER] mounted editable routes ignore() through its single DOMObserver
      assert.ok(
        view.dom.firstElementChild?.textContent,
        'mounted editable must render initial text'
      );
      ignoreEditableDomMutations(view.dom, () => {
        const probe = doc.createElement('span');
        probe.setAttribute('data-editor-chrome', 'true');
        view.dom.appendChild(probe);
        probe.remove();
      });
      view.focus();

      let reachedNativeType = false;
      let reachedCompCommit = false;
      let reachedRemoteShift = false;
      let reachedRemoteEditPreserve = false;
      let reachedLeafDeletePin = false;
      let reachedBlockDeleteClear = false;
      let reachedRejectedPhase = false;
      let reachedNodePhase = false;

      // Native typing + repeated-character caret disambiguation ('aaa' -> 'aaaa' at offset 1).
      ed.tx((tx) => {
        tx.deleteText([0, 0], 0, 3);
        tx.insertText([0, 0], 0, 'aaa');
        tx.setSelection({
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 1, path: [0, 0] },
          kind: 'text',
        });
      });
      const repeatEl = view.getBlockElement(0);
      const repeatTn = repeatEl?.querySelector('[data-editor-string]')
        ?.firstChild as Text | null;
      assert.ok(repeatTn);
      let recordedOffset = -1;
      const stopRec = ed.subscribeCommit((c) => {
        const st = c.steps.find((s) => s.kind === 'spliceText');
        if (st && st.kind === 'spliceText') recordedOffset = st.offset;
      });
      view.dom.dispatchEvent(
        new _win.InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data: 'a',
          inputType: 'insertText',
        })
      );
      repeatTn.data = 'aaaa';
      doc.getSelection()?.setBaseAndExtent(repeatTn, 2, repeatTn, 2);
      view.dom.dispatchEvent(
        new _win.InputEvent('input', {
          bubbles: true,
          data: 'a',
          inputType: 'insertText',
        })
      );
      stopRec();
      assert.equal(
        recordedOffset,
        1,
        '[LAW-CARET-DISAMBIGUATION] inserting repeated char at offset 1 must emit spliceText at offset 1'
      );
      // Restore block 0 to 'abc'
      ed.tx((tx) => {
        tx.deleteText([0, 0], 0, 4);
        tx.insertText([0, 0], 0, 'abc');
      });

      for (let i = 0; i < Math.min(steps, 12); i += 1) {
        const blockEl = view.getBlockElement(0);
        const textNode = blockEl?.querySelector('[data-editor-string]')
          ?.firstChild as Text | null;
        if (!textNode) break;
        const ch = String.fromCharCode(97 + rng.int(26));
        const expected = `${textNode.data}${ch}`;
        textNode.data = expected;
        view.dom.dispatchEvent(
          new _win.InputEvent('input', {
            bubbles: true,
            data: ch,
            inputType: 'insertText',
          })
        );
        const leaf = (
          childrenGet(ed)[0] as { children: Array<{ text: string }> }
        ).children[0];
        assert.equal(
          leaf.text,
          expected,
          `[LAW-SPLIT-OWNERSHIP-TYPING] browser-owned text mutation must diff into model (step=${i})`
        );
        assert.equal(
          view.getBlockElement(0)?.querySelector('[data-editor-string]')
            ?.firstChild,
          textNode,
          `[LAW-SPLIT-OWNERSHIP-TYPING] browser-owned typing must keep Text node identity (step=${i})`
        );
        reachedNativeType = true;
      }

      // Regression: unattributed framework/portal/placeholder chrome DOM writes must NEVER rewrite model text.
      const beforeChromeText = (
        childrenGet(ed)[0] as { children: Array<{ text: string }> }
      ).children[0].text;
      const chromeSpan = doc.createElement('span');
      chromeSpan.setAttribute('data-editor-placeholder', 'true');
      chromeSpan.textContent = 'Type / for commands';
      view.getBlockElement(0)?.appendChild(chromeSpan);
      assert.equal(
        (childrenGet(ed)[0] as { children: Array<{ text: string }> })
          .children[0].text,
        beforeChromeText,
        '[LAW-NO-CHROME-TEXT-CORRUPTION] framework placeholder/portal DOM writes without user input must never mutate model text'
      );
      chromeSpan.remove();

      // Regression: trailing-'\n' sentinel leaf with data-editor-length must not commit phantom newline.
      ed.tx((tx) => {
        tx.deleteText([0, 0], 0, beforeChromeText.length);
        tx.insertText([0, 0], 0, 'a\n');
        tx.setSelection({
          anchor: { offset: 2, path: [0, 0] },
          focus: { offset: 2, path: [0, 0] },
          kind: 'text',
        });
      });
      const nlBlock = view.getBlockElement(0);
      const nlSpan = nlBlock?.querySelector(
        '[data-editor-string]'
      ) as HTMLElement | null;
      const nlTn = nlSpan?.firstChild as Text | null;
      assert.ok(nlSpan && nlTn);
      assert.equal(nlSpan.getAttribute('data-editor-length'), '2');
      assert.equal(nlTn.data, 'a\n\n');
      nlTn.data = 'a\nb\n';
      view.dom.dispatchEvent(
        new _win.InputEvent('input', {
          bubbles: true,
          data: 'b',
          inputType: 'insertText',
        })
      );
      assert.equal(
        (childrenGet(ed)[0] as { children: Array<{ text: string }> })
          .children[0].text,
        'a\nb',
        '[LAW-TRAILING-NEWLINE-SENTINEL] typing in trailing-newline leaf must not commit synthetic trailing newline'
      );

      // Regression: insertFromPaste must preventDefault; uncancelable beforeinput must defer without double-insert.
      const pasteEv = new _win.InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        data: 'pasted',
        inputType: 'insertFromPaste',
      });
      view.dom.dispatchEvent(pasteEv);
      assert.equal(
        pasteEv.defaultPrevented,
        true,
        '[LAW-INPUT-PASTE-PREVENT] insertFromPaste beforeinput must preventDefault'
      );

      // Randomized IME FSM phases on live editor.
      for (let step = 0; step < Math.min(steps, 24); step += 1) {
        const phase = step < 6 ? step : rng.int(6);
        if (phase === 0) {
          // Remote edit during active IME: peer prepends 'R:' while local composes '漢' -> both survive!
          ed.tx((tx) => {
            tx.setSelection({
              anchor: { offset: 3, path: [1, 0] },
              focus: { offset: 3, path: [1, 0] },
              kind: 'text',
            });
          });
          const pre = (
            childrenGet(ed)[1] as { children: Array<{ text: string }> }
          ).children[0].text;
          view.dom.dispatchEvent(new _win.Event('compositionstart'));
          ed.tx((tx) => tx.insertText([1, 0], 0, 'R:'), {
            origin: 'sync:remote',
            save: false,
          });
          const compTn = view
            .getBlockElement(1)
            ?.querySelector('[data-editor-string]')?.firstChild as Text | null;
          assert.ok(compTn);
          compTn.data = `${pre}漢`;
          view.dom.dispatchEvent(
            new _win.CompositionEvent('compositionend', { data: '漢' })
          );
          const after = (
            childrenGet(ed)[1] as { children: Array<{ text: string }> }
          ).children[0].text;
          assert.equal(
            after,
            `R:${pre}漢`,
            '[LAW-IME-REMOTE-PRESERVE] collaborative IME commit must preserve concurrent peer edits'
          );
          reachedRemoteEditPreserve = true;
          reachedCompCommit = true;
        } else if (phase === 1) {
          // Remote block insert before composing block shifts blockIndex +1 and re-syncs decorators.
          const countBefore = childrenGet(ed).length;
          ed.tx((tx) =>
            tx.setSelection({
              anchor: { offset: 0, path: [1, 0] },
              focus: { offset: 0, path: [1, 0] },
              kind: 'text',
            })
          );
          const text1 = (
            childrenGet(ed)[1] as { children: Array<{ text: string }> }
          ).children[0].text;
          const decoBefore = nodeDecoReadCalls;
          view.dom.dispatchEvent(new _win.Event('compositionstart'));
          ed.tx((tx) => tx.insertNodes([], 0, [p('remote-prefix')]));
          reachedRemoteShift = true;
          const compText = view
            .getBlockElement(2)
            ?.querySelector('[data-editor-string]')?.firstChild as Text | null;
          assert.ok(compText);
          compText.data = `${text1}字`;
          view.dom.dispatchEvent(
            new _win.CompositionEvent('compositionend', { data: '字' })
          );
          assert.equal(childrenGet(ed).length, countBefore + 1);
          assert.equal(
            (childrenGet(ed)[2] as { children: Array<{ text: string }> })
              .children[0].text,
            `${text1}字`,
            '[LAW-IME-COMPOSITION-COMMIT] compositionend must flush live DOM text after remote block shift'
          );
          assert.ok(
            nodeDecoReadCalls > decoBefore,
            '[LAW-IME-REPAIR-DECORATOR-SYNC] compositionend repair must re-sync node decorators'
          );
          assert.equal(
            view.getBlockElement(2)?.getAttribute('data-ime-sync'),
            'ok',
            '[LAW-IME-REPAIR-DECORATOR-SYNC] node decorator attribute must survive IME repair'
          );
          // Clean up prepended block to keep doc bounded
          ed.tx((tx) => tx.removeNodes([], 0, 1));
        } else if (phase === 2) {
          // Remote leaf deletion inside composing block keeps composing block pinned via parentPath.
          ed.tx((tx) => {
            tx.insertNodes([1], 1, [{ text: 'extra' }]);
            tx.setSelection({
              anchor: { offset: 0, path: [1, 1] },
              focus: { offset: 0, path: [1, 1] },
              kind: 'text',
            });
          });
          const pinnedEl = view.getBlockElement(1);
          view.dom.dispatchEvent(new _win.Event('compositionstart'));
          ed.tx((tx) => tx.removeNodes([1], 1, 1), {
            origin: 'sync:remote',
            save: false,
          });
          assert.equal(
            view.getBlockElement(1),
            pinnedEl,
            '[LAW-IME-LEAF-DELETE-PIN] deleting text leaf must keep composing block element pinned'
          );
          // While pinned, a remote edit to block 1 defers DOM patching until compositionend.
          const defMarker = `DEF_${step}:`;
          ed.tx((tx) => tx.insertText([1, 0], 0, defMarker), {
            origin: 'sync:remote',
            save: false,
          });
          assert.equal(
            view.getBlockElement(1)?.textContent?.includes(defMarker),
            false,
            '[LAW-IME-LEAF-DELETE-PIN] pinned composing block must defer DOM patching until compositionend'
          );
          view.dom.dispatchEvent(
            new _win.CompositionEvent('compositionend', { data: '' })
          );
          assert.equal(
            view.getBlockElement(1)?.textContent?.includes(defMarker),
            true,
            '[LAW-IME-LEAF-DELETE-PIN] compositionend must unpin and repair deferred edits'
          );
          reachedLeafDeletePin = true;
        } else if (phase === 3) {
          // Remote full-block deletion clears composing pin and must NEVER revert successor block.
          ed.tx((tx) => {
            tx.insertNodes([], 1, [p('doomed'), p('successor-safe')]);
            tx.setSelection({
              anchor: { offset: 0, path: [1, 0] },
              focus: { offset: 0, path: [1, 0] },
              kind: 'text',
            });
          });
          view.dom.dispatchEvent(new _win.Event('compositionstart'));
          ed.tx((tx) => tx.removeNodes([], 1, 1), {
            origin: 'sync:remote',
            save: false,
          });
          // Successor block must NOT be pinned: a remote edit to successor patches DOM immediately.
          ed.tx((tx) => tx.insertText([1, 0], 0, 'LIVE:'), {
            origin: 'sync:remote',
            save: false,
          });
          assert.equal(
            view.getBlockElement(1)?.textContent,
            'LIVE:successor-safe',
            '[LAW-IME-FSM-TRANSITIONS] remote full-block deletion must clear composition pin and not repin successor'
          );
          view.dom.dispatchEvent(
            new _win.CompositionEvent('compositionend', { data: 'stale' })
          );
          assert.equal(
            (childrenGet(ed)[1] as { children: Array<{ text: string }> })
              .children[0].text,
            'LIVE:successor-safe',
            '[LAW-IME-FSM-TRANSITIONS] compositionend after composing block delete must never overwrite successor block'
          );
          ed.tx((tx) => tx.removeNodes([], 1, 1));
          reachedBlockDeleteClear = true;
        } else if (phase === 4) {
          // Node-selection IME phase: composing on node-selected block replaces block cleanly.
          ed.tx((tx) => {
            tx.insertNodes([], 1, [p('replace-me')]);
            tx.setSelection({ kind: 'node', paths: [[1]] });
          });
          view.dom.dispatchEvent(new _win.Event('compositionstart'));
          const nodeEnd = new _win.CompositionEvent('compositionend', {
            data: '新',
          });
          if (nodeEnd.data !== '新') {
            Object.defineProperty(nodeEnd, 'data', { value: '新' });
          }
          view.dom.dispatchEvent(nodeEnd);
          assert.equal(
            (childrenGet(ed)[1] as { children: Array<{ text: string }> })
              .children[0].text,
            '新',
            '[LAW-IME-NODE-PHASE] node-selection composition must replace selected block cleanly'
          );
          ed.tx((tx) => tx.removeNodes([], 1, 1));
          reachedNodePhase = true;
        } else {
          // Rejected phase: readOnly editor must reject composition without mutating model.
          const snapBefore = (
            childrenGet(ed)[1] as { children: Array<{ text: string }> }
          ).children[0].text;
          setEditorReadOnly(ed, true);
          view.dom.dispatchEvent(new _win.Event('compositionstart'));
          view.dom.dispatchEvent(
            new _win.CompositionEvent('compositionend', { data: 'blocked' })
          );
          setEditorReadOnly(ed, false);
          assert.equal(
            (childrenGet(ed)[1] as { children: Array<{ text: string }> })
              .children[0].text,
            snapBefore,
            '[LAW-IME-REJECTED-PHASE] readOnly composition must not mutate model'
          );
          reachedRejectedPhase = true;
        }
      }

      // Calibration mutant: relying only on startPoint (instead of parentPath) drops pin on leaf delete.
      const checkLeafDeletePin = (useParentPath: boolean) => {
        const pins = createSlotPinRegistry();
        let startPt: Point | null = { offset: 1, path: [2, 0] };
        let parentP: Path | null = [2];
        pins.pinBlock(2, 'composition');
        const step: Step = {
          index: 0,
          insert: [],
          kind: 'spliceChildren',
          path: [2],
          removed: [{ text: 'y' }],
        };
        startPt = startPt ? mapPoint(startPt, step, undefined) : null;
        parentP = parentP ? mapPath(parentP, step, undefined) : null;
        const resolvedIdx = useParentPath
          ? (parentP?.[0] ?? -1)
          : (startPt?.path[0] ?? -1);
        assert.equal(
          resolvedIdx,
          2,
          '[LAW-IME-LEAF-DELETE-PIN] expected block 2 to stay pinned'
        );
      };
      checkLeafDeletePin(true);
      assertCalibration(
        'ime-fsm:leaf-delete-drops-pin-mutant',
        'LAW-IME-LEAF-DELETE-PIN',
        () => checkLeafDeletePin(false)
      );

      assertReached('ime-fsm:native-type', reachedNativeType);
      assertReached('ime-fsm:comp-commit', reachedCompCommit);
      assertReached('ime-fsm:remote-shift', reachedRemoteShift);
      assertReached('ime-fsm:remote-edit-preserve', reachedRemoteEditPreserve);
      assertReached('ime-fsm:leaf-delete-pin', reachedLeafDeletePin);
      assertReached('ime-fsm:block-delete-deactivate', reachedBlockDeleteClear);
      assertReached('ime-fsm:node-phase', reachedNodePhase);
      assertReached('ime-fsm:rejected-phase', reachedRejectedPhase);
    } finally {
      view.destroy();
      host.remove();
      ed.destroy();
    }

    // 3. Regression: typing inside a decorated leaf text slice must preserve the rest of the leaf.
    const inlineDecoPlugin = definePlugin({
      build: () => [
        provide(decorationFacet, {
          decorate: (node: Descendant, nodePath: Path) =>
            'text' in node
              ? [
                  {
                    anchor: { offset: 0, path: nodePath },
                    attrs: { class: 'hl-slice' },
                    focus: { offset: 5, path: nodePath },
                    kind: 'mark',
                  },
                ]
              : [],
          pluginKey: 'testDecoratedSlice',
        }),
      ],
      key: 'testDecoratedSlice',
    });
    const decoEd = createEditor({
      plugins: [ParagraphPlugin, inlineDecoPlugin],
      initialValue: { children: [p('hello world')] },
    });
    const decoHost = doc.createElement('div');
    doc.body.appendChild(decoHost);
    const decoView = mountEditor(decoHost, decoEd);
    try {
      decoView.focus();
      const hl = decoView
        .getBlockElement(0)
        ?.querySelector('.hl-slice') as HTMLElement | null;
      const sliceTn = hl?.firstChild as Text | null;
      assert.ok(
        sliceTn && sliceTn.data === 'hello',
        '[LAW-DECORATED-SLICE-TYPING] expected decorated first slice "hello"'
      );
      sliceTn.data = 'hello!';
      decoView.dom.dispatchEvent(
        new _win.InputEvent('input', {
          bubbles: true,
          data: '!',
          inputType: 'insertText',
        })
      );
      assert.equal(
        (childrenGet(decoEd)[0] as { children: Array<{ text: string }> })
          .children[0].text,
        'hello! world',
        '[LAW-DECORATED-SLICE-TYPING] typing inside a decorated slice must preserve the rest of the leaf'
      );
      assertReached('dom-observer:decorated-slice', true);
    } finally {
      decoView.destroy();
      decoHost.remove();
      decoEd.destroy();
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
    const resolveRefresh = (
      ed: ReturnType<typeof createEditor>,
      rt: string | undefined,
      opts: unknown
    ) => {
      const eng = createMountDecorationEngine({
        editable: doc.createElement('div'),
        editor: ed,
        getSlotView: () => ({
          getBlockElement: () => null,
          getBlockIndex: () => -1,
          getEditable: () => doc.createElement('div'),
        }),
        resolveDomPoint: () => null,
        root: rt,
      });
      const out = eng.resolveRefreshBlocks(opts);
      eng.destroy();
      return out;
    };
    const mainKey1 = nodeKey(multiEd, childrenGet(multiEd)[1]);
    assert.ok(mainKey1, '[LAW-DECO-MULTIROOT-DEFAULT] main block 1 key');
    const dirtyMain = resolveRefresh(multiEd, undefined, {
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
    const dirtySide = resolveRefresh(multiEd, 'side', {
      keys: [sideKey0],
    });
    assert.deepEqual(
      dirtySide,
      [0],
      '[LAW-DECO-MULTIROOT-DEFAULT] explicit side root must resolve side keys'
    );
    const sideView = createView(multiEd, { root: 'side' });
    const dirtySideFromView = resolveRefresh(sideView, undefined, {
      keys: [sideKey0],
    });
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
    barrierView = mountEditor(barrierHost, barrierEd);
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
        const view = mountEditor(host, ed);
        try {
          const port = ed.getPort(DOMHostPort);
          assert.ok(
            port,
            '[LAW-DECO-INLINE-ROUNDTRIP] DOMHostPort must be bound'
          );
          const inlineHosts = view.dom.querySelectorAll<HTMLElement>(
            '[data-editor-decoration-widget="true"],[data-editor-decoration-replace="true"]'
          );
          if (inlineHosts.length > 0) sawPortalHost = true;
          for (const h of inlineHosts) {
            assert.equal(
              h.isConnected,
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
        const blk5 = view5.getBlockElement(0);
        const tn5 = (blk5?.querySelector('[data-editor-string]')?.firstChild ??
          blk5?.firstChild) as Text | null;
        assert.ok(
          tn5 && tn5.nodeType === 3,
          '[LAW-HOST-FIRST-EVENT-SYNC] expected text node'
        );
        tn5.data = 'hi漢';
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

        // Split-ownership: browser autocorrect/expansion writing arbitrary text into the DOM diffs cleanly into the model.
        const bi2 = makeTrustedInput('beforeinput', '?', tnBefore, 6);
        view.dom.dispatchEvent(bi2);
        assert.equal(bi2.defaultPrevented, false);
        tnBefore.data = 'hello!CORRUPT';
        doc.getSelection()?.setBaseAndExtent(tnBefore, 13, tnBefore, 13);
        view.dom.dispatchEvent(makeTrustedInput('input', '?'));
        assert.equal(
          (childrenGet(ed)[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'hello!CORRUPT',
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] split-ownership DOM mutation must diff browser text into model'
        );
        assert.equal(
          findTextNode(blkEl)?.data,
          'hello!CORRUPT',
          '[LAW-WITNESS-PLAIN-TEXT-AND-VETO] split-ownership DOM mutation must keep DOM and model synchronized'
        );
        if (!breakTextIdentity) reachedWitnessMismatchRepair = true;

        // Stored marks must bypass browser-owned text lane via preventDefault.
        ed.tx((tx) => tx.setStoredMarks({ bold: true }), { save: false });
        const tnMarked = findTextNode(blkEl);
        assert.ok(tnMarked);
        const biMark = makeTrustedInput('beforeinput', 'b', tnMarked, 13);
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

await Promise.resolve();
for (const check of pendingMicrotaskChecks) check();

assert.ok(
  casesRun > 0,
  `No native invariant cases matched --case=${selectedCase ?? '<all>'}`
);
console.log(
  `native-invariants: ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
