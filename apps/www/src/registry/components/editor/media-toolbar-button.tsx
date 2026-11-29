'use client';

import {
  AudioLinesIcon,
  FileUpIcon,
  FilmIcon,
  ImageIcon,
  LinkIcon,
} from 'lucide-react';
import { PLUGINS, isUrl } from 'platejs';
import type {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseVideoPlugin,
} from 'platejs/media';
import { useEditor, usePluginStore } from 'platejs/react';
import type { UploadKind } from 'platejs/upload';
import { UploadPlugin } from 'platejs/upload/react';
import * as React from 'react';
import { toast } from 'sonner';
import { useFilePicker } from 'use-file-picker';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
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

const MEDIA_CONFIG: Record<
  string,
  {
    icon: React.ReactNode;
    kind: UploadKind;
    title: string;
    tooltip: string;
  }
> = {
  [PLUGINS.audio]: {
    icon: <AudioLinesIcon className="size-4" />,
    kind: 'audio',
    title: 'Insert Audio',
    tooltip: 'Audio',
  },
  [PLUGINS.file]: {
    icon: <FileUpIcon className="size-4" />,
    kind: 'file',
    title: 'Insert File',
    tooltip: 'File',
  },
  [PLUGINS.image]: {
    icon: <ImageIcon className="size-4" />,
    kind: 'image',
    title: 'Insert Image',
    tooltip: 'Image',
  },
  [PLUGINS.video]: {
    icon: <FilmIcon className="size-4" />,
    kind: 'video',
    title: 'Insert Video',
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

type MediaPlugin =
  | typeof BaseAudioPlugin
  | typeof BaseFilePlugin
  | typeof BaseImagePlugin
  | typeof BaseVideoPlugin;

export function MediaToolbarButton({ plugin }: { plugin: MediaPlugin }) {
  const editor = useEditor();
  const uploadInstalled = editor.plugin(UploadPlugin).installed;

  if (uploadInstalled) {
    return <UploadEnabledMediaToolbarButton plugin={plugin} />;
  }

  return <MediaToolbarButtonView accept={null} plugin={plugin} />;
}

function UploadEnabledMediaToolbarButton({ plugin }: { plugin: MediaPlugin }) {
  const { kind } = MEDIA_CONFIG[plugin.name];
  const accept = usePluginStore(UploadPlugin, 'accept', kind);

  return <MediaToolbarButtonView accept={accept} plugin={plugin} />;
}

function MediaToolbarButtonView({
  accept,
  plugin,
}: {
  accept: readonly string[] | null;
  plugin: MediaPlugin;
}) {
  const pluginName = plugin.name;
  const currentConfig = MEDIA_CONFIG[pluginName];

  const editor = useEditor();
  const canUpload = accept !== null;
  const [open, setOpen] = React.useState(false);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const restoreFocusRef = React.useRef(false);

  const handleDialogOpenChange = React.useCallback((value: boolean) => {
    restoreFocusRef.current = !value;
    setDialogOpen(value);
  }, []);

  const restoreEditorFocus = React.useCallback(() => {
    if (!restoreFocusRef.current) return;

    queueMicrotask(() => {
      if (!restoreFocusRef.current) return;

      restoreFocusRef.current = false;
      editor.api.dom.focus();
    });
  }, [editor]);

  const { openFilePicker } = useFilePicker({
    accept: toPickerAccept(accept),
    multiple: true,
    readFilesContent: false,
    onFilesSelected: ({ plainFiles: updatedFiles }) => {
      const upload = editor.plugin(UploadPlugin);
      if (!upload.installed) return;

      upload.update.submit(updatedFiles, { kind: currentConfig.kind });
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
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
            }
          }}
        >
          {currentConfig.icon}
        </ToolbarSplitButtonPrimary>

        <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
          <DropdownMenuTrigger>
            <ToolbarSplitButtonSecondary
              aria-label={`${currentConfig.tooltip} options`}
            />
          </DropdownMenuTrigger>

          <DropdownMenuContent
            onClick={(e) => {
              e.stopPropagation();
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
                onSelect={() => {
                  handleDialogOpenChange(true);
                }}
              >
                <LinkIcon />
                Insert via URL
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ToolbarSplitButton>

      <AlertDialog open={dialogOpen} onOpenChange={handleDialogOpenChange}>
        <AlertDialogContent className="gap-6">
          <MediaUrlDialogContent
            currentConfig={currentConfig}
            onCloseUnmount={restoreEditorFocus}
            plugin={plugin}
            setOpen={handleDialogOpenChange}
          />
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function MediaUrlDialogContent({
  currentConfig,
  onCloseUnmount,
  plugin,
  setOpen,
}: {
  currentConfig: (typeof MEDIA_CONFIG)[string];
  onCloseUnmount: () => void;
  plugin: MediaPlugin;
  setOpen: (value: boolean) => void;
}) {
  const editor = useEditor();
  const [url, setUrl] = React.useState('');

  React.useEffect(() => onCloseUnmount, [onCloseUnmount]);

  const embedMedia = React.useCallback(() => {
    if (!isUrl(url)) return toast.error('Invalid URL');

    setOpen(false);
    const input = {
      name: plugin.name === PLUGINS.file ? url.split('/').pop() : undefined,
      url,
    };

    editor.plugin(plugin).update.insert(input);

    return undefined;
  }, [url, editor, plugin, setOpen]);

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{currentConfig.title}</AlertDialogTitle>
      </AlertDialogHeader>

      <AlertDialogDescription className="relative w-full focus-within:[&>label]:pointer-events-none focus-within:[&>label]:top-0 focus-within:[&>label]:cursor-default focus-within:[&>label]:text-xs focus-within:[&>label]:font-medium focus-within:[&>label]:text-foreground">
        <label
          className="absolute top-1/2 block -translate-y-1/2 cursor-text px-1 text-sm text-muted-foreground/70 transition-[top,font-size,color] has-[+input:not(:placeholder-shown)]:pointer-events-none has-[+input:not(:placeholder-shown)]:top-0 has-[+input:not(:placeholder-shown)]:cursor-default has-[+input:not(:placeholder-shown)]:text-xs has-[+input:not(:placeholder-shown)]:font-medium has-[+input:not(:placeholder-shown)]:text-foreground"
          htmlFor="url"
        >
          <span className="inline-flex bg-background px-2">URL</span>
        </label>
        <Input
          id="url"
          className="w-full"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              embedMedia();
            }
          }}
          placeholder=""
          type="url"
          autoFocus
        />
      </AlertDialogDescription>

      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          onClick={(e) => {
            e.preventDefault();
            embedMedia();
          }}
        >
          Accept
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
