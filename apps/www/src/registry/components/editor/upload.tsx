'use client';

import { cn } from 'cn';
import { AudioLines, FileUp, Film, ImageIcon, LinkIcon } from 'lucide-react';
import {
  elementOf,
  hasPlugin,
  isElementNode,
  pluginElementType,
  setProps,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import { useIsLocked } from 'platejs/lock/react';
import {
  audioNormalizeUrl,
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  VideoPlugin,
  fileNormalizeUrl,
  imageNormalizeUrl,
  videoNormalizeUrl,
} from 'platejs/media';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
} from 'platejs/react';
import {
  uploadCancel,
  type UploadFailure,
  uploadFitsAfter,
  type UploadKind,
  UploadPlugin,
  type UploadPluginState,
  uploadRetry,
  uploadSubmit,
} from 'platejs/upload';
import * as React from 'react';
import { toast } from 'sonner';
import { useFilePicker } from 'use-file-picker';

import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { useObjectUrl } from '@/registry/hooks/use-object-url';

// The copied playground uses one document; applications supply their active document ID.
const endpoint = '/api/files?documentId=playground';
let client:
  | ReturnType<typeof import('files-sdk/client').createFilesClient>
  | undefined;
async function getFilesClient() {
  const { createFilesClient } = await import('files-sdk/client');
  client ??= createFilesClient({ endpoint });
  return client;
}

const CONTENT: Record<
  UploadKind,
  {
    content: string;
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
  audio: AudioPlugin,
  file: FilePlugin,
  image: ImagePlugin,
  video: VideoPlugin,
};

const MEDIA_NORMALIZE_URL = {
  audio: audioNormalizeUrl,
  file: fileNormalizeUrl,
  image: imageNormalizeUrl,
  video: videoNormalizeUrl,
} as const;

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
    const segment = new URL(url).pathname.split('/').reverse().find(Boolean);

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

