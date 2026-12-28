'use client';

import Link from 'next/link';
import type { Value } from 'platejs';
import {
  PlateView,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  HeadingPlugin,
  hiddenBoundaries,
  ParagraphPlugin,
  useCreateEditor,
  useElementSelected,
  nodeView,
} from 'platejs/react';
import { virtualized } from 'platejs/virtualized';
import React, {
  type Dispatch,
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createEditor as createSlateEditor } from 'slate';
import {
  Editable as SlateEditable,
  type RenderChunkProps,
  type RenderElementProps,
  Slate,
  withReact,
} from 'slate-react';

import { Button } from '@/components/ui/button';
import { EditorContainer } from '@/registry/components/editor/editor';

import {
  type ContentVisibilityMode,
  createHugeDocumentBenchmarkHref,
  createHugeDocumentValue,
  type EngineKind,
  type EngineStatistics,
  getMountedEngines,
  HUGE_DOCUMENT_BLOCK_OPTIONS,
  HUGE_DOCUMENT_CHUNK_SIZE_OPTIONS,
  HUGE_DOCUMENT_ENGINE_OPTIONS,
  type HugeDocumentConfig,
  type MountedEngines,
  STAT_METRICS,
} from './values/huge-document-value';

const hasPerfApi = (name: string) =>
  typeof window !== 'undefined' && name in window;

const PANE_FRAME = 'flex-none rounded-lg border border-border';
const PANE_BOX =
  'h-[560px] flex-none overflow-auto rounded-lg border border-border p-4';
const PLATE_SCROLL_BOX = 'h-[560px] overflow-y-auto p-4';

const PARAGRAPH_DOM_SPEC = Object.freeze({ tag: 'p' });

function HugeDocumentPlateParagraph(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  return <EditorElement {...props} as="p" />;
}
HugeDocumentPlateParagraph.domSpec = () => PARAGRAPH_DOM_SPEC;

function HugeDocumentPlateHeading(
  props: EditorElementProps<typeof HeadingPlugin>
) {
  return <EditorElement {...props} as={`h${props.element.level}` as const} />;
}
HugeDocumentPlateHeading.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof HeadingPlugin>['element'];
}) => ({ tag: `h${element.level ?? 1}` });

function SelectedPlateHeading(props: EditorElementProps<typeof HeadingPlugin>) {
  const selected = useElementSelected();
  return (
    <EditorElement
      {...props}
      as={`h${props.element.level}` as const}
      attributes={{
        ...props.attributes,
        'data-selected': selected ? '' : undefined,
      }}
      style={{ color: selected ? 'green' : undefined }}
    />
  );
}

const DEFAULT_PLATE_PLUGINS = [
  ParagraphPlugin,
  nodeView({
    spec: () => HugeDocumentPlateParagraph.domSpec(),
    type: ParagraphPlugin.key,
  }),
  HeadingPlugin,
  nodeView({
    spec: (element) => HugeDocumentPlateHeading.domSpec({ element }),
    type: HeadingPlugin.key,
  }),
];

const SELECTED_HEADING_PLATE_PLUGINS = [
  ParagraphPlugin,
  nodeView({
    spec: () => HugeDocumentPlateParagraph.domSpec(),
    type: ParagraphPlugin.key,
  }),
  HeadingPlugin,
  nodeView({
    component: SelectedPlateHeading,
    hydrate: 'eager',
    type: HeadingPlugin.key,
  }),
];

function useEngineStatistics(
  active: boolean,
  engine: EngineKind,
  onStatisticsChange: (engine: EngineKind, stats: EngineStatistics) => void
) {
  const [keyPresses, setKeyPresses] = useState<number[]>([]);
  const [lastLoaf, setLastLoaf] = useState<number | null>(null);
  const afterChange = useRef(false);

  useEffect(() => {
    onStatisticsChange(engine, {
      averageKeyPressDuration:
        keyPresses.length === 10
          ? Math.round(keyPresses.reduce((a, b) => a + b, 0) / 10)
          : null,
      lastKeyPressDuration: keyPresses[0] ?? null,
      lastLongAnimationFrameDuration: lastLoaf,
    });
  }, [engine, keyPresses, lastLoaf, onStatisticsChange]);

  useEffect(() => {
    const observers: PerformanceObserver[] = [];
    if (hasPerfApi('PerformanceEventTiming')) {
      const obs = new PerformanceObserver((list) => {
        if (!active) return;
        for (const entry of list.getEntries()) {
          if (entry.name !== 'keypress') continue;
          // @ts-expect-error browser EventTiming fields lag DOM lib typings
          const ms = Math.round(entry.processingEnd - entry.processingStart);
          setKeyPresses((prev) => [ms, ...prev.slice(0, 9)]);
        }
      });
      // @ts-expect-error browser durationThreshold option lags DOM lib typings
      obs.observe({ durationThreshold: 16, type: 'event' });
      observers.push(obs);
    }
    if (hasPerfApi('PerformanceLongAnimationFrameTiming')) {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!afterChange.current) continue;
          setLastLoaf(Math.round(entry.duration));
          afterChange.current = false;
        }
      });
      obs.observe({ type: 'long-animation-frame' });
      observers.push(obs);
    }
    return () => {
      for (const obs of observers) obs.disconnect();
    };
  }, [active]);

  return useCallback(() => {
    afterChange.current = true;
  }, []);
}

