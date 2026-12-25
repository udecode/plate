'use client';

import { hasPlugin, selectionGet, textInsert } from 'platejs';
import { authoredChanges } from 'platejs/authored';

import type { ProbeContext } from './board-probe-context';
import { keydownSpreadMs, nextFrame, percentile } from './board-probe-geometry';
import {
  BUSY_PLANT_MS,
  DEFER_PLANT_MS,
  LAYOUT_THRASH_SHAPES,
} from './browser-cohorts';
import { pendingShapesOf } from './stub-board';

type KeySample = {
  extraMs: number;
  frameEnd?: number;
  keydown: number;
  mutated?: number;
  stamp: number;
  trusted: boolean;
};

export const createTypingProbe = (ctx: ProbeContext) => {
  const {
    editable,
    editor,
    plant,
    plantWork,
    prepared,
    query,
    renderer,
    shapeElements,
    storedValue,
    surfaceRect,
    textHost,
    textPath,
    typedRoot,
    typedText,
  } = ctx;
  const { bumpShapeTick, busyWait } = renderer;
  const channel = new MessageChannel();
  const samples: KeySample[] = [];
  let typing: { before: string; current: KeySample | null } | null = null;
  let onFrameEnd: (() => void) | null = null;

  window.addEventListener(
    'keydown',
    (event) => {
      if (!typing || typeof event.key !== 'string' || event.key.length !== 1) {
        return;
      }
      typing.current = {
        extraMs: 0,
        keydown: performance.now(),
        stamp: event.timeStamp,
        trusted: event.isTrusted,
      };
      samples.push(typing.current);
    },
    true
  );

  const ownN1 = () =>
    samples
      .filter((sample) => sample.mutated !== undefined)
      .map((sample) => (sample.mutated ?? 0) - sample.keydown - sample.extraMs);
  const ownN2 = () =>
    samples
      .filter((sample) => sample.frameEnd !== undefined)
      .map((sample) => (sample.frameEnd ?? 0) - sample.stamp - sample.extraMs);

  if (
    plant === 'busy' ||
    plant === 'render' ||
    plant === 'shape-render' ||
    plant === 'layout'
  ) {
    window.addEventListener(
      'keydown',
      (event) => {
        const current = typing?.current;

        if (
          !current ||
          typeof event.key !== 'string' ||
          event.key.length !== 1
        ) {
          return;
        }
        if (plant === 'busy') {
          busyWait(BUSY_PLANT_MS);
          current.extraMs += BUSY_PLANT_MS;
        } else if (plant === 'render' || plant === 'shape-render') {
          bumpShapeTick();
        } else {
          const shapes = shapeElements()
            .flatMap((shape) => {
              const root =
                shape.closest<HTMLElement>('[data-board-shape]') ??
                ((shape as Element) instanceof HTMLElement ? shape : null);

              return root ? [root] : [];
            })
            .slice(0, LAYOUT_THRASH_SHAPES);

          for (const shape of shapes) {
            shape.style.marginTop = shape.style.marginTop ? '' : '0.5px';
            void shape.offsetTop;
          }
          plantWork.layoutReads += shapes.length;
        }
      },
      true
    );
  }
  if (plant === 'slow' && query.slowBasis === 'n1') {
    window.addEventListener(
      'keydown',
      (event) => {
        const current = typing?.current;
        const own = ownN1();

        if (
          !current ||
          typeof event.key !== 'string' ||
          event.key.length !== 1 ||
          own.length === 0
        ) {
          return;
        }
        const extra = (query.factor - 1) * percentile(own, 0.5);
        busyWait(extra);
        current.extraMs += extra;
      },
      true
    );
  }
  if (plant === 'defer') {
    window.addEventListener(
      'beforeinput',
      (event) => {
        const { data } = event;

        if (!typing || event.inputType !== 'insertText' || !data) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        plantWork.deferredKeys += 1;
        setTimeout(
          () => editor.update((tx) => textInsert(tx, data)),
          DEFER_PLANT_MS
        );
      },
      true
    );
  }

  channel.port1.addEventListener('message', () => {
    const current = typing?.current;

    if (current && current.frameEnd === undefined) {
      current.frameEnd = performance.now();
      onFrameEnd?.();
    }
  });
  channel.port1.start();

  const observer = new MutationObserver(() => {
    const current = typing?.current;

    if (!typing || !current || current.mutated !== undefined) return;
    const count = samples.indexOf(current) + 1;

    if (typedText() !== 'x'.repeat(count) + typing.before) return;
    current.mutated = performance.now();
    requestAnimationFrame(() => {
      if (plant === 'slow' && query.slowBasis === 'n2') {
        const own = ownN2();

        if (own.length > 0) {
          const extra = (query.factor - 1) * percentile(own, 0.5);
          busyWait(extra);
          current.extraMs += extra;
        }
      }
      channel.port2.postMessage(null);
    });
  });

  return {
    placeCaret: async () => {
      const host = textHost();
      const root = editable();
      const node = host
        ? document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode()
        : null;

      if (!host || !root || !node) {
        throw new Error(`no typed text at ${textPath.join(',')}`);
      }

      const surface = surfaceRect();

      if (surface) window.scrollBy(0, surface.top - 8);
      else host.scrollIntoView({ block: 'center' });
      root.focus({ preventScroll: true });
      document.getSelection()?.collapse(node, 0);

      for (let frame = 0; frame < 120; frame++) {
        await nextFrame();
        const selection = selectionGet(editor);

        if (
          selection &&
          (selection.anchor.root ?? null) === typedRoot &&
          selection.anchor.path.join(',') === textPath.join(',') &&
          selection.anchor.offset === 0 &&
          selection.focus.offset === 0
        ) {
          return;
        }
      }

      throw new Error(
        `the model selection never reached ${textPath.join(',')}:0: ${JSON.stringify(selectionGet(editor))}`
      );
    },

    pendingCount: () =>
      prepared.typedShapeId && hasPlugin(editor, 'authored')
        ? pendingShapesOf(storedValue(), (q) => authoredChanges(editor, q))
            .length
        : 0,

    selectionState: () => {
      const selection = selectionGet(editor);
      const dom = document.getSelection();
      const typed = prepared.typedShapeId
        ? document.querySelector(`[data-shape-id="${prepared.typedShapeId}"]`)
        : null;
      const inTyped = (node: Node | null | undefined) =>
        Boolean(typed && node && typed.contains(node));

      const anchorElement =
        dom?.anchorNode instanceof Element
          ? dom.anchorNode
          : dom?.anchorNode?.parentElement;

      return {
        anchor: selection?.anchor ?? null,
        domAnchor: anchorElement
          ? `${anchorElement.tagName} ${anchorElement.getAttribute('data-editor-node-key') ?? ''}`
          : null,
        domInTyped: inTyped(dom?.anchorNode) && inTyped(dom?.focusNode),
        typedCount: prepared.typedShapeId
          ? document.querySelectorAll(
              `[data-shape-id="${prepared.typedShapeId}"]`
            ).length
          : 0,
        domText: dom?.toString() ?? '',
        focus: selection?.focus ?? null,
        typedMounted: typed !== null,
      };
    },

    startTyping: () => {
      const root = editable();
      const before = typedText();

      if (!root || before === null) {
        throw new Error('no typed text to type into');
      }
      typing = { before, current: null };
      samples.length = 0;
      observer.observe(root, {
        characterData: true,
        childList: true,
        subtree: true,
      });

      return before;
    },

    waitKey: (count: number, timeoutMs: number) =>
      new Promise<string | null>((resolve) => {
        const deadline = performance.now() + timeoutMs;
        const check = () => {
          const sample = samples[count - 1];

          if (sample?.frameEnd !== undefined) {
            onFrameEnd = null;
            setTimeout(() => resolve(null), keydownSpreadMs(count));

            return;
          }
          if (performance.now() > deadline) {
            onFrameEnd = null;
            resolve(
              !sample
                ? `key ${count} reached no keydown listener`
                : sample.mutated === undefined
                  ? `key ${count} produced no mutation record of the character; the note reads ${JSON.stringify(typedText()?.slice(0, 40))}`
                  : `key ${count} produced no frame sample`
            );

            return;
          }
          setTimeout(check, 50);
        };

        onFrameEnd = check;
        check();
      }),

    finishTyping: () => {
      observer.disconnect();
      typing = null;

      return samples.map((sample) => ({
        extraMs: sample.extraMs,
        n1: (sample.mutated ?? Number.NaN) - sample.keydown,
        n2: (sample.frameEnd ?? Number.NaN) - sample.stamp,
        trusted: sample.trusted,
      }));
    },
  };
};
