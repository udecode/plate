import type { TemplateAppId } from '@/lib/template-demos';

import {
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  type SkillCatalogItem,
} from './account-catalog-business.ts';
import { PRO_SLICES } from './account-catalog-pro.ts';

export {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  type BusinessCanaryGroupId,
  type BusinessCanaryId,
  BUSINESS_MODULE_COUNT,
  BUSINESS_MODULES,
  type BusinessModuleItem,
  type BusinessModuleName,
  BUSINESS_SKILLS,
  type BusinessSkillName,
  BUSINESS_VERIFY_SUITE_COUNT,
  BUSINESS_VERIFY_SUITES,
  type BusinessVerifySuiteName,
  type SkillCatalogItem,
} from './account-catalog-business.ts';
export {
  PRO_SLICE_COUNT,
  PRO_SLICES,
  type ProSliceCategory,
  type ProSliceItem,
  type ProSliceName,
  type ProSliceOutcome,
} from './account-catalog-pro.ts';

export type AccountLocale = 'cn' | 'en';

export type ProTemplateItem = {
  availability: 'available';
  cloneCommand: string;
  demoHref?: string;
  description: string;
  docsHref: string;
  name: TemplateAppId;
  repoUrl: string;
  title: string;
};

export type CatalogEntitlement = {
  hasBusinessModules: boolean;
  hasPlateVerifyCi: boolean;
  hasProBlueprints: boolean;
  isFoundingPlus: boolean;
};

export const PRO_TEMPLATES: readonly ProTemplateItem[] = [
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/space.git',
    demoHref: 'https://space.platejs.org',
    description:
      'TanStack Start collaborative web workspace on Cloudflare Workers with D1 storage and Durable Object sync. The monorepo also includes Early preview companions with buyer-owned signing, EAS, and updater feeds. Desktop (Electron 45.7) wraps your web app with native menus, multi-window support, custom macOS titlebar, @electron/fuses, and space:// deep links. Mobile (Expo SDK 58) adds offline SQLite, Better Auth, Face ID lock, Durable Object sync, a bundled Plate WebView editor, block-insert sheet, tablet split-view, nested subpages with a drag-free Move to sheet, Ask AI, and a Comments & Suggestions drawer.',
    docsHref: '/docs/pro/templates',
    name: 'space',
    repoUrl: 'https://github.com/plate-plus/space',
    title: 'Plate Space',
  },
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/paper.git',
    demoHref: 'https://paper.platejs.org',
    description:
      'Standalone web app for paginated documents, tracked suggestions, margin comments, and DOCX round-trip.',
    docsHref: '/docs/pro/templates',
    name: 'paper',
    repoUrl: 'https://github.com/plate-plus/paper',
    title: 'Paper',
  },
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/agent.git',
    demoHref: 'https://agent.platejs.org',
    description:
      'Standalone Next.js 16 and AI SDK v7 web app with PromptEditor, live Doc, Board, Ink, and Table artifacts, Better Auth, D1 storage, and Durable Object sync.',
    docsHref: '/docs/pro/templates',
    name: 'agent',
    repoUrl: 'https://github.com/plate-plus/agent',
    title: 'Plate Agent',
  },
];

export const PRO_SKILLS = [
  {
    description:
      '18 pack-aligned deploy scripts for Cloudflare Workers, Durable Objects, D1, R2, Cron Triggers, and Browser Rendering with live smoke verification.',
    name: 'plate-deploy-cloudflare',
    tier: 'pro',
    title: 'Deploy Plate on Cloudflare Workers',
  },
  {
    description:
      'Wire the @plate-pro/mobile-sync headless offline sync SDK into your own Expo + react-native-webview app, validate the native bridge, and configure builds with your own EAS credentials and signing.',
    name: 'plate-deploy-expo',
    tier: 'pro',
    title: 'Deploy Mobile Sync with Expo EAS',
  },
  {
    description:
      'Deploy a Next.js Plate frontend to Vercel paired with a Cloudflare DO or Postgres WebSocket sync sidecar.',
    name: 'plate-deploy-vercel',
    tier: 'pro',
    title: 'Deploy Plate on Vercel',
  },
  {
    description:
      'Upgrade customized Plate apps across releases using 3-way plate sync, codemods, migrations, and Playwright proof.',
    name: 'plate-upgrade',
    tier: 'pro',
    title: 'Continuous Plate Upgrade Playbook',
  },
] as const satisfies readonly SkillCatalogItem[];

