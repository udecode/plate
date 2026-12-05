import type { InitialValue, Value } from 'platejs';
import type { SavedComments } from 'platejs/comments';

import { aiUser } from '@/registry/components/editor/use-chat';

export const VALUE_KEY = 'ink-demo-value';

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

const PEN_POINTER = {
  bubbles: true,
  buttons: 1,
  isPrimary: true,
  pointerId: 42,
  pointerType: 'pen',
  pressure: 0.6,
} as const;

const nextFrame = () => new Promise(requestAnimationFrame);

const phraseRect = (root: Element, phrase: string) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(phrase) ?? -1;

    if (at === -1) continue;

    const range = document.createRange();

    range.setStart(node, at);
    range.setEnd(node, at + phrase.length);
    node.parentElement?.scrollIntoView({ block: 'nearest' });

    return range.getClientRects()[0] ?? null;
  }

  return null;
};

// An underline under a phrase in the opener, then a loop over the photo.
const MARKUP: ReadonlyArray<{
  stroke: (rect: DOMRect, t: number) => readonly [number, number];
  target: (editable: Element) => DOMRect | null;
}> = [
  {
    stroke: (r, t) => [
      r.left + 2 + (r.width - 4) * t,
      r.bottom - 2 + Math.sin(t * 6) * 0.8,
    ],
    target: (editable) => phraseRect(editable, 'glow from inside'),
  },
  {
    stroke: (r, t) => [
      r.left + r.width / 2 + r.width * 0.3 * Math.cos(t * 6.8 - 1.9),
      r.top + r.height / 2 + r.height * 0.32 * Math.sin(t * 6.8 - 1.9),
    ],
    target: (editable) => {
      const image = editable.querySelector('img');

      image?.scrollIntoView({ block: 'nearest' });

      const rect = image?.getBoundingClientRect();

      return rect && rect.height > 24 ? rect : null;
    },
  },
];

/** Plays the demo markup as real pen strokes on the ink layer. */
export const playInkMarkup = async (canvas: HTMLElement | null) => {
  const editable = canvas?.querySelector('[contenteditable]');
  const layer = canvas?.querySelector('[data-ink-layer]');

  if (!editable || !layer) return;

  for (const { stroke, target } of MARKUP) {
    await nextFrame();

    const rect = target(editable);

    if (!rect) continue;

    for (let i = 0; i <= 40; i += 1) {
      const [clientX, clientY] = stroke(rect, i / 40);

      if (i > 0) await nextFrame();
      layer.dispatchEvent(
        new PointerEvent(i === 0 ? 'pointerdown' : 'pointermove', {
          ...PEN_POINTER,
          clientX,
          clientY,
        })
      );
    }
    layer.dispatchEvent(new PointerEvent('pointerup', PEN_POINTER));
  }
};
