'use client';

import { useBoundProp } from '@json-render/react';
import katex from 'katex';
import {
  ArrowDownToLineIcon,
  ArrowUpToLineIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import type { Editor } from 'platejs';
import { hasPlugin, nodesById } from 'platejs';
import { BoardPlugin } from 'platejs/labs/board';
import {
  explainerChartPointsToProjection,
  formatStepValue,
  interpolateExplainerLatex,
  renderMermaidFlowchartSvg,
  svgToSafeDataUrl,
  validateExplainerDiagramSource,
} from 'platejs/labs/explainer';
import { useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  readBoardAsMermaid,
  syncDiagramToBoard,
} from '@/registry/components/editor/code-block-diagram';
import { ensureKatexStylesheet } from '@/registry/lib/katex-stylesheet';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  clampToRange,
  KATEX_OPTIONS,
  SVG_SOURCE_RE,
} from './live-block-shared';
import { LiveBlockRuntimeContext } from './live-block-store';
import { RecordsChartSvg } from './records-shell';

export function LiveBlockSlider({
  bindings,
  props,
}: {
  bindings?: Record<string, string>;
  props: Readonly<{
    label?: string;
    max: number;
    min: number;
    step?: number;
    unit?: string;
    value?: number;
  }>;
}) {
  const { inDiffView, inert, store } = React.useContext(
    LiveBlockRuntimeContext
  );
  const id = React.useId();
  const path = bindings?.value;
  const step = props.step ?? 1;
  const value = clampToRange(props.value ?? props.min, props.min, props.max);
  const dirty = React.useRef(false);
  const lastPreview = React.useRef<number | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const percent =
    props.max > props.min
      ? ((value - props.min) / (props.max - props.min)) * 100
      : 0;

  const commit = (raw: string) => {
    if (!dirty.current || !path || !store) return;
    dirty.current = false;
    const next = lastPreview.current ?? Number(raw);
    lastPreview.current = null;
    store.commitBound(path, next, step);
  };

  const onNativeCommit = React.useEffectEvent((raw: string) => {
    commit(raw);
  });

  // React maps range `onChange` to the DOM `input` event; bind native `change`
  // so pointer releases outside the track and programmatic fills commit once.
  React.useEffect(() => {
    const input = inputRef.current;

    if (!input) return undefined;

    const onNativeChange = () => onNativeCommit(input.value);

    input.addEventListener('change', onNativeChange);

    return () => input.removeEventListener('change', onNativeChange);
  }, []);

  return (
    <div className="flex flex-col gap-1.5" data-slot="live-block-slider">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <label className="font-medium text-muted-foreground" htmlFor={id}>
          {props.label ?? 'Value'}
        </label>
        <span className="text-sm font-semibold text-foreground tabular-nums">
          {formatStepValue(value, step)}
          {props.unit ? (
            <span className="ms-0.5 text-xs font-normal text-muted-foreground">
              {props.unit}
            </span>
          ) : null}
        </span>
      </div>
      {inDiffView ? (
        <div className="relative h-1.5 w-full rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : (
        <input
          ref={inputRef}
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary disabled:cursor-not-allowed disabled:opacity-50 [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-primary [&::-moz-range-thumb]:bg-background [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-primary [&::-webkit-slider-thumb]:bg-background [&::-webkit-slider-thumb]:shadow-sm"
          disabled={inert || !path}
          id={id}
          max={props.max}
          min={props.min}
          step={step}
          style={{
            background: `linear-gradient(to right, var(--primary) ${percent}%, var(--muted) ${percent}%)`,
          }}
          type="range"
          value={value}
          onBlur={(event) => commit(event.currentTarget.value)}
          onChange={(event) => {
            if (!path || !store) return;

            const next = Number(event.target.value);

            if (store.isBound(path)) {
              dirty.current = true;
              lastPreview.current = next;
              store.previewBound(path, next, step);
            } else {
              store.setText(path, next);
            }
          }}
          onKeyUp={(event) => commit(event.currentTarget.value)}
          onPointerUp={(event) => commit(event.currentTarget.value)}
        />
      )}
      <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
        <span>{formatStepValue(props.min, step)}</span>
        <span>{formatStepValue(props.max, step)}</span>
      </div>
    </div>
  );
}

export function LiveBlockChart({
  props,
}: {
  props: Readonly<{
    chartType?: 'area' | 'bar' | 'line' | 'pie';
    data: ReadonlyArray<
      Readonly<{
        display?: string;
        label: string;
        value: number;
      }>
    >;
    format?: 'currency' | 'number';
    height?: number;
    highlightLabel?: string;
    title?: string;
  }>;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);

  React.useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;

    const update = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setMeasuredWidth(next);
    };

    update();
    return observeResize(node, update);
  }, []);

  const projection = React.useMemo(
    () =>
      explainerChartPointsToProjection(
        (props.data ?? []).map((point) => ({
          display: point.display ?? '',
          label: point.label,
          value: point.value,
        })),
        props.chartType ?? 'bar',
        props.title
      ),
    [props.chartType, props.data, props.title]
  );

  const chartWidth = measuredWidth ? Math.max(260, measuredWidth) : 640;
  const chartHeight =
    measuredWidth !== null && measuredWidth < 480
      ? Math.min(props.height ?? 180, 180)
      : (props.height ?? 220);

  return (
    <figure className="flex flex-col gap-1.5" data-slot="live-block-chart">
      {props.title ? (
        <figcaption className="text-xs font-medium text-muted-foreground">
          {props.title}
        </figcaption>
      ) : null}
      <div ref={containerRef} className="w-full">
        {projection.buckets.length > 0 ? (
          <RecordsChartSvg
            className="block h-auto w-full"
            format={props.format}
            height={chartHeight}
            highlightLabel={props.highlightLabel}
            projection={projection}
            title={props.title}
            width={chartWidth}
          />
        ) : (
          <div className="flex h-24 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            No data yet
          </div>
        )}
      </div>
    </figure>
  );
}

