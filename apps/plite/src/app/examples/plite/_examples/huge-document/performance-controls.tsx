'use client';

import type { Editor } from 'platejs';
import { type RefObject, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Label } from '@/components/ui/label';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';

import { BoundedNumberInput } from '../bounded-number-input';
import {
  blocksOptions,
  type Config,
  formatBlocksOption,
  type SetConfig,
  toContentVisibilityMode,
} from './document-config';
import {
  SUPPORTS_EVENT_TIMING,
  SUPPORTS_LOAF_TIMING,
  useKeyPressTiming,
  useLongAnimationFrameTiming,
  useSurfaceStatistics,
} from './metrics';

export const PerformanceControls = ({
  editableRef,
  editor,
  editorVersion,
  isRendering,
  config,
  setConfig,
}: {
  editableRef: RefObject<HTMLDivElement | null>;
  editor: Editor;
  editorVersion: number;
  isRendering: boolean;
  config: Config;
  setConfig: SetConfig;
}) => {
  const surfaceStatistics = useSurfaceStatistics(
    editableRef,
    config.renderingMode,
    editorVersion,
    isRendering
  );
  const [configurationOpen, setConfigurationOpen] = useState(true);
  const { averageKeyPressDuration, lastKeyPressDuration } = useKeyPressTiming();
  const lastLongAnimationFrameDuration = useLongAnimationFrameTiming(editor);
  const visibleBlocksOptions = useMemo(
    () =>
      Array.from(new Set([...blocksOptions, config.blocks])).sort(
        (left, right) => left - right
      ),
    [config.blocks]
  );

  return (
    <div className="performance-controls">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="huge-document-blocks">Blocks:</Label>
        <NativeSelect
          id="huge-document-blocks"
          onChange={(event) => {
            setConfig({
              blocks: Number.parseInt(event.target.value, 10),
            });
          }}
          value={config.blocks}
        >
          {visibleBlocksOptions.map((blocks) => (
            <NativeSelectOption key={blocks} value={blocks}>
              {formatBlocksOption(blocks)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      <Collapsible onOpenChange={setConfigurationOpen} open={configurationOpen}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost">
            Configuration
          </Button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="huge-document-content-visibility">
              Set <code>content-visibility: auto</code> on:
            </Label>
            <NativeSelect
              id="huge-document-content-visibility"
              onChange={(event) => {
                setConfig({
                  contentVisibilityMode: toContentVisibilityMode(
                    event.target.value
                  ),
                });
              }}
              value={config.contentVisibilityMode}
            >
              <NativeSelectOption value="none">None</NativeSelectOption>
              <NativeSelectOption value="element">Elements</NativeSelectOption>
            </NativeSelect>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="huge-document-rendering">Rendering:</Label>
            <NativeSelect
              id="huge-document-rendering"
              onChange={(event) => {
                setConfig({
                  renderingMode: event.target.value as Config['renderingMode'],
                });
              }}
              value={config.renderingMode}
            >
              <NativeSelectOption value="complete">
                Complete DOM
              </NativeSelectOption>
              <NativeSelectOption value="virtualized">
                Virtualized
              </NativeSelectOption>
            </NativeSelect>
          </div>

          {config.renderingMode === 'virtualized' && (
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="huge-document-overscan">Overscan:</Label>
              <BoundedNumberInput
                id="huge-document-overscan"
                max={1000}
                min={0}
                onValueChange={(virtualizedOverscan) => {
                  setConfig({ virtualizedOverscan });
                }}
                value={config.virtualizedOverscan}
              />
            </div>
          )}

          {config.renderingMode === 'virtualized' && (
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="huge-document-estimated-block-size">
                Estimated block size:
              </Label>
              <BoundedNumberInput
                id="huge-document-estimated-block-size"
                max={1000}
                min={1}
                onValueChange={(virtualizedEstimatedBlockSize) => {
                  setConfig({ virtualizedEstimatedBlockSize });
                }}
                value={config.virtualizedEstimatedBlockSize}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="huge-document-editor-height">Editor height:</Label>
            <BoundedNumberInput
              id="huge-document-editor-height"
              max={2000}
              min={120}
              onValueChange={(editorHeight) => {
                setConfig({ editorHeight });
              }}
              value={config.editorHeight}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Switch
              checked={config.showSelectedHeadings}
              id="huge-document-show-selected-headings"
              onCheckedChange={(checked) => {
                setConfig({
                  showSelectedHeadings: checked,
                });
              }}
            />
            <Label htmlFor="huge-document-show-selected-headings">
              Call <code>useElementSelected</code> in each heading
            </Label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Switch
              checked={config.strictMode}
              id="huge-document-strict-mode"
              onCheckedChange={(checked) => {
                setConfig({
                  strictMode: checked,
                });
              }}
            />
            <Label htmlFor="huge-document-strict-mode">
              React strict mode (only works in localhost)
            </Label>
          </div>
        </CollapsibleContent>
      </Collapsible>

      <Collapsible defaultOpen>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost">
            Statistics
          </Button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <p>
            Last keypress (ms):{' '}
            {SUPPORTS_EVENT_TIMING
              ? (lastKeyPressDuration ?? '-')
              : 'Not supported'}
          </p>

          <p>
            Average of last 10 keypresses (ms):{' '}
            {SUPPORTS_EVENT_TIMING
              ? (averageKeyPressDuration ?? '-')
              : 'Not supported'}
          </p>

          <p>
            Last long animation frame (ms):{' '}
            {SUPPORTS_LOAF_TIMING
              ? (lastLongAnimationFrameDuration ?? '-')
              : 'Not supported'}
          </p>

          <p>
            Rendering mode:{' '}
            <output data-test-id="huge-document-rendering-mode">
              {config.renderingMode}
            </output>
          </p>

          <p>
            Mounted top-level blocks:{' '}
            <output data-test-id="huge-document-mounted-top-level-count">
              {surfaceStatistics?.mountedBlockCount ?? '-'}
            </output>
          </p>

          <p>
            Pending top-level blocks:{' '}
            <output data-test-id="huge-document-pending-top-level-count">
              {surfaceStatistics
                ? Math.max(
                    0,
                    config.blocks - surfaceStatistics.mountedBlockCount
                  )
                : '-'}
            </output>
          </p>

          <p>
            DOM coverage boundaries:{' '}
            <output data-test-id="huge-document-dom-coverage-boundary-count">
              {surfaceStatistics?.boundaryCount ?? '-'}
            </output>
          </p>

          <p>
            DOM nodes:{' '}
            <output data-test-id="huge-document-dom-node-count">
              {surfaceStatistics?.domNodeCount ?? '-'}
            </output>
          </p>

          <p>
            Virtualized viewport boundaries:{' '}
            <output data-test-id="huge-document-viewport-boundary-count">
              {surfaceStatistics?.boundaryCount ?? '-'}
            </output>
          </p>

          {SUPPORTS_EVENT_TIMING && lastKeyPressDuration === null && (
            <p>Events shorter than 16ms may not be detected.</p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};
