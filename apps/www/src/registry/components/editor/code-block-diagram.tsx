'use client';

import { cn } from 'cn';
import { DownloadIcon } from 'lucide-react';
import { ElementApi, NodeApi } from 'platejs';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import type {
  CodeBlockComponent,
  CodeBlockElementProps,
} from '@/registry/components/editor/code-block-container';

export type DiagramRenderer = Readonly<{
  /** Fence languages this engine draws, canonical first, such as ['graphviz', 'dot']. */
  languages: readonly [string, ...string[]];
  label: string;
  /**
   * Resolves SVG markup, or rejects with a message the block shows. Once
   * `signal` aborts, the block drops the result, so a renderer may stop early
   * but does not have to.
   */
  render: (source: string, options: { signal: AbortSignal }) => Promise<string>;
}>;

type DiagramView = 'both' | 'code' | 'preview';

const diagramViews: ReadonlyArray<{ label: string; value: DiagramView }> = [
  { label: 'Code', value: 'code' },
  { label: 'Preview', value: 'preview' },
  { label: 'Both', value: 'both' },
];

type DiagramPicture = Readonly<{ error: string | null; url: string | null }>;

const emptyPicture: DiagramPicture = { error: null, url: null };

const normalizeLanguage = (language: string) => language.trim().toLowerCase();

/** Draw the code blocks whose language one of `renderers` claims. */
export function withDiagrams(
  Element: CodeBlockComponent,
  { renderers }: { renderers: readonly DiagramRenderer[] }
): CodeBlockComponent {
  const rendererByLanguage = new Map<string, DiagramRenderer>();

  for (const renderer of renderers) {
    for (const language of renderer.languages) {
      const normalized = normalizeLanguage(language);

      if (rendererByLanguage.has(normalized)) {
        throw new Error(`Two diagram renderers claim "${normalized}".`);
      }

      rendererByLanguage.set(normalized, renderer);
    }
  }

  const languageOptions = renderers.map((renderer) => ({
    aliases:
      renderer.languages.length > 1
        ? renderer.languages.slice(1).map(normalizeLanguage)
        : undefined,
    label: renderer.label,
    value: normalizeLanguage(renderer.languages[0]),
  }));

  return function DiagramCodeBlockElement(props: CodeBlockElementProps) {
    const readOnly = useEditorReadOnly();
    const renderer = rendererByLanguage.get(
      normalizeLanguage(props.element.language ?? '')
    );
    const containerRef = React.useRef<HTMLDivElement>(null);
    const [pickedView, setPickedView] = React.useState<DiagramView | null>(
      null
    );
    const [exportState, setExportState] = React.useState<Readonly<{
      renderer: DiagramRenderer;
      url: string;
    }> | null>(null);
    const outerOptions = props.addon?.languageOptions;
    const outerWrapSource = props.addon?.wrapSource;
    const view: DiagramView = pickedView ?? (readOnly ? 'preview' : 'both');
    const showPreview = Boolean(renderer) && view !== 'code';
    const hideSource = Boolean(renderer) && view === 'preview';
    const exportUrl =
      showPreview && exportState && exportState.renderer === renderer
        ? exportState.url
        : null;

    return (
      <Element
        {...props}
        addon={{
          ...props.addon,
          languageOptions: outerOptions
            ? [...outerOptions, ...languageOptions]
            : languageOptions,
          toolbar: renderer ? (
            <>
              {props.addon?.toolbar}
              <DiagramViewToggle view={view} onPick={setPickedView} />
              {exportUrl && <DiagramExportButton url={exportUrl} />}
            </>
          ) : (
            props.addon?.toolbar
          ),
          wrapSource: (body) => {
            const sourceBody = outerWrapSource ? outerWrapSource(body) : body;

            return (
              <div ref={containerRef}>
                {hideSource
                  ? props.slots.contentBoundary({
                      copyPolicy: 'model',
                      mounted: false,
                      onMaterialize: () => setPickedView('both'),
                      reason: 'app-collapse',
                      renderPlaceholder: () => null,
                      scope: { type: 'self' },
                      selectionPolicy: 'skip',
                    })
                  : sourceBody}
                {/* The editor restores child nodes added or removed beside the
                    source, so the picture area stays mounted and only hides. */}
                <div
                  className={cn(
                    'px-4 pb-4',
                    hideSource
                      ? 'pt-9 group-data-[code-block-header]/code-block:pt-4'
                      : 'border-t border-border/60 pt-4'
                  )}
                  contentEditable={false}
                  hidden={!showPreview}
                >
                  {renderer && (
                    <DiagramPreview
                      containerRef={containerRef}
                      element={props.element}
                      onEditSource={
                        hideSource && !readOnly
                          ? () => setPickedView('both')
                          : undefined
                      }
                      onExportUrl={setExportState}
                      renderer={renderer}
                      view={view}
                    />
                  )}
                </div>
              </div>
            );
          },
        }}
      />
    );
  };
}

