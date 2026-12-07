'use client';

import { cn } from 'cn';
import { createFilesClient } from 'files-sdk/client';
import {
  AudioLines,
  FileUp,
  Film,
  ImageIcon,
  LinkIcon,
  Loader2Icon,
} from 'lucide-react';
import { ElementApi } from 'platejs';
import { useIsLocked } from 'platejs/lock/react';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseVideoPlugin,
} from 'platejs/media';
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

import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { useObjectUrl } from '@/registry/hooks/use-object-url';

// The copied playground uses one document; applications supply their active document ID.
const endpoint = '/api/files?documentId=playground';
const client = createFilesClient({ endpoint });

const CONTENT: Record<
  UploadKind,
  {
    content: React.ReactNode;
    icon: React.ReactNode;
    noun: string;
  }
> = {
  audio: {
    content: 'Add an audio file',
    icon: <AudioLines />,
    noun: 'audio',
  },
  file: {
    content: 'Add a file',
    icon: <FileUp />,
    noun: 'file',
  },
  image: {
    content: 'Add an image',
    icon: <ImageIcon />,
    noun: 'image',
  },
  video: {
    content: 'Add a video',
    icon: <Film />,
    noun: 'video',
  },
};

const MEDIA_PLUGINS = {
  audio: BaseAudioPlugin,
  file: BaseFilePlugin,
  image: BaseImagePlugin,
  video: BaseVideoPlugin,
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

const carriesFiles = (dataTransfer: DataTransfer | null) =>
  dataTransfer !== null && Array.from(dataTransfer.types).includes('Files');

const deriveFileName = (url: string) => {
  try {
    const segment = new URL(url).pathname.split('/').findLast(Boolean);

    return segment ? decodeURIComponent(segment) : undefined;
  } catch {
    return undefined;
  }
};

const fileNames = (files: readonly File[]) =>
  files.map((file) => file.name).join(', ');

const describeFailure = (failure: UploadFailure | null | undefined) => {
  switch (failure?.code) {
    case 'completion-error':
    case 'upload-error': {
      return failure.error instanceof Error ? failure.error.message : undefined;
    }
    case 'invalid-url': {
      return 'Invalid upload URL';
    }
    default: {
      return undefined;
    }
  }
};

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
  const media = editor.plugin(MEDIA_PLUGINS[element.kind]);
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
  const [dragOver, setDragOver] = React.useState(false);
  const [embedding, setEmbedding] = React.useState(false);
  const [link, setLink] = React.useState('');
  const slotRef = React.useRef<HTMLDivElement>(null);
  const pickButtonRef = React.useRef<HTMLButtonElement>(null);
  const restoreSlotFocusRef = React.useRef(false);
  const currentContent = CONTENT[element.kind];
  const currentFile = task?.file;
  const progress = Math.round((state?.progress.fraction ?? 0) * 100);
  const loading = state?.status === 'uploading';
  const failed = state?.status === 'failed';
  const failureDetail = failed ? describeFailure(state.failure) : undefined;
  const isImage = element.kind === 'image';
  const canPick = accept !== null;
  const canDrop = !disabled && canPick && !loading;
  const showDragOver = dragOver && canDrop;
  const canEmbed = !loading && !failed && !disabled && media.installed;
  const showEmbedForm = embedding && canEmbed;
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

  const captureSlotFocus = () => {
    const slot = slotRef.current;

    if (
      slot &&
      document.activeElement &&
      slot.contains(document.activeElement)
    ) {
      restoreSlotFocusRef.current = true;
    }
  };

  const cancelUpload = () => {
    captureSlotFocus();
    api.cancel(nodeKey);
  };

  const closeEmbed = (restoreFocus = true) => {
    if (restoreFocus) captureSlotFocus();
    setEmbedding(false);
    setLink('');
  };

  React.useEffect(() => {
    if (!restoreSlotFocusRef.current || loading || showEmbedForm) return;
    restoreSlotFocusRef.current = false;
    const pickButton = pickButtonRef.current;

    if (pickButton && pickButton.isConnected && !pickButton.disabled) {
      pickButton.focus();
    } else if (!disabled) {
      editor.api.dom.focus();
    }
  }, [canPick, disabled, editor, loading, showEmbedForm]);

  React.useEffect(
    () => () => {
      if (restoreSlotFocusRef.current) {
        restoreSlotFocusRef.current = false;
        editor.api.dom.focus();
      }
    },
    [editor]
  );

  const embedLink = () => {
    const trimmed = link.trim();
    const normalized = trimmed ? media.api.normalizeUrl(trimmed) : undefined;

    if (!normalized) {
      toast.error('Invalid URL');
      return;
    }

    const fileName =
      element.kind === 'file' ? deriveFileName(normalized.url) : undefined;

    editor.update((tx) => {
      const entry = tx.nodes.get(nodeKey);

      if (
        disabled ||
        !entry ||
        !ElementApi.isElement(entry[0]) ||
        entry[0].type !== element.type
      ) {
        return;
      }

      tx.nodes.set(
        {
          ...normalized,
          ...(fileName === undefined ? {} : { name: fileName }),
          type: media.schema.type,
        },
        { at: nodeKey }
      );
      tx.nodes.unset('kind', { at: nodeKey });
    });
    closeEmbed(false);
    editor.api.dom.focus();
  };

  // Native listeners run on the slot before Plite's editor-root drag/drop listeners,
  // so dropping files onto an idle or failed draft fills it in place instead of inserting a sibling.
  React.useEffect(() => {
    const slot = slotRef.current;

    if (!slot || !canDrop) return undefined;

    const claimFileDrag = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return false;

      editor.api.dom.drag.indicate(null);
      // native-override: HTML5 file drags need preventDefault to accept the drop
      event.preventDefault();
      event.stopPropagation();

      return true;
    };

    const handleDragOver = (event: DragEvent) => {
      if (!claimFileDrag(event)) return;

      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDragOver(true);
    };

    const handleDragLeave = (event: DragEvent) => {
      if (!slot.contains(event.relatedTarget as Node | null)) {
        setDragOver(false);
      }
    };

    const handleDrop = (event: DragEvent) => {
      setDragOver(false);
      if (!claimFileDrag(event) || !event.dataTransfer) return;

      update.submit(event.dataTransfer.files, { slot: nodeKey });
    };

    slot.addEventListener('dragover', handleDragOver);
    slot.addEventListener('dragleave', handleDragLeave);
    slot.addEventListener('drop', handleDrop);

    return () => {
      slot.removeEventListener('dragover', handleDragOver);
      slot.removeEventListener('dragleave', handleDragLeave);
      slot.removeEventListener('drop', handleDrop);
    };
  }, [canDrop, editor, nodeKey, update]);

  const actionClassName =
    'flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';
  const frostedClassName =
    'cursor-pointer rounded-md bg-background/85 px-2 py-1 text-xs font-medium text-foreground shadow-xs ring-1 ring-border backdrop-blur-sm transition-colors hover:bg-background disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <EditorElement className="relative my-1" {...props}>
      <div
        ref={slotRef}
        className="relative"
        contentEditable={false}
        data-drag-over={showDragOver}
      >
        {showEmbedForm && (
          <form
            className="flex w-full items-center gap-2 rounded-md bg-muted p-1.5 ps-3 ring-1 ring-primary/40"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              embedLink();
            }}
          >
            <LinkIcon className="size-4 shrink-0 text-muted-foreground" />
            <input
              aria-label={`${currentContent.noun} link`}
              autoFocus
              className="h-8 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/70"
              onChange={(event) => setLink(event.target.value)}
              onKeyDown={(event) => {
                // Editor hotkeys must not act on keys typed into the link field.
                event.stopPropagation();
                if (event.key !== 'Escape') return;

                event.preventDefault();
                closeEmbed();
              }}
              placeholder={`Paste ${currentContent.noun} link...`}
              type="url"
              value={link}
            />
            <button
              className={cn(
                actionClassName,
                'bg-primary text-primary-foreground hover:bg-primary/90'
              )}
              type="submit"
            >
              Embed
            </button>
            <button
              className={cn(
                actionClassName,
                'text-muted-foreground hover:bg-background hover:text-foreground'
              )}
              onClick={() => closeEmbed()}
              type="button"
            >
              Cancel
            </button>
          </form>
        )}

        {!showEmbedForm && failed && currentFile && !isImage && (
          <div
            className="flex w-full items-center justify-between gap-3 rounded-md bg-muted p-3 text-start select-none data-[selected=true]:bg-primary/10"
            data-selected={selected}
          >
            <div className="flex min-w-0 items-center">
              <div className="relative me-3 flex shrink-0 text-muted-foreground/80 [&_svg]:size-6">
                {currentContent.icon}
              </div>
              <div className="min-w-0 text-sm text-muted-foreground">
                <MiddleTruncate className="flex text-foreground/90">
                  {currentFile.name}
                </MiddleTruncate>
                <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs">
                  <span
                    className="shrink-0 font-medium text-destructive"
                    role="status"
                  >
                    Upload failed
                  </span>
                  {failureDetail && (
                    <>
                      <span aria-hidden className="text-muted-foreground/50">
                        ·
                      </span>
                      <span className="truncate" title={failureDetail}>
                        {failureDetail}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                className={cn(
                  actionClassName,
                  'bg-primary text-primary-foreground hover:bg-primary/90'
                )}
                disabled={disabled}
                onClick={() => update.retry(nodeKey)}
                type="button"
              >
                Retry
              </button>
              <button
                className={cn(
                  actionClassName,
                  'bg-background text-foreground ring-1 ring-border hover:bg-accent'
                )}
                disabled={disabled || !canPick}
                onClick={() => openFilePicker()}
                type="button"
              >
                Replace
              </button>
            </div>
          </div>
        )}

        {!showEmbedForm && (!failed || !currentFile) && !showImagePreview && (
          <div
            className={cn(
              'flex w-full select-none items-center gap-2 rounded-md bg-muted pe-2 transition-colors data-[selected=true]:bg-primary/10',
              !loading && !disabled && canPick && 'hover:bg-primary/10',
              (disabled || !canPick) && !loading && 'opacity-60'
            )}
            data-selected={selected}
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <button
                ref={pickButtonRef}
                className="flex min-w-0 cursor-pointer items-center p-3 text-start disabled:cursor-not-allowed"
                disabled={loading || disabled || !canPick}
                onClick={() => openFilePicker()}
                type="button"
              >
                <div className="relative me-3 flex shrink-0 text-muted-foreground/80 [&_svg]:size-6">
                  {currentContent.icon}
                </div>
                <div className="min-w-0 text-sm text-muted-foreground">
                  {currentFile ? (
                    <MiddleTruncate
                      className={cn('flex', loading && 'text-foreground/90')}
                    >
                      {currentFile.name}
                    </MiddleTruncate>
                  ) : (
                    <div
                      className={cn(
                        'truncate',
                        loading && 'text-foreground/90'
                      )}
                    >
                      {currentContent.content}
                    </div>
                  )}

                  {loading && !isImage && currentFile && (
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs">
                      <span>{formatBytes(currentFile.size)}</span>
                      <span aria-hidden className="text-muted-foreground/50">
                        ·
                      </span>
                      <span className="tabular-nums">{progress}%</span>
                    </div>
                  )}
                </div>
              </button>
              {loading && !isImage && currentFile && (
                <ProgressBar
                  className="ms-12 me-1 -mt-1 mb-3 bg-foreground/10"
                  fillClassName="bg-primary"
                  label={`Uploading ${currentFile.name}`}
                  progress={progress}
                />
              )}
            </div>

            {canEmbed && (
              <button
                className={cn(
                  actionClassName,
                  'text-muted-foreground hover:bg-background hover:text-foreground'
                )}
                onClick={() => setEmbedding(true)}
                type="button"
              >
                <LinkIcon className="size-3.5" />
                Embed link
              </button>
            )}

            {loading && !readOnly && (
              <button
                aria-label="Cancel upload"
                className={cn(
                  actionClassName,
                  'text-muted-foreground hover:bg-background hover:text-foreground'
                )}
                onClick={cancelUpload}
                type="button"
              >
                Cancel
              </button>
            )}
          </div>
        )}

        {!showEmbedForm && showImagePreview && currentFile && (
          <ImageProgress
            failed={failed}
            failureDetail={failureDetail}
            file={currentFile}
            loading={loading}
            progress={progress}
          />
        )}

        {!showEmbedForm && isImage && loading && !readOnly && (
          <button
            aria-label="Cancel upload"
            className={cn(frostedClassName, 'absolute end-2 top-2')}
            onClick={cancelUpload}
            type="button"
          >
            Cancel
          </button>
        )}

        {!showEmbedForm && isImage && failed && currentFile && (
          <div className="absolute end-2 top-2 flex items-center gap-1.5">
            <button
              className={cn(
                frostedClassName,
                'bg-primary text-primary-foreground ring-primary hover:bg-primary/90'
              )}
              disabled={disabled}
              onClick={() => update.retry(nodeKey)}
              type="button"
            >
              Retry
            </button>
            <button
              className={frostedClassName}
              disabled={disabled || !canPick}
              onClick={() => openFilePicker()}
              type="button"
            >
              Replace
            </button>
          </div>
        )}

        {showDragOver && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 rounded-md border-2 border-dashed border-primary/70 bg-background/90 text-sm font-medium text-foreground"
          >
            <FileUp className="size-4" />
            Drop to upload
          </div>
        )}
      </div>

      {props.children}
    </EditorElement>
  );
}

