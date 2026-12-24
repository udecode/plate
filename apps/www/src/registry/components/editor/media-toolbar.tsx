'use client';

import { Link, Trash2Icon } from 'lucide-react';
import {
  type ElementNode,
  type NodeKey,
  PLUGINS,
  isNodeSelection,
  focusEditor,
  nodesGet,
  resolveDOMNode,
  selectionGet,
  RemoveNodes,
} from 'platejs';
import { useIsLocked } from 'platejs/lock/react';
import {
  audioSetUrl,
  fileSetUrl,
  imageSetUrl,
  mediaEmbedSetUrl,
  type MediaPlugin,
  videoSetUrl,
} from 'platejs/media';
import { type Editor, useEditor, useElement, usePath } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { useFloatingToolbarVisibility } from '@/registry/components/editor/toolbar-overlay';

import { CaptionButton } from './caption';

const LINK_PLACEHOLDERS: Record<string, string> = {
  [PLUGINS.audio]: 'Paste the audio link...',
  [PLUGINS.file]: 'Paste the file link...',
  [PLUGINS.image]: 'Paste the image link...',
  [PLUGINS.mediaEmbed]: 'Paste the embed link...',
  [PLUGINS.video]: 'Paste the video link...',
};

const MEDIA_SET_URL: Readonly<Record<string, typeof audioSetUrl>> = {
  [PLUGINS.audio]: audioSetUrl,
  [PLUGINS.file]: fileSetUrl,
  [PLUGINS.image]: imageSetUrl,
  [PLUGINS.mediaEmbed]: mediaEmbedSetUrl,
  [PLUGINS.video]: videoSetUrl,
};

function MediaToolbarContent({
  actions,
  footer,
  inlineEdit,
  onPreview,
  override,
  plugin,
}: {
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  inlineEdit?: {
    ariaLabel: string;
    icon: React.ReactNode;
    label: string;
    onSave: (value: string) => boolean | void;
    placeholder: string;
    value: string;
  };
  onPreview?: () => void;
  override?: React.ReactNode;
  plugin: MediaPlugin;
}) {
  const editor = useEditor();
  const element = useElement(plugin);
  const [editing, setEditing] = React.useState<'inline' | 'link' | null>(null);
  const [value, setValue] = React.useState('');
  const initialLink =
    'sourceUrl' in element && typeof element.sourceUrl === 'string'
      ? element.sourceUrl
      : element.url;
  const reset = () => {
    setValue('');
    setEditing(null);
    focusEditor(editor);
  };
  const save = () => {
    if (editing === 'inline' && inlineEdit) {
      if (inlineEdit.onSave(value) === false) return;
    } else if (
      value !== initialLink &&
      !(
        MEDIA_SET_URL[plugin.key]?.(editor, {
          element,
          url: value,
        }) ?? false
      )
    ) {
      toast.error('Invalid URL');

      return;
    }

    reset();
  };

  if (override) {
    return <>{override}</>;
  }

  if (editing === 'link' || (editing === 'inline' && inlineEdit)) {
    const isInline = editing === 'inline' && inlineEdit;

    return (
      <div className="flex w-[min(330px,calc(100vw-24px))] flex-col">
        <div className="flex items-center">
          <div className="flex items-center ps-2 pe-1 text-muted-foreground">
            {isInline ? inlineEdit.icon : <Link className="size-4" />}
          </div>

          <Input
            aria-label={isInline ? inlineEdit.ariaLabel : 'Link'}
            className="h-7 border-none bg-transparent px-1.5 py-1 focus-visible:ring-transparent"
            value={value}
            placeholder={
              isInline
                ? inlineEdit.placeholder
                : (LINK_PLACEHOLDERS[plugin.key] ?? 'Paste the link...')
            }
            onChange={(event) => {
              setValue(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                // native-override: Commit inline URL or field edit instead of submitting or inserting a newline.
                event.preventDefault();
                save();
              }
              if (event.key === 'Escape') reset();
            }}
            autoFocus
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-y-1">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setValue(initialLink);
            setEditing('link');
          }}
        >
          Edit link
        </Button>

        {inlineEdit && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setValue(inlineEdit.value);
              setEditing('inline');
            }}
          >
            {inlineEdit.label}
          </Button>
        )}

        {actions}

        {onPreview && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onPreview}
            onMouseDown={(event) => {
              // native-override: Keep the media block selected while opening preview.
              event.preventDefault();
            }}
          >
            Preview
          </Button>
        )}

        <CaptionButton size="sm" variant="ghost">
          Caption
        </CaptionButton>

        <Separator orientation="vertical" className="mx-1 h-6" />

        <Button
          aria-label="Delete"
          size="sm"
          variant="ghost"
          onClick={() => {
            editor.update((tx) => {
              tx.run(RemoveNodes, { options: { at: element } });
            });
            focusEditor(editor);
          }}
          onMouseDown={(event) => {
            // native-override: Keep the media block selected until removal runs on click.
            event.preventDefault();
          }}
        >
          <Trash2Icon />
        </Button>
      </div>

      {footer}
    </div>
  );
}

