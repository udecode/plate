'use client';

import {
  AudioLinesIcon,
  FileUpIcon,
  FilmIcon,
  ImageIcon,
  LinkIcon,
} from 'lucide-react';
import { hasPlugin, PLUGINS } from 'platejs';
import { focusEditor } from 'platejs/dom';
import type { AudioPlugin } from 'platejs/media';
import { useEditor, useEditorReadOnly, usePluginStore } from 'platejs/react';
import { type UploadKind, UploadPlugin, uploadSubmit } from 'platejs/upload';
import * as React from 'react';
import { useFilePicker } from 'use-file-picker';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarSplitButton,
  ToolbarSplitButtonPrimary,
  ToolbarSplitButtonSecondary,
} from '@/registry/components/editor/toolbar';

import {
  MediaUrlAlertDialog,
  MediaUrlPlugin,
  openMediaUrlDialog,
  useLocalMediaUrlDialog,
} from './media-url-dialog';

const MEDIA_CONFIG: Record<
  string,
  {
    icon: React.ReactNode;
    kind: UploadKind;
    tooltip: string;
  }
> = {
  [PLUGINS.audio]: {
    icon: <AudioLinesIcon className="size-4" />,
    kind: 'audio',
    tooltip: 'Audio',
  },
  [PLUGINS.file]: {
    icon: <FileUpIcon className="size-4" />,
    kind: 'file',
    tooltip: 'File',
  },
  [PLUGINS.image]: {
    icon: <ImageIcon className="size-4" />,
    kind: 'image',
    tooltip: 'Image',
  },
  [PLUGINS.video]: {
    icon: <FilmIcon className="size-4" />,
    kind: 'video',
    tooltip: 'Video',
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

type MediaPlugin = typeof AudioPlugin;

export function MediaToolbarButton({ plugin }: { plugin: MediaPlugin }) {
  const editor = useEditor();

  if (!hasPlugin(editor, plugin)) return null;

  const uploadInstalled = hasPlugin(editor, UploadPlugin);

  if (uploadInstalled) {
    return <UploadEnabledMediaToolbarButton plugin={plugin} />;
  }

  return <MediaToolbarButtonView accept={null} plugin={plugin} />;
}

function UploadEnabledMediaToolbarButton({ plugin }: { plugin: MediaPlugin }) {
  const { kind } = MEDIA_CONFIG[plugin.key];
  const accept = usePluginStore(UploadPlugin, (state) => {
    if (typeof state.accept === 'function') {
      return state.accept(kind);
    }
    const acceptMap = state.accept as
      | Readonly<Record<string, readonly string[]>>
      | undefined;
    return acceptMap?.[kind] ?? null;
  });

  return <MediaToolbarButtonView accept={accept} plugin={plugin} />;
}

function MediaToolbarButtonView({
  accept,
  plugin,
}: {
  accept: readonly string[] | null;
  plugin: MediaPlugin;
}) {
  const pluginName = plugin.key;
  const currentConfig = MEDIA_CONFIG[pluginName];

  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const canUpload = !readOnly && accept !== null;
  const [open, setOpen] = React.useState(false);
  const mediaUrlInstalled = hasPlugin(editor, MediaUrlPlugin);
  const localUrlDialog = useLocalMediaUrlDialog();

  const { openFilePicker } = useFilePicker({
    accept: toPickerAccept(accept),
    multiple: true,
    readFilesContent: false,
    onFilesSelected: ({ plainFiles: updatedFiles }) => {
      if (!updatedFiles) return;
      if (!hasPlugin(editor, UploadPlugin)) return;

      uploadSubmit(editor, updatedFiles, { kind: currentConfig.kind });
    },
  });

  return (
    <>
      <ToolbarSplitButton pressed={open}>
        <ToolbarSplitButtonPrimary
          aria-label={currentConfig.tooltip}
          disabled={!canUpload}
          onClick={() => {
            if (!canUpload) return;

            openFilePicker();
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !readOnly) {
              e.preventDefault();
              setOpen(true);
            }
          }}
        >
          {currentConfig.icon}
        </ToolbarSplitButtonPrimary>

        <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
          <DropdownMenuTrigger disabled={readOnly}>
            <ToolbarSplitButtonSecondary
              aria-label={`${currentConfig.tooltip} options`}
              disabled={readOnly}
            />
          </DropdownMenuTrigger>

          <DropdownMenuContent
            onClick={(e) => {
              e.stopPropagation();
            }}
            onFinalFocus={(event) => {
              event.preventDefault();
              focusEditor(editor);
            }}
            align="start"
            alignOffset={-32}
          >
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={!canUpload}
                onSelect={() => {
                  if (!canUpload) return;

                  openFilePicker();
                }}
              >
                {currentConfig.icon}
                Upload from computer
              </DropdownMenuItem>
              <DropdownMenuItem
                finalFocus={false}
                onSelect={() => {
                  if (hasPlugin(editor, MediaUrlPlugin)) {
                    openMediaUrlDialog(editor, plugin);
                  } else {
                    localUrlDialog.open(plugin);
                  }
                }}
              >
                <LinkIcon />
                Insert via URL
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ToolbarSplitButton>

      {mediaUrlInstalled ? null : (
        <MediaUrlAlertDialog {...localUrlDialog.props} />
      )}
    </>
  );
}