function DiagramPreview({
  containerRef,
  element,
  onEditSource,
  onExportUrl,
  renderer,
  view,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  element: CodeBlockElementProps['element'];
  onEditSource?: () => void;
  onExportUrl: React.Dispatch<
    React.SetStateAction<Readonly<{
      renderer: DiagramRenderer;
      url: string;
    }> | null>
  >;
  renderer: DiagramRenderer;
  view: DiagramView;
}) {
  const nearViewport = useNearViewport(containerRef);
  const source = useLiveSource(element);
  const showPreview = view !== 'code';
  const picture = useDiagramPicture(
    renderer,
    source,
    showPreview && nearViewport
  );

  React.useEffect(() => {
    onExportUrl(picture.url ? { renderer, url: picture.url } : null);
  }, [onExportUrl, picture.url, renderer]);

  React.useEffect(() => () => onExportUrl(null), [onExportUrl]);

  if (!showPreview) return null;

  return (
    <>
      {picture.url && (
        <div
          className={cn(
            'mx-auto flex w-fit max-w-full justify-center rounded-sm bg-white p-4 ring-1 ring-border/60 dark:bg-zinc-100',
            onEditSource && 'transition-colors hover:ring-ring/50'
          )}
        >
          {onEditSource ? (
            <button
              aria-label={`Edit ${renderer.label} source`}
              className="flex max-w-full cursor-pointer justify-center transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              onClick={onEditSource}
              onMouseDown={(event) => event.preventDefault()}
              title="Click to edit source"
              type="button"
            >
              {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] toDataUrl turns every rendered SVG into a data URL; optimization and remote loading do not apply. */}
              <img
                alt={renderer.label}
                className="max-h-96 max-w-full"
                draggable={false}
                src={picture.url}
              />
            </button>
          ) : (
            // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] toDataUrl turns every rendered SVG into a data URL; optimization and remote loading do not apply.
            <img
              alt={renderer.label}
              className="max-h-96 max-w-full"
              draggable={false}
              src={picture.url}
            />
          )}
        </div>
      )}
      <DiagramStatus
        empty={source.trim().length === 0}
        error={picture.error}
        loading={!picture.url && !picture.error}
        onEditSource={onEditSource}
      />
    </>
  );
}

