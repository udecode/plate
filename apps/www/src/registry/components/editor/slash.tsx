'use client';

import { cn } from 'cn';
import { ImageUpIcon } from 'lucide-react';
import {
  type Anchor,
  blockOf,
  CodeBlockPlugin,
  codeIsActive,
  CodePlugin,
  definePlugin,
  deleteRange,
  ends,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  InsertText,
  isCollapsed,
  marksAt,
  override,
  pluginElementType,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  select,
  selectionOf,
  setMark,
  type Span,
  textOf,
  type Transaction,
} from 'platejs';
import {
  focusEditor as plateFocusEditor,
  mountedOf,
  resolveRangeRect,
} from 'platejs/dom';
import { imageInsert, imageNormalizeUrl, ImagePlugin } from 'platejs/media';
import {
  type Editor,
  type SlotProps,
  slotView,
  useEditor,
  usePluginStore,
  useViewStore,
} from 'platejs/react';
import { UploadPlugin } from 'platejs/upload';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  isEditorPreviewMode,
  useIsEditorPreviewMode,
} from '@/registry/lib/editor-facets';
import { observeResize } from '@/registry/lib/resize-observer';

import { CommandArgumentPopover } from './command-argument-popover';
import { matchParameterizedCommand } from './command-arguments';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';
import { MediaUrlAlertDialog } from './media-url-dialog';
import {
  acceptsUpload,
  getAvailableSlashGroups,
  IMAGE_ITEM,
  type ImageFallback,
  isInside,
  isPlain,
  NO_ITEMS,
  openSlashImageFallback,
  putBlock,
  recordSlashColor,
  runSlashItem,
  SLASH_KEY,
  type SlashItem,
  type SlashMenuItem,
  TURN_INTO,
} from './slash-commands';

export {
  applyToggleHeading,
  getAvailableSlashGroups,
  openSlashImageFallback,
  recordSlashColor,
  runSlashItem,
  type SlashItem,
  type SlashMenuGroup,
  type SlashMenuItem,
} from './slash-commands';

const BLOCKING_MARKS = [
  ...['bold', 'code', 'fontFamily', 'fontSize', 'highlight', 'italic', 'kbd'],
  ...['script', 'strikethrough', 'sub', 'subscript', 'sup', 'superscript'],
  'underline',
];

export const isNotInCode = (editor: Editor) =>
  !isInside(editor, CodeBlockPlugin) &&
  (!hasPlugin(editor, CodePlugin) || !codeIsActive(editor));

/**
 * Whether typing `/` should open the slash menu: not in code, and not while
 * the caret carries a non-color formatting mark, where `/` is usually prose
 * (`and/or`). Color marks stay eligible so colored blocks can recolor or reset
 * via `/red` or `/default`.
 */
export const canTriggerSlash = (editor: Editor) => {
  if (!isNotInCode(editor)) return false;
  const range = rangeOf(selectionOf(editor));
  const marks = range ? marksAt(editor.state, range.anchor) : null;

  return !marks || !BLOCKING_MARKS.some((key) => Boolean(marks[key]));
};

/** Takes a typed command out of the page and puts the caret where it was. */
const takeTyped = (tx: Transaction, anchor: Anchor) => {
  const [range] = tx.state.doc.locate(anchor).pieces;
  if (!range) return false;
  const { from, root } = ends(range);
  if (!isCollapsed(range)) deleteRange(tx, range);
  select(tx, point(from, root));
  return true;
};

type Pending = {
  anchor: Anchor;
  anchorRect: DOMRect;
  inlineArg: string;
  item: SlashMenuItem;
};

