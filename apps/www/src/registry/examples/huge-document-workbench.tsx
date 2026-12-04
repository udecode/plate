'use client';

import Link from 'next/link';
import type { Value } from 'platejs';
import {
  createEditor,
  EditorContent,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  HeadingPlugin,
  ParagraphPlugin,
  useElementSelected,
} from 'platejs/react';
import { VirtualizedEditorContent } from 'platejs/react/virtualized';
import React, {
  type CSSProperties,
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
import { createHugeDocumentValue } from '@/registry/examples/values/huge-document-value';

const getBrowserSupportsEventTiming = () =>
  typeof window !== 'undefined' && 'PerformanceEventTiming' in window;

const getBrowserSupportsLoafTiming = () =>
  typeof window !== 'undefined' &&
  'PerformanceLongAnimationFrameTiming' in window;

export type EngineStatistics = {
  averageKeyPressDuration: number | null;
  lastKeyPressDuration: number | null;
  lastLongAnimationFrameDuration: number | null;
};

const lastThreeDigitsPattern = /(\d{3})$/;

export const defaultStatistics: EngineStatistics = {
  averageKeyPressDuration: null,
  lastKeyPressDuration: null,
  lastLongAnimationFrameDuration: null,
};

const DEFAULT_HUGE_DOCUMENT_BLOCKS = 10_000;
const DEFAULT_HUGE_DOCUMENT_CHUNK_SIZE = 1000;
const HUGE_DOCUMENT_BENCHMARK_SCENARIO_WORKLOAD = 'huge-mixed-block';

const HUGE_DOCUMENT_BLOCK_OPTIONS = [
  2, 1000, 2500, 5000, 7500, 10_000, 15_000, 20_000, 25_000, 30_000, 40_000,
  50_000, 100_000, 200_000,
];

const HUGE_DOCUMENT_CHUNK_SIZE_OPTIONS = [3, 10, 100, 1000];

export type EngineKind = 'plate' | 'upstream-slate';
type ContentVisibilityMode = 'chunk' | 'element' | 'none';
type MountedEngines = 'both' | EngineKind;

export type HugeDocumentConfig = {
  blocks: number;
  chunkDivs: boolean;
  chunkOutlines: boolean;
  chunkSize: number;
  chunking: boolean;
  contentVisibilityMode: ContentVisibilityMode;
  mountedEngines: MountedEngines;
  showSelectedHeadings: boolean;
  strictMode: boolean;
};

type BenchmarkConfig = {
  blocks: number;
  chunkSize: number;
  chunking: boolean;
  contentVisibility: ContentVisibilityMode;
  scenarioWorkload: string;
};

const DEFAULT_CONFIG: HugeDocumentConfig = {
  blocks: DEFAULT_HUGE_DOCUMENT_BLOCKS,
  chunkDivs: true,
  chunkOutlines: false,
  chunkSize: DEFAULT_HUGE_DOCUMENT_CHUNK_SIZE,
  chunking: true,
  contentVisibilityMode: 'chunk',
  mountedEngines: 'both',
  showSelectedHeadings: false,
  strictMode: false,
};

const PlateRenderConfigContext = React.createContext({
  contentVisibility: false,
  showSelectedHeadings: false,
});

function getDocumentSearchParams() {
  if (typeof document === 'undefined') return null;

  return new URLSearchParams(document.location.search);
}

function parseNumber({
  defaultValue,
  key,
  searchParams,
}: {
  defaultValue: number;
  key: string;
  searchParams: URLSearchParams | null;
}) {
  return Number.parseInt(searchParams?.get(key) ?? '', 10) || defaultValue;
}

function parseBoolean({
  defaultValue,
  key,
  searchParams,
}: {
  defaultValue: boolean;
  key: string;
  searchParams: URLSearchParams | null;
}) {
  const value = searchParams?.get(key);

  if (value) return value === 'true';

  return defaultValue;
}

function parseEnum<T extends string>({
  defaultValue,
  key,
  options,
  searchParams,
}: {
  defaultValue: T;
  key: string;
  options: readonly T[];
  searchParams: URLSearchParams | null;
}) {
  const value = searchParams?.get(key) as T | null | undefined;

  if (value && options.includes(value)) return value;

  return defaultValue;
}

function replaceSearchParams(searchParams: URLSearchParams) {
  history.replaceState({}, '', `?${searchParams.toString()}`);
}

export function getInitialHugeDocumentConfig(): HugeDocumentConfig {
  const searchParams = getDocumentSearchParams();

  return {
    blocks: parseNumber({
      defaultValue: DEFAULT_CONFIG.blocks,
      key: 'blocks',
      searchParams,
    }),
    chunkDivs: parseBoolean({
      defaultValue: DEFAULT_CONFIG.chunkDivs,
      key: 'chunk_divs',
      searchParams,
    }),
    chunkOutlines: parseBoolean({
      defaultValue: DEFAULT_CONFIG.chunkOutlines,
      key: 'chunk_outlines',
      searchParams,
    }),
    chunkSize: parseNumber({
      defaultValue: DEFAULT_CONFIG.chunkSize,
      key: 'chunk_size',
      searchParams,
    }),
    chunking: parseBoolean({
      defaultValue: DEFAULT_CONFIG.chunking,
      key: 'chunking',
      searchParams,
    }),
    contentVisibilityMode: parseEnum({
      defaultValue: DEFAULT_CONFIG.contentVisibilityMode,
      key: 'content_visibility',
      options: ['none', 'element', 'chunk'],
      searchParams,
    }),
    mountedEngines: parseEnum({
      defaultValue: DEFAULT_CONFIG.mountedEngines,
      key: 'engines',
      options: ['both', 'plate', 'upstream-slate'],
      searchParams,
    }),
    showSelectedHeadings: parseBoolean({
      defaultValue: DEFAULT_CONFIG.showSelectedHeadings,
      key: 'selected_headings',
      searchParams,
    }),
    strictMode: parseBoolean({
      defaultValue: DEFAULT_CONFIG.strictMode,
      key: 'strict',
      searchParams,
    }),
  };
}

export function writeHugeDocumentSearchParams(config: HugeDocumentConfig) {
  const searchParams = getDocumentSearchParams();

  if (!searchParams) return;

  searchParams.set('blocks', config.blocks.toString());
  searchParams.set('chunking', config.chunking ? 'true' : 'false');
  searchParams.set('chunk_size', config.chunkSize.toString());
  searchParams.set('chunk_divs', config.chunkDivs ? 'true' : 'false');
  searchParams.set('chunk_outlines', config.chunkOutlines ? 'true' : 'false');
  searchParams.set('content_visibility', config.contentVisibilityMode);
  searchParams.set('engines', config.mountedEngines);
  searchParams.set(
    'selected_headings',
    config.showSelectedHeadings ? 'true' : 'false'
  );
  searchParams.set('strict', config.strictMode ? 'true' : 'false');
  replaceSearchParams(searchParams);
}

export function getMountedEngines({
  mountedEngines,
}: Pick<HugeDocumentConfig, 'mountedEngines'>) {
  return mountedEngines === 'both'
    ? (['plate', 'upstream-slate'] as const)
    : [mountedEngines];
}

function toBenchmarkConfig({
  blocks,
  chunkSize,
  chunking,
  contentVisibilityMode,
}: Pick<
  HugeDocumentConfig,
  'blocks' | 'chunkSize' | 'chunking' | 'contentVisibilityMode'
>): BenchmarkConfig {
  return {
    blocks,
    chunkSize,
    chunking,
    contentVisibility: contentVisibilityMode,
    scenarioWorkload: HUGE_DOCUMENT_BENCHMARK_SCENARIO_WORKLOAD,
  };
}

function createHugeDocumentBenchmarkHref(config: HugeDocumentConfig) {
  const searchParams = new URLSearchParams();
  const benchmarkConfig = toBenchmarkConfig(config);

  searchParams.set('blocks', benchmarkConfig.blocks.toString());
  searchParams.set('chunking', benchmarkConfig.chunking ? 'true' : 'false');
  searchParams.set('chunk_size', benchmarkConfig.chunkSize.toString());
  searchParams.set('content_visibility', benchmarkConfig.contentVisibility);
  searchParams.set('scenario_workload', benchmarkConfig.scenarioWorkload);

  return `/dev/editor-perf?${searchParams.toString()}` as const;
}

const createBenchmarkEditor = ({
  config,
  engine,
  initialValue,
}: {
  config: HugeDocumentConfig;
  engine: EngineKind;
  initialValue: Value;
}) => {
  if (engine === 'upstream-slate') {
    const editor = withReact(createSlateEditor());

    editor.getChunkSize = (node) =>
      config.chunking && node === editor ? config.chunkSize : null;

    return { editor, engine: 'upstream-slate' as const };
  }

  const editor = createEditor({
    initialValue: structuredClone(initialValue),
    plugins: [
      ParagraphPlugin.configure({ component: HugeDocumentPlateParagraph }),
      HeadingPlugin.configure({ component: HugeDocumentPlateHeading }),
    ],
  });

  return { editor, engine: 'plate' as const };
};

const Chunk = ({
  attributes,
  children,
  contentVisibilityLowest,
  lowest,
  outline,
}: RenderChunkProps & {
  contentVisibilityLowest: boolean;
  outline: boolean;
}) => {
  const style: CSSProperties = {
    border: outline ? '1px solid red' : undefined,
    contentVisibility: contentVisibilityLowest && lowest ? 'auto' : undefined,
    marginBottom: outline ? 20 : undefined,
    padding: outline ? 20 : undefined,
  };

  return (
    <div {...attributes} style={style}>
      {children}
    </div>
  );
};

const HugeDocumentPlateHeading = (
  props: EditorElementProps<typeof HeadingPlugin>
) => {
  const { contentVisibility, showSelectedHeadings } = React.useContext(
    PlateRenderConfigContext
  );
  const selected = useElementSelected();
  const highlightSelected = showSelectedHeadings && selected;
  const tag = `h${props.element.level}` as const;

  return (
    <EditorElement
      {...props}
      as={tag}
      attributes={{
        ...props.attributes,
        'data-selected': highlightSelected ? '' : undefined,
      }}
      style={{
        color: highlightSelected ? 'green' : undefined,
        contentVisibility: contentVisibility ? 'auto' : undefined,
      }}
    />
  );
};

const HugeDocumentPlateParagraph = (
  props: EditorElementProps<typeof ParagraphPlugin>
) => {
  const { contentVisibility } = React.useContext(PlateRenderConfigContext);

  return (
    <EditorElement
      {...props}
      as="p"
      style={{ contentVisibility: contentVisibility ? 'auto' : undefined }}
    />
  );
};

const SlateElement = ({
  attributes,
  children,
  contentVisibility,
  element,
}: RenderElementProps & {
  contentVisibility: boolean;
}) => {
  const style: CSSProperties = {
    contentVisibility: contentVisibility ? 'auto' : undefined,
  };
  const elementType =
    'type' in element && typeof element.type === 'string'
      ? element.type
      : undefined;

  switch (elementType) {
    case 'heading-one': {
      return (
        <h1 {...attributes} style={style}>
          {children}
        </h1>
      );
    }
    default: {
      return (
        <p {...attributes} style={style}>
          {children}
        </p>
      );
    }
  }
};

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
  onStatisticsChange: (
    engine: EngineKind,
    statistics: EngineStatistics
  ) => void;
  rendering: boolean;
}) {
  const [keyPressDurations, setKeyPressDurations] = useState<number[]>([]);
  const [lastLongAnimationFrameDuration, setLastLongAnimationFrameDuration] =
    useState<number | null>(null);
  const afterChange = useRef(false);

  const initialValue = useMemo(
    () => createHugeDocumentValue({ blocks: config.blocks, engine }),
    [config.blocks, engine]
  );

  const [benchmarkEditor] = useState(() =>
    createBenchmarkEditor({
      config,
      engine,
      initialValue,
    })
  );

  const lastKeyPressDuration = keyPressDurations[0] ?? null;
  const averageKeyPressDuration =
    keyPressDurations.length === 10
      ? Math.round(
          keyPressDurations.reduce((total, duration) => total + duration, 0) /
            10
        )
      : null;

  useEffect(() => {
    onStatisticsChange(engine, {
      averageKeyPressDuration,
      lastKeyPressDuration,
      lastLongAnimationFrameDuration,
    });
  }, [
    averageKeyPressDuration,
    engine,
    lastKeyPressDuration,
    lastLongAnimationFrameDuration,
    onStatisticsChange,
  ]);

  useEffect(() => {
    if (!getBrowserSupportsEventTiming()) return undefined;

    const observer = new PerformanceObserver((list) => {
      if (!active) return;

      list.getEntries().forEach((entry) => {
        if (entry.name !== 'keypress') return;

        const duration = Math.round(
          // @ts-expect-error browser API typing lags the runtime here
          entry.processingEnd - entry.processingStart
        );

        setKeyPressDurations((durations) => [
          duration,
          ...durations.slice(0, 9),
        ]);
      });
    });

    // @ts-expect-error browser API typing lags the runtime here
    observer.observe({ durationThreshold: 16, type: 'event' });

    return () => {
      observer.disconnect();
    };
  }, [active]);

  useEffect(() => {
    if (!getBrowserSupportsLoafTiming()) return undefined;

    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => {
        if (!afterChange.current) return;

        setLastLongAnimationFrameDuration(Math.round(entry.duration));
        afterChange.current = false;
      });
    });

    observer.observe({ type: 'long-animation-frame' });

    return () => {
      observer.disconnect();
    };
  }, []);

  const renderElement = useCallback(
    (props: RenderElementProps) => (
      <SlateElement
        {...props}
        contentVisibility={config.contentVisibilityMode === 'element'}
      />
    ),
    [config.contentVisibilityMode]
  );

  const plateRenderConfig = useMemo(
    () => ({
      contentVisibility: config.contentVisibilityMode === 'element',
      showSelectedHeadings: config.showSelectedHeadings,
    }),
    [config.contentVisibilityMode, config.showSelectedHeadings]
  );

  const renderChunk = useCallback(
    (props: RenderChunkProps) => (
      <Chunk
        {...props}
        contentVisibilityLowest={config.contentVisibilityMode === 'chunk'}
        outline={config.chunkOutlines}
      />
    ),
    [config.contentVisibilityMode, config.chunkOutlines]
  );

  const editable = rendering ? (
    <div>Rendering&hellip;</div>
  ) : benchmarkEditor.engine === 'upstream-slate' ? (
    <Slate
      editor={benchmarkEditor.editor}
      initialValue={
        initialValue as unknown as Parameters<typeof Slate>[0]['initialValue']
      }
      onChange={() => {
        afterChange.current = true;
      }}
    >
      <SlateEditable
        placeholder="Enter some text…"
        renderChunk={config.chunkDivs ? renderChunk : undefined}
        renderElement={renderElement}
        spellCheck
      />
    </Slate>
  ) : (
    <EditorRoot
      editor={benchmarkEditor.editor}
      onCommit={() => {
        afterChange.current = true;
      }}
    >
      <PlateRenderConfigContext.Provider value={plateRenderConfig}>
        {config.chunking ? (
          <VirtualizedEditorContent placeholder="Enter some text…" spellCheck />
        ) : (
          <EditorContent placeholder="Enter some text…" spellCheck />
        )}
      </PlateRenderConfigContext.Provider>
    </EditorRoot>
  );

  const editableWithStrictMode = config.strictMode ? (
    <StrictMode>{editable}</StrictMode>
  ) : (
    editable
  );

  return (
    <section
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        minWidth: 0,
      }}
      onFocusCapture={() => {
        onFocus(engine);
      }}
    >
      <h2 style={{ margin: 0 }}>
        {engine === 'plate' ? 'Plate' : 'Upstream Slate'}
      </h2>

      <div
        style={{
          border: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
          borderRadius: 8,
          maxHeight: 560,
          overflow: 'auto',
          padding: 16,
        }}
      >
        {editableWithStrictMode}
      </div>
    </section>
  );
}

