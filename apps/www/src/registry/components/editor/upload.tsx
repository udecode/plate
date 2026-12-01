'use client';

import { cn } from 'cn';
import { createFilesClient } from 'files-sdk/client';
import { AudioLines, FileUp, Film, ImageIcon, Loader2Icon } from 'lucide-react';
import { useIsLocked } from 'platejs/lock/react';
import {
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useElementSelected,
  usePath,
  usePluginStore,
  type EditorElementProps,
} from 'platejs/react';
import type { UploadFailure, UploadKind } from 'platejs/upload';
import { UploadPlugin } from 'platejs/upload/react';
import * as React from 'react';
import { toast } from 'sonner';
import { useFilePicker } from 'use-file-picker';

import { useObjectUrl } from '@/registry/hooks/use-object-url';

// The copied playground uses one document; applications supply their active document ID.
const endpoint = '/api/files?documentId=playground';
const client = createFilesClient({ endpoint });

const CONTENT: Record<
  UploadKind,
  {
    content: React.ReactNode;
    icon: React.ReactNode;
  }
> = {
  audio: {
    content: 'Add an audio file',
    icon: <AudioLines />,
  },
  file: {
    content: 'Add a file',
    icon: <FileUp />,
  },
  image: {
    content: 'Add an image',
    icon: <ImageIcon />,
  },
  video: {
    content: 'Add a video',
    icon: <Film />,
  },
};

const toPickerAccept = (accept: readonly string[] | null) => {
  if (
    !accept ||
    accept.some((token) => {
      const normalized = token.trim();

      return normalized === '*' || normalized === '*/*';
    })
  ) {
    return '*';
  }

  return accept.map((token) => token.trim());
};

const fileNames = (files: readonly File[]) =>
  files.map((file) => file.name).join(', ');

const showUploadFailure = (failure: UploadFailure) => {
  if (failure.phase === 'admission') {
    switch (failure.code) {
      case 'unsupported-file-type': {
        toast.error(
          `The type of ${fileNames(failure.files)} is not supported.`
        );
        return;
      }
      case 'file-too-large': {
        toast.error(
          `${fileNames(failure.files)} exceeds the ${formatBytes(failure.maxBytes)} limit.`
        );
        return;
      }
      case 'too-many-files': {
        toast.error(
          `Upload at most ${failure.maxFiles}${failure.kind ? ` ${failure.kind}` : ''} file${failure.maxFiles === 1 ? '' : 's'}.`
        );
        return;
      }
    }
  }

  switch (failure.code) {
    case 'missing-upload':
    case 'missing-destination': {
      toast.error('File uploads are not configured.');
      break;
    }
    case 'does-not-fit': {
      toast.error(`${fileNames(failure.files)} cannot be added here.`);
      break;
    }
    case 'completion-error':
    case 'upload-error': {
      toast.error(
        failure.error instanceof Error
          ? failure.error.message
          : `Could not upload ${failure.file.name}.`
      );
      break;
    }
    case 'invalid-url': {
      toast.error(
        `The upload for ${failure.file.name} returned an invalid URL.`
      );
      break;
    }
  }
};

