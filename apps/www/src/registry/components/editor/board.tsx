'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  BanIcon,
  CircleIcon,
  DiamondIcon,
  EraserIcon,
  FrameIcon,
  HandIcon,
  ImageIcon,
  LockIcon,
  LockOpenIcon,
  MoreHorizontalIcon,
  MousePointer2Icon,
  MoveUpRightIcon,
  PaletteIcon,
  PencilIcon,
  ScanIcon,
  SquareIcon,
  StickyNoteIcon,
  TriangleIcon,
  TypeIcon,
  UngroupIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from 'lucide-react';
import {
  contributionFacet,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type Plugin,
  pluginElementType,
  provide,
  type Transaction,
} from 'platejs';
import { getActiveElement } from 'platejs/dom';
import { boardInsert, boardShapes } from 'platejs/labs/board';
import {
  BoardArrowhead,
  BoardArrowLabel,
  BoardArrowPath,
  BoardArrowPlugin,
  type BoardCorner,
  BoardFramePlugin,
  BoardGeoPlugin,
  BoardImagePlugin,
  type BoardMessages,
  BoardNotePlugin,
  type BoardPickState,
  type BoardPicture,
  type BoardPictureWarning,
  BoardPlugin,
  BoardShape,
  type BoardShapeDescription,
  type BoardShownStyle,
  type BoardShownStyles,
  BoardStrokePlugin,
  type BoardStyle,
  BoardSurface,
  BoardTextPlugin,
  type BoardTool,
  useBoardActions,
  useBoardView,
  useStrokePath,
} from 'platejs/labs/board/react';
import { LockPlugin, isLocked } from 'platejs/lock';
import { type ImageElement, ImagePlugin } from 'platejs/media';
import {
  type EditorElementProps,
  useEditor,
  useEditorSelector,
  useForeignSurface,
  nodeView,
} from 'platejs/react';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { useFilePicker } from 'use-file-picker';

