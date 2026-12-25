'use client';

import type { ProbeContext } from './board-probe-context';
import type { K2Arm, K2Inspector, K2Sample } from './board-probe-k2-setup';
import { K2_BUSY_MS } from './browser-cohorts';

const LIVE_REGION = '[role="status"][aria-live="polite"]';

const liveRegionOf = ({ target }: MutationRecord) =>
  (target instanceof Element ? target : target.parentElement)?.closest(
    LIVE_REGION
  ) ?? null;

export const createK2Probe = (ctx: ProbeContext, inspector: K2Inspector) => {
  const {
    arrowPathOf,
    boardHost,
    boardStats,
    editor,
    plant,
    renderer,
    rootShapes,
    shapeElements,
  } = ctx;
  const { bumpShapeTick, busyWait } = renderer;
  const { aimLineEnd, aimedShapeAt, k2Read, selectedShapes } = inspector;

  let k2: {
    arm: K2Arm;
    before: {
      mounts: number;
      renders: ReadonlyMap<string, number>;
    } | null;
    known: ReadonlySet<string>;
    lineBefore: string | null;
    notify: (() => void) | null;
    readBefore: string | null;
    sample: K2Sample | null;
    settled: boolean;
  } | null = null;

  const k2ResultOf = (arm: K2Arm, result: string | undefined) =>
    arm.done.kind === 'aimMoved' && result ? aimedShapeAt(result) : result;
  const k2Channel = new MessageChannel();

  const addedShape = (records: readonly MutationRecord[]) => {
    if (!k2) return null;
    for (const record of records) {
      const elements =
        record.type === 'attributes'
          ? [record.target]
          : Array.from(record.addedNodes).flatMap((node) =>
              node instanceof Element
                ? [node, ...node.querySelectorAll('[data-board-shape]')]
                : []
            );

      for (const element of elements) {
        const id =
          element instanceof Element
            ? element.getAttribute('data-board-shape')
            : null;

        if (id && !k2.known.has(id)) return id;
      }
    }

    return null;
  };

  const k2Result = (records: readonly MutationRecord[]) => {
    if (!k2) return null;
    const { done } = k2.arm;

    if (done.kind === 'shapeAdded') return addedShape(records);
    if (done.kind === 'selectionMoved') {
      const ids = selectedShapes();

      return ids.length === 1 && ids[0] !== done.from ? ids[0] : null;
    }
    if (done.kind === 'aimMoved') {
      const end = aimLineEnd();

      return end !== null && end !== k2.lineBefore ? end : null;
    }
    if (done.kind === 'boxWritten') return null;
    const read = k2Read(done);

    return read !== null && read !== k2.readBefore ? read : null;
  };

  const finishK2 = (armed: NonNullable<typeof k2>, sample: K2Sample) => {
    sample.done = Math.max(
      sample.resultAt ?? Number.NaN,
      sample.wordsAt ?? sample.resultAt ?? Number.NaN
    );
    const { done } = armed.arm;

    if (done.kind === 'boxPreviewed' && done.arrow !== undefined) {
      sample.arrowPath = arrowPathOf(done.arrow);
    }
    // A second commit after the operation's own, so React cannot fold it in.
    if (armed.arm.planted && plant === 'write-render') {
      setTimeout(bumpShapeTick, 0);
    }
    requestAnimationFrame(() => k2Channel.port2.postMessage(null));
  };

  let stopBoxWrittenWatch: (() => void) | null = null;
  const watchBoxWrittenCommits = () =>
    editor.subscribeCommit(() => {
      const armed = k2;
      const sample = armed?.sample;

      if (
        !armed ||
        !sample ||
        sample.resultAt !== undefined ||
        armed.arm.done.kind !== 'boxWritten'
      ) {
        return;
      }
      const now = performance.now();
      const read = k2Read(armed.arm.done);

      if (read === armed.readBefore) return;
      sample.resultAt = now;
      sample.result = read ?? 'no box';
      finishK2(armed, sample);
    });

  const k2Observer = new MutationObserver((records) => {
    const now = performance.now();
    const sample = k2?.sample;

    if (!k2 || !sample || sample.done !== undefined) return;
    const { said } = k2.arm;

    if (said && sample.wordsAt === undefined) {
      const words = records
        .map((record) => liveRegionOf(record)?.textContent ?? '')
        .find((text) => text.startsWith(said.start) && text.endsWith(said.end));

      if (words) {
        sample.wordsAt = now;
        sample.words = words;
      }
    }
    if (sample.resultAt === undefined) {
      const result = k2Result(records);

      if (result !== null) {
        sample.resultAt = now;
        sample.result = result;
      }
    }
    if (sample.resultAt === undefined) return;
    if (said && sample.wordsAt === undefined) return;
    finishK2(k2, sample);
  });

  k2Channel.port1.addEventListener('message', () => {
    // Queued after the write-render plant's timer, so its commit is counted.
    setTimeout(() => {
      const armed = k2;
      const sample = armed?.sample;

      if (!armed?.before || !sample || armed.settled) return;
      const { mounts, renders } = armed.before;
      const counts = [...renders].map(
        ([id, count]) =>
          [id, (boardStats.renderedIds.get(id) ?? 0) - count] as const
      );

      sample.rerenders = counts.reduce((sum, [, count]) => sum + count, 0);
      sample.mounts = boardStats.mounts - mounts;
      sample.rerenderedIds = counts.flatMap(([id, count]) =>
        count > 0 ? [id] : []
      );
      const { done } = armed.arm;

      if (
        (done.kind === 'boxPreviewed' || done.kind === 'boxWritten') &&
        done.arrow !== undefined
      ) {
        const before = renders.get(done.arrow);

        if (done.kind === 'boxWritten') {
          sample.arrowPath = arrowPathOf(done.arrow);
        }
        if (before !== undefined) {
          sample.arrowRenders =
            (boardStats.renderedIds.get(done.arrow) ?? 0) - before;
        }
      }
      k2Observer.disconnect();
      armed.settled = true;
      armed.notify?.();
    }, 0);
  });
  k2Channel.port1.start();

  const startK2 = (event: Event) => {
    const armed = k2;

    if (!armed || armed.sample || event.type !== armed.arm.event) return;
    if (event instanceof KeyboardEvent && event.key !== armed.arm.key) return;
    armed.before = {
      mounts: boardStats.mounts,
      renders: new Map(
        shapeElements().map(({ dataset }) => {
          const id = dataset.shapeId ?? '';

          return [id, boardStats.renderedIds.get(id) ?? 0];
        })
      ),
    };
    const sample: K2Sample = {
      extraMs: 0,
      start: performance.now(),
      trusted: event.isTrusted,
    };

    armed.sample = sample;
    if (!armed.arm.planted) return;
    if (plant === 'busy') {
      const { busyMs, done } = armed.arm;
      const ms =
        busyMs ??
        (done.kind === 'aimMoved' ||
        done.kind === 'selectionMoved' ||
        done.kind === 'shapeAdded'
          ? K2_BUSY_MS[done.kind]
          : 0);

      busyWait(ms);
      sample.extraMs += ms;
    } else if (plant === 'aim-render') {
      bumpShapeTick();
    }
  };

  // The page installs the probe before the board mounts, so these window
  // capture listeners run before the board's own.
  window.addEventListener('keydown', startK2, true);
  window.addEventListener('keyup', startK2, true);
  window.addEventListener('pointerdown', startK2, true);
  window.addEventListener('pointermove', startK2, true);
  window.addEventListener('pointerup', startK2, true);

  return {
    k2Arm: (arm: K2Arm) => {
      k2Observer.disconnect();
      stopBoxWrittenWatch?.();
      stopBoxWrittenWatch = null;
      k2 = {
        arm,
        before: null,
        known: new Set(
          arm.done.kind === 'shapeAdded'
            ? rootShapes().map((shape) => shape.shapeId ?? '')
            : []
        ),
        lineBefore: aimLineEnd(),
        notify: null,
        readBefore: k2Read(arm.done),
        sample: null,
        settled: false,
      };
      const host = boardHost();

      if (!host) throw new Error('no board for K2 to watch');
      if (arm.done.kind === 'boxWritten') {
        stopBoxWrittenWatch = watchBoxWrittenCommits();
      }
      k2Observer.observe(host, {
        attributeFilter: [
          'data-board-shape',
          'data-selected',
          'x2',
          'y2',
          ...(arm.done.kind === 'boxPreviewed' ? ['style'] : []),
          ...(arm.done.kind === 'cursorMoved' ? ['data-board-cursor'] : []),
        ],
        attributes: true,
        childList: true,
        subtree: true,
      });
      if (!arm.said) return;
      for (const region of document.querySelectorAll(LIVE_REGION)) {
        k2Observer.observe(region, {
          characterData: true,
          childList: true,
          subtree: true,
        });
      }
    },

    k2Wait: (timeoutMs: number) =>
      new Promise<string | null>((resolve) => {
        const armed = k2;

        if (!armed) {
          resolve('no K2 operation was armed');

          return;
        }
        const timer = setTimeout(() => {
          armed.notify = null;
          k2Observer.disconnect();
          resolve(
            !armed.sample
              ? 'reached no listener'
              : armed.sample.resultAt === undefined
                ? 'changed no DOM it waits for'
                : armed.sample.done === undefined
                  ? `said no words ending ${JSON.stringify(armed.arm.said?.end)} for its result ${String(k2ResultOf(armed.arm, armed.sample.result))}`
                  : 'never settled'
          );
        }, timeoutMs);

        armed.notify = () => {
          clearTimeout(timer);
          resolve(null);
        };
        if (armed.settled) armed.notify();
      }),

    k2Take: () => {
      const sample = k2?.sample ?? null;
      const arm = k2?.arm;

      k2 = null;
      stopBoxWrittenWatch?.();
      stopBoxWrittenWatch = null;
      if (!sample || !arm) return null;

      return { ...sample, result: k2ResultOf(arm, sample.result) };
    },
  };
};
