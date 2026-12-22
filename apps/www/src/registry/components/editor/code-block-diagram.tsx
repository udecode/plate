'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Code2Icon,
  Columns2Icon,
  DownloadIcon,
  EyeIcon,
  GitBranchIcon,
} from 'lucide-react';
import { type Editor, ElementApi, NodeApi } from 'platejs';
import {
  BaseBoardArrowPlugin,
  BaseBoardGeoPlugin,
  BaseBoardPlugin,
} from 'platejs/board';
import {
  type ExplainerBoardShapeLike,
  type ExplainerStatusTone,
  parseMermaidFlowchart,
  renderMermaidFlowchartSvg,
  svgToSafeDataUrl,
  syncBoardGraphToMermaid,
  syncMermaidToBoardGraph,
} from 'platejs/explainer';
import {
  HistoryPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import type {
  CodeBlockComponent,
  CodeBlockElementProps,
} from '@/registry/components/editor/code-block-container';

const TONE_STROKE: Readonly<Record<ExplainerStatusTone, string>> = {
  default: 'currentColor',
  error: '#dc2626',
  info: '#2563eb',
  ok: '#059669',
  warn: '#d97706',
};

const toneOfStroke = (stroke: unknown): ExplainerStatusTone =>
  (Object.keys(TONE_STROKE) as ExplainerStatusTone[]).find(
    (tone) => tone !== 'default' && TONE_STROKE[tone] === stroke
  ) ?? 'default';

const boundShapeOf = (end: unknown) =>
  typeof end === 'object' &&
  end !== null &&
  'shape' in end &&
  typeof end.shape === 'string'
    ? end.shape
    : undefined;

const labelParagraph = (text: string) => [
  { children: [{ text }], type: 'paragraph' },
];

const readExplainerBoard = (editor: Editor, boardId: string) => {
  const board = editor.plugin(BaseBoardPlugin);
  const entry = board.installed ? editor.read.nodes.byId(boardId) : null;

  if (!entry || entry.node.type !== board.schema.type) return null;

  const shapes: ExplainerBoardShapeLike[] = board.read
    .shapes(entry.key)
    .flatMap((member): ExplainerBoardShapeLike[] => {
      const label = NodeApi.string(member.node);

      if (member.kind === 'arrow') {
        const startShapeId = boundShapeOf(member.start);
        const endShapeId = boundShapeOf(member.end);

        return [
          {
            ...(endShapeId ? { endShapeId } : {}),
            kind: 'arrow',
            label,
            shapeId: member.id,
            ...(startShapeId ? { startShapeId } : {}),
            x: 0,
            y: 0,
          },
        ];
      }
      if (member.kind !== 'shape') return [];

      return [
        {
          height: member.size.height,
          kind: 'geo',
          label,
          shapeId: member.id,
          tone: toneOfStroke(member.node.strokeColor),
          width: member.size.width,
          x: member.place.x,
          y: member.place.y,
        },
      ];
    });

  return { key: entry.key, shapes };
};

/** The id of the first board in the document that has one, or null. */
export const findFirstBoardId = (editor: Editor): string | null => {
  const board = editor.plugin(BaseBoardPlugin);

  if (!board.installed) return null;

  for (const node of editor.read.children()) {
    if (
      ElementApi.isElement(node) &&
      node.type === board.schema.type &&
      typeof node.id === 'string' &&
      node.id
    ) {
      return node.id;
    }
  }

  return null;
};

/**
 * Upsert a Mermaid flowchart into board `boardId` as one undo step. Shapes keep
 * ids derived from the board and Mermaid ids, so a second sync updates labels
 * and status colors in place, keeps moved positions, and adds no duplicates.
 */
export const syncDiagramToBoard = (
  editor: Editor,
  options: Readonly<{
    boardId: string;
    nodeStatuses?: Readonly<Record<string, unknown>>;
    source: string;
  }>
): boolean => {
  const board = readExplainerBoard(editor, options.boardId);
  const plan = board
    ? syncMermaidToBoardGraph(options.source, board.shapes, {
        boardId: options.boardId,
        nodeStatuses: options.nodeStatuses,
      })
    : null;

  if (!board || !plan) return false;

  const existing = new Map(board.shapes.map((shape) => [shape.shapeId, shape]));
  const planned = new Set([
    ...plan.nodes.map((node) => node.shapeId),
    ...plan.arrows.map((arrow) => arrow.shapeId),
  ]);
  const stale = board.shapes
    .filter(
      (shape) => shape.shapeId.startsWith('exp_') && !planned.has(shape.shapeId)
    )
    .map((shape) => shape.shapeId);

  const history = editor.plugin(HistoryPlugin).installed;

  editor.update((tx) => {
    if (history) tx.history.newBatch();

    // Insert generates a random id; pin the derived one so the next sync finds it.
    const pin = (generated: string | undefined, shapeId: string) => {
      const holder = generated ? tx.unique.holder('shapeId', generated) : null;

      if (holder) tx.nodes.set({ shapeId }, { at: holder.key });
    };

    if (stale.length > 0) tx.plugin(BaseBoardPlugin).remove(stale);

    // Shapes first: arrows bind to their ids.
    for (const node of plan.nodes) {
      const strokeColor = TONE_STROKE[node.tone];
      const current = existing.get(node.shapeId);
      const holder = current ? tx.unique.holder('shapeId', node.shapeId) : null;

      if (holder) {
        tx.nodes.set({ strokeColor }, { at: holder.key });
        if (current?.label !== node.label) {
          tx.nodes.replaceChildren(labelParagraph(node.label), {
            at: holder.key,
          });
        }
        continue;
      }

      pin(
        tx.plugin(BaseBoardGeoPlugin).insert(
          {
            children: labelParagraph(node.label),
            geo: 'rectangle',
            height: node.height,
            strokeColor,
            width: node.width,
            x: node.x,
            y: node.y,
          },
          { board: board.key }
        ),
        node.shapeId
      );
    }

    for (const arrow of plan.arrows) {
      const current = existing.get(arrow.shapeId);

      if (current) {
        if (current.startShapeId !== arrow.startShapeId) {
          tx.plugin(BaseBoardArrowPlugin).setEnd(
            arrow.shapeId,
            'start',
            arrow.startShapeId
          );
        }
        if (current.endShapeId !== arrow.endShapeId) {
          tx.plugin(BaseBoardArrowPlugin).setEnd(
            arrow.shapeId,
            'end',
            arrow.endShapeId
          );
        }
        continue;
      }

      pin(
        tx.plugin(BaseBoardArrowPlugin).insert(
          {
            ...(arrow.label ? { children: labelParagraph(arrow.label) } : {}),
            end: arrow.endShapeId,
            start: arrow.startShapeId,
          },
          { board: board.key }
        ),
        arrow.shapeId
      );
    }
  });

  return true;
};

/**
 * Read board `boardId` back as Mermaid flowchart source, keeping the Mermaid
 * ids and `%% step:` captions of `baseSource`. Null when the board is missing.
 */
export const readBoardAsMermaid = (
  editor: Editor,
  boardId: string,
  baseSource: string
): string | null => {
  const board = readExplainerBoard(editor, boardId);

  if (!board) return null;

  const plan = syncMermaidToBoardGraph(baseSource, board.shapes, { boardId });

  return syncBoardGraphToMermaid(board.shapes, {
    baseSource,
    ...(plan ? { mapping: plan.mapping } : {}),
  });
};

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

/**
 * Draw the code blocks whose language one of `renderers` claims. Pictures
 * draw once a block nears the viewport; `eager` draws them on mount, for
 * surfaces that move blocks into view without scrolling.
 */
export function withDiagrams(
  Element: CodeBlockComponent,
  {
    eager = false,
    renderers,
  }: { eager?: boolean; renderers: readonly DiagramRenderer[] }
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
          overflowMenu: renderer
            ? (close) => (
                <>
                  {props.addon?.overflowMenu?.(close)}
                  <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                    View
                  </div>
                  {diagramViews.map((option) => {
                    const active = view === option.value;

                    return (
                      <button
                        key={option.value}
                        aria-checked={active}
                        className={cn(
                          'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-xs text-foreground transition-colors hover:bg-accent',
                          active && 'bg-accent text-accent-foreground'
                        )}
                        role="menuitemradio"
                        type="button"
                        onClick={() => {
                          setPickedView(option.value);
                          close();
                        }}
                      >
                        {option.value === 'code' ? (
                          <Code2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : option.value === 'preview' ? (
                          <EyeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <Columns2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span>{option.label}</span>
                        {active && (
                          <CheckIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                    );
                  })}
                  <hr className="my-1 border-0 border-t border-border/60" />
                  {exportUrl && (
                    <button
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
                      role="menuitem"
                      type="button"
                      onClick={(event) => {
                        exportDiagramPng(
                          event.currentTarget.ownerDocument,
                          exportUrl
                        );
                        close();
                      }}
                    >
                      <DownloadIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span>Export PNG</span>
                    </button>
                  )}
                </>
              )
            : props.addon?.overflowMenu,
          toolbar: renderer ? (
            <>
              {props.addon?.toolbar}
              <DiagramViewToggle view={view} onPick={setPickedView} />
              {exportUrl && <DiagramExportButton url={exportUrl} />}
              {renderer.languages[0] === 'mermaid' && !readOnly && (
                <DiagramBoardSyncButton element={props.element} />
              )}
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
                    'p-4',
                    !hideSource && 'border-t border-border/60'
                  )}
                  contentEditable={false}
                  hidden={!showPreview}
                >
                  {renderer && (
                    <DiagramPreview
                      containerRef={containerRef}
                      eager={eager}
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
  eager,
  element,
  onEditSource,
  onExportUrl,
  renderer,
  view,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  eager: boolean;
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
    showPreview && (eager || nearViewport)
  );

  const walkthrough = React.useMemo(
    () =>
      renderer.languages[0] === 'mermaid'
        ? (parseMermaidFlowchart(source)?.steps ?? [])
        : [],
    [renderer, source]
  );
  const [pickedStep, setPickedStep] = React.useState<number | null>(null);
  const activeStep =
    pickedStep !== null && pickedStep < walkthrough.length ? pickedStep : null;
  const stepPicture = React.useMemo(() => {
    if (activeStep === null) return null;

    const rendered = renderMermaidFlowchartSvg(source, { activeStep });

    return rendered.ok ? rendered : null;
  }, [activeStep, source]);
  const pictureUrl = stepPicture?.url ?? picture.url;

  React.useEffect(() => {
    onExportUrl(picture.url ? { renderer, url: picture.url } : null);
  }, [onExportUrl, picture.url, renderer]);

  React.useEffect(() => () => onExportUrl(null), [onExportUrl]);

  if (!showPreview) return null;

  return (
    <>
      {pictureUrl && (
        <div
          className={cn(
            'mx-auto flex w-fit max-w-full justify-start overflow-x-auto rounded-sm bg-white p-4 ring-1 ring-border/60 sm:justify-center dark:bg-zinc-100',
            onEditSource && 'transition-colors hover:ring-ring/50'
          )}
        >
          {onEditSource ? (
            <button
              aria-label={`Edit ${renderer.label} source`}
              className="flex shrink-0 cursor-pointer justify-center transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:max-w-full"
              onClick={onEditSource}
              onMouseDown={(event) => event.preventDefault()}
              title="Click to edit source"
              type="button"
            >
              {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] toDataUrl turns every rendered SVG into a data URL; optimization and remote loading do not apply. */}
              <img
                alt={renderer.label}
                className="max-h-96 max-w-none shrink-0 sm:max-w-full"
                draggable={false}
                src={pictureUrl}
              />
            </button>
          ) : (
            // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] toDataUrl turns every rendered SVG into a data URL; optimization and remote loading do not apply.
            <img
              alt={renderer.label}
              className="max-h-96 max-w-none shrink-0 sm:max-w-full"
              draggable={false}
              src={pictureUrl}
            />
          )}
        </div>
      )}
      {walkthrough.length > 0 && (
        <DiagramStepper
          activeStep={activeStep}
          caption={stepPicture?.activeStepInfo ?? null}
          count={walkthrough.length}
          titles={walkthrough.map((step) => step.title)}
          onPick={setPickedStep}
        />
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

function DiagramStepper({
  activeStep,
  caption,
  count,
  onPick,
  titles,
}: {
  activeStep: number | null;
  caption: Readonly<{ caption: string; title: string }> | null;
  count: number;
  titles: readonly string[];
  onPick: (step: number | null) => void;
}) {
  const current = activeStep ?? -1;

  return (
    <div className="mt-3 flex flex-col gap-2" data-slot="diagram-stepper">
      <div className="flex items-center justify-center gap-1.5">
        <Button
          aria-label="Previous step"
          className="size-7 rounded-full"
          disabled={current <= 0}
          size="icon"
          variant="outline"
          onClick={() => onPick(Math.max(0, current - 1))}
          onMouseDown={(event) => event.preventDefault()}
        >
          <ChevronLeftIcon className="!size-3.5" />
        </Button>
        {titles.map((title, index) => (
          <button
            key={title}
            aria-current={index === current ? 'step' : undefined}
            aria-label={`Step ${index + 1}: ${title}`}
            className={cn(
              'h-7 min-w-7 rounded-full border px-2 text-xs font-medium tabular-nums transition-colors',
              index === current
                ? 'border-primary bg-primary text-primary-foreground'
                : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
            )}
            type="button"
            onClick={() => onPick(index === current ? null : index)}
            onMouseDown={(event) => event.preventDefault()}
          >
            {index + 1}
          </button>
        ))}
        <Button
          aria-label="Next step"
          className="size-7 rounded-full"
          disabled={current >= count - 1}
          size="icon"
          variant="outline"
          onClick={() => onPick(Math.min(count - 1, current + 1))}
          onMouseDown={(event) => event.preventDefault()}
        >
          <ChevronRightIcon className="!size-3.5" />
        </Button>
      </div>
      {caption && (
        <p className="text-center text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{caption.title}.</span>{' '}
          {caption.caption}
        </p>
      )}
    </div>
  );
}

function DiagramBoardSyncButton({
  element,
}: {
  element: CodeBlockElementProps['element'];
}) {
  const editor = useEditor();
  const source = useLiveSource(element);
  const boardId = useEditorSelector((current) => findFirstBoardId(current));

  if (!boardId) return null;

  return (
    <Button
      className="h-6 gap-1 px-2 text-xs text-muted-foreground"
      size="sm"
      variant="ghost"
      title="Draw this flowchart on the board below; synced shapes update in place"
      onClick={() => syncDiagramToBoard(editor, { boardId, source })}
      onMouseDown={(event) => event.preventDefault()}
    >
      <GitBranchIcon className="!size-3.5" />
      Sync to Board
    </Button>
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

function exportDiagramPng(ownerDocument: Document, url: string) {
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
}

function DiagramExportButton({ url }: { url: string }) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="size-6 text-muted-foreground"
      onClick={(event) => {
        exportDiagramPng(event.currentTarget.ownerDocument, url);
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
  if (!/<svg[\s>]/i.test(svg)) {
    throw new Error('The renderer did not return an SVG picture.');
  }

  const safe = svgToSafeDataUrl(svg, {
    maxBytes: 512 * 1024,
    maxNodes: 8000,
  });

  if (!safe.ok) throw new Error(safe.reason);

  return safe.url;
};

const MAX_CACHED_DIAGRAMS_PER_RENDERER = 64;
const renderedDiagramCache = new WeakMap<
  DiagramRenderer,
  Map<string, string>
>();

const readCachedDiagramUrl = (
  renderer: DiagramRenderer,
  source: string
): string | null => renderedDiagramCache.get(renderer)?.get(source) ?? null;

const writeCachedDiagramUrl = (
  renderer: DiagramRenderer,
  source: string,
  url: string
) => {
  let entries = renderedDiagramCache.get(renderer);

  if (!entries) {
    entries = new Map();
    renderedDiagramCache.set(renderer, entries);
  }
  entries.delete(source);
  entries.set(source, url);
  if (entries.size > MAX_CACHED_DIAGRAMS_PER_RENDERER) {
    const oldest = entries.keys().next().value;

    if (oldest !== undefined) entries.delete(oldest);
  }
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
    DiagramPicture & {
      drawnBy: DiagramRenderer | null;
      drawnSource: string | null;
      generation: number;
    }
  >(() => {
    const cachedUrl = empty ? null : readCachedDiagramUrl(renderer, source);

    return cachedUrl
      ? {
          drawnBy: renderer,
          drawnSource: source,
          error: null,
          generation: 0,
          url: cachedUrl,
        }
      : { ...emptyPicture, drawnBy: null, drawnSource: null, generation: 0 };
  });

  if (empty !== wasEmpty) {
    setWasEmpty(empty);
    if (empty) {
      const nextGeneration = emptyGeneration + 1;

      setEmptyGeneration(nextGeneration);
      setPicture({
        ...emptyPicture,
        drawnBy: null,
        drawnSource: null,
        generation: nextGeneration,
      });
    }
  }

  const alreadyDrawn =
    picture.drawnBy === renderer &&
    picture.drawnSource === source &&
    picture.url !== null;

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
      current.enabled = false;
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
              writeCachedDiagramUrl(drawing, next, url);
              setPicture((previous) =>
                previous.generation === generation
                  ? {
                      drawnBy: drawing,
                      drawnSource: next,
                      error: null,
                      generation,
                      url,
                    }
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
                      drawnSource:
                        previous.drawnBy === drawing
                          ? previous.drawnSource
                          : null,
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
          if (current.unsettled === controller) current.unsettled = null;
          scheduleIdle(drain);
        });
    };

    current.enabled = enabled;
    current.generation = emptyGeneration;
    // A stale render is dropped at once rather than awaited, so a slow or hung
    // one cannot hold the latest source behind it.
    if (current.renderer !== renderer || empty) {
      current.unsettled?.abort();
      current.unsettled = null;
      current.renderer = renderer;
      current.requested = null;
    } else if (current.unsettled && source !== current.requested) {
      current.unsettled.abort();
      current.unsettled = null;
      current.requested = null;
    }
    if (alreadyDrawn) {
      current.renderer = renderer;
      current.requested = source;
      current.next = null;

      return undefined;
    }

    current.next =
      enabled && !empty && source !== current.requested ? source : null;

    return current.next === null ? undefined : scheduleIdle(drain);
  }, [alreadyDrawn, empty, emptyGeneration, enabled, renderer, source]);

  return empty || picture.drawnBy !== renderer ? emptyPicture : picture;
}