import {
  ARROW_HEAD,
  BOARD_COLORS,
  COLORS,
  dashArray,
  geoOutline,
  paint,
  SHAPE_HEADINGS,
  STROKE_WIDTHS,
  TEXT_SIZES,
  tint,
} from '@/registry/components/editor/board-styles';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  isInertRemoteMedia,
  isPendingRemoteMediaNode,
  PendingRemoteMediaCard,
} from '@/registry/components/editor/inert-remote-media';
import {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import { observeResize } from '@/registry/lib/resize-observer';

const TOOLS: ReadonlyArray<
  Readonly<{
    icon: React.ReactNode;
    key: string;
    label: string;
    tool: BoardTool;
  }>
> = [
  { icon: <MousePointer2Icon />, key: 'V', label: 'Select', tool: 'select' },
  { icon: <HandIcon />, key: 'H', label: 'Hand', tool: 'hand' },
  { icon: <StickyNoteIcon />, key: 'N', label: 'Note', tool: 'note' },
  { icon: <TypeIcon />, key: 'T', label: 'Text', tool: 'text' },
  { icon: <SquareIcon />, key: 'R', label: 'Shape', tool: 'geo' },
  { icon: <MoveUpRightIcon />, key: 'A', label: 'Arrow', tool: 'arrow' },
  { icon: <FrameIcon />, key: 'F', label: 'Frame', tool: 'frame' },
  { icon: <PencilIcon />, key: 'P', label: 'Pen', tool: 'pen' },
  { icon: <EraserIcon />, key: 'E', label: 'Eraser', tool: 'eraser' },
];

const GEOS: ReadonlyArray<
  Readonly<{
    geo: NonNullable<BoardStyle['geo']>;
    icon: React.ReactNode;
    label: string;
  }>
> = [
  { geo: 'rectangle', icon: <SquareIcon />, label: 'Rectangle' },
  { geo: 'ellipse', icon: <CircleIcon />, label: 'Ellipse' },
  { geo: 'diamond', icon: <DiamondIcon />, label: 'Diamond' },
  { geo: 'triangle', icon: <TriangleIcon />, label: 'Triangle' },
];

type BoardStyleOption<TValue> = Readonly<{
  icon: React.ReactNode;
  label: string;
  value: TValue;
}>;

const FILL_OPTIONS: ReadonlyArray<BoardStyleOption<string>> = [
  { icon: <BanIcon />, label: 'None', value: 'none' },
  ...COLORS.map(({ color, label }) => ({
    icon: (
      <span
        className="size-4 rounded-full border border-foreground/20"
        style={{ backgroundColor: paint(color) }}
      />
    ),
    label,
    value: color,
  })),
];

const OUTLINE_OPTIONS: ReadonlyArray<BoardStyleOption<string>> = [
  {
    icon: <span className="size-4 rounded-full border-[3px] border-current" />,
    label: 'Default',
    value: 'currentColor',
  },
  ...COLORS.map(({ color, label }) => ({
    icon: (
      <span
        className="size-4 rounded-full border-[3px]"
        style={{ borderColor: paint(color) }}
      />
    ),
    label,
    value: color,
  })),
];

const line = (props: React.SVGProps<SVGLineElement>) => (
  <svg aria-hidden viewBox="0 0 16 16">
    <line
      stroke="currentColor"
      strokeLinecap="round"
      x1={2}
      x2={14}
      y1={8}
      y2={8}
      {...props}
    />
  </svg>
);

const DASH_OPTIONS: ReadonlyArray<
  BoardStyleOption<NonNullable<BoardStyle['dash']>>
> = [
  { icon: line({ strokeWidth: 2 }), label: 'Solid', value: 'solid' },
  {
    icon: line({
      strokeDasharray: '4 3',
      strokeLinecap: 'butt',
      strokeWidth: 2,
    }),
    label: 'Dashed',
    value: 'dashed',
  },
  {
    icon: line({ strokeDasharray: '0 4', strokeWidth: 2 }),
    label: 'Dotted',
    value: 'dotted',
  },
];

const SIZE_LABELS = [
  ['s', 'Small', 'S'],
  ['m', 'Medium', 'M'],
  ['l', 'Large', 'L'],
  ['xl', 'Extra large', 'XL'],
] as const;

const WIDTH_OPTIONS: ReadonlyArray<
  BoardStyleOption<NonNullable<BoardStyle['strokeWidth']>>
> = SIZE_LABELS.map(([value, label]) => ({
  icon: line({ strokeWidth: STROKE_WIDTHS[value] }),
  label,
  value,
}));

const TEXT_OPTIONS: ReadonlyArray<
  BoardStyleOption<NonNullable<BoardStyle['textSize']>>
> = SIZE_LABELS.map(([value, label, short]) => ({
  icon: <span className="text-xs font-medium">{short}</span>,
  label,
  value,
}));

const GEO_OPTIONS: ReadonlyArray<
  BoardStyleOption<NonNullable<BoardStyle['geo']>>
> = GEOS.map(({ geo, icon, label }) => ({
  icon,
  label,
  value: geo,
}));

const KINDS: Readonly<Record<BoardShapeDescription['kind'], string>> = {
  arrow: 'Arrow',
  frame: 'Frame',
  geo: 'Shape',
  image: 'Image',
  note: 'Note',
  shape: 'Shape',
  stroke: 'Line',
  text: 'Text',
};

const TOOL_NAMES: Readonly<Record<BoardTool, string>> = {
  arrow: 'Arrow tool',
  eraser: 'Eraser tool',
  frame: 'Frame tool',
  geo: 'Shape tool',
  hand: 'Hand tool',
  note: 'Note tool',
  pen: 'Pen tool',
  select: 'Select tool',
  text: 'Text tool',
};

const CORNERS: Readonly<Record<BoardCorner, string>> = {
  bottomLeft: 'bottom left',
  bottomRight: 'bottom right',
  topLeft: 'top left',
  topRight: 'top right',
};

const nameOf = (shape: BoardShapeDescription): string => {
  if (shape.kind === 'arrow') {
    const end = (side: BoardShapeDescription | null) =>
      side ? nameOf(side) : 'nothing';

    const ends = `Arrow from ${end(shape.ends.start)} to ${end(shape.ends.end)}`;

    return shape.text ? `${shape.text}, ${ends}` : ends;
  }

  return shape.text ? `${shape.text}, ${KINDS[shape.kind]}` : KINDS[shape.kind];
};

const pickOf = (
  shape: BoardShapeDescription,
  { count, position, selected, total }: BoardPickState
) =>
  `${nameOf(shape)}, ${selected ? 'selected' : 'not selected'}. ${position} of ${total}. ${count} selected`;

export const boardMessages: BoardMessages = {
  label: 'Board',
  instructions:
    'Enter selects the first shape. Tab moves between shapes and leaves them after the last. Command with an arrow on a Mac, or Control with an arrow elsewhere, picks the nearest shape. With the note, text, shape or frame tool, Enter places one, and with the arrow tool and one shape selected that is not an arrow, Enter connects it to another, whose end the arrow keys then move. With the arrow tool and nothing selected, Enter starts an arrow whose start the arrow keys move until a second Enter keeps it. With one shape selected that is not an arrow, S resizes it: Tab picks a corner, the arrow keys move it and Enter keeps the new size. Space starts picking shapes: Tab moves, Space adds or removes the shape and Enter keeps the selection. Q keeps the drawing tool picked after each shape until a second Q, and Command+D on a Mac, or Control+D elsewhere, copies the selected shapes. Shift+Enter reaches the toolbar.',
  aim: (shape, { anchor, position, side, total }) =>
    `${side === 'start' ? 'From' : 'To'} ${nameOf(shape)}${anchor.across === 50 && anchor.down === 50 ? '' : `, ${anchor.across}% across, ${anchor.down}% down`}. ${position} of ${total}`,
  connecting: (from) =>
    `Connecting ${from ? nameOf(from) : 'a free point'}. Tab picks a shape, arrow keys move the end, Enter draws the arrow and Escape stops.`,
  free: ({ x, y }, { side }) =>
    `${side === 'start' ? 'Start' : 'End'} free at ${x}, ${y}`,
  starting: ({ x, y }, { from }) =>
    `Drawing an arrow from ${from ? nameOf(from) : `${x}, ${y}`}. Arrow keys move its start, Tab picks a shape, Enter keeps the start and Escape stops.`,
  resizing: (shape, { corner, height, width }) =>
    `Resizing ${nameOf(shape)} from its ${CORNERS[corner]} corner, ${width} by ${height}. Tab picks a corner, arrow keys resize, Enter keeps it and Escape stops.`,
  resize: ({ corner, height, width }) =>
    `${CORNERS[corner]}, ${width} by ${height}`,
  picking: (shape, state) =>
    `Picking shapes. ${pickOf(shape, state)}. Tab moves, Space adds or removes, Enter finishes.`,
  pick: (shape, state) => pickOf(shape, state),
  shape: (shape, { position, total }) =>
    `${nameOf(shape)}. ${position} of ${total}`,
  shapes: (count) =>
    count === 0 ? 'No shapes selected' : `${count} shapes selected`,
  tool: (tool) => TOOL_NAMES[tool],
  toolLock: (locked) => (locked ? 'Tool lock on' : 'Tool lock off'),
  zoom: (percent) => `Zoom ${percent}%`,
  removed: (count) =>
    count === 1 ? 'Shape deleted' : `${count} shapes deleted`,
};

function BoardShapeMenu({ pressed }: { pressed: boolean }) {
  const geo = useBoardView((view) => view.nextStyle.geo ?? 'rectangle');
  const { setStyle, setTool } = useBoardActions();
  const icon = GEOS.find((item) => item.geo === geo)?.icon ?? GEOS[0].icon;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className="@max-[32rem]:h-10 @max-[32rem]:min-w-10 @max-[32rem]:px-1.5"
          isDropdown
          pressed={pressed}
          tooltip="Shape (R)"
        >
          {icon}
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top">
        <DropdownMenuRadioGroup
          value={geo}
          onValueChange={(value) => {
            const picked = GEOS.find((item) => item.geo === value);

            if (!picked) return;
            setTool('geo');
            setStyle({ geo: picked.geo });
          }}
        >
          {GEOS.map(({ geo: itemGeo, icon: itemIcon, label }) => (
            <DropdownMenuRadioItem key={itemGeo} value={itemGeo}>
              {itemIcon}
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useBoardPictureUpload() {
  const takesPictureFiles = useBoardView((view) => view.takesPictureFiles);
  const writable = useBoardView((view) => view.writable);
  const { upload } = useBoardActions();
  const { openFilePicker } = useFilePicker({
    accept: ['image/*'],
    multiple: true,
    readFilesContent: false,
    onFilesSelected: ({ plainFiles }) => {
      if (plainFiles) upload(plainFiles);
    },
  });
  const reason = writable
    ? 'Image (add UploadPlugin to upload images)'
    : 'Image (board is read-only)';

  return { openFilePicker, reason, takesPictureFiles };
}

function BoardPictureButton() {
  const { openFilePicker, reason, takesPictureFiles } = useBoardPictureUpload();

  if (takesPictureFiles) {
    return (
      <ToolbarButton
        className="min-w-6 px-1"
        tooltip="Image"
        onClick={() => openFilePicker()}
      >
        <ImageIcon />
      </ToolbarButton>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <ToolbarButton className="min-w-6 px-1" aria-label="Image" disabled>
            <ImageIcon />
          </ToolbarButton>
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={4}>{reason}</TooltipContent>
    </Tooltip>
  );
}

const PICTURE_WARNINGS: Readonly<Record<BoardPictureWarning['code'], string>> =
  {
    'content-undrawn': 'Some content could not be drawn.',
    downscaled: 'The PNG was made smaller to fit the size limit.',
    'font-missing': 'A font could not be read, so its text uses another font.',
    'image-unreadable':
      'Some images could not be read, so they show as gray boxes or links.',
    'shape-undrawn': 'Some shapes could not be drawn and show as gray boxes.',
  };

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const loadPictureKit = () =>
  import('@/registry/components/editor/board-shell').then(
    ({ BoardPictureKit }) => BoardPictureKit
  );

const warnAbout = ({ warnings }: BoardPicture) => {
  if (warnings.length === 0) return;

  toast.warning(
    [...new Set(warnings.map(({ code }) => PICTURE_WARNINGS[code]))].join(' ')
  );
};

function useBoardExportActions() {
  const { exportPicture } = useBoardActions();
  const mounted = React.useRef(false);

  React.useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async (format: 'png' | 'svg') => {
    try {
      const picture = await exportPicture({ format, kit: loadPictureKit() });

      if (!picture) {
        toast('There is nothing to export.');
        return;
      }

      downloadBlob(picture.blob, `board.${format}`);
      warnAbout(picture);
    } catch (error) {
      if (!mounted.current) return;
      console.error('Could not export the board.', error);
      toast.error('The board could not be exported.');
    }
  };

  const copy = async (format: 'png' | 'svg') => {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      toast.error('The board could not be copied.');
      return;
    }

    // Firefox and Safari cannot copy image/svg+xml, so the SVG goes as text.
    const type = format === 'png' ? 'image/png' : 'text/plain';
    const empty = new Error('There is nothing to copy.');
    const drawing = exportPicture({ format, kit: loadPictureKit() }).then(
      (picture) => picture ?? Promise.reject(empty)
    );
    const blob = drawing.then(({ blob: drawn }) => new Blob([drawn], { type }));

    // Observe both promises so a synchronous throw from ClipboardItem or
    // navigator.clipboard.write never leaks an unhandled rejection.
    drawing.catch(() => {});
    blob.catch(() => {});

    try {
      // Safari and Firefox take a clipboard write only within the click's user
      // activation, so the write starts now with the picture still drawing.
      const [picture] = await Promise.all([
        drawing,
        navigator.clipboard.write([new ClipboardItem({ [type]: blob })]),
      ]);

      toast.success(
        `Copied the board as ${format === 'png' ? 'a PNG' : 'an SVG'}.`
      );
      warnAbout(picture);
    } catch (error) {
      if (error === empty) {
        toast(empty.message);
        return;
      }
      if (!mounted.current) return;
      console.error('Could not copy the board.', error);
      toast.error('The board could not be copied.');
    }
  };

  return { copy, save };
}

function BoardExportMenu() {
  const { copy, save } = useBoardExportActions();

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton isDropdown tooltip="Export">
          <ArrowDownToLineIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top">
        <DropdownMenuItem onSelect={() => save('png')}>
          Export as PNG
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => save('svg')}>
          Export as SVG
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => copy('png')}>
          Copy as PNG
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copy('svg')}>
          Copy as SVG
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BoardToolLock() {
  const locked = useBoardView((view) => view.toolLocked);
  const { setToolLocked } = useBoardActions();

  return (
    <ToolbarButton
      className="min-w-6 px-1 @max-[32rem]:size-8 @max-[32rem]:shrink-0"
      pressed={locked}
      tooltip="Keep the tool after drawing (Q)"
      onClick={() => setToolLocked(!locked)}
    >
      {locked ? <LockIcon /> : <LockOpenIcon />}
    </ToolbarButton>
  );
}

function BoardZoomLevel() {
  const percent = useBoardView((view) => Math.round(view.camera.zoom * 100));
  const { resetZoom } = useBoardActions();

  return (
    <ToolbarButton
      className="w-10 shrink-0 px-0"
      aria-label={`Zoom ${percent}%, reset to 100%`}
      tooltip="Reset to 100% (Shift+0)"
      onClick={resetZoom}
    >
      <span className="text-xs tabular-nums">{percent}%</span>
    </ToolbarButton>
  );
}

const MOBILE_TOOLS = new Set<BoardTool>([
  'arrow',
  'geo',
  'hand',
  'note',
  'pen',
  'select',
]);

function BoardMoreMenu({
  onFit,
  onSelectTool,
  onZoomIn,
  onZoomOut,
  tool,
}: {
  onFit: () => void;
  onSelectTool: (tool: BoardTool) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  tool: BoardTool;
}) {
  const locked = useBoardView((view) => view.toolLocked);
  const percent = useBoardView((view) => Math.round(view.camera.zoom * 100));
  const { resetZoom, setToolLocked } = useBoardActions();
  const { openFilePicker, reason, takesPictureFiles } = useBoardPictureUpload();
  const { copy, save } = useBoardExportActions();

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label="More tools"
          className="size-10 shrink-0 px-0 @min-[32rem]:hidden"
          tooltip="More tools"
        >
          <MoreHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        <DropdownMenuRadioGroup
          value={tool}
          onValueChange={(value) => onSelectTool(value as BoardTool)}
        >
          <DropdownMenuRadioItem value="text">
            <TypeIcon />
            Text
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="frame">
            <FrameIcon />
            Frame
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="eraser">
            <EraserIcon />
            Eraser
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setToolLocked(!locked)}>
          {locked ? <LockIcon /> : <LockOpenIcon />}
          {locked ? 'Unlock tool' : 'Lock tool'}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!takesPictureFiles}
          title={takesPictureFiles ? 'Upload image' : reason}
          onSelect={() => {
            if (takesPictureFiles) openFilePicker();
          }}
        >
          <ImageIcon />
          Image
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => save('png')}>
          <ArrowDownToLineIcon />
          Export as PNG
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => save('svg')}>
          <ArrowDownToLineIcon />
          Export as SVG
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copy('png')}>
          Copy as PNG
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copy('svg')}>
          Copy as SVG
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onZoomIn}>
          <ZoomInIcon />
          Zoom in
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onZoomOut}>
          <ZoomOutIcon />
          Zoom out
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={resetZoom}>
          <span className="text-xs tabular-nums">{percent}%</span>
          Reset zoom
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onFit}>
          <ScanIcon />
          Fit to view
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BoardToolbarGroup({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <ToolbarGroup
      className={cn('shrink-0 [&>div:first-child]:shrink-0', className)}
    >
      <div className="flex flex-nowrap items-center gap-0.5 @max-[32rem]:gap-0">
        {children}
      </div>
    </ToolbarGroup>
  );
}

