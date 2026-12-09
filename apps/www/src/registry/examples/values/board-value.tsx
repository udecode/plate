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
        place: { origin: { x: 32, y: 64 }, x: 32, y: 64 },
        shapeId: 'frame-1',
        size: { height: 230, width: 428 },
        type: 'boardFrame',
        zIndex: 'a0',
      },
      {
        children: card('Cart review', 'Promo codes and live tax totals.'),
        fill: 'yellow',
        place: {
          frame: 'frame-1',
          frameOrigin: { x: 32, y: 64 },
          x: 24,
          y: 36,
        },
        shapeId: 'note-1',
        size: { height: 150, width: 150 },
        type: 'boardNote',
        zIndex: 'a1',
      },
      {
        children: card('Payment', 'Apple Pay, cards and 3DS fallback.'),
        fill: 'blue',
        place: {
          frame: 'frame-1',
          frameOrigin: { x: 32, y: 64 },
          x: 254,
          y: 36,
        },
        shapeId: 'note-2',
        size: { height: 150, width: 150 },
        type: 'boardNote',
        zIndex: 'a2',
      },
      {
        children: [paragraph('Fraud check')],
        fill: 'violet',
        geo: 'rectangle',
        place: { x: 548, y: 110 },
        shapeId: 'geo-1',
        size: { height: 84, width: 156 },
        strokeColor: 'violet',
        type: 'boardGeo',
        zIndex: 'a3',
      },
      {
        children: [paragraph('Order confirmed')],
        fill: 'green',
        geo: 'ellipse',
        place: { x: 540, y: 286 },
        shapeId: 'geo-2',
        size: { height: 92, width: 172 },
        strokeColor: 'green',
        type: 'boardGeo',
        zIndex: 'a4',
      },
      {
        children: [paragraph('then')],
        end: { anchor: [0, 0.5], shape: 'note-2', x: 286, y: 175 },
        shapeId: 'arrow-3',
        start: { anchor: [1, 0.5], shape: 'note-1', x: 206, y: 175 },
        type: 'boardArrow',
        zIndex: 'a5',
      },
      {
        children: [paragraph('submit')],
        end: { anchor: [0, 0.5], shape: 'geo-1', x: 548, y: 152 },
        shapeId: 'arrow-1',
        start: { anchor: [1, 0.5], shape: 'note-2', x: 436, y: 175 },
        type: 'boardArrow',
        zIndex: 'a6',
      },
      {
        children: [paragraph('pass')],
        end: { anchor: [0.5, 0], shape: 'geo-2', x: 626, y: 286 },
        shapeId: 'arrow-2',
        start: { anchor: [0.5, 1], shape: 'geo-1', x: 626, y: 194 },
        type: 'boardArrow',
        zIndex: 'a7',
      },
      {
        children: [{ text: '' }],
        opacity: 0.35,
        place: { x: 41.5, y: 333.2 },
        points: [
          0, 0.9545, 0.55, 0.077, 0.9848, 0.61, 0.154, 1, 0.64, 0.231, 0.9697,
          0.67, 0.3075, 0.8939, 0.68, 0.3845, 0.7576, 0.69, 0.4615, 0.5909, 0.7,
          0.5385, 0.4091, 0.7, 0.6155, 0.2424, 0.69, 0.6925, 0.1061, 0.68,
          0.769, 0.0303, 0.67, 0.846, 0, 0.64, 0.923, 0.0152, 0.61, 1, 0.0455,
          0.55,
        ],
        shapeId: 'stroke-2',
        size: { height: 39.6, width: 259 },
        strokeColor: 'yellow',
        strokeWidth: 'xl',
        type: 'boardStroke',
        zIndex: 'a8',
      },
      {
        children: [
          {
            children: [
              {
                bold: true,
                color: 'var(--board-orange)',
                text: 'Lock p99 before Fri',
              },
            ],
            type: 'paragraph',
          },
        ],
        place: { x: 62, y: 336 },
        shapeId: 'text-1',
        size: { height: 36, width: 216 },
        textSize: 'l',
        type: 'boardText',
        zIndex: 'a9',
      },
      {
        children: [{ text: '' }],
        opacity: 0.9,
        place: { x: 289.5, y: 316 },
        points: [
          0, 0.62, 0.35, 0.0625, 0.72, 0.5, 0.125, 0.81, 0.6, 0.1875, 0.89,
          0.66, 0.25, 0.95, 0.72, 0.3125, 0.99, 0.76, 0.375, 1, 0.8, 0.4375,
          0.99, 0.82, 0.5, 0.96, 0.82, 0.5625, 0.91, 0.81, 0.625, 0.84, 0.79,
          0.6875, 0.75, 0.76, 0.75, 0.64, 0.72, 0.8125, 0.51, 0.66, 0.875, 0.36,
          0.58, 0.9375, 0.19, 0.45, 1, 0, 0.28,
        ],
        shapeId: 'stroke-1',
        size: { height: 56, width: 244 },
        strokeColor: 'orange',
        strokeWidth: 'l',
        type: 'boardStroke',
        zIndex: 'aA',
      },
      {
        children: [{ text: '' }],
        opacity: 0.85,
        place: { x: 559, y: 391 },
        points: [
          0, 0.5, 0.5, 0.2, 0.5, 0.5, 0.4, 0.5, 0.5, 0.6, 0.5, 0.5, 0.8, 0.5,
          0.5, 1, 0.5, 0.5,
        ],
        shapeId: 'stroke-3',
        size: { height: 6, width: 134 },
        strokeColor: 'violet',
        strokeWidth: 's',
        type: 'boardStroke',
        zIndex: 'aB',
      },
    ],
  },
};