function PlatePaneContent({
  config,
  initialValue,
  onCommit,
}: {
  config: HugeDocumentConfig;
  initialValue: Value;
  onCommit: () => void;
}) {
  const editor = useCreateEditor({
    initialValue,
    plugins: config.showSelectedHeadings
      ? SELECTED_HEADING_PLATE_PLUGINS
      : DEFAULT_PLATE_PLUGINS,
  });
  const viewClass =
    config.contentVisibilityMode === 'element'
      ? `${PLATE_SCROLL_BOX} [&_[data-editor-node=element]]:[content-visibility:auto]`
      : PLATE_SCROLL_BOX;
  const features = useMemo(
    () =>
      config.chunking
        ? [virtualized({ estimatedBlockSize: 72, overscan: 6 })]
        : [hiddenBoundaries()],
    [config.chunking]
  );
  return (
    <EditorRoot editor={editor} onCommit={onCommit}>
      <EditorContainer className={PANE_FRAME}>
        <PlateView
          className={viewClass}
          placeholder="Enter some text…"
          spellCheck
          features={features}
        />
      </EditorContainer>
    </EditorRoot>
  );
}

function SlatePaneContent({
  config,
  initialValue,
  onChange,
}: {
  config: HugeDocumentConfig;
  initialValue: Value;
  onChange: () => void;
}) {
  const [editor] = useState(() => {
    const next = withReact(createSlateEditor());
    next.getChunkSize = (node) =>
      config.chunking && node === next ? config.chunkSize : null;
    return next;
  });
  const cv = config.contentVisibilityMode;
  const renderElement = useCallback(
    ({ attributes, children, element }: RenderElementProps) => {
      const Tag =
        'type' in element && element.type === 'heading-one' ? 'h1' : 'p';
      return (
        <Tag
          {...attributes}
          style={{ contentVisibility: cv === 'element' ? 'auto' : undefined }}
        >
          {children}
        </Tag>
      );
    },
    [cv]
  );
  const renderChunk = useCallback(
    ({ attributes, children, lowest }: RenderChunkProps) => (
      <div
        {...attributes}
        className={config.chunkOutlines ? 'mb-5 border border-red-500 p-5' : ''}
        style={{
          containIntrinsicSize:
            cv === 'chunk' && lowest
              ? `auto ${config.chunkSize * 60}px`
              : undefined,
          contentVisibility: cv === 'chunk' && lowest ? 'auto' : undefined,
        }}
      >
        {children}
      </div>
    ),
    [config.chunkOutlines, config.chunkSize, cv]
  );
  return (
    <div className={PANE_BOX}>
      <Slate
        editor={editor}
        initialValue={
          initialValue as unknown as Parameters<typeof Slate>[0]['initialValue']
        }
        onChange={onChange}
      >
        <SlateEditable
          placeholder="Enter some text…"
          renderChunk={config.chunkDivs ? renderChunk : undefined}
          renderElement={renderElement}
          spellCheck
        />
      </Slate>
    </div>
  );
}