export function BoardToolbar() {
  const tool = useBoardView((view) => view.tool);
  const selectedFrame = useBoardView((view) => {
    const [only, ...rest] = view.selectedShapes;

    return view.writable && only?.kind === 'frame' && rest.length === 0
      ? only
      : null;
  });
  const frame = useEditorSelector((editor) => {
    if (!selectedFrame) return null;
    if (!hasPlugin(editor, LockPlugin)) return selectedFrame.id;
    if (isLocked(editor, selectedFrame.key)) return null;

    const boardRef = selectedFrame.root;

    if (
      boardRef &&
      boardShapes(editor, boardRef).some(
        (shape) =>
          shape.kind === 'shape' &&
          shape.frame === selectedFrame.id &&
          isLocked(editor, shape.key)
      )
    ) {
      return null;
    }

    return selectedFrame.id;
  }, {});
  const { fit, removeFrame, setTool, zoomIn, zoomOut } = useBoardActions();
  const { attach: attachSurface, surfaceProps } = useForeignSurface({
    exitOnEscape: false,
    undo: 'host',
  });

  return (
    <Toolbar
      {...surfaceProps}
      ref={attachSurface}
      className="absolute inset-x-0 bottom-2 z-10 mx-auto w-max max-w-[calc(100%-1rem)] flex-nowrap items-center justify-center rounded-xl border bg-background/95 p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]"
    >
      <BoardToolbarGroup>
        {TOOLS.map(({ icon, key, label, tool: itemTool }) =>
          itemTool === 'geo' ? (
            <BoardShapeMenu key={itemTool} pressed={tool === 'geo'} />
          ) : (
            <ToolbarButton
              key={itemTool}
              className={cn(
                'min-w-6 px-1 @max-[32rem]:size-10 @max-[32rem]:shrink-0',
                !MOBILE_TOOLS.has(itemTool) && '@max-[32rem]:hidden'
              )}
              pressed={tool === itemTool}
              tooltip={`${label} (${key})`}
              onClick={() => setTool(itemTool)}
            >
              {icon}
            </ToolbarButton>
          )
        )}
        <div className="contents @max-[32rem]:hidden">
          <BoardToolLock />
          <BoardPictureButton />
          <BoardExportMenu />
        </div>
      </BoardToolbarGroup>
      <BoardToolbarGroup>
        <ToolbarButton
          className="min-w-6 px-1 @max-[32rem]:hidden"
          tooltip="Zoom out (-)"
          onClick={zoomOut}
        >
          <ZoomOutIcon />
        </ToolbarButton>
        <div className="contents @max-[32rem]:hidden">
          <BoardZoomLevel />
        </div>
        <ToolbarButton
          className="min-w-6 px-1 @max-[32rem]:hidden"
          tooltip="Zoom in (+)"
          onClick={zoomIn}
        >
          <ZoomInIcon />
        </ToolbarButton>
        <ToolbarButton
          className="min-w-6 px-1 @max-[32rem]:size-10 @max-[32rem]:shrink-0"
          tooltip="Fit every shape in view (Shift+1)"
          onClick={fit}
        >
          <ScanIcon />
        </ToolbarButton>
        <BoardMoreMenu
          tool={tool}
          onFit={fit}
          onSelectTool={setTool}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
        />
        {frame && (
          <ToolbarButton
            className="min-w-6 px-1 @max-[32rem]:size-10 @max-[32rem]:shrink-0"
            tooltip="Remove the frame and keep its shapes"
            onClick={() => removeFrame(frame)}
          >
            <UngroupIcon />
          </ToolbarButton>
        )}
      </BoardToolbarGroup>
    </Toolbar>
  );
}

