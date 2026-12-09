import type { InitialValue, Value } from 'platejs';
import type { SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { InkAnchoredSample } from 'platejs/ink/react';
import { InkPlugin } from 'platejs/ink/react';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { aiUser } from '@/registry/components/editor/use-chat';

export const VALUE_KEY = 'ink-demo-value';

export const INK_DEMO_COLUMN = {
  default: 560,
  max: 720,
  min: 300,
} as const;

export const clampInkDemoColumn = (width: number, frameWidth: number) => {
  const maxWidth = Math.min(
    INK_DEMO_COLUMN.max,
    Math.max(INK_DEMO_COLUMN.min, Math.floor(frameWidth - 144))
  );

  return Math.round(Math.min(maxWidth, Math.max(INK_DEMO_COLUMN.min, width)));
};

const easeInOut = (t: number) =>
  t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;

export const animateInkDemoReflow = ({
  currentWidth,
  frameWidth,
  onDone,
  onWidth,
}: {
  currentWidth: number;
  frameWidth: number;
  onDone: () => void;
  onWidth: (width: number) => void;
}) => {
  const startW = clampInkDemoColumn(currentWidth, frameWidth);
  const narrowW = INK_DEMO_COLUMN.min;
  const wideW = clampInkDemoColumn(680, frameWidth);
  const restW = clampInkDemoColumn(INK_DEMO_COLUMN.default, frameWidth);
  const segments: ReadonlyArray<readonly [number, number, number]> = [
    [startW, narrowW, 1050],
    [narrowW, narrowW, 350],
    [narrowW, wideW, 1100],
    [wideW, wideW, 250],
    [wideW, restW, 650],
  ];
  let index = 0;
  let segStart = performance.now();
  let rafId = 0;
  let stopped = false;

  const step = (now: number) => {
    if (stopped) return;
    const [from, to, duration] = segments[index];
    const t = Math.min(1, (now - segStart) / duration);

    onWidth(Math.round(from + (to - from) * easeInOut(t)));
    if (t >= 1) {
      index += 1;
      if (index >= segments.length) {
        onDone();

        return;
      }
      segStart = now;
    }
    rafId = requestAnimationFrame(step);
  };

  rafId = requestAnimationFrame(step);

  return () => {
    stopped = true;
    cancelAnimationFrame(rafId);
  };
};

export const USERS = {
  alice: { id: 'alice', name: 'Alice' },
  [aiUser.id]: aiUser,
};

export const EDITORIAL_PEN = {
  brush: { color: '#d55e00', opacity: 1, size: 2.5 },
  type: 'draw',
} as const;

export type SavedInkDemoState = {
  comments: SavedComments;
  document: InitialValue;
};

const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });

