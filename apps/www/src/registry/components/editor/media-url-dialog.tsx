'use client';

import { type Anchor, PLUGINS, type Range } from 'platejs';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  BaseVideoPlugin,
} from 'platejs/media';
import {
  type EditableSiblingProps,
  type Editor,
  definePlugin,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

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

const MEDIA_URL_PLUGINS = [
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  BaseVideoPlugin,
] as const;

/** A media plugin the URL dialog can insert. */
export type MediaUrlTarget = (typeof MEDIA_URL_PLUGINS)[number];

/** Where the accepted media lands, relative to the selection at open. */
export type MediaUrlOptions = {
  /** Replace the selection's block when it is an empty paragraph. */
  replaceEmpty?: boolean;
  /** Select the inserted media. */
  select?: boolean;
};

const MEDIA_URL_TITLES: Record<string, string> = {
  [PLUGINS.audio]: 'Insert Audio',
  [PLUGINS.file]: 'Insert File',
  [PLUGINS.image]: 'Insert Image',
  [PLUGINS.mediaEmbed]: 'Insert Embed',
  [PLUGINS.video]: 'Insert Video',
};

/** The dialog title for inserting a plugin's media by URL. */
export const getMediaUrlTitle = (plugin: MediaUrlTarget['name']) =>
  MEDIA_URL_TITLES[plugin] ?? 'Insert via URL';

type MediaUrlRequest = {
  /** The selection the request opened from, mapped through later edits. */
  anchor: Anchor<Range> | null;
  /** The Editable that opened the request; only its dialog mounts. */
  host: HTMLElement | null;
  options: MediaUrlOptions;
  plugin: MediaUrlTarget['name'];
};

const captureSelection = (editor: Editor) => {
  const selection = editor.read.selection();

  return selection
    ? editor.anchor(selection, { association: 'inward', deletion: 'nearest' })
    : null;
};

/**
 * Validates `url` for `plugin`, inserts it at the selection `anchor` held (or
 * at the end of the active root when there is no selection), and reports a
 * refusal. Returns whether the media was inserted.
 */
const insertMediaUrl = (
  editor: Editor,
  {
    anchor,
    options,
    plugin,
    url,
  }: {
    anchor: Anchor<Range> | null;
    options: MediaUrlOptions;
    plugin: MediaUrlTarget['name'];
    url: string;
  }
) => {
  const target = MEDIA_URL_PLUGINS.find(({ name }) => name === plugin);

  if (!target) return false;

  const media = editor.plugin(target);
  const trimmed = url.trim();

  if (!media.installed || editor.read.view.isReadOnly()) return false;
  if (!trimmed || !media.api.normalizeUrl(trimmed)) {
    toast.error('Invalid URL');

    return false;
  }

  const range = anchor?.resolve();

  if (range) editor.update.selection.set(range);

  const { replaceEmpty: _replaceEmpty, ...atOptions } = options;
  const append = !range && !editor.read.selection();
  const insertOptions = append
    ? { ...atOptions, at: [editor.read.children().length] }
    : options;

  if (
    (append &&
      !editor.read.schema.canInsert(
        'root',
        target.name,
        editor.read.view.root()
      )) ||
    !media.update.insert({ url: trimmed }, insertOptions)
  ) {
    toast.error('This media cannot be inserted here.');

    return false;
  }

  return true;
};

/**
 * Opens one URL dialog per view, mounted next to the Editable that asked for
 * it, and inserts the accepted URL where the selection was when it opened or at
 * the end of the active root when unfocused.
 */
export const MediaUrlPlugin = definePlugin('mediaUrl', {
  editOnly: true,
  initialViewState: (): { request: MediaUrlRequest | null } => ({
    request: null,
  }),
  api: ({ editor, viewStore }) => {
    const settle = () => {
      viewStore.get('request')?.anchor?.release();
      viewStore.set({ request: null });
    };

    return {
      /** Closes the dialog without inserting. */
      close: settle,
      /**
       * Opens the dialog for `plugin`. Accept inserts with `options`, such as
       * `{ select: true }`, at the selection held from this call or at the end
       * of the active root when unfocused.
       */
      open: (plugin: MediaUrlTarget, options: MediaUrlOptions = {}) => {
        if (editor.read.view.isReadOnly()) return false;

        settle();
        viewStore.set({
          request: {
            anchor: captureSelection(editor),
            host: editor.api.dom.editable(),
            options,
            plugin: plugin.name,
          },
        });

        return true;
      },
      /** Inserts `url` for the open request. Keeps it open on a refusal. */
      submit: (url: string) => {
        const request = viewStore.get('request');

        if (!request || !insertMediaUrl(editor, { ...request, url })) {
          return false;
        }

        settle();

        return true;
      },
    };
  },
  slots: { afterEditable: MediaUrlDialog },
});

export function MediaUrlDialog({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const request = useViewStore(MediaUrlPlugin, 'request');
  // Each Editable of the view mounts this slot; only the one that opened the
  // request shows the dialog.
  const open = useViewStore(
    MediaUrlPlugin,
    (state) =>
      state.request?.host != null && editableRef.current === state.request.host
  );
  const { api } = editor.plugin(MediaUrlPlugin);
  // A request whose Editable unmounts can never show, so drop its anchor.
  React.useEffect(() => {
    const mounted = editableRef.current;

    return () => {
      const current = editor.plugin(MediaUrlPlugin);

      if (
        mounted !== null &&
        current.installed &&
        current.viewStore.get('request')?.host === mounted
      ) {
        current.api.close();
      }
    };
  }, [editableRef, editor]);

  return (
    <MediaUrlAlertDialog
      onOpenChange={(value) => {
        if (!value) api.close();
      }}
      onSubmit={api.submit}
      open={open}
      title={request ? getMediaUrlTitle(request.plugin) : ''}
    />
  );
}

/**
 * State for a URL dialog that a toolbar owns, for an editor without
 * `MediaUrlPlugin`. Accept inserts at the editor's selection or at the end of
 * the active root when unfocused.
 */
export function useLocalMediaUrlDialog() {
  const editor = useEditor();
  const [request, setRequest] = React.useState<{
    options: MediaUrlOptions;
    plugin: MediaUrlTarget['name'];
  } | null>(null);

  return {
    open: (plugin: MediaUrlTarget, options: MediaUrlOptions = {}) => {
      if (!editor.read.view.isReadOnly()) {
        setRequest({ options, plugin: plugin.name });
      }
    },
    props: {
      onOpenChange: (value: boolean) => {
        if (!value) setRequest(null);
      },
      onSubmit: (url: string) =>
        request !== null &&
        insertMediaUrl(editor, { ...request, anchor: null, url }),
      open: request !== null,
      title: request ? getMediaUrlTitle(request.plugin) : '',
    },
  };
}

/**
 * The URL dialog. `onSubmit` returns whether it inserted; the dialog stays
 * open when it did not. Closing gives focus back to the editor.
 */
export function MediaUrlAlertDialog({
  onOpenChange,
  onSubmit,
  open,
  title,
}: {
  onOpenChange: (open: boolean) => void;
  onSubmit: (url: string) => boolean;
  open: boolean;
  title: string;
}) {
  const editor = useEditor();
  const restoreFocusRef = React.useRef(false);

  const handleOpenChange = (value: boolean) => {
    restoreFocusRef.current = !value;
    onOpenChange(value);
  };

  const restoreEditorFocus = React.useCallback(() => {
    if (!restoreFocusRef.current) return;

    queueMicrotask(() => {
      if (!restoreFocusRef.current) return;

      restoreFocusRef.current = false;

      if (!editor.read.view.isReadOnly()) editor.api.dom.focus();
    });
  }, [editor]);

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="gap-6">
        <MediaUrlDialogContent
          onCloseUnmount={restoreEditorFocus}
          onSubmit={(url) => {
            if (onSubmit(url)) handleOpenChange(false);
          }}
          title={title}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function MediaUrlDialogContent({
  onCloseUnmount,
  onSubmit,
  title,
}: {
  onCloseUnmount: () => void;
  onSubmit: (url: string) => void;
  title: string;
}) {
  const [url, setUrl] = React.useState('');
  const urlInputId = React.useId();

  React.useEffect(() => onCloseUnmount, [onCloseUnmount]);

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
      </AlertDialogHeader>

      <AlertDialogDescription className="relative w-full focus-within:[&>label]:pointer-events-none focus-within:[&>label]:top-0 focus-within:[&>label]:cursor-default focus-within:[&>label]:text-xs focus-within:[&>label]:font-medium focus-within:[&>label]:text-foreground">
        <label
          className="absolute top-1/2 block -translate-y-1/2 cursor-text px-1 text-sm text-muted-foreground/70 transition-[top,font-size,color] has-[+input:not(:placeholder-shown)]:pointer-events-none has-[+input:not(:placeholder-shown)]:top-0 has-[+input:not(:placeholder-shown)]:cursor-default has-[+input:not(:placeholder-shown)]:text-xs has-[+input:not(:placeholder-shown)]:font-medium has-[+input:not(:placeholder-shown)]:text-foreground"
          htmlFor={urlInputId}
        >
          <span className="inline-flex bg-background px-2">URL</span>
        </label>
        <Input
          id={urlInputId}
          className="w-full"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSubmit(url);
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
            onSubmit(url);
          }}
        >
          Accept
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