const STYLE_GRID_COLUMNS = 4;

const nextStyleOptionIndex = (
  key: string,
  index: number,
  length: number
): number | null => {
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowRight') return (index + 1) % length;
  if (key === 'ArrowLeft') return (index - 1 + length) % length;
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const forward = key === 'ArrowDown';

    if (length <= STYLE_GRID_COLUMNS) {
      return (index + (forward ? 1 : -1) + length) % length;
    }

    const next = index + (forward ? STYLE_GRID_COLUMNS : -STYLE_GRID_COLUMNS);

    if (next >= 0 && next < length) return next;

    const col = index % STYLE_GRID_COLUMNS;

    if (forward) return col;

    const lastRowStart =
      Math.floor((length - 1) / STYLE_GRID_COLUMNS) * STYLE_GRID_COLUMNS;

    return lastRowStart + col < length
      ? lastRowStart + col
      : lastRowStart - STYLE_GRID_COLUMNS + col;
  }

  return null;
};

function BoardStyleOptions<TValue extends string>({
  label,
  options,
  shown,
  onPick,
}: {
  label: string;
  options: ReadonlyArray<BoardStyleOption<TValue>>;
  shown: BoardShownStyle<TValue>;
  onPick: (value: TValue) => void;
}) {
  const value = shown.mixed ? undefined : shown.value;
  const [focused, setFocused] = React.useState<number | null>(null);
  const stop =
    focused ??
    Math.max(
      0,
      options.findIndex((option) => option.value === value)
    );

  return (
    <div aria-label={label} className="grid grid-cols-4 gap-1" role="group">
      {options.map((option, index) => (
        <button
          key={option.value}
          className="flex size-7 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent [&_svg]:size-4"
          aria-label={option.label}
          aria-pressed={option.value === value}
          tabIndex={index === stop ? 0 : -1}
          title={option.label}
          type="button"
          onBlur={(event) => {
            if (
              !event.currentTarget.parentElement?.contains(event.relatedTarget)
            ) {
              setFocused(null);
            }
          }}
          onClick={() => onPick(option.value)}
          onFocus={() => setFocused(index)}
          onKeyDown={(event) => {
            const nextIndex = nextStyleOptionIndex(
              event.key,
              index,
              options.length
            );

            if (nextIndex === null) return;
            event.preventDefault();
            const row =
              event.currentTarget.parentElement?.querySelectorAll('button');

            row?.[nextIndex]?.focus();
          }}
        >
          {option.icon}
        </button>
      ))}
    </div>
  );
}

