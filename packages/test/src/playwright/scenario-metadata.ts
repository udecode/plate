import type {
  BrowserNormalizedScenarioMetadata,
  BrowserScenarioMetadata,
  BrowserTransportClaim,
} from './types';

export const normalizeScenarioMetadata = (
  metadata: BrowserScenarioMetadata = {}
): BrowserNormalizedScenarioMetadata => ({
  capabilities: Array.from(new Set(metadata.capabilities)).sort(),
  claim: classifyScenarioTransportClaim(metadata),
  platform: metadata.platform ?? null,
  transport: metadata.transport ?? null,
});

export const classifyScenarioTransportClaim = ({
  platform,
  transport,
}: BrowserScenarioMetadata): BrowserTransportClaim => {
  if (!transport) {
    return platform === 'mobile' ? 'playwright-mobile-viewport' : 'unspecified';
  }

  const normalized = transport.toLowerCase();

  if (normalized.includes('synthetic-datatransfer')) {
    return 'synthetic-datatransfer';
  }

  if (platform === 'mobile') {
    if (normalized.includes('composition')) {
      return 'mobile-synthetic-composition';
    }
    if (normalized.includes('semantic') || normalized.includes('handle')) {
      return 'mobile-semantic-handle';
    }
    if (normalized.includes('keyboard')) return 'playwright-mobile-keyboard';
    return 'playwright-mobile-viewport';
  }

  if (normalized.includes('native-composition')) {
    return 'desktop-native-ime-composition';
  }
  if (normalized.includes('synthetic-composition')) {
    return 'synthetic-composition';
  }
  if (normalized.includes('clipboard')) return 'desktop-native-clipboard';

  if (normalized.includes('semantic') || normalized.includes('handle')) {
    return normalized.includes('keyboard') || normalized.includes('click')
      ? 'mixed-native-and-semantic'
      : 'desktop-semantic-handle';
  }

  if (normalized.includes('native') || normalized.includes('keyboard')) {
    return 'desktop-native-keyboard';
  }

  return 'unspecified';
};
