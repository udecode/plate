import { PRO_OUTCOME_BUCKETS } from '@/lib/pricing';

import {
  type AccountLocale,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  getBusinessModuleInstallCommand,
  getBusinessSkillSyncCommand,
  getPlateVerifyCommand,
  getProSkillSyncCommand,
  getProSliceInstallCommand,
  getProSliceSyncCommand,
  PRO_SKILLS,
  PRO_SLICES,
  type ProSliceItem,
} from './account-catalog';
import {
  BUSINESS_MODULE_COPY_CN,
  BUSINESS_SKILL_COPY_CN,
  PRO_SKILL_COPY_CN,
  PRO_SLICE_COPY_CN,
} from './account-catalog-cn';
import { type CatalogItem, COPY } from './unlocked-catalog-copy';

const SLICE_BY_NAME = new Map<string, ProSliceItem>(
  PRO_SLICES.map((slice) => [slice.name, slice])
);

export const PLATE_VERIFY_ITEM_ID = 'plate-verify';

export function getModuleGroups(locale: AccountLocale) {
  return PRO_OUTCOME_BUCKETS.map((bucket) => ({
    id: bucket.id,
    items: bucket.slices.flatMap((name): CatalogItem[] => {
      const slice = SLICE_BY_NAME.get(name);
      if (!slice) return [];
      const cnCopy = locale === 'cn' ? PRO_SLICE_COPY_CN[name] : undefined;
      return [
        {
          command: getProSliceInstallCommand(slice.name),
          commandLabel: COPY[locale].install,
          deps: slice.registryDependencies,
          description: cnCopy?.description ?? slice.description,
          docHref: slice.docHref,
          id: slice.name,
          label: `@plate-pro/${slice.name}`,
          summary: cnCopy?.title ?? slice.title,
          syncCommand: getProSliceSyncCommand(slice.name),
        },
      ];
    }),
    title: bucket.title[locale],
  }));
}

export function getSkillItems(
  apiUrl: string,
  locale: AccountLocale
): CatalogItem[] {
  return PRO_SKILLS.map((skill) => {
    const cnCopy = locale === 'cn' ? PRO_SKILL_COPY_CN[skill.name] : null;
    return {
      command: getProSkillSyncCommand(apiUrl, skill.name),
      commandLabel: COPY[locale].installOrUpdate,
      description: cnCopy?.description ?? skill.description,
      id: skill.name,
      label: skill.name,
      summary: cnCopy?.title ?? skill.title,
    };
  });
}

export function getBusinessItems(
  apiUrl: string,
  locale: AccountLocale
): CatalogItem[] {
  return [
    ...BUSINESS_MODULES.map((mod) => {
      const cnCopy = locale === 'cn' ? BUSINESS_MODULE_COPY_CN[mod.name] : null;
      return {
        command: getBusinessModuleInstallCommand(mod.name),
        commandLabel: COPY[locale].installOrUpdate,
        deps: mod.registryDependencies,
        description: cnCopy?.description ?? mod.description,
        docHref: mod.docHref,
        id: mod.name,
        label: `@plate-business/${mod.name}`,
        summary: cnCopy?.summary ?? mod.summary,
      };
    }),
    ...BUSINESS_SKILLS.map((skill) => {
      const cnCopy =
        locale === 'cn' ? BUSINESS_SKILL_COPY_CN[skill.name] : null;
      return {
        command: getBusinessSkillSyncCommand(apiUrl),
        commandLabel: COPY[locale].installOrUpdate,
        description: cnCopy?.description ?? skill.description,
        docHref: skill.docHref,
        id: skill.name,
        label: skill.name,
        summary: cnCopy?.summary ?? skill.summary ?? skill.title,
      };
    }),
    {
      command: getPlateVerifyCommand(),
      commandLabel: COPY[locale].runInCi,
      description: COPY[locale].verifyDescription,
      docHref: '/docs/business/verify',
      id: PLATE_VERIFY_ITEM_ID,
      label: 'plate verify',
      summary: COPY[locale].verifyTitle,
    },
  ];
}
