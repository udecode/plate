'use client';

import { cn } from 'cn';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseVideoPlugin,
} from 'platejs/media';
import { createEditor, EditorRoot, ParagraphPlugin } from 'platejs/react';
import type { UploadHandler } from 'platejs/upload';
import { UploadPlugin } from 'platejs/upload/react';
import * as React from 'react';

import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MediaKit } from '@/registry/components/editor/media';
import { MediaToolbarButton } from '@/registry/components/editor/media-toolbar-button';
import { ParagraphElement } from '@/registry/components/editor/paragraph';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { UploadKit } from '@/registry/components/editor/upload';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';

const SAMPLE_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 28 Tf 72 700 Td (Q4 launch brief) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

const createSampleImage = () =>
  new Promise<File>((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 540;
    const context = canvas.getContext('2d');

    if (!context) {
      reject(new Error('Canvas is unavailable.'));
      return;
    }

    const gradient = context.createLinearGradient(0, 0, 960, 540);
    gradient.addColorStop(0, '#4f46e5');
    gradient.addColorStop(1, '#db2777');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 960, 540);
    context.fillStyle = 'rgba(255, 255, 255, 0.16)';
    context.beginPath();
    context.arc(760, 150, 220, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#ffffff';
    context.font = '600 56px system-ui, sans-serif';
    context.fillText('Launch moodboard', 64, 440);
    context.font = '400 28px system-ui, sans-serif';
    context.fillText('Spring campaign · v3', 64, 486);
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(
          new File([blob], 'launch-moodboard.png', { type: 'image/png' })
        );
      } else {
        reject(new Error('Could not draw the sample image.'));
      }
    }, 'image/png');
  });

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

export default function UploadDemo({
  provider = 'r2',
}: {
  provider?: 'browser' | 'r2';
}) {
  const [delayMs, setDelayMs] = React.useState(1500);
  const [failNext, setFailNext] = React.useState(false);
  const failNextRef = React.useRef(false);
  const session = React.useMemo(() => {
    const browserUploads =
      provider === 'browser' ? createBrowserUploadKit() : null;
    const editor = createEditor({
      plugins: [
        ParagraphPlugin.configure({ component: ParagraphElement }),
        ...DndKit,
        ...MediaKit,
        ...UploadKit,
        ...(browserUploads?.plugins ?? []),
      ],
      initialValue: [
        {
          children: [
            {
              text: 'Choose an image, or drop or paste a file into the editor.',
            },
          ],
          type: 'paragraph',
        },
      ],
    });

    return { browserUploads, editor };
  }, [provider]);

  React.useEffect(() => session.browserUploads?.dispose, [session]);
  React.useEffect(() => {
    const uploads = session.editor.plugin(UploadPlugin).store;
    const upload = uploads.get('upload');

    if (!session.browserUploads || !upload) return undefined;

    uploads.set({
      upload: (file, options) => {
        if (!failNextRef.current) return upload(file, options);

        failNextRef.current = false;
        setFailNext(false);

        return failAfterTick(file, options);
      },
    });

    return () => uploads.set({ upload });
  }, [session]);
  React.useEffect(() => {
    session.browserUploads?.setSimulatedDelayMs(delayMs);
  }, [delayMs, session]);

  const trySample = async () => {
    const { editor } = session;
    const last = editor.key([editor.read.children().length - 1]);
    const image = await createSampleImage();
    const pdf = new File([SAMPLE_PDF], 'q4-launch-brief.pdf', {
      type: 'application/pdf',
    });

    editor
      .plugin(UploadPlugin)
      .update.submit([image, pdf], last ? { after: last } : {});
  };

  return (
    <>
      {provider === 'browser' && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm">
          <label className="flex items-center gap-2.5 text-muted-foreground">
            <span>Simulated upload time</span>
            <input
              className="w-28 accent-primary"
              max={5000}
              min={0}
              onChange={(event) => setDelayMs(Number(event.target.value))}
              step={500}
              type="range"
              value={delayMs}
            />
            <output className="w-12 text-foreground tabular-nums">
              {delayMs === 0 ? 'Instant' : `${delayMs / 1000}s`}
            </output>
          </label>
          <div className="ms-auto flex items-center gap-2">
            <button
              aria-pressed={failNext}
              className={cn(
                'cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium ring-1 transition-colors',
                failNext
                  ? 'bg-destructive/10 text-destructive ring-destructive/40'
                  : 'text-muted-foreground ring-border hover:bg-accent hover:text-foreground'
              )}
              onClick={() => {
                failNextRef.current = !failNextRef.current;
                setFailNext(failNextRef.current);
              }}
              type="button"
            >
              Fail next
            </button>
            <button
              className="cursor-pointer rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
              onClick={() => void trySample()}
              type="button"
            >
              Try sample
            </button>
          </div>
        </div>
      )}
      <EditorRoot editor={session.editor}>
        <EditorFrame>
          <Toolbar>
            <MediaToolbarButton plugin={BaseImagePlugin} />
            <MediaToolbarButton plugin={BaseFilePlugin} />
            <MediaToolbarButton plugin={BaseVideoPlugin} />
            <MediaToolbarButton plugin={BaseAudioPlugin} />
          </Toolbar>
          <EditorContainer>
            <Editor placeholder="Drop or paste files here..." />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </>
  );
}
