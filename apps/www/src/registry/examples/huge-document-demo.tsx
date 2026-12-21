'use client';

import { useCallback, useState } from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';

import { EnginePane, PerformanceControls } from './huge-document-workbench';
import {
  defaultStatistics,
  type EngineKind,
  type EngineStatistics,
  getInitialHugeDocumentConfig,
  getMountedEngines,
  type HugeDocumentConfig,
  writeHugeDocumentSearchParams,
} from './values/huge-document-value';

export default function HugeDocumentDemo() {
  const browserReady = useMounted();
  const [activePane, setActivePane] = useState<EngineKind>('upstream-slate');
  const [config, baseSetConfig] = useState<HugeDocumentConfig>(
    getInitialHugeDocumentConfig
  );
  const [paneVersion, setPaneVersion] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [statistics, setStatistics] = useState<
    Record<EngineKind, EngineStatistics>
  >({
    plate: defaultStatistics,
    'upstream-slate': defaultStatistics,
  });

  const setConfig = useCallback(
    (partialConfig: Partial<HugeDocumentConfig>) => {
      const next = { ...config, ...partialConfig };
      setRendering(true);
      baseSetConfig(next);
      setActivePane(
        next.mountedEngines === 'both' ? activePane : next.mountedEngines
      );
      writeHugeDocumentSearchParams(next);
      setStatistics({
        plate: defaultStatistics,
        'upstream-slate': defaultStatistics,
      });
      setTimeout(() => {
        setRendering(false);
        setPaneVersion((version) => version + 1);
      }, 0);
    },
    [activePane, config]
  );

  const handleStatisticsChange = useCallback(
    (engine: EngineKind, next: EngineStatistics) => {
      setStatistics((current) => {
        const prev = current[engine];
        if (
          prev.averageKeyPressDuration === next.averageKeyPressDuration &&
          prev.lastKeyPressDuration === next.lastKeyPressDuration &&
          prev.lastLongAnimationFrameDuration ===
            next.lastLongAnimationFrameDuration
        ) {
          return current;
        }
        return { ...current, [engine]: next };
      });
    },
    []
  );

  if (!browserReady) return null;

  return (
    <div className="flex flex-col gap-6 p-4">
      <p className="m-0">Huge-document controls, two isolated editors.</p>

      <PerformanceControls
        config={config}
        setConfig={setConfig}
        statistics={statistics}
      />

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
        {getMountedEngines(config).map((engine) => (
          <EnginePane
            key={`${engine}:${paneVersion}`}
            active={activePane === engine}
            config={config}
            engine={engine}
            rendering={rendering}
            onFocus={setActivePane}
            onStatisticsChange={handleStatisticsChange}
          />
        ))}
      </div>
    </div>
  );
}
