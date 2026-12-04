'use client';

import { useCallback, useState } from 'react';

import {
  defaultStatistics,
  type EngineKind,
  EnginePane,
  type EngineStatistics,
  getInitialHugeDocumentConfig,
  getMountedEngines,
  type HugeDocumentConfig,
  PerformanceControls,
  writeHugeDocumentSearchParams,
} from '@/registry/examples/huge-document-workbench';
import { useMounted } from '@/registry/hooks/use-mounted';

export default function HugeDocumentDemo() {
  const browserReady = useMounted();
  const [activePane, setActivePane] = useState<EngineKind>('upstream-slate');
  const [config, baseSetConfig] = useState<HugeDocumentConfig>(() =>
    getInitialHugeDocumentConfig()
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
      const newConfig = { ...config, ...partialConfig };
      const nextActivePane =
        newConfig.mountedEngines === 'both'
          ? activePane
          : newConfig.mountedEngines;

      setRendering(true);
      baseSetConfig(newConfig);
      setActivePane(nextActivePane);
      writeHugeDocumentSearchParams(newConfig);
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
    (engine: EngineKind, nextStatistics: EngineStatistics) => {
      setStatistics((current) => {
        const previous = current[engine];

        if (
          previous.averageKeyPressDuration ===
            nextStatistics.averageKeyPressDuration &&
          previous.lastKeyPressDuration ===
            nextStatistics.lastKeyPressDuration &&
          previous.lastLongAnimationFrameDuration ===
            nextStatistics.lastLongAnimationFrameDuration
        ) {
          return current;
        }

        return {
          ...current,
          [engine]: nextStatistics,
        };
      });
    },
    []
  );

  if (!browserReady) return null;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 24,
        padding: 16,
      }}
    >
      <p style={{ margin: 0 }}>Huge-document controls, two isolated editors.</p>

      <PerformanceControls
        config={config}
        setConfig={setConfig}
        statistics={statistics}
      />

      <div
        style={{
          display: 'grid',
          gap: 16,
          gridTemplateColumns:
            'repeat(auto-fit, minmax(min(280px, 100%), 1fr))',
        }}
      >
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