export function SlashCombobox(slotProps: SlotProps) {
  const { mounted } = slotProps;
  const editor = useEditor();
  const editableRef = React.useMemo(
    () => ({ current: (mounted?.host as HTMLDivElement | undefined) ?? null }),
    [mounted]
  );
  const [pending, setPending] = React.useState<Pending | null>(null);

  return (
    <>
      <InlineCombobox
        editableRef={editableRef}
        maxQueryLength={200}
        trigger="/"
        triggerQuery={canTriggerSlash}
      >
        <SlashComboboxContent
          onArguments={(chosen, range, inlineArg) =>
            setPending({
              anchor: editor.doc.anchor(range),
              anchorRect:
                resolveRangeRect(editor, range) ??
                mounted?.host.getBoundingClientRect() ??
                new DOMRect(),
              inlineArg,
              item: chosen,
            })
          }
        />
        <SlashQueryHint {...slotProps} />
      </InlineCombobox>

      {pending?.item.arguments ? (
        <CommandArgumentPopover
          anchorRect={pending.anchorRect}
          arguments={pending.item.arguments}
          contextElement={mounted?.host}
          description={pending.item.description}
          inlineArg={pending.inlineArg}
          open={true}
          title={pending.item.label}
          onCancel={() => {
            setPending(null);
            plateFocusEditor(editor);
          }}
          onSubmit={(values) => {
            setPending(null);
            if (!editor.readOnly) {
              editor.updateResult((tx) => {
                const isThere = takeTyped(tx, pending.anchor);
                if (
                  isThere &&
                  !runSlashItem(editor, tx, pending.item, values)
                ) {
                  tx.refuse('slash-refused');
                }
              });
            }
            if (pending.item.focusEditor !== false) plateFocusEditor(editor);
          }}
        />
      ) : null}

      <SlashImageFallbackDialog {...slotProps} />
    </>
  );
}

/** The pill around `/` and the query, with a hint while the query is empty. */
function SlashQueryHint({ mounted }: SlotProps) {
  const editor = useEditor();
  const range = useInlineComboboxMatch()?.range;
  const isEmpty = useInlineComboboxQuery() === '';
  const [style, setStyle] = React.useState<React.CSSProperties | null>(null);
  const host = mounted?.host;

  React.useLayoutEffect(() => {
    const view = host?.ownerDocument.defaultView;
    if (!range || !host || !view) return undefined;

    const measure = () => {
      const rect = resolveRangeRect(editor, range);
      const start = mountedOf(editor)?.view.toDOM(range.anchor)?.[0];
      const element =
        start instanceof view.Element ? start : (start?.parentElement ?? host);
      const { direction, fontFamily, fontSize, fontWeight, letterSpacing } =
        view.getComputedStyle(element);
      setStyle(
        rect && {
          direction: direction === 'rtl' ? 'rtl' : 'ltr',
          fontFamily,
          fontSize,
          fontWeight,
          height: rect.height + 4,
          letterSpacing,
          lineHeight: `${rect.height + 4}px`,
          top: rect.top - 2,
          ...(direction === 'rtl'
            ? { right: view.innerWidth - rect.right - 4 }
            : { left: rect.left - 4 }),
          ...(isEmpty
            ? { paddingInlineEnd: 6, paddingInlineStart: rect.width + 6 }
            : { width: rect.width + 8 }),
        }
      );
      return !!rect;
    };

    // A React block can render the text after this effect, so look again on paint.
    const frame = measure() ? 0 : view.requestAnimationFrame(measure);
    const stopResize = observeResize(host, measure);
    view.addEventListener('scroll', measure, true);
    view.addEventListener('resize', measure);

    return () => {
      view.cancelAnimationFrame(frame);
      stopResize();
      view.removeEventListener('scroll', measure, true);
      view.removeEventListener('resize', measure);
    };
  }, [editor, host, isEmpty, range]);

  return range && host && style
    ? createPortal(
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-40 rounded-md bg-foreground/5 whitespace-nowrap text-muted-foreground select-none dark:bg-foreground/7 print:hidden"
          data-slot="slash-query-hint"
          style={style}
        >
          {isEmpty ? 'Type to search' : null}
        </span>,
        host.ownerDocument.body
      )
    : null;
}

const UPLOAD_KINDS = ['image', 'video', 'audio', 'file'] as const;
/** The kinds that uploads take now, which decide where media items go. */
function useAcceptedUploads(editor: Editor) {
  const read = () =>
    UPLOAD_KINDS.filter((kind) => acceptsUpload(editor, kind)).join(',');
  const subscribe = React.useCallback(
    (listener: () => void) =>
      hasPlugin(editor, UploadPlugin)
        ? getPluginStore(editor, UploadPlugin).subscribe(listener)
        : () => {},
    [editor]
  );

  return React.useSyncExternalStore(subscribe, read, read);
}

