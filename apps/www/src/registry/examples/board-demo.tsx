'use client';

import { PencilLineIcon, RotateCcwIcon } from 'lucide-react';
import {
  BoardPlugin,
  BoardStrokePlugin,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import { ImagePlugin } from 'platejs/media/react';
import {
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { AutoformatKit } from '@/registry/components/editor/autoformat';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BoardElement,
  BoardImageKit,
  BoardKit,
  BoardPageElement,
  BoardPageKit,
} from '@/registry/components/editor/board';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FindKit, FindToolbarButton } from '@/registry/components/editor/find';
import { FontKit } from '@/registry/components/editor/font';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { EditorKit } from '@/registry/components/editor/plugins';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  BOARD_MODES,
  type BoardMode,
  getBoardSketchCallout,
  getBoardValue,
  isNarrowBoard,
  subscribeNarrowBoard,
} from './values/board-value';

const BOARD_DEMO_USERS = {
  local: { id: 'local', name: 'You' },
  [aiUser.id]: aiUser,
};

// The opening camera applies once per editor, so a remount keeps the visitor's view.
const openedEditors = new WeakSet<object>();

function BoardDemoChrome({
  element,
}: {
  element: EditorElementProps<typeof BoardPlugin>['element'];
}) {
  const editor = useEditor();
  const penArmed = useBoardView((view) => view.tool === 'pen');
  const { fit, setStyle, setTool } = useBoardActions();
  const triggerRef = React.useRef<HTMLDivElement>(null);
  const [sketch, setSketch] = React.useState<string[]>([]);
  const [touched, setTouched] = React.useState(false);

  React.useEffect(() => {
    const host = triggerRef.current?.closest('[data-board]');
    if (!host) return undefined;

    const touch = (event: Event) => {
      const { target } = event;
      if (
        target instanceof Element &&
        target.closest('[data-slot="board-demo-trigger"]')
      ) {
        setTouched(true);
        event.stopImmediatePropagation();
        return;
      }
      if (
        !(target instanceof Element) ||
        !target.closest('[data-board-toolbar]')
      ) {
        setTouched(true);
      }
    };
    host.addEventListener('pointerdown', touch, { capture: true });

    const frame = requestAnimationFrame(() => {
      if (openedEditors.has(editor)) return;
      openedEditors.add(editor);
      fit();
    });

    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener('pointerdown', touch, true);
    };
  }, [editor, fit]);

  const clearSketch = () => {
    if (sketch.length > 0) editor.plugin(BoardPlugin).update.remove(sketch);
    setSketch([]);
  };

  const drawSketch = () => {
    setTouched(true);
    const board = editor.key(element);
    clearSketch();
    setTool('pen');
    setStyle({ opacity: 0.9, strokeColor: 'red', strokeWidth: 's' });
    if (!board) return;

    const marks = getBoardSketchCallout(
      (triggerRef.current?.closest('[data-board]')?.clientWidth ?? 640) < 640
    );
    setSketch(
      marks
        .map((mark) =>
          editor.plugin(BoardStrokePlugin).update.insert(mark, { board })
        )
        .filter((id): id is string => Boolean(id))
    );
  };

  return (
    <>
      <div
        className="absolute top-2 left-2 z-10 flex items-center gap-1"
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
        data-slot="board-demo-trigger"
        ref={triggerRef}
      >
        <Button
          className="h-7 rounded-full px-3 text-xs shadow-sm"
          size="sm"
          onClick={drawSketch}
        >
          <PencilLineIcon />
          Sketch callout
        </Button>
        {sketch.length > 0 && (
          <Button
            aria-label="Reset sketch"
            className="size-7 rounded-full bg-background/95 shadow-sm"
            size="icon-sm"
            title="Reset sketch"
            variant="outline"
            onClick={clearSketch}
          >
            <RotateCcwIcon />
          </Button>
        )}
      </div>
      {penArmed && !touched && (
        <span
          className="pointer-events-none absolute top-3 left-1/2 z-10 -translate-x-1/2 rounded-full border bg-background/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground shadow-xs backdrop-blur-sm max-md:hidden"
          contentEditable={false}
          data-editor-root-chrome-ignore="true"
          data-slot="board-demo-hint"
        >
          Pen armed · Shift for straight lines · [ ] for width
        </span>
      )}
    </>
  );
}