type ObjectSelectionHub = {
  listeners: Map<NodeKey, Set<() => void>>;
  selectedKeys: Set<NodeKey>;
  stopCommit: (() => void) | null;
};

const objectSelectionHubs = new WeakMap<Editor, ObjectSelectionHub>();
const EMPTY_KEY_SET: ReadonlySet<NodeKey> = new Set();

function readObjectSelectedKeys(editor: Editor): ReadonlySet<NodeKey> {
  const selection = selectionGet(editor);

  if (
    !selection ||
    !isNodeSelection(selection) ||
    selection.mode !== 'object'
  ) {
    return EMPTY_KEY_SET;
  }

  const keys = new Set<NodeKey>();

  for (const path of selection.paths) {
    const key = editor.key(path);
    if (key) keys.add(key);
  }

  return keys;
}

function getObjectSelectionHub(editor: Editor): ObjectSelectionHub {
  let hub = objectSelectionHubs.get(editor);

  if (!hub) {
    hub = {
      listeners: new Map(),
      selectedKeys: new Set(readObjectSelectedKeys(editor)),
      stopCommit: null,
    };
    objectSelectionHubs.set(editor, hub);
  }

  return hub;
}

/** O(1) editor-level object-selection subscription shared by all mounted media blocks. */
export function useObjectSelected(element: ElementNode, skip = false): boolean {
  const editor = useEditor();

  const subscribe = React.useCallback(
    (listener: () => void) => {
      if (skip) return () => {};

      const entry = nodesGet(editor, element);
      const key = entry ? editor.key(entry[0]) : null;

      if (!key) return () => {};

      const hub = getObjectSelectionHub(editor);
      let keyListeners = hub.listeners.get(key);

      if (!keyListeners) {
        keyListeners = new Set();
        hub.listeners.set(key, keyListeners);
      }

      keyListeners.add(listener);

      if (!hub.stopCommit) {
        hub.selectedKeys = new Set(readObjectSelectedKeys(editor));
        hub.stopCommit = editor.subscribeCommit(({ changed }) => {
          if (!changed.has('selection') && !changed.has('structure')) return;

          const nextKeys = readObjectSelectedKeys(editor);

          if (hub.selectedKeys.size === 0 && nextKeys.size === 0) return;

          const affected: NodeKey[] = [];

          for (const prevKey of hub.selectedKeys) {
            if (!nextKeys.has(prevKey)) affected.push(prevKey);
          }

          for (const nextKey of nextKeys) {
            if (!hub.selectedKeys.has(nextKey)) affected.push(nextKey);
          }

          hub.selectedKeys =
            nextKeys.size === 0 ? new Set() : new Set(nextKeys);

          for (const affectedKey of affected) {
            const set = hub.listeners.get(affectedKey);
            if (!set) continue;
            for (const notify of set) notify();
          }
        });
      }

      return () => {
        const set = hub.listeners.get(key);
        if (set) {
          set.delete(listener);
          if (set.size === 0) hub.listeners.delete(key);
        }

        if (hub.listeners.size === 0 && hub.stopCommit) {
          hub.stopCommit();
          hub.stopCommit = null;
        }
      };
    },
    [editor, element, skip]
  );

  const getSnapshot = React.useCallback(() => {
    if (skip) return false;

    const entry = nodesGet(editor, element);
    const key = entry ? editor.key(entry[0]) : null;

    if (!key) return false;

    const hub = objectSelectionHubs.get(editor);

    if (hub?.stopCommit) return hub.selectedKeys.has(key);

    return readObjectSelectedKeys(editor).has(key);
  }, [editor, element, skip]);

  return React.useSyncExternalStore(subscribe, getSnapshot, () => false);
}