export const INITIAL_INK_DEMO_STATE: SavedInkDemoState = {
  comments: { anchors: {}, threads: [] },
  document: [
    {
      ...para('Afternoon light on Piazza Lazzarini'),
      level: 2,
      type: 'heading',
    },
    para(
      'Architectural Dispatch · Teatro Rossini, Pesaro · Mei Tanaka · Draft 3'
    ),
    para(
      'By four in the afternoon the sun clears the rooftops and lands square on the ochre facade of Teatro Rossini. The side street stays in shadow, so the theater seems to glow from inside, a stage lit before the curtain rises.'
    ),
    {
      children: [
        { text: '' },
        {
          children: [{ text: '' }],
          label: 'Dana Ortiz',
          ref: 'dana',
          type: 'mention',
        },
        {
          text: ' wants the opener tightened before layout locks on Friday. The second sentence still sounds like the tourist office, and the arcade detail belongs higher up.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: '' }],
      type: 'image',
      url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=600&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
      width: '58%',
    },
    para(
      'Photo desk: keep the shadowed side-street walls in the crop. They frame the bright facade, and without them the light flattens into a postcard.'
    ),
  ] as Value,
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isBlockNode = (value: unknown): value is Value[number] =>
  isPlainRecord(value) &&
  typeof value.type === 'string' &&
  Array.isArray(value.children);

const sanitizeSavedDocument = (value: unknown): InitialValue | null => {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(isBlockNode) ? value : null;
  }
  if (!isPlainRecord(value) || !Array.isArray(value.children)) return null;
  if (value.children.length === 0 || !value.children.every(isBlockNode)) {
    return null;
  }
  if (value.records === undefined) return value as InitialValue;
  if (!isPlainRecord(value.records)) return null;
  if (!('ink-gone' in value.records)) return value as InitialValue;

  const { 'ink-gone': _dropped, ...records } = value.records;

  return { ...value, records } as InitialValue;
};

/** Raw saved draft, stable across renders for `useSyncExternalStore`. */
export const readSavedInkDemo = () => localStorage.getItem(VALUE_KEY);

export const parseSavedInkDemo = (raw: string | null): SavedInkDemoState => {
  try {
    const saved = JSON.parse(raw ?? '{}') as Partial<SavedInkDemoState> | null;
    const { comments, document } = saved ?? {};
    const safeDocument = sanitizeSavedDocument(document);

    return safeDocument &&
      Array.isArray(comments?.threads) &&
      isPlainRecord(comments.anchors)
      ? { comments, document: safeDocument }
      : INITIAL_INK_DEMO_STATE;
  } catch {
    return INITIAL_INK_DEMO_STATE;
  }
};

export const saveInkDemo = (state: SavedInkDemoState) =>
  localStorage.setItem(VALUE_KEY, JSON.stringify(state));

export const clearSavedInkDemo = () => localStorage.removeItem(VALUE_KEY);

export const persistInkDemo = (editor: Editor) => {
  const { api } = editor.plugin(CommentsPlugin);

  saveInkDemo({
    comments: { anchors: api.anchors(), threads: api.getThreads() },
    document: editor.read.value(),
  });
};

export const subscribeInkDemo = (editor: Editor) => {
  const { api } = editor.plugin(CommentsPlugin);
  const save = () => persistInkDemo(editor);
  const stops = [api.subscribeThreads(save), api.subscribeAnchors(save)];

  return () => stops.forEach((stop) => stop());
};

export const stepInkDemoColumn = (
  key: string,
  width: number,
  frame: HTMLElement | null
) => {
  const step = key === 'ArrowRight' ? 24 : key === 'ArrowLeft' ? -24 : 0;

  return step
    ? clampInkDemoColumn(width + step, frame?.clientWidth ?? 900)
    : null;
};

export const resolveSavedInkDemo = (
  candidate: SavedInkDemoState,
  validate: (state: SavedInkDemoState) => { destroy: () => void }
): SavedInkDemoState => {
  if (candidate === INITIAL_INK_DEMO_STATE) return candidate;

  let probe: { destroy: () => void } | null = null;

  try {
    probe = validate(candidate);

    return candidate;
  } catch {
    clearSavedInkDemo();

    return INITIAL_INK_DEMO_STATE;
  } finally {
    probe?.destroy();
  }
};

export const startInkDemoColumnDrag = ({
  event,
  frame,
  initialWidth,
  onEnd,
  onWidth,
}: {
  event: {
    clientX: number;
    currentTarget: Element;
    pointerId: number;
    preventDefault: () => void;
    stopPropagation: () => void;
  };
  frame: HTMLElement | null;
  initialWidth: number;
  onEnd: () => void;
  onWidth: (width: number) => void;
}) => {
  event.preventDefault();
  event.stopPropagation();

  const frameWidth = frame?.clientWidth ?? 900;
  const startX = event.clientX;
  const startW = clampInkDemoColumn(initialWidth, frameWidth);
  const target = event.currentTarget;

  target.setPointerCapture(event.pointerId);

  const onMove = (moveEvent: Event) => {
    const pointer = moveEvent as PointerEvent;

    onWidth(
      clampInkDemoColumn(
        startW + (pointer.clientX - startX) * 2,
        frame?.clientWidth ?? frameWidth
      )
    );
  };
  const finish = () => {
    onEnd();
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', finish);
  };

  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', finish);
};

export const useInkDemoColumn = (onInteract: () => void) => {
  const frameRef = React.useRef<HTMLDivElement>(null);
  const stopAnimRef = React.useRef<(() => void) | null>(null);
  const [columnWidth, setColumnWidth] = React.useState<number>(
    INK_DEMO_COLUMN.default
  );
  const [resizing, setResizing] = React.useState(false);
  const [reflowing, setReflowing] = React.useState(false);

  const stopReflow = React.useCallback(() => {
    stopAnimRef.current?.();
    stopAnimRef.current = null;
    setReflowing(false);
  }, []);

  React.useEffect(() => stopReflow, [stopReflow]);

  const playReflow = () => {
    stopReflow();
    onInteract();
    setReflowing(true);
    stopAnimRef.current = animateInkDemoReflow({
      currentWidth: columnWidth,
      frameWidth: frameRef.current?.clientWidth ?? 900,
      onDone: () => {
        stopAnimRef.current = null;
        setReflowing(false);
      },
      onWidth: setColumnWidth,
    });
  };

  const handleProps: React.ComponentProps<'div'> = {
    'aria-label': 'Resize column width',
    'aria-orientation': 'vertical',
    'aria-valuemax': INK_DEMO_COLUMN.max,
    'aria-valuemin': INK_DEMO_COLUMN.min,
    'aria-valuenow': columnWidth,
    onKeyDown: (event) => {
      const next = stepInkDemoColumn(event.key, columnWidth, frameRef.current);

      if (next === null) return;
      event.preventDefault();
      stopReflow();
      onInteract();
      setColumnWidth(next);
    },
    onPointerDown: (event) => {
      stopReflow();
      onInteract();
      setResizing(true);
      startInkDemoColumnDrag({
        event,
        frame: frameRef.current,
        initialWidth: columnWidth,
        onEnd: () => setResizing(false),
        onWidth: setColumnWidth,
      });
    },
    role: 'separator',
    tabIndex: 0,
  };

  return {
    columnWidth,
    frameRef,
    handleProps,
    playReflow,
    reflowing,
    resizing,
  };
};

export const scheduleInkDemoSeed = (editor: Editor) => {
  let cancelled = false;
  let rafId = 0;
  let attempts = 0;

  const trySeed = () => {
    if (cancelled || seedInkDemoMarkup(editor) || attempts >= 10) return;
    attempts += 1;
    rafId = requestAnimationFrame(trySeed);
  };

  rafId = requestAnimationFrame(trySeed);

  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
  };
};

const underlineSamples = (wavy: boolean): InkAnchoredSample[] =>
  Array.from({ length: 36 }, (_, index) => {
    const t = index / 35;
    const wave = wavy
      ? Math.sin(t * Math.PI * 8) * 0.08
      : Math.sin(t * 6) * 0.04;

    return [0.01 + t * 0.98, 0.94 + wave, 0.58];
  });

const calloutOvalSamples = (leaderEndU: number | null): InkAnchoredSample[] => {
  const samples: InkAnchoredSample[] = [];
  const startAngle = -0.05;

  for (let i = 0; i <= 44; i += 1) {
    const angle = startAngle - (i / 44) * Math.PI * 2;

    samples.push([
      0.5 + 0.56 * Math.cos(angle),
      0.5 + 0.62 * Math.sin(angle),
      0.58,
    ]);
  }

  if (leaderEndU !== null) {
    const startU = samples.at(-1)?.[0] ?? 1.06;
    const startV = samples.at(-1)?.[1] ?? 0.5;

    for (let i = 1; i <= 18; i += 1) {
      const t = i / 18;

      samples.push([
        startU + (leaderEndU - startU) * t,
        startV + (0.52 - startV) * t + Math.sin(t * Math.PI) * 0.03,
        0.55,
      ]);
    }
  }

  return samples;
};

const marginCheckSamples = (
  midV: number,
  lineV: number
): InkAnchoredSample[] => {
  const joints: ReadonlyArray<readonly [number, number]> = [
    [0.6, midV - lineV * 0.04],
    [0.72, midV + lineV * 0.2],
    [0.95, midV - lineV * 0.34],
  ];
  const samples: InkAnchoredSample[] = [];

  for (let seg = 0; seg < joints.length - 1; seg += 1) {
    const [x0, y0] = joints[seg];
    const [x1, y1] = joints[seg + 1];
    const steps = seg === 0 ? 8 : 12;

    for (let i = seg === 0 ? 0 : 1; i <= steps; i += 1) {
      const t = i / steps;

      samples.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.58]);
    }
  }

  return samples;
};

