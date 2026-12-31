const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const card = (title: string, detail: string) => [
  { children: [{ bold: true, text: title }], type: 'paragraph' },
  paragraph(detail),
];

export const boardValue = {
  children: [
    {
      children: [{ text: 'Checkout v3: launch flow' }],
      level: 2,
      type: 'heading',
    },
    paragraph("Design and engineering sign-off before Friday's release cut."),
    {
      childRoots: { shapes: 'board:demo' },
      children: [{ text: '' }],
      height: 540,
      type: 'board',
    },
  ],
  roots: {
    'board:demo': [
      {
        children: [{ text: '' }],
        name: 'Checkout flow',
        place: { origin: { x: 16, y: 40 }, x: 16, y: 40 },
        shapeId: 'frame-1',
        size: { height: 232, width: 464 },
        type: 'boardFrame',
        zIndex: 'a0',
      },
      {
        children: card('Cart review', 'Promo codes and live tax totals.'),
        fill: 'yellow',
        opacity: 1,
        place: {
          frame: 'frame-1',
          frameOrigin: { x: 16, y: 40 },
          x: 24,
          y: 24,
        },
        shapeId: 'note-1',
        size: { height: 184, width: 160 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a1',
      },
      {
        children: card('Payment', 'Apple Pay, cards and 3DS fallback.'),
        fill: 'blue',
        opacity: 1,
        place: {
          frame: 'frame-1',
          frameOrigin: { x: 16, y: 40 },
          x: 280,
          y: 24,
        },
        shapeId: 'note-2',
        size: { height: 184, width: 160 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a2',
      },
      {
        children: [paragraph('Fraud check')],
        dash: 'solid',
        fill: 'violet',
        geo: 'rectangle',
        opacity: 1,
        place: { x: 576, y: 108 },
        shapeId: 'geo-1',
        size: { height: 96, width: 180 },
        strokeColor: 'violet',
        strokeWidth: 'm',
        textSize: 'l',
        type: 'boardGeo',
        zIndex: 'a3',
      },
      {
        children: [paragraph('Order confirmed')],
        dash: 'solid',
        fill: 'green',
        geo: 'ellipse',
        opacity: 1,
        place: { x: 576, y: 332 },
        shapeId: 'geo-2',
        size: { height: 104, width: 180 },
        strokeColor: 'green',
        strokeWidth: 'm',
        textSize: 'l',
        type: 'boardGeo',
        zIndex: 'a4',
      },
      {
        children: [paragraph('then')],
        dash: 'solid',
        end: { anchor: [0, 0.5], shape: 'note-2', x: 296, y: 156 },
        opacity: 1,
        shapeId: 'arrow-3',
        start: { anchor: [1, 0.5], shape: 'note-1', x: 200, y: 156 },
        strokeColor: 'currentColor',
        strokeWidth: 'm',
        textSize: 'm',
        type: 'boardArrow',
        zIndex: 'a5',
      },
      {
        children: [paragraph('submit')],
        dash: 'solid',
        end: { anchor: [0, 0.5], shape: 'geo-1', x: 576, y: 156 },
        opacity: 1,
        shapeId: 'arrow-1',
        start: { anchor: [1, 0.5], shape: 'note-2', x: 456, y: 156 },
        strokeColor: 'currentColor',
        strokeWidth: 'm',
        textSize: 'm',
        type: 'boardArrow',
        zIndex: 'a6',
      },
      {
        children: [paragraph('pass')],
        dash: 'solid',
        end: { anchor: [0.5, 0], shape: 'geo-2', x: 666, y: 332 },
        opacity: 1,
        shapeId: 'arrow-2',
        start: { anchor: [0.5, 1], shape: 'geo-1', x: 666, y: 204 },
        strokeColor: 'currentColor',
        strokeWidth: 'm',
        textSize: 'm',
        type: 'boardArrow',
        zIndex: 'a7',
      },
      {
        children: [{ text: '' }],
        opacity: 0.35,
        place: { x: 26, y: 387 },
        points: [
          0, 0.72, 0.86, 0.083, 0.78, 0.92, 0.167, 0.74, 0.95, 0.25, 0.68, 0.97,
          0.333, 0.62, 0.98, 0.417, 0.56, 0.98, 0.5, 0.5, 0.98, 0.583, 0.44,
          0.98, 0.667, 0.38, 0.97, 0.75, 0.34, 0.95, 0.833, 0.3, 0.93, 0.917,
          0.28, 0.9, 1, 0.3, 0.86,
        ],
        shapeId: 'stroke-2',
        size: { height: 10, width: 266 },
        strokeColor: 'yellow',
        strokeWidth: 'xl',
        type: 'boardStroke',
        zIndex: 'a8',
      },
      {
        autoSize: false,
        children: [
          {
            children: [
              {
                bold: true,
                color: '#9A3412',
                text: 'Lock p99 before Fri',
              },
            ],
            type: 'paragraph',
          },
        ],
        opacity: 1,
        place: { x: 40, y: 368 },
        shapeId: 'text-1',
        size: { height: 40, width: 252 },
        textSize: 'xl',
        type: 'boardText',
        zIndex: 'a9',
      },
      {
        children: [paragraph('')],
        dash: 'dashed',
        end: { anchor: [0.32, 1], shape: 'geo-1', x: 634, y: 204 },
        opacity: 0.9,
        shapeId: 'arrow-4',
        start: { anchor: [1, 0.5], shape: 'text-1', x: 292, y: 388 },
        strokeColor: 'orange',
        strokeWidth: 'm',
        textSize: 's',
        type: 'boardArrow',
        zIndex: 'aA',
      },
    ],
  },
};

export const boardPageValue = {
  children: [
    {
      childRoots: { shapes: 'board:demo' },
      children: [{ text: '' }],
      height: 540,
      type: 'board',
    },
  ],
  roots: { 'board:demo': boardValue.roots['board:demo'] },
};

const mobileShapes = [
  {
    children: [{ text: '' }],
    name: 'Checkout flow',
    place: { origin: { x: 16, y: 34 }, x: 16, y: 34 },
    shapeId: 'frame-1',
    size: { height: 244, width: 296 },
    type: 'boardFrame',
    zIndex: 'a0',
  },
  {
    children: card('Cart review', 'Promo codes and live tax totals.'),
    fill: 'yellow',
    opacity: 1,
    place: { frame: 'frame-1', frameOrigin: { x: 16, y: 34 }, x: 20, y: 20 },
    shapeId: 'note-1',
    size: { height: 74, width: 256 },
    textSize: 'm',
    type: 'boardNote',
    zIndex: 'a1',
  },
  {
    children: card('Payment', 'Apple Pay, cards and 3DS fallback.'),
    fill: 'blue',
    opacity: 1,
    place: { frame: 'frame-1', frameOrigin: { x: 16, y: 34 }, x: 20, y: 150 },
    shapeId: 'note-2',
    size: { height: 74, width: 256 },
    textSize: 'm',
    type: 'boardNote',
    zIndex: 'a2',
  },
  {
    children: [paragraph('Fraud check')],
    dash: 'solid',
    fill: 'violet',
    geo: 'rectangle',
    opacity: 1,
    place: { x: 36, y: 334 },
    shapeId: 'geo-1',
    size: { height: 54, width: 256 },
    strokeColor: 'violet',
    strokeWidth: 'm',
    textSize: 'm',
    type: 'boardGeo',
    zIndex: 'a3',
  },
  {
    children: [paragraph('Order confirmed')],
    dash: 'solid',
    fill: 'green',
    geo: 'ellipse',
    opacity: 1,
    place: { x: 74, y: 448 },
    shapeId: 'geo-2',
    size: { height: 56, width: 180 },
    strokeColor: 'green',
    strokeWidth: 'm',
    textSize: 'm',
    type: 'boardGeo',
    zIndex: 'a4',
  },
  {
    children: [paragraph('then')],
    dash: 'solid',
    end: { anchor: [0.5, 0], shape: 'note-2', x: 164, y: 184 },
    opacity: 1,
    shapeId: 'arrow-3',
    start: { anchor: [0.5, 1], shape: 'note-1', x: 164, y: 128 },
    strokeColor: 'currentColor',
    strokeWidth: 'm',
    textSize: 'm',
    type: 'boardArrow',
    zIndex: 'a5',
  },
  {
    children: [paragraph('submit')],
    dash: 'solid',
    end: { anchor: [0.5, 0], shape: 'geo-1', x: 164, y: 334 },
    opacity: 1,
    shapeId: 'arrow-1',
    start: { anchor: [0.5, 1], shape: 'note-2', x: 164, y: 258 },
    strokeColor: 'currentColor',
    strokeWidth: 'm',
    textSize: 'm',
    type: 'boardArrow',
    zIndex: 'a6',
  },
  {
    children: [paragraph('pass')],
    dash: 'solid',
    end: { anchor: [0.5, 0], shape: 'geo-2', x: 164, y: 448 },
    opacity: 1,
    shapeId: 'arrow-2',
    start: { anchor: [0.5, 1], shape: 'geo-1', x: 164, y: 388 },
    strokeColor: 'currentColor',
    strokeWidth: 'm',
    textSize: 'm',
    type: 'boardArrow',
    zIndex: 'a7',
  },
  {
    children: [{ text: '' }],
    opacity: 0.35,
    place: { x: 34, y: 544 },
    points: [
      0, 0.72, 0.56, 0.083, 0.78, 0.62, 0.167, 0.74, 0.65, 0.25, 0.68, 0.68,
      0.333, 0.62, 0.69, 0.417, 0.56, 0.7, 0.5, 0.5, 0.7, 0.583, 0.44, 0.69,
      0.667, 0.38, 0.68, 0.75, 0.34, 0.66, 0.833, 0.3, 0.64, 0.917, 0.28, 0.6,
      1, 0.3, 0.54,
    ],
    shapeId: 'stroke-2',
    size: { height: 8, width: 212 },
    strokeColor: 'yellow',
    strokeWidth: 'xl',
    type: 'boardStroke',
    zIndex: 'a8',
  },
  {
    autoSize: false,
    children: [
      {
        children: [
          { bold: true, color: '#9A3412', text: 'Lock p99 before Fri' },
        ],
        type: 'paragraph',
      },
    ],
    opacity: 1,
    place: { x: 48, y: 530 },
    shapeId: 'text-1',
    size: { height: 30, width: 196 },
    textSize: 'l',
    type: 'boardText',
    zIndex: 'a9',
  },
  {
    children: [paragraph('')],
    dash: 'dashed',
    end: { anchor: [1, 0.72], shape: 'geo-1', x: 292, y: 373 },
    opacity: 0.9,
    shapeId: 'arrow-4',
    start: { anchor: [1, 0.5], shape: 'text-1', x: 244, y: 545 },
    strokeColor: 'orange',
    strokeWidth: 'm',
    textSize: 's',
    type: 'boardArrow',
    zIndex: 'aA',
  },
];

export const boardMobileValue = {
  children: boardValue.children,
  roots: { 'board:demo': mobileShapes },
};

export const boardMobilePageValue = {
  children: boardPageValue.children,
  roots: { 'board:demo': mobileShapes },
};

export const BOARD_MODES = [
  { id: 'board', label: 'Document' },
  { id: 'page', label: 'Full Page' },
] as const;

export type BoardMode = (typeof BOARD_MODES)[number]['id'];

export const getBoardValue = (mode: BoardMode, narrow: boolean) =>
  mode === 'page'
    ? narrow
      ? boardMobilePageValue
      : boardPageValue
    : narrow
      ? boardMobileValue
      : boardValue;

export const getBoardSketchCallout = (narrow: boolean) =>
  narrow ? MOBILE_SKETCH_CALLOUT : SKETCH_CALLOUT;

export const subscribeNarrowBoard = (notify: () => void) => {
  const media = window.matchMedia('(max-width: 639px)');
  media.addEventListener('change', notify);

  return () => media.removeEventListener('change', notify);
};

export const isNarrowBoard = () =>
  window.matchMedia('(max-width: 639px)').matches;

type InkPoint = readonly [x: number, y: number, pressure: number];

/**
 * The "Sketch callout" mark, in board points: a hand-drawn rounded red pen
 * ring circling "Fraud check" with clear margin outside all four corners,
 * borders, and connector arrowheads.
 */
export const SKETCH_CALLOUT: ReadonlyArray<{
  opacity: number;
  points: readonly InkPoint[];
  strokeColor: string;
  strokeWidth: 'm' | 's' | 'xl';
}> = [
  {
    opacity: 0.9,
    points: [
      [562, 112, 0.35],
      [570, 93, 0.5],
      [594, 87, 0.58],
      [628, 86, 0.64],
      [666, 85.5, 0.68],
      [704, 86, 0.72],
      [738, 87, 0.75],
      [762, 93, 0.77],
      [772, 112, 0.79],
      [775, 142, 0.8],
      [775, 172, 0.8],
      [772, 202, 0.8],
      [761, 220, 0.79],
      [738, 225, 0.78],
      [704, 226, 0.76],
      [666, 226.5, 0.75],
      [628, 226, 0.73],
      [594, 225, 0.7],
      [571, 220, 0.67],
      [561, 202, 0.63],
      [558, 172, 0.59],
      [558, 142, 0.54],
      [562, 112, 0.48],
      [572, 93, 0.4],
      [596, 87, 0.3],
    ],
    strokeColor: 'red',
    strokeWidth: 's',
  },
];

export const MOBILE_SKETCH_CALLOUT: typeof SKETCH_CALLOUT = [
  {
    opacity: 0.9,
    points: [
      [22, 336, 0.35],
      [27, 323, 0.5],
      [46, 319, 0.6],
      [104, 318.5, 0.68],
      [164, 318, 0.72],
      [224, 318.5, 0.75],
      [282, 319, 0.77],
      [301, 323, 0.78],
      [307, 336, 0.79],
      [309, 361, 0.8],
      [313, 392, 0.8],
      [306, 411, 0.79],
      [284, 415, 0.77],
      [236, 410, 0.75],
      [164, 404.5, 0.73],
      [104, 403.5, 0.7],
      [46, 403, 0.67],
      [27, 399, 0.63],
      [21, 386, 0.59],
      [19, 361, 0.54],
      [22, 336, 0.46],
      [28, 323, 0.38],
      [48, 319, 0.28],
    ],
    strokeColor: 'red',
    strokeWidth: 's',
  },
];