export function LiveBlockFormula({
  props,
}: {
  props: Readonly<{
    displayMode?: boolean;
    label?: string;
    latex: string;
    params?: Record<string, unknown>;
  }>;
}) {
  // Validate against the live state every render: params change after the spec was checked.
  const checked = interpolateExplainerLatex(props.latex, props.params);
  const latex = checked.ok ? checked.latex : null;
  const displayMode = props.displayMode ?? true;
  const html = React.useMemo(
    () =>
      latex === null
        ? null
        : katex.renderToString(latex, { ...KATEX_OPTIONS, displayMode }),
    [displayMode, latex]
  );

  return (
    <div className="flex flex-col gap-1" data-slot="live-block-formula">
      {props.label ? (
        <span className="text-xs font-medium text-muted-foreground">
          {props.label}
        </span>
      ) : null}
      {html === null ? (
        <span className="text-xs text-destructive">
          This formula was blocked by the safety check.
        </span>
      ) : (
        <div
          ref={mountFormula}
          className="overflow-x-auto rounded-md bg-muted/40 px-3 py-2 text-foreground"
          // oxlint-disable-next-line react/no-danger -- KaTeX output with trust: false from a validated template.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}

function mountFormula(element: HTMLDivElement | null) {
  if (element) ensureKatexStylesheet(element.ownerDocument);
}

function DiagramBoardActions({
  boardId,
  canEdit,
  editor,
  nodeStatuses,
  source,
  sourcePath,
}: {
  boardId: string;
  canEdit: boolean;
  editor: Editor;
  nodeStatuses?: Record<string, unknown>;
  source: string;
  sourcePath?: string;
}) {
  const { store } = React.useContext(LiveBlockRuntimeContext);
  const boardFound = useEditorSelector(
    (current) =>
      hasPlugin(current, BoardPlugin) && nodesById(current, boardId) !== null
  );

  if (!canEdit || !boardFound) return null;

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        aria-label="Sync to Board"
        className="extend-touch-target h-9 gap-1 rounded-full px-2.5 text-xs text-muted-foreground md:h-6 md:px-2"
        size="xs"
        title="Draw this flowchart on the board; synced shapes update in place"
        type="button"
        variant="ghost"
        onClick={() =>
          syncDiagramToBoard(editor, { boardId, nodeStatuses, source })
        }
      >
        <ArrowDownToLineIcon className="size-3" />
        <span>
          Sync<span className="hidden sm:inline"> to Board</span>
        </span>
      </Button>
      {sourcePath && store ? (
        <Button
          aria-label="Pull from Board"
          className="extend-touch-target h-9 gap-1 rounded-full px-2.5 text-xs text-muted-foreground md:h-6 md:px-2"
          size="xs"
          title="Rewrite this flowchart from the board's shapes and arrows"
          type="button"
          variant="ghost"
          onClick={() => {
            const next = readBoardAsMermaid(editor, boardId, source);

            if (next !== null && next !== source) store.set(sourcePath, next);
          }}
        >
          <ArrowUpToLineIcon className="size-3" />
          <span>
            Pull<span className="hidden sm:inline"> from Board</span>
          </span>
        </Button>
      ) : null}
    </div>
  );
}

export function LiveBlockDiagram({
  bindings,
  props,
}: {
  bindings?: Record<string, string>;
  props: Readonly<{
    activeStep?: number;
    boardId?: string;
    height?: number;
    nodeStatuses?: Record<string, unknown>;
    source: string;
    title?: string;
  }>;
}) {
  const { canEdit, editor, inDiffView, inert } = React.useContext(
    LiveBlockRuntimeContext
  );
  const { resolvedTheme } = useTheme();
  const [domDark, setDomDark] = React.useState(false);

  React.useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDomDark(root.classList.contains('dark'));

    sync();

    const observer = new MutationObserver(sync);

    observer.observe(root, { attributeFilter: ['class'], attributes: true });

    return () => observer.disconnect();
  }, []);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);

  React.useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;

    const update = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setMeasuredWidth(next);
    };

    update();
    return observeResize(node, update);
  }, []);

  const isNarrow = measuredWidth !== null && measuredWidth < 480;
  const isDark = resolvedTheme === 'dark' || domDark;
  const [boundStep, setBoundStep] = useBoundProp(
    props.activeStep,
    bindings?.activeStep
  );
  const [localStep, setLocalStep] = React.useState(props.activeStep ?? 0);
  const activeStep = bindings?.activeStep ? (boundStep ?? 0) : localStep;
  const setStep = bindings?.activeStep ? setBoundStep : setLocalStep;
  const source = props.source ?? '';
  const isSvg = SVG_SOURCE_RE.test(source);
  const displaySource =
    !isSvg && isNarrow
      ? source.replace(/^(\s*(?:flowchart|graph)\s+)LR\b/iu, '$1TD')
      : source;
  const picture = React.useMemo(() => {
    // Validate against the live state every render: the source may come from state.
    const checked = validateExplainerDiagramSource(displaySource);

    if (!checked.ok) return checked;
    if (isSvg) {
      const svg = svgToSafeDataUrl(displaySource);

      return svg.ok ? { ...svg, activeStepInfo: null, steps: [] } : svg;
    }

    const rendered = renderMermaidFlowchartSvg(displaySource, {
      activeStep,
      nodeStatuses: props.nodeStatuses,
      theme: isDark ? 'dark' : 'light',
    });

    return rendered.ok ? { ...rendered, steps: rendered.ast.steps } : rendered;
  }, [activeStep, displaySource, isDark, isSvg, props.nodeStatuses]);
  const title = props.title ?? 'Interactive diagram';

  return (
    <figure className="flex flex-col gap-2" data-slot="live-block-diagram">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <figcaption className="min-w-0 truncate text-xs font-medium text-muted-foreground">
          {title}
        </figcaption>
        {props.boardId && editor && !isSvg ? (
          <DiagramBoardActions
            boardId={props.boardId}
            canEdit={canEdit}
            editor={editor}
            nodeStatuses={props.nodeStatuses}
            source={source}
            sourcePath={bindings?.source}
          />
        ) : null}
      </div>
      {picture.ok ? (
        <div
          ref={containerRef}
          className="flex justify-center overflow-x-auto rounded-lg border bg-background p-1 sm:p-2"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- Sanitized SVG travels only as a data: URL in <img>, never inline markup. */}
          <img
            alt={title}
            className="h-auto max-w-full"
            draggable={false}
            src={picture.url}
            style={{
              maxHeight: isNarrow
                ? Math.max(props.height ?? 360, 420)
                : (props.height ?? 360),
            }}
          />
        </div>
      ) : (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          {picture.reason}
        </p>
      )}
      {picture.ok && picture.steps.length > 0 ? (
        <div className="flex flex-col gap-2">
          {!inDiffView ? (
            <div className="flex items-center gap-1 sm:gap-1.5">
              <Button
                aria-label="Previous step"
                className="extend-touch-target size-9 shrink-0 rounded-full md:size-7"
                disabled={inert || activeStep <= 0}
                size="icon-xs"
                type="button"
                variant="outline"
                onClick={() => setStep(Math.max(0, activeStep - 1))}
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
                {picture.steps.map((step) => (
                  <button
                    key={step.index}
                    aria-current={
                      step.index === activeStep ? 'step' : undefined
                    }
                    className={cn(
                      'extend-touch-target h-9 shrink-0 rounded-full border px-2.5 text-xs font-medium transition-colors md:h-7',
                      step.index === activeStep
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                    )}
                    disabled={inert}
                    type="button"
                    onClick={() => setStep(step.index)}
                  >
                    {step.index + 1}. {step.title}
                  </button>
                ))}
              </div>
              <Button
                aria-label="Next step"
                className="extend-touch-target size-9 shrink-0 rounded-full md:size-7"
                disabled={inert || activeStep >= picture.steps.length - 1}
                size="icon-xs"
                type="button"
                variant="outline"
                onClick={() =>
                  setStep(Math.min(picture.steps.length - 1, activeStep + 1))
                }
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          ) : null}
          {picture.activeStepInfo ? (
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">
                {picture.activeStepInfo.title}.
              </span>{' '}
              {picture.activeStepInfo.caption}
            </p>
          ) : null}
        </div>
      ) : null}
    </figure>
  );
}
