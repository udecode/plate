import {
  evaluateVisibility,
  getByPath,
  resolveElementProps,
  type StateModel,
  type UIElement,
} from '@json-render/core';
import katex from 'katex';
import { childrenGet, recordGet } from 'platejs';
import {
  buildExplainerWorkbookSnapshot,
  explainerChartPointsToProjection,
  formatStepValue,
  interpolateExplainerLatex,
  isSafeLiveBlockUrl,
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  MAX_LIVE_BLOCK_DEPTH,
  MAX_LIVE_BLOCK_NODES,
  MAX_LIVE_BLOCK_REPEAT_ITEMS,
  mergeLiveBlockState,
  renderMermaidFlowchartSvg,
  resolveExplainerRecordBindings,
  sanitizeExplainerBindings,
  svgToSafeDataUrl,
  validateExplainerDiagramSource,
} from 'platejs/explainer';
import { EditorElement, type EditorElementProps } from 'platejs/static';
import * as React from 'react';

import {
  BaseLiveBlockPlugin,
  liveBlockDocStateSet,
  type LiveBlockElement,
  sanitizeLiveBlockSpec,
} from './live-block-schema';
import { RecordsChartSvg, readStaticWorkbook } from './records-static';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SVG_SOURCE_RE = /^\s*(?:<svg|<\?xml|<!doctype)/i;

const staticDiagramPicture = (
  source: string,
  activeStep: number,
  nodeStatuses: unknown
) => {
  if (SVG_SOURCE_RE.test(source)) {
    const svg = svgToSafeDataUrl(source);

    return svg.ok ? { step: null, stepCount: 0, url: svg.url } : null;
  }

  const rendered = renderMermaidFlowchartSvg(source, {
    activeStep,
    nodeStatuses: isPlainObject(nodeStatuses) ? nodeStatuses : undefined,
  });

  return rendered.ok
    ? {
        step: rendered.activeStepInfo,
        stepCount: rendered.ast.steps.length,
        url: rendered.url,
      }
    : null;
};

const renderStaticDiagram = (
  props: Record<string, unknown>,
  key: string
): React.ReactNode => {
  const source = typeof props.source === 'string' ? props.source : '';
  const title =
    typeof props.title === 'string' && props.title
      ? props.title
      : 'Interactive diagram';
  const activeStep =
    typeof props.activeStep === 'number' ? props.activeStep : 0;

  if (!validateExplainerDiagramSource(source).ok) return null;

  const picture = staticDiagramPicture(source, activeStep, props.nodeStatuses);

  if (!picture) return null;

  const { step, stepCount, url } = picture;

  return (
    <figure
      key={key}
      className="flex flex-col gap-2"
      data-slot="live-block-diagram"
    >
      <figcaption className="text-xs font-medium text-muted-foreground">
        {title}
      </figcaption>
      <div className="flex justify-center rounded-lg border border-border bg-muted/20 p-3">
        {/* oxlint-disable-next-line nextjs/no-img-element -- Sanitized SVG travels only as a data: URL in <img>, never inline markup. */}
        <img alt={title} className="h-auto max-w-full" src={url} />
      </div>
      {step ? (
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">
            Step {step.index + 1} of {stepCount}: {step.title}.
          </span>{' '}
          {step.caption}
        </p>
      ) : null}
    </figure>
  );
};

const GAP_CLASSES: Readonly<Record<string, string>> = {
  lg: 'gap-4',
  md: 'gap-3',
  sm: 'gap-2',
  xs: 'gap-1.5',
};

const ALIGN_CLASSES: Readonly<Record<string, string>> = {
  baseline: 'items-baseline',
  center: 'items-center',
  end: 'items-end',
  start: 'items-start',
  stretch: 'items-stretch',
};

const JUSTIFY_CLASSES: Readonly<Record<string, string>> = {
  between: 'justify-between',
  center: 'justify-center',
  end: 'justify-end',
  start: 'justify-start',
};

const GRID_COL_CLASSES: Readonly<Record<number, string>> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 @[420px]/live-block:grid-cols-2',
  3: 'grid-cols-1 @[480px]/live-block:grid-cols-3',
  4: 'grid-cols-1 @[420px]/live-block:grid-cols-2 @[640px]/live-block:grid-cols-4',
};

const asText = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : fallback;

