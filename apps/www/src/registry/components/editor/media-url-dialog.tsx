'use client';

import {
  type Anchor,
  PLUGINS,
  type Range,
  childrenGet,
  focusEditor,
  getEditableElement,
  selectionGet,
  selectionSet,
  editOnlyFacet,
  pluginStoreFacet,
  provide,
  slotFacet,
  getPluginViewStore,
  hasPlugin,
} from 'platejs';
import {
  audioInsert,
  audioNormalizeUrl,
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
  fileInsert,
  fileNormalizeUrl,
  imageInsert,
  imageNormalizeUrl,
  mediaEmbedInsert,
  mediaEmbedNormalizeUrl,
  videoInsert,
  videoNormalizeUrl,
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
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
] as const;

const MEDIA_NORMALIZE_URL: Readonly<Record<string, typeof audioNormalizeUrl>> =
  {
    [PLUGINS.audio]: audioNormalizeUrl,
    [PLUGINS.file]: fileNormalizeUrl,
    [PLUGINS.image]: imageNormalizeUrl,
    [PLUGINS.mediaEmbed]: mediaEmbedNormalizeUrl,
    [PLUGINS.video]: videoNormalizeUrl,
  };

const MEDIA_INSERT: Readonly<Record<string, typeof audioInsert>> = {
  [PLUGINS.audio]: audioInsert,
  [PLUGINS.file]: fileInsert,
  [PLUGINS.image]: imageInsert,
  [PLUGINS.mediaEmbed]: mediaEmbedInsert,
  [PLUGINS.video]: videoInsert,
};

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
export const getMediaUrlTitle = (plugin: MediaUrlTarget['key']) =>
  MEDIA_URL_TITLES[plugin] ?? 'Insert via URL';

type MediaUrlRequest = {
  /** The selection the request opened from, mapped through later edits. */
  anchor: Anchor<Range> | null;
  /** The Editable that opened the request; only its dialog mounts. */
  host: HTMLElement | null;
  options: MediaUrlOptions;
  plugin: MediaUrlTarget['key'];
};

const captureSelection = (editor: Editor) => {
  const selection = selectionGet(editor);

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
    plugin: MediaUrlTarget['key'];
    url: string;
  }
) => {
  const target = MEDIA_URL_PLUGINS.find(({ key }) => key === plugin);

  if (!target) return false;
  const trimmed = url.trim();
  const normalizeUrl = MEDIA_NORMALIZE_URL[target.key];
  const insertMedia = MEDIA_INSERT[target.key];

  if (!hasPlugin(editor, target) || editor.state.readOnly) return false;
  if (!trimmed || !normalizeUrl?.(editor, trimmed)) {
    toast.error('Invalid URL');

    return false;
  }

  const range = anchor?.resolve();

  if (range) {
    editor.update((tx) => {
      selectionSet(tx, range);
    });
  }

  const append = !range && !selectionGet(editor);
  const insertOptions = append
    ? (() => {
        const atOptions = { ...options };
        delete atOptions.replaceEmpty;
        return { ...atOptions, at: [childrenGet(editor).length] };
      })()
    : options;

  if (
    (append &&
      !editor.state.schema.canInsert('root', target.key, editor.state.root)) ||
    !insertMedia?.(editor, { url: trimmed }, insertOptions)
  ) {
    toast.error('This media cannot be inserted here.');

    return false;
  }

  return true;
};

/** Closes the media URL dialog in `editor`'s active view without inserting. */
export function closeMediaUrlDialog(editor: Editor): void {
  if (!hasPlugin(editor, MediaUrlPlugin)) return;
  getPluginViewStore(editor, MediaUrlPlugin).get('request')?.anchor?.release();
  getPluginViewStore(editor, MediaUrlPlugin).set({ request: null });
}

/**
 * Opens the media URL dialog for `plugin` in `editor`'s active view.
 */
export function openMediaUrlDialog(
  editor: Editor,
  plugin: MediaUrlTarget,
  options: MediaUrlOptions = {}
): boolean {
  if (editor.state.readOnly) return false;
  if (!hasPlugin(editor, MediaUrlPlugin)) return false;

  closeMediaUrlDialog(editor);
  getPluginViewStore(editor, MediaUrlPlugin).set({
    request: {
      anchor: captureSelection(editor),
      host: getEditableElement(editor),
      options,
      plugin: plugin.key,
    },
  });

  return true;
}

/** Inserts `url` for the open media URL dialog request. */
export function submitMediaUrlDialog(editor: Editor, url: string): boolean {
  if (!hasPlugin(editor, MediaUrlPlugin)) return false;
  const request = getPluginViewStore(editor, MediaUrlPlugin).get('request');

  if (!request || !insertMediaUrl(editor, { ...request, url })) {
    return false;
  }

  closeMediaUrlDialog(editor);

  return true;
}

/**
 * Opens one URL dialog per view, mounted next to the Editable that asked for
 * it, and inserts the accepted URL where the selection was when it opened or at
 * the end of the active root when unfocused.
 */
export const MediaUrlPlugin = definePlugin({
  key: 'mediaUrl',
  build() {
    return [
      provide(editOnlyFacet, { key: 'mediaUrl', policy: true }),
      provide(pluginStoreFacet, {
        key: 'mediaUrl',
        initialViewState: (): { request: MediaUrlRequest | null } => ({
          request: null,
        }),
      }),
      provide(slotFacet, {
        component: MediaUrlDialog,
        name: 'afterEditable',
        pluginKey: 'mediaUrl',
      }),
    ];
  },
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
  // A request whose Editable unmounts can never show, so drop its anchor.
  React.useEffect(() => {
    const mounted = editableRef.current;

    return () => {
      if (
        mounted !== null &&
        hasPlugin(editor, MediaUrlPlugin) &&
        getPluginViewStore(editor, MediaUrlPlugin).get('request')?.host ===
          mounted
      ) {
        closeMediaUrlDialog(editor);
      }
    };
  }, [editableRef, editor]);

  return (
    <MediaUrlAlertDialog
      onOpenChange={(value) => {
        if (!value) closeMediaUrlDialog(editor);
      }}
      onSubmit={(url) => submitMediaUrlDialog(editor, url)}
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
    plugin: MediaUrlTarget['key'];
  } | null>(null);

  return {
    open: (plugin: MediaUrlTarget, options: MediaUrlOptions = {}) => {
      if (!editor.state.readOnly) {
        setRequest({ options, plugin: plugin.key });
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

      if (!editor.state.readOnly) focusEditor(editor);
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
          className="absolute top-1/2 block -translate-y-1/2 cursor-text px-1 text-sm text-muted-foreground transition-[top,font-size,color] has-[+input:not(:placeholder-shown)]:pointer-events-none has-[+input:not(:placeholder-shown)]:top-0 has-[+input:not(:placeholder-shown)]:cursor-default has-[+input:not(:placeholder-shown)]:text-xs has-[+input:not(:placeholder-shown)]:font-medium has-[+input:not(:placeholder-shown)]:text-foreground"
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