type InkPoint = readonly [x: number, y: number, pressure: number];

/**
 * The "Sketch callout" marks, in board points: a highlighter sweep over
 * "Fraud check" and an open pen ring around it, drawn one after the other.
 */
export const SKETCH_CALLOUT: ReadonlyArray<{
  opacity: number;
  points: readonly InkPoint[];
  strokeColor: string;
  strokeWidth: 'm' | 'xl';
}> = [
  {
    opacity: 0.35,
    points: [
      [578, 154, 0.55],
      [588.9, 153.7, 0.63],
      [599.8, 153.3, 0.67],
      [610.7, 153, 0.69],
      [621.6, 152.7, 0.7],
      [632.4, 152.3, 0.7],
      [643.3, 152, 0.69],
      [654.2, 151.7, 0.67],
      [665.1, 151.3, 0.63],
      [676, 151, 0.55],
    ],
    strokeColor: 'yellow',
    strokeWidth: 'xl',
  },
  {
    opacity: 0.9,
    points: [
      [534.7, 132.5, 0.3],
      [543.6, 118.8, 0.43],
      [557.6, 107.2, 0.5],
      [575.9, 98.3, 0.56],
      [597.5, 92.7, 0.6],
      [621, 90.8, 0.64],
      [644.7, 92.4, 0.68],
      [667.1, 97.5, 0.71],
      [686.7, 105.6, 0.73],
      [702.3, 116.2, 0.75],
      [713.2, 128.6, 0.77],
      [719, 142, 0.78],
      [719.4, 155.9, 0.79],
      [714.8, 169.3, 0.8],
      [705.3, 181.8, 0.8],
      [691.5, 192.6, 0.8],
      [674, 201.2, 0.79],
      [653.7, 207.1, 0.78],
      [631.3, 210, 0.77],
      [608.3, 209.7, 0.75],
      [585.8, 206, 0.73],
      [565.3, 199.1, 0.71],
      [548.1, 189.3, 0.68],
      [535.7, 177, 0.64],
      [528.7, 163, 0.6],
      [527.6, 148.2, 0.56],
      [532.6, 133.3, 0.5],
      [543, 119.4, 0.43],
      [558.1, 107.5, 0.3],
    ],
    strokeColor: 'red',
    strokeWidth: 'm',
  },
];
