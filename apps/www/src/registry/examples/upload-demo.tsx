'use client';

import { ArrowUpToLine, SlidersHorizontalIcon } from 'lucide-react';
import {
  type Editor as PlateEditor,
  getPluginStore,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  span,
  valueOf,
  widthOf,
} from 'platejs';
import {
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  VideoPlugin,
} from 'platejs/media';
import { createEditor, EditorRoot } from 'platejs/react';
import {
  type UploadHandler,
  UploadPlugin,
  type UploadPluginState,
  uploadSubmit,
} from 'platejs/upload';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MediaKit } from '@/registry/components/editor/media';
import { MediaToolbarButton } from '@/registry/components/editor/media-toolbar-button';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UploadKit } from '@/registry/components/editor/upload';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';

const UPLOAD_DELAYS_MS: readonly number[] = [1500, 3000, 0];

const TypedUploadPlugin = UploadPlugin as typeof UploadPlugin & {
  readonly __store?: UploadPluginState;
};

const topBlockKeys = (editor: PlateEditor): NodeKey[] => {
  const keys: NodeKey[] = [];
  let pos = 0;
  for (const child of valueOf(editor).children) {
    const [hit] = editor.doc.nodes(span(pos, pos + 1));
    if (hit) keys.push(hit[0]);
    pos += widthOf(editor.state, child);
  }
  return keys;
};

const formatDelay = (ms: number) => (ms === 0 ? 'Instant' : `${ms / 1000}s`);

const SAMPLE_SOCIAL_CUTDOWN_URL =
  'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=960&h=400&fit=crop&crop=focalpoint&fp-x=0.5&fp-y=0.38&fp-z=2.0&auto=format';