export function EnginePane({
  active,
  config,
  engine,
  onFocus,
  onStatisticsChange,
  rendering,
}: {
  active: boolean;
  config: HugeDocumentConfig;
  engine: EngineKind;
  onFocus: (engine: EngineKind) => void;
  onStatisticsChange: (engine: EngineKind, stats: EngineStatistics) => void;
  rendering: boolean;
}) {
  const markChange = useEngineStatistics(active, engine, onStatisticsChange);
  const [slateReady, setSlateReady] = useState(engine !== 'upstream-slate');

  useEffect(() => {
    if (engine !== 'upstream-slate' || rendering) return undefined;
    const rafId = window.requestAnimationFrame(() => {
      setSlateReady(true);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [engine, rendering]);

  const initialValue = useMemo(
    () =>
      slateReady
        ? createHugeDocumentValue({ blocks: config.blocks, engine })
        : [],
    [config.blocks, engine, slateReady]
  );
  const body =
    rendering || !slateReady ? (
      <div className={PANE_BOX}>Rendering&hellip;</div>
    ) : engine === 'plate' ? (
      <PlatePaneContent
        config={config}
        initialValue={initialValue}
        onCommit={markChange}
      />
    ) : (
      <SlatePaneContent
        config={config}
        initialValue={initialValue}
        onChange={markChange}
      />
    );
  return (
    <section
      className="flex min-w-0 flex-col gap-3"
      onFocusCapture={() => onFocus(engine)}
    >
      <h2 className="m-0">{engine === 'plate' ? 'Plate' : 'Upstream Slate'}</h2>
      {config.strictMode ? <StrictMode>{body}</StrictMode> : body}
    </section>
  );
}

const Dropdown = ({
  label,
  onChange,
  options,
  value,
}: {
  label: React.ReactNode;
  onChange: (value: string) => void;
  options: ReadonlyArray<[string, string]>;
  value: string;
}) => (
  <p>
    <label>
      {label}{' '}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  </p>
);

export function PerformanceControls({
  config,
  setConfig,
  statistics,
}: {
  config: HugeDocumentConfig;
  setConfig: Dispatch<Partial<HugeDocumentConfig>>;
  statistics: Record<EngineKind, EngineStatistics>;
}) {
  const eventTiming = hasPerfApi('PerformanceEventTiming');
  const mounted = getMountedEngines(config);
  const stat = (engine: EngineKind, api: string, value: number | null) =>
    !mounted.includes(engine)
      ? 'Not mounted'
      : hasPerfApi(api)
        ? (value ?? '-')
        : 'Not supported';

  const check = (
    key:
      | 'chunkDivs'
      | 'chunkOutlines'
      | 'chunking'
      | 'showSelectedHeadings'
      | 'strictMode',
    label: React.ReactNode
  ) => (
    <p>
      <label>
        <input
          checked={config[key]}
          type="checkbox"
          onChange={(e) => setConfig({ [key]: e.target.checked })}
        />{' '}
        {label}
      </label>
    </p>
  );

  const visibilityOptions: Array<[string, string]> = [
    ['none', 'None'],
    ['element', 'Elements'],
    ...(config.chunking && config.chunkDivs
      ? ([['chunk', 'Lowest chunks']] as Array<[string, string]>)
      : []),
  ];

  return (
    <div className="performance-controls">
      <div className="mb-4">
        <Button asChild size="sm" variant="outline">
          <Link href={createHugeDocumentBenchmarkHref(config)} prefetch={false}>
            Open in benchmark mode
          </Link>
        </Button>
      </div>

      <Dropdown
        label="Blocks:"
        options={HUGE_DOCUMENT_BLOCK_OPTIONS}
        value={String(config.blocks)}
        onChange={(v) => setConfig({ blocks: Number.parseInt(v, 10) })}
      />
      <Dropdown
        label="Mounted editors:"
        options={HUGE_DOCUMENT_ENGINE_OPTIONS}
        value={config.mountedEngines}
        onChange={(v) => setConfig({ mountedEngines: v as MountedEngines })}
      />

      <details>
        <summary>Configuration</summary>
        {check('chunking', 'Virtualization / chunking enabled')}
        {config.chunking && (
          <>
            {check(
              'chunkDivs',
              <>
                Render each chunk as a separate <code>&lt;div&gt;</code>
              </>
            )}
            {config.chunkDivs && check('chunkOutlines', 'Outline each chunk')}
            <Dropdown
              label="Chunk size:"
              options={HUGE_DOCUMENT_CHUNK_SIZE_OPTIONS}
              value={String(config.chunkSize)}
              onChange={(v) => setConfig({ chunkSize: Number.parseInt(v, 10) })}
            />
          </>
        )}
        <Dropdown
          label={
            <>
              Set <code>content-visibility: auto</code> on:
            </>
          }
          options={visibilityOptions}
          value={config.contentVisibilityMode}
          onChange={(v) =>
            setConfig({ contentVisibilityMode: v as ContentVisibilityMode })
          }
        />
        {check(
          'showSelectedHeadings',
          <>
            Call <code>useElementSelected</code> in each Plate heading
          </>
        )}
        {check('strictMode', 'React strict mode (only works in localhost)')}
      </details>

      <details>
        <summary>Statistics</summary>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th align="left">Metric</th>
              <th align="right">Plate</th>
              <th align="right">Upstream Slate</th>
            </tr>
          </thead>
          <tbody>
            {STAT_METRICS.map(([label, field, api]) => (
              <tr key={field}>
                <td>{label}</td>
                <td align="right">
                  {stat('plate', api, statistics.plate[field])}
                </td>
                <td align="right">
                  {stat(
                    'upstream-slate',
                    api,
                    statistics['upstream-slate'][field]
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {eventTiming &&
          statistics.plate.lastKeyPressDuration === null &&
          statistics['upstream-slate'].lastKeyPressDuration === null && (
            <p>
              Focus a pane and type. Events shorter than 16ms may not be
              detected.
            </p>
          )}
        {config.mountedEngines === 'both' && (
          <p>
            Mount one editor at a time for cleaner engine-specific numbers. The
            two-editor view is useful for eyeballing parity, not for honest perf
            baselines.
          </p>
        )}
      </details>
    </div>
  );
}
