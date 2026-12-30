'use client';

import { PencilLineIcon, SearchIcon, XIcon } from 'lucide-react';
import { isElementNode, valueOf } from 'platejs';
import { boardRemove, boardStrokeInsert } from 'platejs/labs/board';
import {
  BoardPlugin,
  useBoardActions,
  useBoardView,
} from 'platejs/labs/board/react';
import {
  type EditorElementProps,
  EditorRoot,
  nodeView,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useNodeKey,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  BoardElement,
  BoardImageKit,
  BoardKit,
} from '@/registry/components/editor/board';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FindKit, FindToolbarButton } from '@/registry/components/editor/find';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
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

const BOARD_EDITOR_KIT = EditorKit.filter(
  (plugin) => plugin !== FixedToolbarPlugin
);

// The opening camera applies once per editor, so a remount keeps the visitor's view.
const openedEditors = new WeakSet<object>();

const BoardDemoModeContext = React.createContext<BoardMode>('board');

function BoardDemoChrome({
  element: _element,
}: {
  element: EditorElementProps['element'];
}) {
  const editor = useEditor();
  const boardKey = useNodeKey();
  const penArmed = useBoardView((view) => view.tool === 'pen');
  const { fit, setStyle, setTool } = useBoardActions();
  const triggerRef = React.useRef<HTMLDivElement>(null);
  const [sketch, setSketch] = React.useState<string[]>([]);
  const [touched, setTouched] = React.useState(false);

  const shapeIds = useEditorSelector(
    (current) => {
      const shapes = valueOf(current).roots?.['board:demo'] ?? [];
      return shapes.flatMap((node) =>
        isElementNode(node) && typeof node.shapeId === 'string'
          ? [node.shapeId]
          : []
      );
    },
    { dependsOn: 'document' }
  );
  const hasSketch = sketch.some((id) => shapeIds.includes(id));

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

  const removeSketch = () => {
    if (hasSketch) boardRemove(editor, sketch);
  };

  const clearSketch = () => {
    removeSketch();
    setTool('select');
  };

  const drawSketch = () => {
    setTouched(true);
    const board = boardKey;
    removeSketch();
    setTool('pen');
    setStyle({ opacity: 0.9, strokeColor: 'red', strokeWidth: 's' });
    if (!board) return;

    const marks = getBoardSketchCallout(
      (triggerRef.current?.closest('[data-board]')?.clientWidth ?? 640) < 640
    );
    setSketch(
      marks
        .map((mark) => boardStrokeInsert(editor, mark, { board }))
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
        {hasSketch && (
          <Button
            aria-label="Clear sketch"
            className="h-7 gap-1 rounded-full bg-background/95 px-2.5 text-xs shadow-sm"
            size="sm"
            title="Clear sketch"
            variant="outline"
            onClick={clearSketch}
          >
            <XIcon className="size-3.5" />
            Clear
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

function BoardDemoElement(props: EditorElementProps) {
  const isPage = React.useContext(BoardDemoModeContext) === 'page';

  return (
    <BoardElement
      {...props}
      className={
        isPage
          ? 'my-0 rounded-none border-0 ring-inset'
          : 'mt-3 mb-0 in-data-[block-preview]:h-[calc(var(--block-preview-height,100dvh)-156px)]! in-data-[block-preview]:min-h-[360px] in-data-[block-preview]:sm:h-[calc(var(--block-preview-height,100dvh)-138px)]!'
      }
      extraToolbar={<BoardDemoChrome element={props.element} />}
      height={isPage ? '100%' : undefined}
    />
  );
}

function BoardEditorView({
  defaultMode,
  narrow,
}: {
  defaultMode: BoardMode;
  narrow: boolean;
}) {
  const [mode, setMode] = React.useState<BoardMode>(defaultMode);
  const isPage = mode === 'page';
  const [browserUploads] = React.useState(createBrowserUploadKit);
  const editor = useCreateEditor({
    initialValue: getBoardValue('board', narrow),
    plugins: [
      ...BOARD_EDITOR_KIT,
      ...browserUploads.plugins,
      ...BoardKit,
      nodeView({
        component: BoardDemoElement,
        type: BoardPlugin.key,
      }),
      ...BoardImageKit,
      ...DiscussionKit,
      ...FindKit,
    ],
    userId: 'local',
  });

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  return (
    <BoardDemoModeContext.Provider value={mode}>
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
                  onClick={() => setMode(item.id)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
            <Toolbar className="gap-0.5">
              <UndoToolbarButton />
              <RedoToolbarButton />
              <FindToolbarButton className="gap-1.5 px-2 text-xs font-normal text-muted-foreground hover:text-foreground aria-pressed:text-foreground data-[state=on]:text-foreground">
                <SearchIcon className="size-3.5" />
                <span>Find</span>
              </FindToolbarButton>
            </Toolbar>
          </div>
          <EditorFrame className="min-h-[600px] flex-1 in-data-[block-preview]:min-h-0">
            <EditorContainer
              className={
                isPage
                  ? 'flex flex-col overflow-hidden sm:has-[[data-slot=find-bar-anchor]]:[&_[data-board-dock="right"]]:top-16 [&_[data-dnd-gutter-for]]:hidden [&_[data-slot="context-menu-trigger"]]:min-h-0 [&_[data-slot="context-menu-trigger"]]:flex-1 [&_[data-slot="context-menu-trigger"]>div]:h-full'
                  : undefined
              }
            >
              <Editor
                aria-label={isPage ? undefined : 'Checkout v3 launch flow'}
                className={
                  isPage
                    ? 'h-full [&_[data-slot="discussion-block"]]:h-full [&_[data-slot="discussion-block"]>div]:h-full [&>*:not([data-node-type="board"])]:hidden [&>[data-node-type="board"]]:h-full [&>[data-node-type="board"]>[data-widget-portal="true"]]:h-full'
                    : 'mx-auto w-full max-w-6xl px-3 pt-3 pb-3 text-base sm:px-6 [&_h2:not([data-board-shape]_h2)]:mt-0 [&_h2:not([data-board-shape]_h2)]:mb-0.5 [&_h2:not([data-board-shape]_h2)]:text-xl [&_h2:not([data-board-shape]_h2)]:leading-tight [&_h2:not([data-board-shape]_h2)]:font-semibold [&_h2:not([data-board-shape]_h2)]:tracking-tight sm:[&_h2:not([data-board-shape]_h2)]:text-2xl [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground'
                }
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </UserDirectoryProvider>
    </BoardDemoModeContext.Provider>
  );
}

export default function BoardDemo({
  defaultMode = 'board',
}: {
  defaultMode?: BoardMode;
} = {}) {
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
        key={narrow ? 'narrow' : 'wide'}
        defaultMode={defaultMode}
        narrow={narrow}
      />
    </div>
  );
}