function SlashComboboxContent({
  onArguments,
}: {
  onArguments: (item: SlashMenuItem, range: Span, inlineArg: string) => void;
}) {
  const editor = useEditor();
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();
  const appItems = usePluginStore(SlashPlugin, 'items');
  const uploads = useAcceptedUploads(editor);
  const isPreview = useIsEditorPreviewMode(editor);
  // This mounts when the menu opens, so the items are tried once for each open
  // menu and not for every key.
  const groups = React.useMemo(() => {
    void uploads;
    void isPreview;
    return getAvailableSlashGroups(editor, appItems);
  }, [appItems, editor, isPreview, uploads]);
  const { inlineArg, sections } = React.useMemo(() => {
    if (!query.trim()) return { inlineArg: '', sections: groups };
    const options = groups.flatMap(({ group, items }) =>
      items.map((each) => ({
        group,
        item: each,
        keywords: each.keywords,
        label: each.label,
      }))
    );
    const ranked = rankOptions(options, query).map((option) => option.item);
    const typed =
      ranked.length === 0
        ? matchParameterizedCommand(
            query,
            options.map((option) => option.item)
          )
        : null;
    return {
      inlineArg: typed?.inlineArg ?? '',
      sections: [{ group: '', items: typed ? [typed.command] : ranked }],
    };
  }, [groups, query]);

  return (
    <InlineComboboxContent
      className="max-h-[min(26rem,var(--popover-available-height,26rem))] w-[324px] max-w-[calc(100vw-16px)] rounded-xl border border-border/80 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] ring-0 dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)]"
      sideOffset={6}
      footer={
        <div
          className="flex h-8 shrink-0 items-center justify-between border-t border-border/80 bg-popover px-3 text-xs text-muted-foreground"
          data-slot="slash-footer"
          role="presentation"
        >
          <button
            className="-ms-1 rounded-sm px-1 py-0.5 hover:bg-accent hover:text-accent-foreground"
            tabIndex={-1}
            type="button"
            onClick={() => dismiss()}
          >
            Close menu
          </button>
          <kbd className="font-sans text-muted-foreground">esc</kbd>
        </div>
      }
    >
      <InlineComboboxEmpty>No results</InlineComboboxEmpty>

      {sections.map(({ group, items }) => (
        <InlineComboboxGroup key={group}>
          {group && (
            <InlineComboboxGroupLabel>{group}</InlineComboboxGroupLabel>
          )}
          {items.map((each) => {
            const hasArguments = !!each.arguments?.length;
            const usesFallback =
              each === IMAGE_ITEM && !acceptsUpload(editor, 'image');
            const isDeferred = hasArguments || usesFallback;

            return (
              <InlineComboboxItem
                key={each.label}
                className={cn(
                  "group/slash-item gap-2.5 rounded-md px-1.5 [&_svg:not([class*='size-'])]:size-3.5",
                  each.description ? 'h-auto py-1.5' : 'h-[30px] min-h-0 py-0'
                )}
                complete={!isDeferred}
                focusEditor={isDeferred ? false : each.focusEditor}
                onClick={() => {
                  if (!isDeferred) {
                    recordSlashColor(editor, editor, each);
                    each.onClick?.(editor);
                    return;
                  }
                  if (!match) return;
                  dismiss();
                  if (hasArguments) {
                    const typed = matchParameterizedCommand(query, [each]);
                    onArguments(
                      each,
                      match.range,
                      inlineArg || typed?.inlineArg || ''
                    );
                  } else {
                    openSlashImageFallback(editor, { queryRange: match.range });
                  }
                }}
                onSelect={(tx) => runSlashItem(editor, tx, each)}
              >
                <SlashRow isFound={!group} item={each} />
              </InlineComboboxItem>
            );
          })}
        </InlineComboboxGroup>
      ))}
    </InlineComboboxContent>
  );
}