function BoardOpacitySlider({
  color,
  shown,
  onPick,
}: {
  color: string;
  shown: BoardShownStyle<number>;
  onPick: (opacity: number) => void;
}) {
  const trackRef = React.useRef<HTMLDivElement>(null);
  const draggingRef = React.useRef(false);
  const pressedXRef = React.useRef(0);
  const [tracking, setTracking] = React.useState(false);
  const value = shown.mixed ? 1 : shown.value;
  const pct = Math.min(1, Math.max(0, (value - 0.1) / 0.9));
  const at = `calc(6px + ${pct} * (100% - 12px))`;
  const display = shown.mixed ? 'Mixed' : `${Math.round(value * 100)}%`;

  const valueAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();

    if (!rect) return value;

    const usable = Math.max(1, rect.width - 12);
    const t = Math.min(1, Math.max(0, (clientX - rect.left - 6) / usable));

    return Math.round((0.1 + t * 0.9) * 20) / 20;
  };

  return (
    <div className="flex flex-col gap-1 px-0.5 pt-0.5">
      <div className="flex items-center justify-between text-xs leading-none text-muted-foreground">
        <span>Opacity</span>
        <span className="tabular-nums">{display}</span>
      </div>
      <div
        ref={trackRef}
        aria-label="Opacity"
        aria-valuemax={100}
        aria-valuemin={10}
        aria-valuenow={Math.round(value * 100)}
        aria-valuetext={display}
        className="relative flex h-5 cursor-pointer touch-none items-center outline-none select-none before:absolute before:inset-x-0 before:-inset-y-1.5 focus-visible:[&_[data-slider-knob]]:ring-[3px] focus-visible:[&_[data-slider-knob]]:ring-ring/50"
        data-dragging={tracking || undefined}
        role="slider"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            event.preventDefault();
            onPick(Math.min(1, Math.round((value + 0.05) * 20) / 20));
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            event.preventDefault();
            onPick(Math.max(0.1, Math.round((value - 0.05) * 20) / 20));
          } else if (event.key === 'Home') {
            event.preventDefault();
            onPick(0.1);
          } else if (event.key === 'End') {
            event.preventDefault();
            onPick(1);
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setTracking(false);
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Pointer capture can throw on synthetic events.
          }
          draggingRef.current = true;
          pressedXRef.current = event.clientX;
          setTracking(false);
          onPick(valueAt(event.clientX));
        }}
        onPointerMove={(event) => {
          if (!draggingRef.current) return;
          if (Math.abs(event.clientX - pressedXRef.current) > 4) {
            setTracking(true);
          }
          onPick(valueAt(event.clientX));
        }}
        onPointerUp={() => {
          draggingRef.current = false;
          setTracking(false);
        }}
      >
        <span className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <span
            aria-hidden
            className="absolute inset-0 bg-[repeating-conic-gradient(var(--border)_0%_25%,transparent_0%_50%)] bg-size-[6px_6px] opacity-80"
          />
          <span
            className={cn(
              'absolute inset-y-0 left-0 rounded-full',
              !tracking && 'transition-[width] duration-200 ease-out'
            )}
            style={{
              background: color,
              opacity: value,
              width: at,
            }}
          />
        </span>
        <span
          className={cn(
            'pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-foreground/20 bg-background shadow-sm',
            !tracking && 'transition-[left] duration-200 ease-out'
          )}
          data-slider-knob=""
          style={{ left: at }}
        />
      </div>
    </div>
  );
}

/**
 * Styles the selected shapes, or the next shape while a drawing tool is
 * active, with a row for each style they take. On a board narrower than 36rem
 * it folds behind a Styles button.
 */
export function BoardStylePanel(props: React.ComponentProps<'div'>) {
  const styles = useBoardView((view) => view.styles);
  const writable = useBoardView((view) => view.writable);

  if (!writable || Object.keys(styles).length === 0) return null;

  return <BoardStylePanelContent {...props} styles={styles} />;
}

function BoardStylePanelContent({
  className,
  ref,
  styles,
  ...props
}: React.ComponentProps<'div'> & {
  styles: BoardShownStyles;
}) {
  const { focus, setStyle } = useBoardActions();
  const [open, setOpen] = React.useState(false);
  const [dock, setDock] = React.useState<'left' | 'right'>('right');
  const rootRef = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const isOpen = open;
  const { attach: attachSurface, surfaceProps } = useForeignSurface({
    exitOnEscape: isOpen ? 'block' : false,
    onExit: () => {
      buttonRef.current?.focus();
      setOpen(false);
      return false;
    },
    undo: 'host',
  });
  const setRootRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      attachSurface(node);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [attachSurface, ref]
  );

  React.useLayoutEffect(() => {
    const node = rootRef.current;

    if (!node) return undefined;

    const readDock = () => {
      const computed = getComputedStyle(node).direction;

      if (computed === 'rtl' || computed === 'ltr') {
        setDock(computed === 'rtl' ? 'left' : 'right');

        return;
      }

      const declared = node
        .closest('[dir]')
        ?.getAttribute('dir')
        ?.toLowerCase();

      setDock(declared === 'rtl' ? 'left' : 'right');
    };

    readDock();

    const boardHost = node.closest('[data-board]');
    const observer =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver(readDock);

    if (observer) {
      const observed = new Set<Element>();

      for (
        let ancestor: Element | null = node;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        observed.add(ancestor);
      }

      for (const target of observed) {
        observer.observe(target, {
          attributeFilter: ['class', 'dir', 'style'],
          attributes: true,
        });
      }
    }

    return () => {
      observer?.disconnect();

      const active = getActiveElement(node.ownerDocument);

      if (!active || !node.contains(active)) return;

      queueMicrotask(() => {
        if (!boardHost?.isConnected || node.isConnected) return;

        const after = getActiveElement(node.ownerDocument);

        if (!after || after === node.ownerDocument.body) focus();
      });
    };
  }, [focus]);

  React.useEffect(() => {
    const button = buttonRef.current;

    if (!isOpen || !button) return undefined;

    const closeIfWide = () => {
      if (getComputedStyle(button).display === 'none') setOpen(false);
    };
    const host = button.closest('[data-board]') ?? button.parentElement;

    if (!host) return undefined;

    return observeResize(host, closeIfWide);
  }, [isOpen]);

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- [P1 local-invariant] A press anywhere on the panel keeps focus where it is, so a shape being edited keeps its caret, and the narrow-board panel closes on blur or Escape.
    <div
      {...props}
      {...surfaceProps}
      ref={setRootRef}
      className={cn(
        'absolute top-2 end-2 z-10 flex max-h-[calc(100%-5.5rem)] flex-col items-end gap-1',
        className
      )}
      aria-label="Styles"
      data-board-dock={dock}
      role="group"
      onBlur={(event) => {
        props.onBlur?.(event);
        if (
          isOpen &&
          (!(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget))
        ) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        surfaceProps.onKeyDown(event);
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        ref={buttonRef}
        className="flex size-8 items-center justify-center rounded-lg border bg-background shadow-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-accent @min-[36rem]:hidden [&_svg]:size-4"
        aria-expanded={isOpen}
        aria-label="Styles"
        title="Styles"
        type="button"
        onClick={(event) => {
          const button = event.currentTarget;

          flushSync(() => setOpen(!isOpen));
          (isOpen
            ? button
            : panel.current?.querySelector<HTMLElement>('[tabindex="0"]')
          )?.focus();
        }}
      >
        <PaletteIcon />
      </button>
      <div
        className={cn(
          isOpen ? 'flex' : 'hidden',
          'min-h-0 w-36 flex-col gap-2 overflow-y-auto overscroll-contain rounded-xl border bg-background/95 p-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)] @min-[36rem]:flex'
        )}
        aria-label={isOpen ? 'Styles' : undefined}
        ref={panel}
        role={isOpen ? 'dialog' : undefined}
      >
        {styles.geo && (
          <BoardStyleOptions
            label="Shape"
            options={GEO_OPTIONS}
            shown={styles.geo}
            onPick={(geo) => setStyle({ geo })}
          />
        )}
        {styles.fill && (
          <BoardStyleOptions
            label="Fill"
            options={FILL_OPTIONS}
            shown={styles.fill}
            onPick={(fill) => setStyle({ fill })}
          />
        )}
        {styles.strokeColor && (
          <BoardStyleOptions
            label="Outline"
            options={OUTLINE_OPTIONS}
            shown={styles.strokeColor}
            onPick={(strokeColor) => setStyle({ strokeColor })}
          />
        )}
        {styles.dash && (
          <BoardStyleOptions
            label="Line"
            options={DASH_OPTIONS}
            shown={styles.dash}
            onPick={(dash) => setStyle({ dash })}
          />
        )}
        {styles.strokeWidth && (
          <BoardStyleOptions
            label="Width"
            options={WIDTH_OPTIONS}
            shown={styles.strokeWidth}
            onPick={(strokeWidth) => setStyle({ strokeWidth })}
          />
        )}
        {styles.textSize && (
          <BoardStyleOptions
            label="Text size"
            options={TEXT_OPTIONS}
            shown={styles.textSize}
            onPick={(textSize) => setStyle({ textSize })}
          />
        )}
        {styles.opacity && (
          <BoardOpacitySlider
            color={
              styles.strokeColor && !styles.strokeColor.mixed
                ? paint(styles.strokeColor.value)
                : styles.fill &&
                    !styles.fill.mixed &&
                    styles.fill.value !== 'none'
                  ? paint(styles.fill.value)
                  : 'currentColor'
            }
            shown={styles.opacity}
            onPick={(opacity) => setStyle({ opacity })}
          />
        )}
      </div>
    </div>
  );
}

