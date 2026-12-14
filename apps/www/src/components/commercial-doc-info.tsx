'use client';

import { FileCodeIcon, FileTextIcon } from 'lucide-react';
import Link from 'next/link';

import {
  BUSINESS_MODULES,
  getBusinessModuleInstallCommand,
  getProSliceInstallCommand,
  getProSliceSyncCommand,
  PRO_SLICES,
} from '@/app/(app)/account/account-catalog';
import { CopyButton } from '@/components/copy-button';
import { LabelPill } from '@/components/label-pill';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

import styles from './docs-tiers.module.css';

const COPY = {
  cn: {
    dependencies: '依赖',
    getKey: '获取密钥',
    infrastructure: '基础设施',
    installedFiles: '安装的文件',
    links: '购买与安装',
    none: '无（独立）',
    pricing: '价格',
    privateDocs: '私有文档',
    setup: '安装',
    upgrade: '之后用三方合并拉取更新：',
  },
  en: {
    dependencies: 'Dependencies',
    getKey: 'Get key',
    infrastructure: 'Infrastructure',
    installedFiles: 'Installed files',
    links: 'Purchase and setup',
    none: 'None (standalone)',
    pricing: 'Pricing',
    privateDocs: 'Private docs',
    setup: 'Setup',
    upgrade: 'Pull later updates with a 3-way merge:',
  },
} as const;

export function ProSliceInfo({ name }: { name: string }) {
  const slice = PRO_SLICES.find((item) => item.name === name);

  if (!slice) {
    throw new Error(
      `ProSliceInfo: unknown Pro slice "${name}". Expected one of: ${PRO_SLICES.map((item) => item.name).join(', ')}.`
    );
  }

  return (
    <CommercialInfoCard
      dependencies={slice.registryDependencies}
      files={slice.files}
      infra={slice.infra}
      installCommand={getProSliceInstallCommand(slice.name)}
      packageName={`@plate-pro/${slice.name}`}
      syncCommand={getProSliceSyncCommand(slice.name)}
      tier="Pro"
    />
  );
}

export function BusinessModuleInfo({ name }: { name: string }) {
  const businessModule = BUSINESS_MODULES.find((item) => item.name === name);

  if (!businessModule) {
    throw new Error(
      `BusinessModuleInfo: unknown Business module "${name}". Expected one of: ${BUSINESS_MODULES.map((item) => item.name).join(', ')}.`
    );
  }

  return (
    <CommercialInfoCard
      dependencies={businessModule.registryDependencies}
      files={businessModule.files}
      infra={businessModule.infra}
      installCommand={getBusinessModuleInstallCommand(businessModule.name)}
      packageName={`@plate-business/${businessModule.name}`}
      tier="Business"
    />
  );
}

function CommercialInfoCard({
  dependencies,
  files,
  infra,
  installCommand,
  packageName,
  syncCommand,
  tier,
}: {
  dependencies: readonly string[];
  files: readonly string[];
  infra: string;
  installCommand: string;
  packageName: string;
  tier: 'Business' | 'Pro';
  syncCommand?: string;
}) {
  const locale = useLocale();
  const t = COPY[locale];
  const links = [
    {
      href: getLocalizedPath(locale, '/docs/pro/installation'),
      label: t.setup,
    },
    { href: getLocalizedPath(locale, '/pricing'), label: t.pricing },
    { href: getLocalizedPath(locale, '/account'), label: t.getKey },
  ];

  return (
    <div
      className={cn(
        'my-6 overflow-hidden rounded-xl border border-border/70 bg-card/50 text-sm',
        packageName === '@plate-business/security-proof' && styles.securityProof
      )}
      data-slot="commercial-doc-info"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/70 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <LabelPill label={tier} />
          <code className="truncate font-mono text-[13px] font-medium text-foreground">
            {packageName}
          </code>
        </div>
        <nav
          aria-label={t.links}
          className="flex items-center gap-3 text-xs text-muted-foreground"
        >
          {links.map((link) => (
            <Link
              key={link.label}
              className="transition-colors hover:text-foreground"
              href={link.href}
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </div>

      <div className="space-y-2 border-b border-border/70 px-4 py-3">
        <div className="flex items-center gap-2 rounded-md border border-border/70 bg-background py-1 pr-1 pl-3">
          <span
            aria-hidden="true"
            className="font-mono text-[13px] text-muted-foreground/60 select-none"
          >
            $
          </span>
          <code className="no-scrollbar min-w-0 flex-1 overflow-x-auto font-mono text-[13px] whitespace-nowrap text-foreground">
            {installCommand}
          </code>
          <CopyButton
            className="size-7 shrink-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
            value={installCommand}
          />
        </div>
        {syncCommand && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t.upgrade}{' '}
            <code className="font-mono text-[12px] break-all text-foreground/80">
              {syncCommand}
            </code>
          </p>
        )}
      </div>

      <dl className="grid gap-x-6 gap-y-4 px-4 py-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <dt className="text-xs font-medium text-muted-foreground">
            {t.infrastructure}
          </dt>
          <dd className="text-foreground">{infra}</dd>
        </div>
        <div className="space-y-1.5">
          <dt className="text-xs font-medium text-muted-foreground">
            {t.dependencies}
          </dt>
          <dd className="flex flex-wrap gap-1.5">
            {dependencies.length > 0 ? (
              dependencies.map((dependency) => (
                <code
                  key={dependency}
                  className="rounded-md border border-border/70 bg-background px-1.5 py-0.5 font-mono text-[12px] text-foreground"
                >
                  {dependency}
                </code>
              ))
            ) : (
              <span className="text-muted-foreground">{t.none}</span>
            )}
          </dd>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <dt className="text-xs font-medium text-muted-foreground">
            {t.installedFiles}
          </dt>
          <dd>
            <ul className="space-y-1 font-mono text-[12px]">
              {files.map((file) => {
                const slashIndex = file.lastIndexOf('/') + 1;
                const isDoc = file.endsWith('.md');
                const Icon = isDoc ? FileTextIcon : FileCodeIcon;

                return (
                  <li key={file} className="flex min-w-0 items-center gap-2">
                    <Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground/70"
                    />
                    <span className="min-w-0 truncate">
                      <span className="text-muted-foreground">
                        {file.slice(0, slashIndex)}
                      </span>
                      <span className="text-foreground">
                        {file.slice(slashIndex)}
                      </span>
                    </span>
                    {isDoc && <LabelPill label={t.privateDocs} />}
                  </li>
                );
              })}
            </ul>
          </dd>
        </div>
      </dl>
    </div>
  );
}