export function PerformanceControls({
  config,
  setConfig,
  statistics,
}: {
  config: HugeDocumentConfig;
  setConfig: Dispatch<Partial<HugeDocumentConfig>>;
  statistics: Record<EngineKind, EngineStatistics>;
}) {
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const supportsEventTiming = getBrowserSupportsEventTiming();
  const supportsLoafTiming = getBrowserSupportsLoafTiming();

  const renderStatisticValue = (
    mounted: boolean,
    supported: boolean,
    value: number | null
  ): React.ReactNode => {
    if (!mounted) return 'Not mounted';
    if (!supported) return 'Not supported';

    return value ?? '-';
  };

  const mountedEngines = getMountedEngines(config);
  const benchmarkHref = createHugeDocumentBenchmarkHref(config);

  return (
    <div className="performance-controls">
      <div style={{ marginBottom: 16 }}>
        <Button asChild size="sm" variant="outline">
          <Link href={benchmarkHref}>Open in benchmark mode</Link>
        </Button>
      </div>

      <p>
        <label>
          Blocks:{' '}
          <select
            value={config.blocks}
            onChange={(event) => {
              setConfig({
                blocks: Number.parseInt(event.target.value, 10),
              });
            }}
          >
            {HUGE_DOCUMENT_BLOCK_OPTIONS.map((blocks) => (
              <option key={blocks} value={blocks}>
                {blocks.toString().replace(lastThreeDigitsPattern, ',$1')}
              </option>
            ))}
          </select>
        </label>
      </p>

      <p>
        <label>
          Mounted editors:{' '}
          <select
            value={config.mountedEngines}
            onChange={(event) => {
              setConfig({
                mountedEngines: event.target
                  .value as HugeDocumentConfig['mountedEngines'],
              });
            }}
          >
            <option value="both">Plate + upstream Slate</option>
            <option value="plate">Plate only</option>
            <option value="upstream-slate">Upstream Slate only</option>
          </select>
        </label>
      </p>

      <details
        open={configurationOpen}
        onToggle={(event) => {
          setConfigurationOpen(event.currentTarget.open);
        }}
      >
        <summary>Configuration</summary>

        <p>
          <label>
            <input
              checked={config.chunking}
              type="checkbox"
              onChange={(event) => {
                setConfig({
                  chunking: event.target.checked,
                });
              }}
            />{' '}
            Chunking enabled
          </label>
        </p>

        {config.chunking && (
          <>
            <p>
              <label>
                <input
                  checked={config.chunkDivs}
                  type="checkbox"
                  onChange={(event) => {
                    setConfig({
                      chunkDivs: event.target.checked,
                    });
                  }}
                />{' '}
                Render each chunk as a separate <code>&lt;div&gt;</code>
              </label>
            </p>

            {config.chunkDivs && (
              <p>
                <label>
                  <input
                    checked={config.chunkOutlines}
                    type="checkbox"
                    onChange={(event) => {
                      setConfig({
                        chunkOutlines: event.target.checked,
                      });
                    }}
                  />{' '}
                  Outline each chunk
                </label>
              </p>
            )}

            <p>
              <label>
                Chunk size:{' '}
                <select
                  value={config.chunkSize}
                  onChange={(event) => {
                    setConfig({
                      chunkSize: Number.parseInt(event.target.value, 10),
                    });
                  }}
                >
                  {HUGE_DOCUMENT_CHUNK_SIZE_OPTIONS.map((chunkSize) => (
                    <option key={chunkSize} value={chunkSize}>
                      {chunkSize}
                    </option>
                  ))}
                </select>
              </label>
            </p>
          </>
        )}

        <p>
          <label>
            Set <code>content-visibility: auto</code> on:{' '}
            <select
              value={config.contentVisibilityMode}
              onChange={(event) => {
                setConfig({
                  contentVisibilityMode: event.target
                    .value as HugeDocumentConfig['contentVisibilityMode'],
                });
              }}
            >
              <option value="none">None</option>
              <option value="element">Elements</option>
              {config.chunking && config.chunkDivs && (
                <option value="chunk">Lowest chunks</option>
              )}
            </select>
          </label>
        </p>

        <p>
          <label>
            <input
              checked={config.showSelectedHeadings}
              type="checkbox"
              onChange={(event) => {
                setConfig({
                  showSelectedHeadings: event.target.checked,
                });
              }}
            />{' '}
            Call <code>useElementSelected</code> in each Plate heading
          </label>
        </p>

        <p>
          <label>
            <input
              checked={config.strictMode}
              type="checkbox"
              onChange={(event) => {
                setConfig({
                  strictMode: event.target.checked,
                });
              }}
            />{' '}
            React strict mode (only works in localhost)
          </label>
        </p>
      </details>

      <details>
        <summary>Statistics</summary>

        <table
          style={{
            borderCollapse: 'collapse',
            width: '100%',
          }}
        >
          <thead>
            <tr>
              <th align="left">Metric</th>
              <th align="right">Plate</th>
              <th align="right">Upstream Slate</th>
            </tr>
          </thead>

          <tbody>
            <tr>
              <td>Last keypress (ms)</td>
              <td align="right">
                {renderStatisticValue(
                  mountedEngines.includes('plate'),
                  supportsEventTiming,
                  statistics.plate.lastKeyPressDuration
                )}
              </td>
              <td align="right">
                {renderStatisticValue(
                  mountedEngines.includes('upstream-slate'),
                  supportsEventTiming,
                  statistics['upstream-slate'].lastKeyPressDuration
                )}
              </td>
            </tr>
            <tr>
              <td>Average of last 10 keypresses (ms)</td>
              <td align="right">
                {renderStatisticValue(
                  mountedEngines.includes('plate'),
                  supportsEventTiming,
                  statistics.plate.averageKeyPressDuration
                )}
              </td>
              <td align="right">
                {renderStatisticValue(
                  mountedEngines.includes('upstream-slate'),
                  supportsEventTiming,
                  statistics['upstream-slate'].averageKeyPressDuration
                )}
              </td>
            </tr>
            <tr>
              <td>Last long animation frame (ms)</td>
              <td align="right">
                {renderStatisticValue(
                  mountedEngines.includes('plate'),
                  supportsLoafTiming,
                  statistics.plate.lastLongAnimationFrameDuration
                )}
              </td>
              <td align="right">
                {renderStatisticValue(
                  mountedEngines.includes('upstream-slate'),
                  supportsLoafTiming,
                  statistics['upstream-slate'].lastLongAnimationFrameDuration
                )}
              </td>
            </tr>
          </tbody>
        </table>

        {supportsEventTiming &&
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