type MediaToolbarProps = {
  actions?: React.ReactNode;
  children: React.ReactElement;
  disabled?: boolean;
  footer?: React.ReactNode;
  inlineEdit?: {
    ariaLabel: string;
    icon: React.ReactNode;
    label: string;
    onSave: (value: string) => boolean | void;
    placeholder: string;
    value: string;
  };
  keepOpen?: boolean;
  onPreview?: () => void;
  override?: React.ReactNode;
  plugin: MediaPlugin;
  /** `top` keeps the toolbar off the block below a short media node. */
  placement?: 'bottom' | 'top';
  selected?: boolean;
};

function ActiveMediaToolbar({
  actions,
  element,
  footer,
  inlineEdit,
  keepOpen = false,
  onPreview,
  override,
  placement = 'bottom',
  plugin,
  selected,
}: Omit<MediaToolbarProps, 'children' | 'disabled' | 'selected'> & {
  element: ElementNode;
  selected: boolean;
}) {
  const editor = useEditor();
  const path = usePath();
  const locked = useIsLocked(path);
  // Hold the media bar open while focus sits inside its inline inputs or while
  // an active edit overlay (such as crop handles) keeps it pinned.
  const { barRef: contentRef, open } = useFloatingToolbarVisibility({
    active: selected && !locked,
    focusMode: 'focusedLast',
    holdOnBarFocusWhenYielded: true,
    holdOpen: keepOpen,
  });
  const anchor = open ? resolveDOMNode(editor, element) : null;

  return (
    <FloatingPopover open={open && anchor !== null} modal={false}>
      <FloatingPopoverAnchor element={anchor} />

      <FloatingPopoverContent
        ref={contentRef}
        align={placement === 'bottom' ? 'center' : 'end'}
        className="w-auto max-w-[calc(100vw-16px)] p-1 print:hidden"
        repositionKey={element}
        side={placement}
        onInitialFocus={(e) => {
          // native-override: Keep editor focus when the media toolbar opens.
          e.preventDefault();
        }}
      >
        {open ? (
          <MediaToolbarContent
            actions={actions}
            footer={footer}
            inlineEdit={inlineEdit}
            onPreview={onPreview}
            override={override}
            plugin={plugin}
          />
        ) : null}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

export function MediaToolbar({
  actions,
  children,
  disabled = false,
  footer,
  inlineEdit,
  keepOpen = false,
  onPreview,
  override,
  placement = 'bottom',
  plugin,
  selected,
}: MediaToolbarProps) {
  const element = useElement(plugin);
  const objectSelected = useObjectSelected(element, selected !== undefined);
  const isSelected = selected ?? objectSelected;

  return (
    <>
      {children}
      {(isSelected || keepOpen) && !disabled ? (
        <ActiveMediaToolbar
          actions={actions}
          element={element}
          footer={footer}
          inlineEdit={inlineEdit}
          keepOpen={keepOpen}
          onPreview={onPreview}
          override={override}
          placement={placement}
          plugin={plugin}
          selected={isSelected}
        />
      ) : null}
    </>
  );
}