export function UploadElement(props: EditorElementProps) {
  const { element, nodeKey } = props;
  const kind = element.kind as UploadKind;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const locked = useIsLocked(nodeKey);
  const disabled = readOnly || locked;
  const accept = usePluginStore(
    UploadPlugin,
    (storeState) => (storeState as UploadPluginState).accept?.(kind) ?? null
  );
  const task = usePluginStore(UploadPlugin, (storeState) => {
    const typed = storeState as UploadPluginState;
    return typed.task?.(nodeKey) ?? typed.tasks[nodeKey];
  });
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
  const currentContent = CONTENT[kind];
  const currentFile = task?.file;
  const progress = Math.round((state?.progress.fraction ?? 0) * 100);
  const loading = state?.status === 'uploading';
  const failed = state?.status === 'failed';
  const failureDetail = failed ? describeFailure(state.failure) : undefined;
  const isImage = kind === 'image';
  const canPick = accept !== null;
  const canDrop = !disabled && canPick && !loading;
  const showDragOver = dragOver && canDrop;
  const canEmbed =
    !loading && !failed && !disabled && hasPlugin(editor, MEDIA_PLUGINS[kind]);
  const showEmbedForm = embedding && canEmbed;
  const showImageThumbnail =
    isImage && (loading || failed) && Boolean(currentFile);
  const previewUrl = useObjectUrl(
    showImageThumbnail ? (currentFile ?? null) : null
  );

  const { openFilePicker } = useFilePicker({
    accept: toPickerAccept(accept),
    multiple: true,
    readFilesContent: false,
    initializeWithCustomParameters: (input) => {
      input.multiple = uploadFitsAfter(editor, nodeKey);
    },
    onFilesSelected: ({ plainFiles }) => {
      if (disabled || !canPick || !plainFiles) return;

      uploadSubmit(editor, plainFiles, { slot: nodeKey });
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
    uploadCancel(editor, nodeKey);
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
      focusEditor(editor);
    }
  }, [canPick, disabled, editor, loading, showEmbedForm]);

  React.useEffect(
    () => () => {
      if (restoreSlotFocusRef.current) {
        restoreSlotFocusRef.current = false;
        focusEditor(editor);
      }
    },
    [editor]
  );

  const embedLink = () => {
    const trimmed = link.trim();
    const normalized = trimmed
      ? MEDIA_NORMALIZE_URL[kind](editor, trimmed)
      : undefined;

    if (!normalized) {
      toast.error('Invalid URL');
      return;
    }

    const fileName =
      kind === 'file' ? deriveFileName(normalized.url) : undefined;

    editor.update((tx) => {
      const entry = elementOf(tx, nodeKey);

      if (
        disabled ||
        !entry ||
        !isElementNode(entry.node) ||
        entry.node.type !== element.type
      ) {
        return;
      }

      setProps(tx, nodeKey, {
        ...normalized,
        ...(fileName === undefined ? {} : { name: fileName }),
        kind: null,
        type: pluginElementType(editor, MEDIA_PLUGINS[kind]),
      });
    });
    closeEmbed(false);
    focusEditor(editor);
  };

  // Native listeners run on the slot before Plate's editor-root drag/drop listeners,
  // so dropping files onto an idle or failed draft fills it in place instead of inserting a sibling.
  React.useEffect(() => {
    const slot = slotRef.current;

    if (!slot || !canDrop) return undefined;

    const claimFileDrag = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return false;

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

      uploadSubmit(editor, event.dataTransfer.files, { slot: nodeKey });
    };

    slot.addEventListener('dragover', handleDragOver);
    slot.addEventListener('dragleave', handleDragLeave);
    slot.addEventListener('drop', handleDrop);

    return () => {
      slot.removeEventListener('dragover', handleDragOver);
      slot.removeEventListener('dragleave', handleDragLeave);
      slot.removeEventListener('drop', handleDrop);
    };
  }, [canDrop, editor, nodeKey]);

  const actionClassName =
    'flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <EditorElement className="group/selected relative my-2" {...props}>
      <div
        ref={slotRef}
        className="relative"
        contentEditable={false}
        data-drag-over={showDragOver}
        data-slot="upload-dropzone"
      >
        {showEmbedForm && (
          <form
            className="flex min-h-16 w-full items-center gap-1.5 rounded-md border border-ring bg-muted/40 p-3 ring-2 ring-ring/20"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              embedLink();
            }}
          >
            <div className="me-1.5 flex size-10 shrink-0 items-center justify-center rounded-sm bg-background/80 text-muted-foreground ring-1 ring-border/60">
              <LinkIcon className="size-5" />
            </div>
            <input
              aria-label={`${currentContent.noun} link`}
              autoFocus
              className="h-10 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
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
                'bg-background text-foreground ring-1 ring-border hover:bg-accent'
              )}
              onClick={() => closeEmbed()}
              type="button"
            >
              Cancel
            </button>
          </form>
        )}

        {!showEmbedForm && failed && currentFile && (
          <div className="flex min-h-16 w-full items-center justify-between gap-2 rounded-md border border-border bg-muted/40 p-3 text-start select-none group-data-[editor-selection-mode~=text]/selected:bg-primary/10 sm:gap-3">
            <div className="flex min-w-0 flex-1 items-center">
              {previewUrl ? (
                /* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] This local blob preview owns and revokes its object URL. */
                <img
                  alt={currentFile.name}
                  className="me-3 size-10 shrink-0 rounded-sm border border-border/60 object-cover opacity-75"
                  src={previewUrl}
                />
              ) : (
                <div className="relative me-3 flex size-10 shrink-0 items-center justify-center rounded-sm bg-background/80 text-muted-foreground ring-1 ring-border/60 [&_svg]:size-5">
                  {currentContent.icon}
                </div>
              )}
              <div className="min-w-0 flex-1 text-sm text-muted-foreground">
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
                      <span className="min-w-0 truncate" title={failureDetail}>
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
                onClick={() => uploadRetry(editor, nodeKey)}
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

        {!showEmbedForm && (!failed || !currentFile) && (
          <div
            className={cn(
              'flex min-h-16 w-full select-none items-center gap-3 rounded-md border border-border bg-muted/40 pe-3 transition-colors group-data-[editor-selection-mode~=text]/selected:bg-primary/10',
              !loading && !disabled && canPick && 'hover:bg-muted/70',
              (disabled || !canPick) && !loading && 'opacity-60'
            )}
          >
            <button
              ref={pickButtonRef}
              aria-label={currentFile ? undefined : currentContent.content}
              className="flex min-w-0 flex-1 cursor-pointer items-center p-3 text-start disabled:cursor-not-allowed"
              disabled={loading || disabled || !canPick}
              onClick={() => openFilePicker()}
              type="button"
            >
              {previewUrl ? (
                /* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] This local blob preview owns and revokes its object URL. */
                <img
                  alt={currentFile?.name ?? ''}
                  className="me-3 size-10 shrink-0 rounded-sm border border-border/60 object-cover"
                  src={previewUrl}
                />
              ) : (
                <div className="relative me-3 flex size-10 shrink-0 items-center justify-center rounded-sm bg-background/80 text-muted-foreground ring-1 ring-border/60 [&_svg]:size-5">
                  {currentContent.icon}
                </div>
              )}
              <div className="min-w-0 flex-1 text-sm text-muted-foreground">
                {currentFile ? (
                  <MiddleTruncate
                    className={cn('flex', loading && 'text-foreground/90')}
                  >
                    {currentFile.name}
                  </MiddleTruncate>
                ) : (
                  <>
                    <div className="truncate text-foreground/90">
                      {currentContent.content}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                      Drop or click to browse
                    </div>
                  </>
                )}

                {loading && currentFile && (
                  <div className="mt-0.5 flex items-center gap-2 text-xs">
                    <span className="w-12 shrink-0 tabular-nums">
                      {formatBytes(currentFile.size)}
                    </span>
                    <ProgressBar
                      className="max-w-44 min-w-12 flex-1 bg-foreground/10"
                      fillClassName="bg-primary"
                      label={`Uploading ${currentFile.name}`}
                      progress={progress}
                    />
                    <span className="w-8 shrink-0 text-end tabular-nums">
                      {progress}%
                    </span>
                  </div>
                )}
              </div>
            </button>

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
                  'bg-background text-foreground ring-1 ring-border hover:bg-accent'
                )}
                onClick={cancelUpload}
                type="button"
              >
                Cancel
              </button>
            )}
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

export const UploadKit = [
  UploadPlugin.configure({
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
        const files = await getFilesClient();
        const { key } = await files.upload(file, { onProgress, signal });
        const url = new URL(endpoint, window.location.origin);
        url.searchParams.set('op', 'download');
        url.searchParams.set('key', key);
        return url.href;
      },
    },
  }),
  nodeView({
    component: UploadElement,
    type: UploadPlugin.key,
  }),
];

function formatBytes(
  bytes: number,
  opts: {
    decimals?: number;
    sizeType?: 'accurate' | 'normal';
  } = {}
) {
  const { decimals, sizeType = 'normal' } = opts;
  const sizes = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  const accurateSizes = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB'];

  if (bytes === 0) return '0 bytes';

  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const value = bytes / 1024 ** i;
  const resolvedDecimals =
    decimals ?? (i === 0 || Number.isInteger(value) ? 0 : 1);

  return `${value.toFixed(resolvedDecimals)} ${
    sizeType === 'accurate'
      ? (accurateSizes[i] ?? 'bytes')
      : (sizes[i] ?? 'bytes')
  }`;
}