function ProgressBar({
  className,
  fillClassName,
  label,
  progress,
}: {
  className?: string;
  fillClassName?: string;
  label: string;
  progress: number;
}) {
  return (
    <div
      aria-label={label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={progress}
      className={cn('h-1 overflow-hidden rounded-full', className)}
      role="progressbar"
    >
      <div
        className={cn(
          'h-full rounded-full transition-[width] duration-200 ease-out',
          fillClassName
        )}
        style={{ width: `${progress}%` }}
      />
    </div>
  );
}

function ImageProgress({
  failed,
  failureDetail,
  file,
  loading,
  progress,
}: {
  failed: boolean;
  failureDetail: string | undefined;
  file: File;
  loading: boolean;
  progress: number;
}) {
  const previewUrl = useObjectUrl(file);

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md',
        (!previewUrl || failed) && 'min-h-16 bg-muted'
      )}
      contentEditable={false}
    >
      {previewUrl && (
        /* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] This local blob preview owns and revokes its object URL. */
        <img
          className={cn(
            'h-auto w-full rounded-md object-cover transition-opacity',
            loading && 'opacity-85',
            failed && 'opacity-70'
          )}
          alt={file.name}
          src={previewUrl}
        />
      )}
      {loading && (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-2.5 bg-black/55 px-3 py-2 text-white backdrop-blur-sm">
          <Loader2Icon className="size-3.5 shrink-0 animate-spin text-white" />
          <ProgressBar
            className="flex-1 bg-white/25"
            fillClassName="bg-white"
            label={`Uploading ${file.name}`}
            progress={progress}
          />
          <span className="w-9 text-end text-xs font-medium tabular-nums">
            {progress}%
          </span>
        </div>
      )}
      {failed && (
        <div className="absolute inset-x-0 bottom-0 flex min-w-0 items-center gap-2 bg-black/60 px-3 py-2 text-xs text-white backdrop-blur-sm">
          <span
            className="shrink-0 rounded-sm bg-destructive px-1.5 py-0.5 font-medium text-white"
            role="status"
          >
            Upload failed
          </span>
          {failureDetail && (
            <span className="truncate text-white/85" title={failureDetail}>
              {failureDetail}
            </span>
          )}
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