const renderStaticNode = (
  element: UIElement,
  props: Record<string, unknown>,
  children: React.ReactNode,
  key: string,
  allowRemoteMediaUrl?: (url: string) => boolean
): React.ReactNode => {
  switch (element.type) {
    case 'Stack': {
      const horizontal = props.direction === 'horizontal';
      const gap = GAP_CLASSES[asText(props.gap, 'sm')] ?? 'gap-2';
      const align = ALIGN_CLASSES[asText(props.align)] ?? '';
      const justify = JUSTIFY_CLASSES[asText(props.justify)] ?? '';
      const wrap = props.wrap ? 'flex-wrap' : '';

      return (
        <div
          key={key}
          className={`flex ${horizontal ? 'flex-row' : 'flex-col'} ${gap} ${align} ${justify} ${wrap}`.trim()}
          data-slot="live-block-stack"
        >
          {children}
        </div>
      );
    }
    case 'Grid': {
      const cols =
        GRID_COL_CLASSES[Number(props.columns ?? 2)] ??
        'grid-cols-1 @[420px]:grid-cols-2';
      const gap = GAP_CLASSES[asText(props.gap, 'sm')] ?? 'gap-2';

      return (
        <div
          key={key}
          className={`grid ${cols} ${gap}`}
          data-slot="live-block-grid"
        >
          {children}
        </div>
      );
    }
    case 'Card': {
      const active = Boolean(props.active);
      const highlighted = Boolean(props.highlighted);

      return (
        <div
          key={key}
          className={`rounded-lg border bg-card p-3.5 text-card-foreground shadow-xs ${active ? 'border-primary ring-1 ring-primary/30' : highlighted ? 'border-foreground/30' : 'border-border'}`}
          data-slot="live-block-card"
          data-state={active ? 'active' : 'idle'}
        >
          {typeof props.title === 'string' && props.title ? (
            <div className="mb-1 text-sm font-medium text-foreground">
              {props.title}
            </div>
          ) : null}
          {typeof props.description === 'string' && props.description ? (
            <div className="mb-2 text-xs text-muted-foreground">
              {props.description}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">{children}</div>
        </div>
      );
    }
    case 'CardHeader': {
      return (
        <div key={key} className="mb-2 flex flex-col gap-1">
          {typeof props.title === 'string' && props.title ? (
            <div className="text-sm font-semibold">{props.title}</div>
          ) : null}
          {typeof props.description === 'string' && props.description ? (
            <div className="text-xs text-muted-foreground">
              {props.description}
            </div>
          ) : null}
          {children}
        </div>
      );
    }
    case 'CardContent': {
      return (
        <div key={key} className="flex flex-col gap-2">
          {children}
        </div>
      );
    }
    case 'CardFooter': {
      return (
        <div key={key} className="mt-2 flex items-center gap-2 pt-2">
          {children}
        </div>
      );
    }
    case 'Heading': {
      const text = typeof props.text === 'string' ? props.text : '';
      if (props.level === 'h2') {
        return (
          <h2 key={key} className="text-base font-semibold tracking-tight">
            {text}
          </h2>
        );
      }
      if (props.level === 'h4') {
        return (
          <h4
            key={key}
            className="text-xs font-semibold tracking-wide uppercase"
          >
            {text}
          </h4>
        );
      }
      return (
        <h3 key={key} className="text-sm font-semibold">
          {text}
        </h3>
      );
    }
    case 'Text': {
      const toneClass =
        props.tone === 'muted'
          ? 'm-0! text-xs! text-muted-foreground!'
          : props.tone === 'strong'
            ? 'm-0! text-sm! font-medium! text-foreground!'
            : 'm-0! text-sm! text-foreground!';

      return (
        <p key={key} className={toneClass}>
          {typeof props.content === 'string' ? props.content : ''}
        </p>
      );
    }
    case 'Badge': {
      return (
        <span
          key={key}
          className="inline-flex items-center rounded-md border border-border bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
          data-slot="live-block-badge"
        >
          {typeof props.label === 'string' ? props.label : ''}
        </span>
      );
    }
    case 'Metric': {
      return (
        <div
          key={key}
          className="flex flex-col gap-0.5"
          data-slot="live-block-metric"
        >
          {typeof props.label === 'string' && props.label ? (
            <span className="text-xs text-muted-foreground">{props.label}</span>
          ) : null}
          <div className="flex flex-col gap-0.5">
            <span className="text-xl font-semibold tabular-nums">
              {asText(props.value)}
            </span>
            {typeof props.caption === 'string' && props.caption ? (
              <span className="text-xs text-muted-foreground">
                {props.caption}
              </span>
            ) : null}
          </div>
        </div>
      );
    }
    case 'Progress': {
      const value = Math.max(0, Math.min(100, Number(props.value ?? 0)));

      return (
        <div
          key={key}
          className="flex flex-col gap-1"
          data-slot="live-block-progress"
        >
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {typeof props.label === 'string' ? props.label : 'Progress'}
            </span>
            <span className="font-medium text-foreground tabular-nums">
              {value}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${value}%` }}
            />
          </div>
        </div>
      );
    }
    case 'Separator': {
      return <hr key={key} className="my-1 border-border" />;
    }
    case 'Slider': {
      const min = Number(props.min ?? 0);
      const max = Number(props.max ?? 100);
      const step = typeof props.step === 'number' ? props.step : 1;
      const value = Math.min(max, Math.max(min, Number(props.value ?? min)));
      const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;

      return (
        <div
          key={key}
          className="flex flex-col gap-1.5"
          data-slot="live-block-slider"
        >
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-muted-foreground">
              {asText(props.label, 'Value')}
            </span>
            <span className="text-sm font-semibold text-foreground tabular-nums">
              {formatStepValue(value, step)}
              {typeof props.unit === 'string' ? (
                <span className="ms-0.5 text-xs font-normal text-muted-foreground">
                  {props.unit}
                </span>
              ) : null}
            </span>
          </div>
          <div className="relative h-1.5 w-full rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
            <span>{formatStepValue(min, step)}</span>
            <span>{formatStepValue(max, step)}</span>
          </div>
        </div>
      );
    }
    case 'Chart': {
      const data = Array.isArray(props.data) ? props.data : [];
      const chartType =
        props.chartType === 'area' ||
        props.chartType === 'line' ||
        props.chartType === 'pie'
          ? props.chartType
          : 'bar';
      const title = typeof props.title === 'string' ? props.title : undefined;
      const projection = explainerChartPointsToProjection(
        data.filter(isPlainObject).map((point) => ({
          display: typeof point.display === 'string' ? point.display : '',
          label: asText(point.label),
          value: typeof point.value === 'number' ? point.value : Number.NaN,
        })),
        chartType,
        title
      );

      return (
        <figure
          key={key}
          className="flex flex-col gap-1.5"
          data-slot="live-block-chart"
        >
          {title ? (
            <figcaption className="text-xs font-medium text-muted-foreground">
              {title}
            </figcaption>
          ) : null}
          {projection.buckets.length > 0 ? (
            <RecordsChartSvg
              className="h-auto w-full"
              format={
                props.format === 'currency' || props.format === 'number'
                  ? props.format
                  : undefined
              }
              height={typeof props.height === 'number' ? props.height : 220}
              highlightLabel={
                typeof props.highlightLabel === 'string'
                  ? props.highlightLabel
                  : undefined
              }
              projection={projection}
              title={title}
            />
          ) : (
            <div className="rounded-md border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
              No data yet
            </div>
          )}
        </figure>
      );
    }
    case 'Diagram': {
      return renderStaticDiagram(props, key);
    }
    case 'Formula': {
      const checked = interpolateExplainerLatex(
        props.latex,
        isPlainObject(props.params) ? props.params : undefined
      );

      if (!checked.ok) return null;

      const html = katex.renderToString(checked.latex, {
        displayMode: props.displayMode !== false,
        maxExpand: 100,
        maxSize: 10,
        throwOnError: false,
        trust: false,
      });

      return (
        <div
          key={key}
          className="flex flex-col gap-1"
          data-slot="live-block-formula"
        >
          {typeof props.label === 'string' && props.label ? (
            <span className="text-xs font-medium text-muted-foreground">
              {props.label}
            </span>
          ) : null}
          <div
            className="overflow-x-auto rounded-md bg-muted/40 px-3 py-2"
            // oxlint-disable-next-line react/no-danger -- KaTeX output with trust: false from a validated template.
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      );
    }
    case 'Link': {
      const href = typeof props.href === 'string' ? props.href : '';
      const label = typeof props.label === 'string' ? props.label : href;

      if (!isSafeLiveBlockUrl(href, 'navigation')) {
        return (
          <span key={key} className="text-sm text-muted-foreground">
            {label}
          </span>
        );
      }

      return (
        <a
          key={key}
          className="text-sm font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground"
          href={href}
          rel="noopener noreferrer"
          target="_blank"
        >
          {label}
        </a>
      );
    }
    case 'Image': {
      const src = typeof props.src === 'string' ? props.src : '';

      if (!isSafeLiveBlockUrl(src, 'image', { allowRemoteMediaUrl })) {
        return null;
      }

      return (
        // oxlint-disable-next-line nextjs/no-img-element -- Static HTML export renders standard <img>.
        <img
          key={key}
          alt={typeof props.alt === 'string' ? props.alt : ''}
          className="max-h-64 rounded-md border border-border object-cover"
          src={src}
        />
      );
    }
    case 'Button': {
      const active = Boolean(props.active);
      const variant = props.variant ?? (active ? 'default' : 'outline');
      const cls =
        variant === 'default'
          ? 'bg-primary text-primary-foreground border-primary'
          : variant === 'secondary'
            ? 'bg-secondary text-secondary-foreground border-transparent'
            : 'bg-background text-foreground border-border';

      return (
        <span
          key={key}
          className={`inline-flex items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium ${cls}`}
          data-slot="live-block-button"
          data-state={active ? 'active' : 'idle'}
        >
          {typeof props.label === 'string' ? props.label : ''}
        </span>
      );
    }
    case 'Switch': {
      const checked = Boolean(props.checked);

      return (
        <div
          key={key}
          className="inline-flex items-center gap-2 text-xs"
          data-slot="live-block-switch"
          data-state={checked ? 'checked' : 'unchecked'}
        >
          <span
            className={`inline-block h-4 w-7 rounded-full border p-0.5 ${checked ? 'border-primary bg-primary' : 'border-border bg-muted'}`}
          />
          {typeof props.label === 'string' ? <span>{props.label}</span> : null}
        </div>
      );
    }
    case 'Input': {
      return (
        <div key={key} className="flex flex-col gap-1">
          {typeof props.label === 'string' && props.label ? (
            <span className="text-xs font-medium text-muted-foreground">
              {props.label}
            </span>
          ) : null}
          <span className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm">
            {asText(props.value ?? props.placeholder)}
          </span>
        </div>
      );
    }
    case 'Tabs': {
      const options = Array.isArray(props.options) ? props.options : [];
      const current = typeof props.value === 'string' ? props.value : '';

      return (
        <div
          key={key}
          className="inline-flex items-center gap-1 rounded-lg bg-muted p-1"
          data-slot="live-block-tabs"
        >
          {options.map((option, idx) => {
            if (!option || typeof option !== 'object') return null;
            const rec = option as Record<string, unknown>;
            const val = asText(rec.value, String(idx));
            const active = val === current;

            return (
              <span
                key={val}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${active ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'}`}
                data-state={active ? 'active' : 'inactive'}
              >
                {asText(rec.label, val)}
              </span>
            );
          })}
        </div>
      );
    }
    case 'Table': {
      const columns = Array.isArray(props.columns) ? props.columns : [];
      const rows = Array.isArray(props.rows) ? props.rows : [];

      return (
        <div
          key={key}
          className="overflow-x-auto rounded-md border border-border"
        >
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-muted/50">
              <tr>
                {columns.map((col, idx) => {
                  const rec = col as Record<string, unknown>;
                  const colKey = asText(rec.key, String(idx));
                  return (
                    <th key={colKey} className="px-3 py-2 font-medium">
                      {asText(rec.label ?? rec.key)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, MAX_LIVE_BLOCK_REPEAT_ITEMS).map((row, rowIdx) => {
                const rec = (row ?? {}) as Record<string, unknown>;
                return (
                  <tr
                    key={rowIdx}
                    className="border-b border-border last:border-0"
                  >
                    {columns.map((col, colIdx) => {
                      const colRec = col as Record<string, unknown>;
                      const colKey = asText(colRec.key, String(colIdx));
                      return (
                        <td key={colKey} className="px-3 py-2">
                          {asText(rec[colKey])}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }
    default: {
      return null;
    }
  }
};

/**
 * Pure `@json-render/core` static React tree renderer (zero hooks, zero
 * `@json-render/react` import, true zero-JS React Server Component safe).
 */
export function renderLiveBlockStaticTree(
  rawSpec: unknown,
  effectiveState?: StateModel,
  options?: Readonly<{ allowRemoteMediaUrl?: (url: string) => boolean }>
): React.ReactNode {
  const spec = sanitizeLiveBlockSpec(rawSpec, {
    allowRemoteMediaUrl: options?.allowRemoteMediaUrl,
    ...(effectiveState ? { effectiveState } : {}),
  });

  if (!spec) return null;

  const stateModel = effectiveState ?? spec.state ?? {};
  const ancestors = new Set<string>();
  let expandedNodes = 0;

  const walk = (
    elementKey: string,
    depth: number,
    instanceKey: string,
    repeatItem?: unknown,
    repeatIndex?: number
  ): React.ReactNode => {
    if (depth > MAX_LIVE_BLOCK_DEPTH || expandedNodes >= MAX_LIVE_BLOCK_NODES) {
      return null;
    }
    if (ancestors.has(elementKey)) return null;

    const el = spec.elements[elementKey];
    if (!el) return null;

    const ctx = {
      functions: LIVE_BLOCK_COMPUTED_FUNCTIONS,
      repeatIndex,
      repeatItem,
      stateModel,
    };

    if (el.visible !== undefined && !evaluateVisibility(el.visible, ctx)) {
      return null;
    }

    expandedNodes += 1;
    const resolvedProps = resolveElementProps(el.props ?? {}, ctx);

    ancestors.add(elementKey);

    let renderedChildren: React.ReactNode = null;

    if (typeof el.repeat?.statePath === 'string') {
      const items = getByPath(stateModel, el.repeat.statePath);

      if (Array.isArray(items)) {
        const capped = items.slice(0, MAX_LIVE_BLOCK_REPEAT_ITEMS);

        renderedChildren = capped.map((item, idx) =>
          (el.children ?? []).map((childKey) =>
            walk(
              childKey,
              depth + 1,
              `${instanceKey}:${idx}:${childKey}`,
              item,
              idx
            )
          )
        );
      }
    } else if (el.children && el.children.length > 0) {
      renderedChildren = el.children.map((childKey) =>
        walk(
          childKey,
          depth + 1,
          `${instanceKey}:${childKey}`,
          repeatItem,
          repeatIndex
        )
      );
    }

    ancestors.delete(elementKey);

    return renderStaticNode(
      el,
      resolvedProps,
      renderedChildren,
      instanceKey,
      options?.allowRemoteMediaUrl
    );
  };

  return walk(spec.root, 0, spec.root);
}

/**
 * Zero-JS React Server Component renderer for `liveBlock` void elements inside
 * `EditorStatic` and `renderStaticHtml`. Imports zero `@json-render/react`.
 */
export function LiveBlockStatic(
  props: EditorElementProps<typeof BaseLiveBlockPlugin>
) {
  const { children, editor, element } = props;
  const el = element as unknown as Partial<LiveBlockElement>;
  const stateMode = el.stateMode === 'local' ? 'local' : 'document';
  const stateVersion =
    typeof el.stateVersion === 'number' ? el.stateVersion : 1;
  const blockId = typeof el.id === 'string' ? el.id : '';
  const docRecord =
    stateMode === 'document' && blockId
      ? recordGet(editor, liveBlockDocStateSet, blockId)
      : undefined;
  const rawSpec = el.spec;
  const baseState =
    rawSpec && typeof rawSpec === 'object' && 'state' in rawSpec
      ? rawSpec.state
      : undefined;
  const bindings = sanitizeExplainerBindings(el.bindings);
  const workbook =
    bindings.length > 0 ? readStaticWorkbook(childrenGet(editor)) : null;
  const boundOverlay = workbook
    ? resolveExplainerRecordBindings(
        bindings,
        buildExplainerWorkbookSnapshot(workbook.extraction, workbook.evaluation)
      ).overlay
    : {};
  const effectiveState = mergeLiveBlockState(
    mergeLiveBlockState(baseState, docRecord, stateVersion),
    { ...boundOverlay, $v: stateVersion },
    stateVersion
  );
  const spec = sanitizeLiveBlockSpec(rawSpec, { effectiveState });

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, 'data-diff-live-block': 'true' }}
      className="my-3"
    >
      <div
        className="@container/live-block rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs"
        data-live-block-mode={stateMode}
        data-slot="live-block-static"
      >
        {spec ? (
          <>
            {spec.title || spec.subtitle ? (
              <div className="mb-3 flex items-start justify-between gap-2 border-b border-border pb-2.5">
                <div>
                  {spec.title ? (
                    <div className="text-sm font-semibold text-foreground">
                      {spec.title}
                    </div>
                  ) : null}
                  {spec.subtitle ? (
                    <div className="text-xs text-muted-foreground">
                      {spec.subtitle}
                    </div>
                  ) : null}
                </div>
                <span
                  className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                  data-slot="live-block-header-actions"
                >
                  {stateMode === 'local' ? 'Personal' : 'Collaborative'}
                </span>
              </div>
            ) : null}
            {renderLiveBlockStaticTree(spec, effectiveState)}
          </>
        ) : (
          <div className="text-xs text-muted-foreground">
            Invalid live block specification.
          </div>
        )}
      </div>
      {children}
    </EditorElement>
  );
}

export const BaseLiveBlockKit = [
  BaseLiveBlockPlugin.configure({
    component: LiveBlockStatic,
  }),
];