function SlashRow({
  isFound,
  item: each,
}: {
  isFound: boolean;
  item: SlashMenuItem;
}) {
  const { arguments: args, description, icon, label, shortcut } = each;
  const isTurnInto = label.startsWith(TURN_INTO);

  return (
    <>
      <div
        aria-hidden="true"
        className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground shadow-2xs group-data-[active-item=true]/slash-item:border-border group-data-[active-item=true]/slash-item:bg-background group-data-[active-item=true]/slash-item:text-foreground dark:bg-background/60 [&_svg]:stroke-[1.75]"
        data-slot="slash-item-icon"
      >
        {icon}
      </div>
      <div className={cn('min-w-0', description && 'flex-1')}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">
            {isTurnInto && <span className="sr-only">{TURN_INTO}</span>}
            {isTurnInto ? label.slice(TURN_INTO.length) : label}
          </span>
          {isTurnInto && isFound && (
            <span
              aria-hidden="true"
              className="shrink-0 text-xs text-muted-foreground group-data-[active-item=true]/slash-item:text-accent-foreground/80"
            >
              · Turn into
            </span>
          )}
          {!!args?.length && (
            <span className='rounded bg-muted px-1 py-0.5 font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs text-muted-foreground [font-variant-ligatures:none]'>
              {args.map((arg) => arg.name).join(' · ')}
            </span>
          )}
        </div>
        {description && (
          <div className="truncate text-xs text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      {shortcut && (
        <span
          aria-hidden="true"
          className='ms-auto shrink-0 ps-3 font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs font-medium text-muted-foreground [font-variant-ligatures:none] group-data-[active-item=true]/slash-item:text-accent-foreground'
        >
          {shortcut}
        </span>
      )}
    </>
  );
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES =
  'image/avif,image/bmp,image/gif,image/jpeg,image/png,image/webp';
const IMAGE_DATA_URL =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;

/** Reads an image into a data URL. Throws what to tell the user. */
const readImageFile = async (file: File) => {
  if (!IMAGE_TYPES.split(',').includes(file.type.toLowerCase())) {
    throw new Error(
      'Unsupported image type. Choose a PNG, JPEG, GIF, WebP, AVIF, or BMP image.'
    );
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image is too large (max 4 MB without an upload handler).');
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () =>
      resolve(typeof reader.result === 'string' ? reader.result : '')
    );
    reader.addEventListener('error', () =>
      reject(new Error('Could not read image file.'))
    );
    reader.readAsDataURL(file);
  });
  if (!IMAGE_DATA_URL.test(url)) {
    throw new Error(
      'Unsupported image encoding. Choose a PNG, JPEG, GIF, WebP, AVIF, or BMP image.'
    );
  }
  return url;
};

/** The data URL of an image, which the image plugin itself does not take. */
const readDataUrl = (editor: Editor, url: string) => {
  const { isUrl, transformUrl } = getPluginStore(editor, ImagePlugin).get() as {
    isUrl?: ((url: string) => boolean) | null;
    transformUrl?: ((url: string) => string) | null;
  };
  const candidate = transformUrl?.(url) ?? url;
  return IMAGE_DATA_URL.test(candidate) && (isUrl?.(candidate) ?? true)
    ? candidate
    : null;
};

/** Closes the slash image fallback dialog in `editor`'s active view. */
export function closeSlashImageFallback(editor: Editor): void {
  if (hasPlugin(editor, SlashPlugin)) {
    getPluginViewStore(editor, SlashPlugin).set({ imageFallback: null });
  }
}

/** Submits a URL for the open slash image fallback dialog. */
export function submitSlashImageFallback(
  editor: Editor,
  rawUrl: string
): boolean {
  const request =
    hasPlugin(editor, SlashPlugin) &&
    getPluginViewStore(editor, SlashPlugin).get('imageFallback');
  if (!request || editor.readOnly || !hasPlugin(editor, ImagePlugin)) {
    return false;
  }
  const url = rawUrl.trim();
  const isLink = !!url && !!imageNormalizeUrl(editor, url);
  const dataUrl = url && !isLink ? readDataUrl(editor, url) : null;
  if (!isLink && !dataUrl) {
    toast.error(
      'Enter a valid image URL or choose a PNG, JPEG, GIF, WebP, AVIF, or BMP image.'
    );
    return false;
  }

  const { status } = editor.updateResult((tx) => {
    const { anchor, isTyped, replaceEmpty } = request;
    const [range] = anchor ? tx.state.doc.locate(anchor).pieces : [];
    if (anchor && isTyped) takeTyped(tx, anchor);
    else if (range) select(tx, range);

    const type = pluginElementType(editor, ImagePlugin);
    const inserted = dataUrl
      ? putBlock(
          tx,
          { children: [{ text: '' }], type, url: dataUrl },
          replaceEmpty
        )
      : imageInsert(
          tx,
          { url },
          tx.state.selection
            ? { select: true, replaceEmpty }
            : { select: true, at: point(tx.state.doc.size()) }
        );
    if (!inserted || isEditorPreviewMode(editor)) tx.refuse('image-refused');
  });
  if (status === 'refused') {
    toast.error('This image cannot be inserted here.');
    return false;
  }
  closeSlashImageFallback(editor);

  return true;
}