const marginCircleSamples = (
  midV: number,
  lineV: number
): InkAnchoredSample[] =>
  Array.from({ length: 28 }, (_, index) => {
    const angle = (index / 27) * Math.PI * 2;

    return [
      0.42 + 0.16 * Math.cos(angle),
      midV + lineV * 0.26 * Math.sin(angle),
      0.56,
    ];
  });

const marginSquareSamples = (
  midV: number,
  lineV: number
): InkAnchoredSample[] => {
  const rx = 0.15;
  const ry = lineV * 0.24;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [0.42 - rx, midV - ry],
    [0.42 + rx, midV - ry],
    [0.42 + rx, midV + ry],
    [0.42 - rx, midV + ry],
    [0.42 - rx, midV - ry],
  ];
  const samples: InkAnchoredSample[] = [];

  for (let seg = 0; seg < corners.length - 1; seg += 1) {
    const [x0, y0] = corners[seg];
    const [x1, y1] = corners[seg + 1];

    for (let i = seg === 0 ? 0 : 1; i <= 6; i += 1) {
      const t = i / 6;

      samples.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.56]);
    }
  }

  return samples;
};

const pickSingleLinePhrase = (
  editor: Editor,
  blockId: string,
  candidates: readonly string[]
) => {
  const ink = editor.plugin(InkPlugin);

  for (const text of candidates) {
    const layout = ink.api.measureAnchor({ blockId, kind: 'text', text });

    if (layout && layout.segmentBoxes.length === 1) {
      return { layout, text };
    }
  }

  return null;
};

