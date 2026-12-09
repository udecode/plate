'use client';

import { PencilLineIcon, RotateCcwIcon } from 'lucide-react';
import {
  BoardPlugin,
  BoardStrokePlugin,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import {
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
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
import { FindKit } from '@/registry/components/editor/find';
import { EditorKit } from '@/registry/components/editor/plugins';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  boardValue,
  SKETCH_CALLOUT,
} from '@/registry/examples/values/board-value';

const BOARD_DEMO_USERS = {
  local: { id: 'local', name: 'You' },
  [aiUser.id]: aiUser,
};

// The opening tool and camera apply once per editor, so a board that remounts
// keeps whatever the visitor picked.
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
  const timerRef = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const [sketch, setSketch] = React.useState<string[]>([]);
  const [touched, setTouched] = React.useState(false);

  React.useEffect(() => {
    const host = triggerRef.current?.closest('[data-board]');

    if (!host) return undefined;

    const touch = () => setTouched(true);
    host.addEventListener('pointerdown', touch, { capture: true, once: true });

    const frame = requestAnimationFrame(() => {
      if (openedEditors.has(editor)) return;
      openedEditors.add(editor);
      if (host.clientWidth >= 640) {
        setTool('pen');
        setStyle({ opacity: 0.85, strokeColor: 'orange', strokeWidth: 'm' });
      } else {
        fit();
      }
    });

    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener('pointerdown', touch, true);
    };
  }, [editor, fit, setStyle, setTool]);

  React.useEffect(() => () => clearTimeout(timerRef.current), []);

  const clearSketch = () => {
    clearTimeout(timerRef.current);
    if (sketch.length > 0) editor.plugin(BoardPlugin).update.remove(sketch);
    setSketch([]);
  };

  const drawSketch = () => {
    const board = editor.key(element);

    clearSketch();
    setTool('pen');
    if (!board) return;

    const drawn: string[] = [];
    const drawMark = (at: number) => {
      const id = editor
        .plugin(BoardStrokePlugin)
        .update.insert(SKETCH_CALLOUT[at], { board });

      if (id) drawn.push(id);
      setSketch([...drawn]);
      if (at + 1 < SKETCH_CALLOUT.length) {
        timerRef.current = setTimeout(() => drawMark(at + 1), 280);
      }
    };

    drawMark(0);
  };

  return (
    <>
      <div
        className="absolute top-2 left-2 z-10 flex items-center gap-1"
        data-slot="board-demo-trigger"
        ref={triggerRef}
      >
        <Button
          className="h-7 rounded-full px-3 text-xs shadow-sm"
          onClick={drawSketch}
          size="sm"
        >
          <PencilLineIcon />
          Sketch callout
        </Button>
        {sketch.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                aria-label="Reset sketch"
                className="size-7 rounded-full bg-background/95 shadow-sm"
                onClick={clearSketch}
                size="icon-sm"
                variant="outline"
              >
                <RotateCcwIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent sideOffset={4}>Reset sketch</TooltipContent>
          </Tooltip>
        )}
      </div>
      {penArmed && !touched && (
        <span
          className="pointer-events-none absolute top-3 left-1/2 z-10 -translate-x-1/2 rounded-full border bg-background/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground shadow-xs backdrop-blur-sm max-md:hidden"
          data-slot="board-demo-hint"
        >
          Pen armed · Shift for straight lines · [ ] for width
        </span>
      )}
    </>
  );
}

function BoardDemoElement(props: EditorElementProps<typeof BoardPlugin>) {
  return (
    <BoardElement
      {...props}
      extraToolbar={<BoardDemoChrome element={props.element} />}
    />
  );
}

export default function BoardDemo() {
  const [browserUploads] = React.useState(createBrowserUploadKit);
  const editor = useCreateEditor({
    plugins: [
      ...EditorKit,
      ...browserUploads.plugins,
      ...BoardKit,
      BoardPlugin.configure({ component: BoardDemoElement }),
      ...BoardImageKit,
      ...DiscussionKit,
      ...FindKit,
    ],
    initialValue: boardValue,
  });

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  return (
    <UserDirectoryProvider initialUsers={BOARD_DEMO_USERS}>
      <EditorRoot editor={editor}>
        <EditorFrame className="min-h-[650px] in-data-[block-preview]:min-h-0">
          <EditorContainer>
            <Editor
              aria-label="Checkout v3 launch flow"
              className="mx-auto max-w-5xl px-3 pt-5 pb-10 text-base sm:px-10 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:leading-tight [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground"
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