const BOARD_FOCUS_RING =
  'has-[[data-board-focus]:focus-visible]:not-has-[[data-board-shape][data-selected]]:ring-[3px] has-[[data-board-focus]:focus-visible]:not-has-[[data-board-shape][data-selected]]:ring-ring/50';

const BOARD_ERASING = '[&_[data-board-shape][data-erasing]]:opacity-30';

// PlateView moves data-editor-node="element" to the outer widget host, so
// board shapes carry the Suggesting change bar on their own shape element.
const BOARD_AUTHORED_BAR =
  '[&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:pointer-events-none [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:absolute [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:inset-y-1 [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:start-[calc(-1*(0.75rem+var(--editor-indent-start,0px)))] sm:[&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:start-[calc(-1*(1.75rem+var(--editor-indent-start,0px)))] [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:w-0.5 [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:rounded-full [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:bg-[var(--suggestion-fg,var(--editor-primary,_var(--primary)))] [&_[data-board-shape][data-suggestion]:not([data-editor-inline])]:after:content-[""]';

const BOARD_RESIZE_HANDLE =
  '[&_[data-board-handle]]:z-10 [&_[data-board-handle]]:border [&_[data-board-handle]]:border-ring [&_[data-board-handle]]:bg-background [&_[data-board-resize-corner="topLeft"]>[data-board-handle="topLeft"]]:scale-125 [&_[data-board-resize-corner="topLeft"]>[data-board-handle="topLeft"]]:border-primary [&_[data-board-resize-corner="topLeft"]>[data-board-handle="topLeft"]]:bg-primary [&_[data-board-resize-corner="topLeft"]>[data-board-handle="topLeft"]]:ring-2 [&_[data-board-resize-corner="topLeft"]>[data-board-handle="topLeft"]]:ring-ring [&_[data-board-resize-corner="topRight"]>[data-board-handle="topRight"]]:scale-125 [&_[data-board-resize-corner="topRight"]>[data-board-handle="topRight"]]:border-primary [&_[data-board-resize-corner="topRight"]>[data-board-handle="topRight"]]:bg-primary [&_[data-board-resize-corner="topRight"]>[data-board-handle="topRight"]]:ring-2 [&_[data-board-resize-corner="topRight"]>[data-board-handle="topRight"]]:ring-ring [&_[data-board-resize-corner="bottomRight"]>[data-board-handle="bottomRight"]]:scale-125 [&_[data-board-resize-corner="bottomRight"]>[data-board-handle="bottomRight"]]:border-primary [&_[data-board-resize-corner="bottomRight"]>[data-board-handle="bottomRight"]]:bg-primary [&_[data-board-resize-corner="bottomRight"]>[data-board-handle="bottomRight"]]:ring-2 [&_[data-board-resize-corner="bottomRight"]>[data-board-handle="bottomRight"]]:ring-ring [&_[data-board-resize-corner="bottomLeft"]>[data-board-handle="bottomLeft"]]:scale-125 [&_[data-board-resize-corner="bottomLeft"]>[data-board-handle="bottomLeft"]]:border-primary [&_[data-board-resize-corner="bottomLeft"]>[data-board-handle="bottomLeft"]]:bg-primary [&_[data-board-resize-corner="bottomLeft"]>[data-board-handle="bottomLeft"]]:ring-2 [&_[data-board-resize-corner="bottomLeft"]>[data-board-handle="bottomLeft"]]:ring-ring';

const CURSOR_RING =
  'data-board-cursor:after:pointer-events-none data-board-cursor:after:absolute data-board-cursor:after:-inset-1.5 data-board-cursor:after:rounded-md data-board-cursor:after:outline-2 data-board-cursor:after:outline-ring data-board-cursor:after:outline-dashed';

const BOARD_GRID =
  'bg-muted/40 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]';

const BOARD_PREVIEW =
  '[&_[data-board-select-box]]:border [&_[data-board-select-box]]:border-ring [&_[data-board-select-box]]:bg-ring/10 [&_[data-board-frame-preview]]:border [&_[data-board-frame-preview]]:border-dashed [&_[data-board-frame-preview]]:border-foreground/50';

const BOARD_SURFACE_CLASS = cn(
  '@container data-selected:ring-2 data-selected:ring-ring',
  BOARD_AUTHORED_BAR,
  BOARD_COLORS,
  BOARD_ERASING,
  BOARD_FOCUS_RING,
  BOARD_GRID,
  BOARD_PREVIEW,
  BOARD_RESIZE_HANDLE
);

const boardToolbar = (
  <>
    <BoardToolbar />
    <BoardStylePanel />
  </>
);