/** Seeds initial editorial markup using layout-relative anchors without polluting undo history. */
export const seedInkDemoMarkup = (editor: Editor): boolean => {
  const ink = editor.plugin(InkPlugin);

  if (ink.read.marks().length > 0) return true;

  const value = editor.read.value();
  const nodes = Array.isArray(value) ? value : value.children;
  const openerId = typeof nodes[2]?.id === 'string' ? nodes[2].id : null;
  const mentionId = typeof nodes[3]?.id === 'string' ? nodes[3].id : null;

  if (!openerId || !mentionId) return false;

  const openerBlock = ink.api.measureAnchor({
    blockId: openerId,
    kind: 'block',
  });
  const mentionBlock = ink.api.measureAnchor({
    blockId: mentionId,
    kind: 'block',
  });

  if (!openerBlock || !mentionBlock || openerBlock.box.width < 120) {
    return false;
  }

  const showMargins = openerBlock.box.width >= 420;
  const now = Date.now();
  const { brush } = EDITORIAL_PEN;

  const underline = pickSingleLinePhrase(editor, openerId, [
    'ochre facade of Teatro Rossini',
    'ochre facade',
  ]);

  if (underline) {
    ink.api.addAnchoredMark({
      at: now,
      brush,
      history: 'skip',
      samples: underlineSamples(false),
      target: { blockId: openerId, kind: 'text', text: underline.text },
    });
  }

  const callout = pickSingleLinePhrase(editor, openerId, [
    'the curtain rises.',
    'curtain rises.',
  ]);

  if (callout) {
    const leaderEndU = showMargins
      ? (openerBlock.box.left +
          openerBlock.box.width +
          26 -
          callout.layout.box.left) /
        callout.layout.box.width
      : null;

    ink.api.addAnchoredMark({
      at: now + 40,
      brush,
      history: 'skip',
      samples: calloutOvalSamples(leaderEndU),
      target: { blockId: openerId, kind: 'text', text: callout.text },
    });

    if (showMargins) {
      const midV =
        (callout.layout.box.top +
          callout.layout.box.height * 0.52 -
          openerBlock.box.top) /
        openerBlock.box.height;
      const lineV = callout.layout.box.height / openerBlock.box.height;

      ink.api.addAnchoredMark({
        at: now + 80,
        brush,
        history: 'skip',
        margin: { reach: 48, side: 'right' },
        samples: marginCheckSamples(midV, lineV),
        target: { blockId: openerId, kind: 'block' },
      });
    }
  }

  const wavy = pickSingleLinePhrase(editor, mentionId, [
    'sounds like the tourist office',
    'the tourist office',
  ]);

  if (wavy) {
    ink.api.addAnchoredMark({
      at: now + 120,
      brush,
      history: 'skip',
      samples: underlineSamples(true),
      target: { blockId: mentionId, kind: 'text', text: wavy.text },
    });
  }

  if (showMargins) {
    const openerLine = ink.api.measureAnchor({
      blockId: openerId,
      kind: 'text',
      text: 'By four',
    });
    const mentionLine = ink.api.measureAnchor({
      blockId: mentionId,
      kind: 'text',
      text: 'wants the',
    });

    if (openerLine) {
      const midV =
        (openerLine.box.top +
          openerLine.box.height * 0.52 -
          openerBlock.box.top) /
        openerBlock.box.height;
      const lineV = openerLine.box.height / openerBlock.box.height;

      ink.api.addAnchoredMark({
        at: now + 160,
        brush,
        history: 'skip',
        margin: { reach: 38, side: 'left' },
        samples: marginCircleSamples(midV, lineV),
        target: { blockId: openerId, kind: 'block' },
      });
    }

    if (mentionLine) {
      const midV =
        (mentionLine.box.top +
          mentionLine.box.height * 0.52 -
          mentionBlock.box.top) /
        mentionBlock.box.height;
      const lineV = mentionLine.box.height / mentionBlock.box.height;

      ink.api.addAnchoredMark({
        at: now + 200,
        brush,
        history: 'skip',
        margin: { reach: 38, side: 'left' },
        samples: marginSquareSamples(midV, lineV),
        target: { blockId: mentionId, kind: 'block' },
      });
    }
  }

  return ink.read.marks().length > 0;
};