const createSamplePdf = (name: string, title: string, targetBytes: number) => {
  const stream = `BT /F1 28 Tf 72 700 Td (${title}) Tj ET`;
  const head = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${stream.length}>>stream
${stream}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
`;
  const tail = '\n%%EOF';
  const paddingBytes = Math.max(0, targetBytes - head.length - tail.length - 2);
  const parts: BlobPart[] = [head];

  if (paddingBytes > 0) {
    parts.push('% ', new Uint8Array(paddingBytes).fill(0x20));
  }
  parts.push(tail);

  return new File(parts, name, { type: 'application/pdf' });
};

const createFallbackSampleImage = () =>
  new Promise<File>((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 480;
    const context = canvas.getContext('2d');

    if (!context) {
      reject(new Error('Canvas is unavailable.'));
      return;
    }

    context.fillStyle = '#e7dfd5';
    context.fillRect(0, 0, 960, 480);
    context.fillStyle = '#292524';
    context.font = '600 44px system-ui, sans-serif';
    context.fillText('Horizon 2.0', 64, 384);
    context.fillStyle = '#57534e';
    context.font = '400 24px system-ui, sans-serif';
    context.fillText('Social cutdown · 960 × 480', 64, 428);
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(new File([blob], 'horizon-cutdown.png', { type: 'image/png' }));
      } else {
        reject(new Error('Could not draw the sample image.'));
      }
    }, 'image/png');
  });

const createSampleImage = async () => {
  try {
    const response = await fetch(SAMPLE_SOCIAL_CUTDOWN_URL, {
      signal: AbortSignal.timeout(3000),
    });

    if (response.ok) {
      const blob = await response.blob();

      if (blob.size > 0) {
        return new File([blob], 'horizon-cutdown.jpg', {
          type: blob.type || 'image/jpeg',
        });
      }
    }
  } catch {
    // Fall back to a generated bitmap when offline.
  }

  return createFallbackSampleImage();
};

const failAfterTick: UploadHandler = (file, { onProgress, signal }) =>
  new Promise((_resolve, reject) => {
    const report = (fraction: number) =>
      onProgress({
        fraction,
        loaded: Math.round(file.size * fraction),
        total: file.size,
      });
    const abort = () => {
      window.clearTimeout(tick);
      window.clearTimeout(fail);
      reject(new DOMException('Upload canceled.', 'AbortError'));
    };
    const tick = window.setTimeout(() => report(0.45), 350);
    const fail = window.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      reject(new Error('Simulated network error'));
    }, 900);

    report(0.15);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });

const isUploadSlot = (node: unknown, kind: 'file' | 'image') =>
  isElementNode(node) &&
  node.type === 'upload' &&
  'kind' in node &&
  node.kind === kind;

const value: readonly NodeJSON[] = [
  {
    children: [{ text: 'Horizon 2.0 launch assets' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { text: 'Handoff for the ' },
      { bold: true, text: 'March 18' },
      {
        text: ' launch. Brand approved the hero art; the press deck dropped on the last sync and needs a resend before ',
      },
      { italic: true, text: "Friday's review" },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Hero crop, approved by brand on Feb 27' }],
    type: 'image',
    url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=1200&auto=format&fit=crop',
    width: 336,
  },
  {
    children: [{ text: '' }],
    name: 'horizon-launch-brief.pdf',
    type: 'file',
    url: 'https://s26.q4cdn.com/900411403/files/doc_downloads/test.pdf',
  },
  { children: [{ text: '' }], kind: 'file', type: 'upload' },
  {
    children: [{ text: 'Social cutdowns' }],
    level: 3,
    type: 'heading',
  },
  { children: [{ text: '' }], kind: 'image', type: 'upload' },
];

const FAILED_SLOT_INDEX = value.findIndex((node) => isUploadSlot(node, 'file'));

export default function UploadDemo({
  provider = 'browser',
}: {
  provider?: 'browser' | 'r2';
}) {
  const [delayMs, setDelayMs] = React.useState(1500);
  const [failNext, setFailNext] = React.useState(false);
  const [simulateOpen, setSimulateOpen] = React.useState(false);
  const failNextRef = React.useRef(false);
  const failOnceRef = React.useRef<File | null>(null);
  const session = React.useMemo(() => {
    const browserUploads =
      provider === 'browser' ? createBrowserUploadKit() : null;
    const editor = createEditor({
      plugins: [
        ...BasicNodesKit,
        ...DndKit,
        ...MediaKit,
        ...UploadKit,
        ...(browserUploads?.plugins ?? []),
      ],
      initialValue: value,
    });

    return { browserUploads, editor };
  }, [provider]);
  const seededSessionRef = React.useRef<typeof session | null>(null);

  React.useEffect(() => session.browserUploads?.dispose, [session]);
  React.useEffect(() => {
    const uploadStore = getPluginStore(session.editor, TypedUploadPlugin);
    const upload = uploadStore.get('upload');
    const onError = uploadStore.get('onError');

    if (!session.browserUploads || !upload) return undefined;

    uploadStore.set({
      onError: (failure) => {
        if ('file' in failure && failure.file === failOnceRef.current) {
          failOnceRef.current = null;
          return;
        }

        onError?.(failure);
      },
      upload: (file, options) => {
        if (file === failOnceRef.current) {
          return Promise.reject(new Error('Timed out'));
        }
        if (!failNextRef.current) return upload(file, options);

        failNextRef.current = false;
        setFailNext(false);

        return failAfterTick(file, options);
      },
    });

    const slot = topBlockKeys(session.editor)[FAILED_SLOT_INDEX];

    if (seededSessionRef.current !== session && slot) {
      seededSessionRef.current = session;
      failOnceRef.current = createSamplePdf(
        'press-deck-v3.pdf',
        'Press deck',
        Math.round(4.2 * 1024 * 1024)
      );
      uploadSubmit(session.editor, [failOnceRef.current], { slot });
    }

    return () =>
      getPluginStore(session.editor, TypedUploadPlugin).set({
        onError,
        upload,
      });
  }, [session]);
  React.useEffect(() => {
    session.browserUploads?.setSimulatedDelayMs(delayMs);
  }, [delayMs, session]);

  const trySample = async () => {
    const { editor } = session;
    const tasks = getPluginStore(editor, TypedUploadPlugin).get('tasks');
    const { children } = valueOf(editor);
    const keys = topBlockKeys(editor);
    const slot = children
      .map((node, index) =>
        isUploadSlot(node, 'image') ? keys[index] : undefined
      )
      .find((key) => key && !tasks[key]);

    if (slot) {
      const image = await createSampleImage();

      uploadSubmit(editor, [image], { slot });
      return;
    }

    const last = keys[children.length - 1];
    const pdf = createSamplePdf(
      'horizon-story-specs.pdf',
      'Story specs',
      Math.round(1.8 * 1024 * 1024)
    );
    uploadSubmit(editor, [pdf], last ? { after: last } : {});
  };

  return (
    <EditorRoot editor={session.editor}>
      <EditorFrame className="h-full min-h-0 bg-background">
        <Toolbar className="shrink-0 flex-nowrap gap-0 border-b bg-background px-4 py-1.5 sm:gap-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] max-sm:[&_button[aria-label$='options']]:hidden">
          <MediaToolbarButton plugin={ImagePlugin} />
          <MediaToolbarButton plugin={FilePlugin} />
          <MediaToolbarButton plugin={VideoPlugin} />
          <MediaToolbarButton plugin={AudioPlugin} />
          {provider === 'browser' && (
            <div className="ms-auto flex shrink-0 items-center gap-1">
              <DropdownMenu
                modal={false}
                onOpenChange={setSimulateOpen}
                open={simulateOpen}
              >
                <DropdownMenuTrigger>
                  <ToolbarButton
                    className={
                      failNext
                        ? 'gap-1.5 bg-destructive/10 px-2 text-destructive hover:bg-destructive/15 hover:text-destructive'
                        : 'gap-1.5 px-2 text-muted-foreground'
                    }
                    pressed={simulateOpen || failNext}
                    tooltip="Upload simulation"
                  >
                    <SlidersHorizontalIcon className="size-4" />
                    <span>Simulate</span>
                  </ToolbarButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Upload time</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      onValueChange={(nextValue) =>
                        setDelayMs(Number(nextValue))
                      }
                      value={String(delayMs)}
                    >
                      {UPLOAD_DELAYS_MS.map((optionMs) => (
                        <DropdownMenuRadioItem
                          key={optionMs}
                          value={String(optionMs)}
                        >
                          {formatDelay(optionMs)}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuCheckboxItem
                      checked={failNext}
                      onCheckedChange={(checked) => {
                        const next = Boolean(checked);
                        failNextRef.current = next;
                        setFailNext(next);
                      }}
                    >
                      Fail next upload
                    </DropdownMenuCheckboxItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <ToolbarButton
                className="gap-1.5 bg-primary px-2.5 text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                onClick={() => void trySample()}
              >
                <ArrowUpToLine className="size-4" />
                <span>Try sample</span>
              </ToolbarButton>
            </div>
          )}
        </Toolbar>
        <EditorContainer>
          <Editor
            className="pt-2 pb-16 sm:pt-3 [&_h1]:mt-3 sm:[&_h1]:mt-8"
            variant="demo"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