const readBoardShapeProps = (element: ElementNode) => ({
  dash:
    element.dash === 'dashed' ||
    element.dash === 'dotted' ||
    element.dash === 'solid'
      ? element.dash
      : undefined,
  fill: typeof element.fill === 'string' ? element.fill : undefined,
  geo:
    element.geo === 'diamond' ||
    element.geo === 'ellipse' ||
    element.geo === 'rectangle' ||
    element.geo === 'triangle'
      ? element.geo
      : ('rectangle' as const),
  name: typeof element.name === 'string' ? element.name : '',
  opacity: typeof element.opacity === 'number' ? element.opacity : undefined,
  strokeColor:
    typeof element.strokeColor === 'string' ? element.strokeColor : undefined,
  strokeWidth:
    typeof element.strokeWidth === 'string' ? element.strokeWidth : undefined,
  textSize: typeof element.textSize === 'string' ? element.textSize : undefined,
});

function StyledBoardSurface({
  className,
  extraToolbar,
  ...props
}: EditorElementProps & {
  className?: string;
  extraToolbar?: React.ReactNode;
  height?: React.CSSProperties['height'];
}) {
  return (
    <BoardSurface
      {...props}
      className={cn(BOARD_SURFACE_CLASS, className)}
      messages={boardMessages}
      toolbar={
        extraToolbar ? (
          <>
            {boardToolbar}
            {extraToolbar}
          </>
        ) : (
          boardToolbar
        )
      }
    />
  );
}

/**
 * `extraToolbar` renders after the board's toolbar and style panel, where
 * `useBoardView` and `useBoardActions` reach this board.
 */
export function BoardElement({
  className,
  ...props
}: EditorElementProps & {
  className?: string;
  extraToolbar?: React.ReactNode;
  height?: React.CSSProperties['height'];
}) {
  return (
    <StyledBoardSurface
      {...props}
      className={cn('my-4 rounded-lg border', className)}
    />
  );
}

export function BoardPageElement(
  props: EditorElementProps & {
    extraToolbar?: React.ReactNode;
  }
) {
  return <StyledBoardSurface {...props} className="ring-inset" height="100%" />;
}

export function BoardNoteElement(props: EditorElementProps) {
  const bp = readBoardShapeProps(props.element);

  return (
    <BoardShape
      {...props}
      className={cn(
        CURSOR_RING,
        'rounded-sm p-3 leading-snug data-selected:outline-2 data-selected:outline-ring data-[editor-authored-change]:outline-2 data-[editor-authored-change]:outline-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))] data-[editor-authored-change]:outline-dashed'
      )}
      style={{
        fontSize:
          TEXT_SIZES[bp.textSize as keyof typeof TEXT_SIZES] ?? TEXT_SIZES.m,
      }}
    >
      <div
        className="absolute inset-0 rounded-sm shadow-md"
        contentEditable={false}
        data-board-note-paper=""
        style={{
          backgroundColor:
            !bp.fill || bp.fill === 'none'
              ? 'var(--background)'
              : tint(bp.fill),
          opacity: bp.opacity,
        }}
      />
      <div
        className={cn('relative', SHAPE_HEADINGS)}
        style={{ opacity: bp.opacity }}
      >
        {props.children}
      </div>
    </BoardShape>
  );
}

export function BoardTextElement(props: EditorElementProps) {
  const bp = readBoardShapeProps(props.element);

  return (
    <BoardShape
      {...props}
      className={cn(
        CURSOR_RING,
        'rounded-sm px-1.5 py-0.5 leading-snug text-foreground data-selected:outline-2 data-selected:outline-ring data-[editor-authored-change]:outline-2 data-[editor-authored-change]:outline-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))] data-[editor-authored-change]:outline-dashed'
      )}
      style={{
        fontSize:
          TEXT_SIZES[bp.textSize as keyof typeof TEXT_SIZES] ?? TEXT_SIZES.m,
      }}
    >
      <div
        className={cn('relative flow-root', SHAPE_HEADINGS)}
        style={{ opacity: bp.opacity }}
      >
        {props.children}
      </div>
    </BoardShape>
  );
}

export function BoardGeoElement(props: EditorElementProps) {
  const bp = readBoardShapeProps(props.element);
  const width =
    STROKE_WIDTHS[bp.strokeWidth as keyof typeof STROKE_WIDTHS] ??
    STROKE_WIDTHS.m;
  const { geo } = bp;

  return (
    <BoardShape
      {...props}
      className={cn(
        CURSOR_RING,
        'flex flex-col justify-center p-3 text-center leading-snug data-selected:outline-2 data-selected:outline-offset-2 data-selected:outline-ring data-[editor-authored-change]:outline-2 data-[editor-authored-change]:outline-offset-2 data-[editor-authored-change]:outline-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))] data-[editor-authored-change]:outline-dashed'
      )}
      style={{
        fontSize:
          TEXT_SIZES[bp.textSize as keyof typeof TEXT_SIZES] ?? TEXT_SIZES.m,
      }}
    >
      <div
        className="absolute inset-0"
        contentEditable={false}
        style={{ opacity: bp.opacity }}
      >
        <svg
          aria-hidden
          className="pointer-events-none size-full overflow-visible"
          data-board-geo-outline={geo}
          preserveAspectRatio={geo === 'rectangle' ? undefined : 'none'}
          strokeDasharray={dashArray(
            bp.dash === 'dashed' || bp.dash === 'dotted' || bp.dash === 'solid'
              ? bp.dash
              : undefined,
            width
          )}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={width}
          style={{
            fill: !bp.fill || bp.fill === 'none' ? 'none' : tint(bp.fill),
            stroke: bp.strokeColor ? paint(bp.strokeColor) : 'currentColor',
          }}
          viewBox={geo === 'rectangle' ? undefined : '0 0 100 100'}
        >
          {geo === 'rectangle' ? (
            <rect height="100%" rx={8} width="100%" />
          ) : (
            geoOutline(
              geo === 'diamond' || geo === 'ellipse' || geo === 'triangle'
                ? geo
                : 'rectangle',
              {
                height: 100,
                vectorEffect: 'non-scaling-stroke',
                width: 100,
              }
            )
          )}
        </svg>
      </div>
      <div
        className={cn('relative', SHAPE_HEADINGS)}
        style={{
          color:
            bp.strokeColor && bp.strokeColor !== 'currentColor'
              ? `color-mix(in oklab, ${paint(bp.strokeColor)} 62%, var(--foreground))`
              : undefined,
          opacity: bp.opacity,
        }}
      >
        {props.children}
      </div>
    </BoardShape>
  );
}

export function BoardFrameElement(props: EditorElementProps) {
  const hand = useBoardView((view) => view.tool === 'hand');
  const bp = readBoardShapeProps(props.element);

  return (
    <BoardShape
      {...props}
      className={cn(
        CURSOR_RING,
        'rounded-sm border-2 border-foreground/50 data-selected:border-ring data-[editor-authored-change]:border-dashed data-[editor-authored-change]:border-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))]'
      )}
    >
      <div
        className={cn(
          'absolute bottom-full [left:0] max-w-full truncate pb-1 text-sm font-medium text-muted-foreground select-none',
          !hand && 'cursor-default'
        )}
        contentEditable={false}
        data-board-frame-name=""
      >
        {bp.name || 'Frame'}
      </div>
      {props.children}
    </BoardShape>
  );
}