export function UploadElement(props: EditorElementProps<typeof UploadPlugin>) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected({ mode: 'text' });
  const nodeKey = usePath((path) => editor.key(path));
  if (!nodeKey) {
    throw new Error('File upload element requires a live node key.');
  }
  const locked = useIsLocked(nodeKey);
  const disabled = readOnly || locked;
  const { api, update } = editor.plugin(UploadPlugin);
  const accept = usePluginStore(UploadPlugin, 'accept', element.kind);
  const task = usePluginStore(UploadPlugin, 'task', nodeKey);
  const state = React.useSyncExternalStore(
    React.useCallback(
      (listener) => task?.subscribe(listener) ?? (() => {}),
      [task]
    ),
    React.useCallback(() => task?.getSnapshot() ?? null, [task]),
    () => null
  );
  const currentContent = CONTENT[element.kind];
  const currentFile = task?.file;
  const progress = Math.round((state?.progress.fraction ?? 0) * 100);
  const loading = state?.status === 'uploading';
  const failed = state?.status === 'failed';
  const isImage = element.kind === 'image';
  const canPick = accept !== null;
  const showImagePreview =
    isImage && (loading || failed) && Boolean(currentFile);

  const { openFilePicker } = useFilePicker({
    accept: toPickerAccept(accept),
    multiple: true,
    readFilesContent: false,
    initializeWithCustomParameters: (input) => {
      input.multiple = api.fitsAfter(nodeKey);
    },
    onFilesSelected: ({ plainFiles }) => {
      if (disabled || !canPick) return;

      update.submit(plainFiles, { slot: nodeKey });
    },
  });

  return (
    <EditorElement className="relative my-1" {...props}>
      <div contentEditable={false}>
        {failed && currentFile && !isImage && (
          <div
            className={cn(
              'flex w-full select-none items-center justify-between gap-3 rounded-sm bg-muted p-3 text-start data-[selected=true]:bg-primary/10'
            )}
            data-selected={selected}
          >
            <div className="flex min-w-0 items-center">
              <div className="relative me-3 flex text-muted-foreground/80 [&_svg]:size-6">
                {currentContent.icon}
              </div>
              <div className="min-w-0 text-sm text-muted-foreground">
                <div className="truncate">{currentFile.name}</div>
                <div className="mt-1 text-destructive" role="status">
                  Upload failed
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                className="cursor-pointer rounded-sm bg-primary px-2 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={disabled}
                onClick={() => update.retry(nodeKey)}
                type="button"
              >
                Retry
              </button>
              <button
                className="cursor-pointer rounded-sm bg-background px-2 py-1 text-xs font-medium text-foreground ring-1 ring-border hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                disabled={disabled || !canPick}
                onClick={() => openFilePicker()}
                type="button"
              >
                Replace
              </button>
            </div>
          </div>
        )}

        {(!failed || !currentFile) && !showImagePreview && (
          <button
            className={cn(
              'flex w-full cursor-pointer select-none items-center rounded-sm bg-muted p-3 pe-9 text-start hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-60 data-[selected=true]:bg-primary/10'
            )}
            data-selected={selected}
            disabled={loading || disabled || !canPick}
            onClick={() => openFilePicker()}
            type="button"
          >
            <div className="relative me-3 flex text-muted-foreground/80 [&_svg]:size-6">
              {currentContent.icon}
            </div>
            <div className="text-sm whitespace-nowrap text-muted-foreground">
              <div>{currentFile?.name ?? currentContent.content}</div>

              {loading && !isImage && currentFile && (
                <div className="mt-1 flex items-center gap-1.5">
                  <div>{formatBytes(currentFile.size)}</div>
                  <div>–</div>
                  <div className="flex items-center">
                    <Loader2Icon className="me-1 size-3.5 animate-spin text-muted-foreground" />
                    {progress}%
                  </div>
                </div>
              )}
            </div>
          </button>
        )}

        {showImagePreview && currentFile && (
          <ImageProgress
            failed={failed}
            file={currentFile}
            loading={loading}
            progress={progress}
          />
        )}

        {loading && !readOnly && (
          <button
            aria-label="Cancel upload"
            className="absolute end-2 top-2 rounded-sm bg-background/80 p-1 text-xs text-foreground"
            onClick={() => api.cancel(nodeKey)}
            type="button"
          >
            Cancel
          </button>
        )}

        {isImage && failed && currentFile && (
          <div className="absolute end-2 top-2 flex items-center gap-1.5">
            <button
              className="cursor-pointer rounded-sm bg-primary px-2 py-1 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={disabled}
              onClick={() => update.retry(nodeKey)}
              type="button"
            >
              Retry
            </button>
            <button
              className="cursor-pointer rounded-sm bg-background/90 px-2 py-1 text-xs font-medium text-foreground shadow-xs ring-1 ring-border hover:bg-background disabled:cursor-not-allowed disabled:opacity-50"
              disabled={disabled || !canPick}
              onClick={() => openFilePicker()}
              type="button"
            >
              Replace
            </button>
          </div>
        )}
      </div>

      {props.children}
    </EditorElement>
  );
}

function ImageProgress({
  className,
  failed = false,
  file,
  loading = true,
  progress = 0,
}: {
  file: File;
  className?: string;
  failed?: boolean;
  loading?: boolean;
  progress?: number;
}) {
  const previewUrl = useObjectUrl(file);

  return (
    <div
      className={cn(
        'relative',
        (!previewUrl || failed) && 'min-h-16 rounded-sm bg-muted',
        className
      )}
      contentEditable={false}
    >
      {previewUrl && (
        /* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] This local blob preview owns and revokes its object URL. */
        <img
          className={cn(
            'h-auto w-full rounded-sm object-cover',
            failed && 'opacity-70'
          )}
          alt={file.name}
          src={previewUrl}
        />
      )}
      {loading && (
        <div className="absolute end-1 bottom-1 flex items-center gap-2 rounded-full bg-black/50 px-1 py-0.5">
          <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
          <span className="text-xs font-medium text-white">
            {Math.round(progress)}%
          </span>
        </div>
      )}
      {failed && (
        <div
          className="absolute start-2 bottom-2 rounded-sm bg-destructive/90 px-2 py-0.5 text-xs font-medium text-white"
          role="status"
        >
          Upload failed
        </div>
      )}
    </div>
  );
}

export const UploadKit = [
  UploadPlugin.configure({
    component: UploadElement,
    initialState: {
      maxFiles: 5,
      onError: showUploadFailure,
      rules: {
        audio: {
          accept: ['audio/*'],
          maxBytes: 8 * 1024 * 1024,
          maxFiles: 1,
        },
        file: {
          accept: ['.pdf', '.txt', '.md', '.csv', '.docx'],
          maxBytes: 8 * 1024 * 1024,
          maxFiles: 3,
        },
        image: {
          accept: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
          maxBytes: 4 * 1024 * 1024,
          maxFiles: 3,
        },
        video: {
          accept: ['video/*'],
          maxBytes: 16 * 1024 * 1024,
          maxFiles: 1,
        },
      },
      upload: async (file, { onProgress, signal }) => {
        const { key } = await client.upload(file, { onProgress, signal });
        const url = new URL(endpoint, window.location.origin);
        url.searchParams.set('op', 'download');
        url.searchParams.set('key', key);
        return url.href;
      },
    },
  }),
];

function formatBytes(
  bytes: number,
  opts: {
    decimals?: number;
    sizeType?: 'accurate' | 'normal';
  } = {}
) {
  const { decimals = 0, sizeType = 'normal' } = opts;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const accurateSizes = ['Bytes', 'KiB', 'MiB', 'GiB', 'TiB'];

  if (bytes === 0) return '0 Byte';

  const i = Math.floor(Math.log(bytes) / Math.log(1024));

  return `${(bytes / 1024 ** i).toFixed(decimals)} ${
    sizeType === 'accurate'
      ? (accurateSizes[i] ?? 'Bytes')
      : (sizes[i] ?? 'Bytes')
  }`;
}
