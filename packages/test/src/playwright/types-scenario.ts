import type { BrowserTraceEntry } from './types-core';
import type { BrowserScenarioStep } from './types-scenario-steps';

export type * from './types-scenario-gauntlets';
export type * from './types-scenario-steps';

export type BrowserScenarioMetadata = {
  capabilities?: readonly string[];
  platform?: string;
  transport?: string;
};

export type BrowserTransportClaim =
  | 'desktop-native-clipboard'
  | 'desktop-native-ime-composition'
  | 'desktop-native-keyboard'
  | 'desktop-semantic-handle'
  | 'mixed-native-and-semantic'
  | 'mobile-semantic-handle'
  | 'mobile-synthetic-composition'
  | 'playwright-mobile-keyboard'
  | 'playwright-mobile-viewport'
  | 'synthetic-composition'
  | 'synthetic-datatransfer'
  | 'unspecified';

export type BrowserNormalizedScenarioMetadata = {
  capabilities: string[];
  claim: BrowserTransportClaim;
  platform: string | null;
  transport: string | null;
};

export type BrowserScenarioResult = {
  metadata: BrowserNormalizedScenarioMetadata;
  name: string;
  replay: BrowserScenarioReplay;
  reductionCandidates: BrowserScenarioReductionCandidateSummary[];
  trace: BrowserTraceEntry[];
};

export type BrowserScenarioRunOptions = {
  metadata?: BrowserScenarioMetadata;
  runtimeErrors?:
    | false
    | {
        patterns?: readonly string[];
      };
  tracePath?: string;
};

export type BrowserScenarioReductionCandidate = {
  kind: 'iteration' | 'prefix' | 'single-step' | 'suffix';
  label: string;
  removedRange: { end: number; start: number };
  removedSteps: readonly BrowserScenarioStep[];
  steps: readonly BrowserScenarioStep[];
};

export type BrowserScenarioReductionCandidateSummary = Omit<
  BrowserScenarioReductionCandidate,
  'removedSteps' | 'steps'
> & {
  removedStepLabels: string[];
  removedStepSummaries: string[];
  replay: BrowserScenarioReplay;
  stepLabels: string[];
  stepSummaries: string[];
};

export type BrowserScenarioReplayStep = {
  iteration?: number;
  kind: BrowserScenarioStep['kind'];
  label: string;
  replayable: true;
  summary: string;
  value: BrowserScenarioStep;
  warmLoop?: string;
};

export type BrowserScenarioReplay = {
  replayable: true;
  steps: BrowserScenarioReplayStep[];
};
