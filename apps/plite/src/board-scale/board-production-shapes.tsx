'use client';

import {
  BoardArrowhead,
  BoardArrowLabel,
  BoardArrowPath,
  type BoardMessages,
  type BoardPickState,
  BoardShape,
  type BoardShapeDescription,
} from 'platejs/labs/board/react';
import { type EditorElementProps, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import type { BoardInstruments } from './board-instruments';
import { LOOK } from './board-renderer';
import type { BoardPlant } from './browser-cohorts';
import type { StoredNode } from './stub-board';

export const BOARD_TYPES = {
  arrow: () => 'boardArrow',
  frame: () => 'boardFrame',
  geo: () => 'boardGeo',
  note: () => 'boardNote',
  stroke: () => 'boardStroke',
  text: () => 'boardText',
} as const;

const pickOf = (
  { kind, text }: BoardShapeDescription,
  { count, position, selected, total }: BoardPickState
) =>
  `${text || kind}, ${selected ? 'selected' : 'not selected'}. ${position} of ${total}. ${count} selected`;

export const MESSAGES: BoardMessages = {
  aim: ({ kind, text }, { position, total }) =>
    `to ${text || kind}. ${position} of ${total}`,
  connecting: (from) =>
    `connecting ${from ? from.text || from.kind : 'a free point'}`,
  free: ({ x, y }) => `free at ${x}, ${y}`,
  starting: ({ x, y }, { from }) =>
    from ? `starting from ${from.text || from.kind}` : `starting at ${x}, ${y}`,
  label: 'Board',
  instructions: 'Enter selects the first shape.',
  pick: pickOf,
  picking: (shape, state) => `picking ${pickOf(shape, state)}`,
  removed: (count) => `${count} removed`,
  resize: ({ corner, height, width }) => `${corner}, ${width} by ${height}`,
  resizing: ({ kind, text }, { corner, height, width }) =>
    `resizing ${text || kind} from ${corner}, ${width} by ${height}`,
  shape: ({ kind, text }, { position, total }) =>
    `${text || kind}. ${position} of ${total}`,
  shapes: (count) => `${count} shapes`,
  tool: (tool) => tool,
  toolLock: (locked) => (locked ? 'tool lock on' : 'tool lock off'),
  zoom: (percent) => `${percent}%`,
};

const NOTE_ROOT_LOOK: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.375,
  padding: 12,
};

const NOTE_PAPER_LOOK: React.CSSProperties = {
  background: '#fef9c3',
  border: '1px solid #eab308',
  borderRadius: 2,
  boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)',
  inset: 0,
  position: 'absolute',
};

const NOTE_TEXT_LOOK: React.CSSProperties = {
  position: 'relative',
};

const FRAME_NAME_LOOK: React.CSSProperties = {
  bottom: '100%',
  fontSize: 12,
  left: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
};

const ARROW_LOOK: React.CSSProperties = { pointerEvents: 'none' };
const ARROW_HEAD = '0,0 -10.81,-5.22 -10.81,5.22';

const marksOf = (shape: StoredNode) => ({
  'data-frame': shape.place?.frame,
  'data-shape-id': shape.shapeId,
  'data-shape-type': shape.type,
});

export const createProductionShapes = ({
  instruments,
  plant,
}: Readonly<{
  instruments: BoardInstruments;
  plant: BoardPlant | null;
}>) => {
  const { plantWork, readTick, subscribeTick, useShapeMount } = instruments;

  function Shape(props: EditorElementProps) {
    'use no memo';
    const shape = props.element as unknown as StoredNode;
    useShapeMount();

    const types = BOARD_TYPES;
    const arrow = shape.type === types.arrow();
    const lookKey =
      shape.type === types.geo()
        ? 'boardGeo'
        : shape.type === types.text()
          ? 'boardText'
          : shape.type === types.frame()
            ? 'boardFrame'
            : shape.type === types.stroke()
              ? 'boardStroke'
              : (shape.type ?? '');

    return (
      <BoardShape
        {...(props as unknown as React.ComponentProps<typeof BoardShape>)}
        attributes={{
          ...props.attributes,
          ...(arrow ? {} : marksOf(shape)),
        }}
        style={
          arrow
            ? ARROW_LOOK
            : shape.type === types.note()
              ? NOTE_ROOT_LOOK
              : LOOK[lookKey]
        }
      />
    );
  }

  function TickingShape(props: EditorElementProps) {
    'use no memo';
    React.useSyncExternalStore(subscribeTick, readTick, readTick);

    return <Shape {...props} />;
  }

  function SelectingShape(props: EditorElementProps) {
    'use no memo';
    useEditorSelector(() => {
      plantWork.shapeSelectorRuns += 1;

      return 0;
    });

    return <Shape {...props} />;
  }

  const ShapeComponent =
    plant === 'render' || plant === 'drag-render'
      ? TickingShape
      : plant === 'shape-selector'
        ? SelectingShape
        : Shape;

  function NoteShape(props: EditorElementProps) {
    'use no memo';

    return (
      <ShapeComponent {...props}>
        <div
          contentEditable={false}
          data-board-note-paper=""
          style={NOTE_PAPER_LOOK}
        />
        <div style={NOTE_TEXT_LOOK}>{props.children}</div>
      </ShapeComponent>
    );
  }

  function FrameShape(props: EditorElementProps) {
    'use no memo';
    const { name } = props.element as { name?: string };

    return (
      <ShapeComponent {...props}>
        {props.children}
        <div
          contentEditable={false}
          data-board-frame-name=""
          style={FRAME_NAME_LOOK}
        >
          {name || 'Frame'}
        </div>
      </ShapeComponent>
    );
  }

  function ArrowShape(props: EditorElementProps) {
    'use no memo';

    return (
      <ShapeComponent {...props}>
        <div
          contentEditable={false}
          style={{ left: 0, position: 'absolute', top: 0 }}
        >
          <svg
            aria-hidden
            height={1}
            style={{
              overflow: 'visible',
              pointerEvents: 'none',
              position: 'absolute',
            }}
            width={1}
          >
            <BoardArrowPath
              {...marksOf(props.element)}
              fill="none"
              pointerEvents="stroke"
              stroke="#475569"
              strokeWidth={2}
            />
            <BoardArrowhead>
              <polygon fill="#475569" points={ARROW_HEAD} />
            </BoardArrowhead>
          </svg>
        </div>
        <BoardArrowLabel>{props.children}</BoardArrowLabel>
      </ShapeComponent>
    );
  }

  return { ArrowShape, FrameShape, NoteShape, ShapeComponent };
};