function DiagramViewToggle({
  onPick,
  view,
}: {
  view: DiagramView;
  onPick: (view: DiagramView) => void;
}) {
  return (
    <div
      aria-label="Diagram view"
      className="flex items-center rounded-md"
      role="group"
    >
      {diagramViews.map((option) => (
        <Button
          key={option.value}
          size="sm"
          variant="ghost"
          className={cn(
            'h-6 px-2 text-xs text-muted-foreground',
            view === option.value && 'bg-accent text-accent-foreground'
          )}
          aria-pressed={view === option.value}
          onClick={() => onPick(option.value)}
          onMouseDown={(event) => event.preventDefault()}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

function DiagramExportButton({ url }: { url: string }) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="size-6 text-muted-foreground"
      onClick={(event) => {
        const { ownerDocument } = event.currentTarget;
        const image = ownerDocument.createElement('img');

        image.addEventListener(
          'load',
          () => {
            const { naturalHeight, naturalWidth } = image;

            if (naturalWidth <= 0 || naturalHeight <= 0) return;

            // A canvas past the browser's size limit exports as `data:,`. These
            // bounds sit within every engine's, iOS Safari's 16,777,216 px included.
            const scale = Math.min(
              1,
              16_384 / Math.max(naturalWidth, naturalHeight),
              Math.sqrt(16_777_216 / (naturalWidth * naturalHeight))
            );
            const canvas = ownerDocument.createElement('canvas');
            canvas.width = Math.max(1, Math.floor(naturalWidth * scale));
            canvas.height = Math.max(1, Math.floor(naturalHeight * scale));

            const context = canvas.getContext('2d');

            if (!context) return;

            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);

            let pngUrl: string;

            try {
              pngUrl = canvas.toDataURL('image/png');
            } catch {
              return;
            }

            const link = ownerDocument.createElement('a');
            link.href = pngUrl;
            link.download = 'diagram.png';
            link.click();
          },
          { once: true }
        );
        image.src = url;
      }}
      onMouseDown={(event) => event.preventDefault()}
      title="Export PNG"
    >
      <span className="sr-only">Export PNG</span>
      <DownloadIcon className="!size-3.5" />
    </Button>
  );
}

function DiagramStatus({
  empty,
  error,
  loading,
  onEditSource,
}: {
  empty: boolean;
  error: string | null;
  loading: boolean;
  onEditSource?: () => void;
}) {
  if (empty) {
    return onEditSource ? (
      <button
        className="block cursor-pointer text-sm text-muted-foreground hover:text-foreground"
        onClick={onEditSource}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        Empty diagram
      </button>
    ) : (
      <span className="block text-sm text-muted-foreground">Empty diagram</span>
    );
  }
  if (error) {
    return onEditSource ? (
      <button
        className="block cursor-pointer text-left font-mono text-xs whitespace-pre-wrap text-destructive hover:underline"
        onClick={onEditSource}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        {error}
      </button>
    ) : (
      <span className="block font-mono text-xs whitespace-pre-wrap text-destructive">
        {error}
      </span>
    );
  }
  if (loading) {
    return (
      <span className="block text-sm text-muted-foreground">Drawing…</span>
    );
  }

  return null;
}

function useLiveSource(element: CodeBlockElementProps['element']) {
  const editor = useEditor();
  const nodeKey = editor.key(element);

  return useEditorSelector(
    (current) => {
      const node = current.read.nodes.get(nodeKey)?.[0] ?? element;

      if (!ElementApi.isElement(node)) {
        return NodeApi.string(node);
      }

      let text = '';

      for (const child of node.children) {
        if (current.read.nodes.isContent(child)) {
          text += NodeApi.string(child);
        }
      }

      return text;
    },
    { dependsOn: { nodeKey } }
  );
}

function useNearViewport(ref: React.RefObject<HTMLElement | null>) {
  const [near, setNear] = React.useState(
    () => typeof IntersectionObserver === 'undefined'
  );

  React.useEffect(() => {
    const node = ref.current;

    if (!node || typeof IntersectionObserver === 'undefined') return undefined;

    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? false),
      { rootMargin: '200px 0px' }
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, [ref]);

  return near;
}

const scheduleIdle = (callback: () => void) => {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(callback);

    return () => cancelIdleCallback(id);
  }

  const id = setTimeout(callback, 0);

  return () => clearTimeout(id);
};

const toDataUrl = (svg: string) => {
  const root = new DOMParser().parseFromString(
    svg,
    'image/svg+xml'
  ).documentElement;

  if (
    root.localName !== 'svg' ||
    root.namespaceURI !== 'http://www.w3.org/2000/svg' ||
    root.getElementsByTagName('parsererror').length > 0
  ) {
    throw new Error('The renderer did not return an SVG picture.');
  }

  let binary = '';

  for (const byte of new TextEncoder().encode(svg)) {
    binary += String.fromCharCode(byte);
  }

  return `data:image/svg+xml;base64,${btoa(binary)}`;
};

function useDiagramPicture(
  renderer: DiagramRenderer,
  source: string,
  enabled: boolean
): DiagramPicture {
  const empty = source.trim().length === 0;
  const [wasEmpty, setWasEmpty] = React.useState(empty);
  const [emptyGeneration, setEmptyGeneration] = React.useState(0);
  const [picture, setPicture] = React.useState<
    DiagramPicture & { drawnBy: DiagramRenderer | null; generation: number }
  >({ ...emptyPicture, drawnBy: null, generation: 0 });

  if (empty !== wasEmpty) {
    setWasEmpty(empty);
    if (empty) {
      const nextGeneration = emptyGeneration + 1;

      setEmptyGeneration(nextGeneration);
      setPicture({
        ...emptyPicture,
        drawnBy: null,
        generation: nextGeneration,
      });
    }
  }

  const singleFlight = React.useRef<{
    enabled: boolean;
    generation: number;
    next: string | null;
    renderer: DiagramRenderer;
    requested: string | null;
    unsettled: AbortController | null;
  }>({
    enabled,
    generation: emptyGeneration,
    next: null,
    renderer,
    requested: null,
    unsettled: null,
  });

  React.useEffect(() => {
    const { current } = singleFlight;

    return () => {
      if (current.unsettled) {
        current.unsettled.abort();
        current.requested = null;
      }
      current.next = null;
    };
  }, []);

  React.useEffect(() => {
    const { current } = singleFlight;

    const drain = () => {
      const { generation, next, renderer: drawing } = current;

      if (current.unsettled || !current.enabled || next === null) return;

      const controller = new AbortController();

      current.next = null;
      current.requested = next;
      current.unsettled = controller;
      Promise.resolve()
        .then(() => drawing.render(next, { signal: controller.signal }))
        .then(toDataUrl)
        .then(
          (url) => {
            if (!controller.signal.aborted) {
              setPicture((previous) =>
                previous.generation === generation
                  ? { drawnBy: drawing, error: null, generation, url }
                  : previous
              );
            }
          },
          (error: unknown) => {
            if (!controller.signal.aborted) {
              setPicture((previous) =>
                previous.generation === generation
                  ? {
                      drawnBy: drawing,
                      error:
                        error instanceof Error ? error.message : String(error),
                      generation,
                      url: previous.drawnBy === drawing ? previous.url : null,
                    }
                  : previous
              );
            }
          }
        )
        .finally(() => {
          current.unsettled = null;
          scheduleIdle(drain);
        });
    };

    current.enabled = enabled;
    current.generation = emptyGeneration;
    if (current.renderer !== renderer || empty) {
      current.unsettled?.abort();
      current.renderer = renderer;
      current.requested = null;
    }
    current.next =
      enabled && !empty && source !== current.requested ? source : null;

    return current.next === null ? undefined : scheduleIdle(drain);
  }, [empty, emptyGeneration, enabled, renderer, source]);

  return empty || picture.drawnBy !== renderer ? emptyPicture : picture;
}