export type ProSkillName = (typeof PRO_SKILLS)[number]['name'];

export const PRO_SKILL_COUNT = PRO_SKILLS.length;

export const PLATE_CLI_COMMAND = 'npx @platejs/cli@beta';

export function getProSliceInstallCommand(slug: string): string {
  return `npx shadcn@latest add @plate-pro/${slug}`;
}

export function getProSliceSyncCommand(slug: string): string {
  return `${PLATE_CLI_COMMAND} sync @plate-pro/${slug}`;
}

export function getProSkillSyncCommand(
  apiUrl: string,
  skillName?: string
): string {
  const skillFlag = skillName ? ` --skills ${skillName}` : '';

  return `${PLATE_CLI_COMMAND} skills sync${skillFlag} --registry ${apiUrl}/skills/pro --token-env PLATE_API_KEY`;
}

export function getBusinessModuleInstallCommand(slug: string): string {
  return `${PLATE_CLI_COMMAND} sync @plate-business/${slug}`;
}

export function getBusinessAllModulesInstallCommand(): string {
  return `${PLATE_CLI_COMMAND} sync ${BUSINESS_MODULES.map((item) => `@plate-business/${item.name}`).join(' ')}`;
}

export function getBusinessSkillSyncCommand(apiUrl: string): string {
  return `${PLATE_CLI_COMMAND} skills sync --registry ${apiUrl}/skills/business --token-env PLATE_API_KEY`;
}

export function getPlateVerifyCommand(): string {
  return `PLATE_VERIFY_KEY=$PLATE_API_KEY ${PLATE_CLI_COMMAND} verify --suite auto`;
}

export function getWhoamiCommand(apiUrl: string): string {
  return `curl -sS -w '\\n%{http_code}\\n' -H "Authorization: Bearer $PLATE_API_KEY" ${apiUrl}/whoami`;
}

export function getComponentsJsonSnippet(
  apiUrl: string,
  includeBusiness: boolean
): string {
  const bearerHeader = ['Bearer $', '{PLATE_API_KEY}'].join('');
  const registries: Record<
    string,
    string | { headers: { Authorization: string }; url: string }
  > = {
    '@plate': 'https://beta.platejs.org/r/{style}/{name}.json',
    '@plate-pro': {
      headers: {
        Authorization: bearerHeader,
      },
      url: `${apiUrl}/r/{name}.json`,
    },
  };

  if (includeBusiness) {
    registries['@plate-business'] = {
      headers: {
        Authorization: bearerHeader,
      },
      url: `${apiUrl}/r/business/{name}.json`,
    };
  }

  return JSON.stringify({ iconLibrary: 'lucide', registries }, null, 2);
}

export function getCatalogAccess(entitlement: CatalogEntitlement) {
  const hasPro = entitlement.hasProBlueprints;
  const hasBusiness = entitlement.hasBusinessModules;
  const hasVerifyCi = entitlement.hasPlateVerifyCi;

  const unlockedCount =
    (hasPro
      ? PRO_TEMPLATES.length + PRO_SLICES.length + PRO_SKILLS.length
      : 0) +
    (hasBusiness ? BUSINESS_MODULES.length + BUSINESS_SKILLS.length : 0) +
    (hasVerifyCi ? 1 : 0);

  return {
    hasBusiness,
    hasPro,
    hasVerifyCi,
    unlockedCount,
  };
}