const BoardDemoElement = (props: EditorElementProps<typeof BoardPlugin>) => (
  <BoardElement
    {...props}
    className="mt-3 mb-0 in-data-[block-preview]:h-[calc(var(--block-preview-height,100dvh)-196px)]! in-data-[block-preview]:min-h-[360px] in-data-[block-preview]:sm:h-[calc(var(--block-preview-height,100dvh)-178px)]!"
    extraToolbar={<BoardDemoChrome element={props.element} />}
  />
);

const BOARD_PAGE_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...FontKit,
  ...ListKit,
  ...LinkKit,
  ...AutoformatKit,
  ...BoardPageKit,
  BoardPlugin.configure({
    component: (props: EditorElementProps<typeof BoardPlugin>) => (
      <BoardPageElement {...props}>
        {props.children}
        <BoardDemoChrome element={props.element} />
      </BoardPageElement>
    ),
  }),
  ImagePlugin,
  ...BoardImageKit,
  ...FindKit,
];

function BoardEditorView({
  mode,
  narrow,
  onModeChange,
}: {
  mode: BoardMode;
  narrow: boolean;
  onModeChange: (mode: BoardMode) => void;
}) {
  const isPage = mode === 'page';
  const [browserUploads] = React.useState(createBrowserUploadKit);
  const editor = useCreateEditor({
    initialValue: getBoardValue(mode, narrow),
    plugins: isPage
      ? [...BOARD_PAGE_PLUGINS, ...browserUploads.plugins]
      : [
          ...EditorKit,
          ...browserUploads.plugins,
          ...BoardKit,
          BoardPlugin.configure({ component: BoardDemoElement }),
          ...BoardImageKit,
          ...DiscussionKit,
          ...FindKit,
        ],
    userId: 'local',
  });

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  return (
    <UserDirectoryProvider initialUsers={BOARD_DEMO_USERS}>
      <EditorRoot editor={editor}>
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3">
          <div
            aria-label="Board display mode"
            className="flex items-center gap-0.5 rounded-full border bg-muted p-0.5"
            role="tablist"
          >
            {BOARD_MODES.map((item) => (
              <Button
                key={item.id}
                aria-selected={mode === item.id}
                className="h-6 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground aria-selected:bg-background aria-selected:font-medium aria-selected:text-foreground aria-selected:shadow-xs aria-selected:hover:bg-background"
                role="tab"
                size="xs"
                type="button"
                variant="ghost"
                onClick={() => onModeChange(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <Toolbar className="gap-1">
            <FindToolbarButton />
          </Toolbar>
        </div>
        <EditorFrame className="min-h-[600px] flex-1 in-data-[block-preview]:min-h-0">
          <EditorContainer>
            <Editor
              aria-label={isPage ? undefined : 'Checkout v3 launch flow'}
              className={
                isPage
                  ? 'h-full [&>[data-editor-widget="element"]]:h-full [&>[data-editor-widget="element"]>[data-widget-portal="true"]]:h-full'
                  : 'mx-auto w-full max-w-6xl px-3 pt-3 pb-3 text-base sm:px-6 [&_h2:not([data-board-shape]_h2)]:mt-0 [&_h2:not([data-board-shape]_h2)]:mb-0.5 [&_h2:not([data-board-shape]_h2)]:text-xl [&_h2:not([data-board-shape]_h2)]:leading-tight [&_h2:not([data-board-shape]_h2)]:font-semibold [&_h2:not([data-board-shape]_h2)]:tracking-tight sm:[&_h2:not([data-board-shape]_h2)]:text-2xl [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground'
              }
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default function BoardDemo({
  defaultMode = 'board',
}: {
  defaultMode?: BoardMode;
} = {}) {
  const [mode, setMode] = React.useState<BoardMode>(defaultMode);
  const narrow = React.useSyncExternalStore(
    subscribeNarrowBoard,
    isNarrowBoard,
    () => false
  );

  return (
    <div
      className="flex h-full w-full flex-col bg-background"
      data-slot="board-demo"
    >
      <BoardEditorView
        key={`${mode}-${narrow ? 'narrow' : 'wide'}`}
        mode={mode}
        narrow={narrow}
        onModeChange={setMode}
      />
    </div>
  );
}