function SlashImageFallbackDialog({ mounted }: SlotProps) {
  const editor = useEditor();
  const host = mounted?.host ?? null;
  const open = useViewStore(
    SlashPlugin,
    ({ imageFallback }) => !!host && host === imageFallback?.host
  );
  const [problem, setProblem] = React.useState<string | null>(null);
  const [isReading, setIsReading] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // A request whose Editable unmounts can never show, so drop its anchor.
  React.useEffect(
    () => () => {
      if (
        host &&
        hasPlugin(editor, SlashPlugin) &&
        getPluginViewStore(editor, SlashPlugin).get('imageFallback')?.host ===
          host
      ) {
        closeSlashImageFallback(editor);
      }
    },
    [editor, host]
  );

  const readFile = async (file: File, submit: (url: string) => void) => {
    const activeRequest = hasPlugin(editor, SlashPlugin)
      ? getPluginViewStore(editor, SlashPlugin).get('imageFallback')
      : null;
    const isCurrent = () =>
      !!activeRequest &&
      hasPlugin(editor, SlashPlugin) &&
      getPluginViewStore(editor, SlashPlugin).get('imageFallback') ===
        activeRequest;
    setProblem(null);
    setIsReading(true);
    try {
      const dataUrl = await readImageFile(file);
      if (isCurrent()) submit(dataUrl);
    } catch (error) {
      if (isCurrent()) {
        const { message } = error as Error;
        setProblem(message);
        toast.error(message);
      }
    }
    setIsReading(false);
  };

  return (
    <MediaUrlAlertDialog
      busy={isReading}
      description="Paste an image URL or choose a local image file."
      label="Image URL"
      open={open}
      title="Insert Image"
      onOpenChange={(next) => {
        setProblem(null);
        if (!next) closeSlashImageFallback(editor);
      }}
      onSubmit={(url) => submitSlashImageFallback(editor, url)}
      onUrlChange={() => setProblem(null)}
    >
      {(submit) => (
        <>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            <span>or</span>
            <span className="h-px flex-1 bg-border" />
          </div>
          <input
            accept={IMAGE_TYPES}
            aria-label="Choose image file"
            className="sr-only"
            data-slot="slash-image-file-input"
            ref={fileInputRef}
            type="file"
            onChange={({ target }) => {
              const [file] = target.files ?? [];
              target.value = '';
              if (file) void readFile(file, submit);
            }}
          />
          <Button
            disabled={isReading}
            type="button"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImageUpIcon className="size-4" />
            {isReading ? 'Reading image…' : 'Choose image file'}
          </Button>
          {problem && (
            <p className="text-xs text-destructive" role="alert">
              {problem}
            </p>
          )}
        </>
      )}
    </MediaUrlAlertDialog>
  );
}

const SlashPluginBase = definePlugin({
  key: SLASH_KEY,
  build: () => [
    provide(pluginStoreFacet, {
      key: SLASH_KEY,
      initialState: (): { items: readonly SlashItem[] } => ({
        items: NO_ITEMS,
      }),
      initialViewState: (): { imageFallback: ImageFallback | null } => ({
        imageFallback: null,
      }),
    }),
    slotView('afterEditable', SlashCombobox),
    override(InsertText, ({ input, next, tx }) => {
      const range = rangeOf(tx.state.selection);
      const block =
        input === '/' && range && isCollapsed(range)
          ? blockOf(tx, range.anchor)
          : null;
      const isCode =
        hasPlugin(tx, CodeBlockPlugin) &&
        block?.node.type === pluginElementType(tx, CodeBlockPlugin);
      // Clear lingering formatting marks (for example after Cmd+A + Backspace)
      // when `/` starts an empty block, while keeping non-empty prose like
      // `**and/**` formatted and closed. Collaboration marks such as `comment`
      // stay, so that `/` also works in Suggesting mode.
      if (
        range &&
        block &&
        !isCode &&
        isPlain(block.node) &&
        textOf(tx, block.key) === ''
      ) {
        const marks = marksAt(tx.state, range.anchor);
        for (const key of [...BLOCKING_MARKS, 'backgroundColor', 'color']) {
          if (marks[key]) setMark(tx, key, null);
        }
      }

      return next();
    }),
  ],
});

export const SlashPlugin = SlashPluginBase as typeof SlashPluginBase & {
  readonly __store?: { items: readonly SlashItem[] };
  readonly __viewStore?: { imageFallback: ImageFallback | null };
};

export const SlashKit = [SlashPlugin];