// A suggested arrow or pen line keeps the suggestion's color over its own.
const SUGGESTED_INK =
  'data-[editor-authored-change]:text-[var(--suggestion-fg,var(--foreground))] [&[data-suggestion]_[data-board-ink]]:text-[var(--suggestion-fg,var(--foreground))]!';

export function BoardArrowElement(props: EditorElementProps) {
  const bp = readBoardShapeProps(props.element);
  const width =
    STROKE_WIDTHS[bp.strokeWidth as keyof typeof STROKE_WIDTHS] ??
    STROKE_WIDTHS.m;
  const hitWidth = Math.max(14, width + 10);

  return (
    <BoardShape
      {...props}
      className={cn(
        'text-foreground [&[data-board-cursor]_[data-board-arrow-halo]]:inline [&[data-selected]_[data-board-arrow-halo]]:inline',
        SUGGESTED_INK
      )}
      style={{
        fontSize:
          TEXT_SIZES[bp.textSize as keyof typeof TEXT_SIZES] ?? TEXT_SIZES.s,
      }}
    >
      <div className="absolute top-0 [left:0]" contentEditable={false}>
        <svg
          aria-hidden
          className="pointer-events-none overflow-visible"
          height={1}
          width={1}
        >
          <BoardArrowPath
            pointerEvents="stroke"
            stroke="transparent"
            strokeWidth={hitWidth}
          />
          <BoardArrowPath
            className="hidden stroke-ring/50"
            data-board-arrow-halo=""
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={width + 8}
          />
          <g
            data-board-ink=""
            opacity={bp.opacity}
            style={{
              color: bp.strokeColor ? paint(bp.strokeColor) : 'currentColor',
            }}
          >
            <BoardArrowPath
              data-board-arrow-path=""
              fill="none"
              stroke="currentColor"
              strokeDasharray={dashArray(
                bp.dash === 'dashed' ||
                  bp.dash === 'dotted' ||
                  bp.dash === 'solid'
                  ? bp.dash
                  : undefined,
                width
              )}
              strokeLinecap="round"
              strokeWidth={width}
            />
            <BoardArrowhead>
              <polygon fill="currentColor" points={ARROW_HEAD} />
            </BoardArrowhead>
          </g>
        </svg>
      </div>
      <BoardArrowLabel
        className="min-w-4 rounded-sm px-1.5 text-center leading-snug whitespace-nowrap has-[[data-editor-string]]:bg-background [&:not(:has([data-editor-zero-width])):not(:has([data-widget-content]:empty))]:bg-background"
        style={{ opacity: bp.opacity }}
      >
        {props.children}
      </BoardArrowLabel>
    </BoardShape>
  );
}

export function BoardStrokeElement(props: EditorElementProps) {
  const { element } = props;
  const bp = readBoardShapeProps(element);
  const drawn = useStrokePath(element);

  return (
    <BoardShape
      {...props}
      className={cn(
        CURSOR_RING,
        SUGGESTED_INK,
        'text-foreground data-selected:outline-1 data-selected:outline-ring data-selected:outline-dashed'
      )}
    >
      {drawn && (
        <div
          className="absolute inset-0"
          contentEditable={false}
          data-board-ink=""
          style={{
            color: bp.strokeColor ? paint(bp.strokeColor) : 'currentColor',
            opacity: bp.opacity,
          }}
        >
          <svg
            aria-hidden
            className="pointer-events-none size-full overflow-visible"
            preserveAspectRatio="none"
            viewBox={`0 0 ${drawn.width} ${drawn.height}`}
          >
            <path
              d={drawn.path}
              data-board-stroke-path=""
              fill="currentColor"
            />
          </svg>
        </div>
      )}
      {props.children}
    </BoardShape>
  );
}

export function BoardImageElement(props: EditorElementProps) {
  const { element, nodeKey } = props;
  const editor = useEditor();
  const child = element.children[0];
  const picture =
    hasPlugin(editor, ImagePlugin) &&
    isElementNode(child) &&
    child.type === pluginElementType(editor, ImagePlugin)
      ? (child as ImageElement)
      : undefined;
  // The shape and its image each carry their own pending marks.
  const pendingPicture = useEditorSelector(
    (current) =>
      isElementNode(child) &&
      isPendingRemoteMediaNode(current, child, current.userId),
    { dependsOn: [nodeKey] }
  );
  const inert =
    !!picture &&
    (pendingPicture ||
      isInertRemoteMedia(
        editor,
        picture.url,
        props as unknown as Record<string, unknown>,
        editor.userId
      ));

  return (
    <BoardShape
      {...props}
      className={cn(
        CURSOR_RING,
        'data-selected:outline-2 data-selected:outline-ring data-[editor-authored-change]:outline-2 data-[editor-authored-change]:outline-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))] data-[editor-authored-change]:outline-dashed'
      )}
    >
      {picture ? (
        inert ? (
          <PendingRemoteMediaCard
            className="absolute inset-0 bg-background"
            label="Pending image"
            url={picture.url}
          />
        ) : (
          // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] The shape draws the document-owned runtime URL across its box, outside any Next loader.
          <img
            alt={picture.alt}
            className="absolute inset-0 size-full object-contain select-none"
            decoding="async"
            draggable={false}
            src={picture.url}
          />
        )
      ) : (
        props.children
      )}
    </BoardShape>
  );
}

const boardView = <P extends Plugin & { readonly key: string }>(
  plugin: P,
  component: React.ComponentType<EditorElementProps>
): readonly Plugin[] => [plugin, nodeView({ component, type: plugin.key })];

export const BoardShapeKit = [
  ...boardView(BoardNotePlugin, BoardNoteElement),
  ...boardView(BoardTextPlugin, BoardTextElement),
  ...boardView(BoardGeoPlugin, BoardGeoElement),
  ...boardView(BoardArrowPlugin, BoardArrowElement),
  ...boardView(BoardFramePlugin, BoardFrameElement),
  ...boardView(BoardStrokePlugin, BoardStrokeElement),
];

const boardInsertAction = provide(contributionFacet, {
  id: 'board.insert',
  pluginKey: BoardPlugin.key,
  value: (tx: Transaction) =>
    boardInsert(tx, {}, { select: true }) !== undefined,
});

export const BoardKit = [
  ...boardView(BoardPlugin, BoardElement),
  boardInsertAction,
  ...BoardShapeKit,
];

export const BoardPageKit = [
  ...boardView(BoardPlugin, BoardPageElement),
  boardInsertAction,
  ...BoardShapeKit,
];

export const BoardImageKit = [
  ...boardView(BoardImagePlugin, BoardImageElement),
];
