import Image from 'next/image';
import Link from 'next/link';

import { TEMPLATE_DEMOS } from '@/lib/template-demos';
import { hrefWithLocale } from '@/lib/withLocale';

import { type AccountLocale, PRO_TEMPLATES } from './account-catalog';
import { PRO_TEMPLATE_DESC_CN } from './account-catalog-cn';
import { CommandBar } from './catalog-primitives';
import { COPY } from './unlocked-catalog-copy';

const ROW_LINK = 'extend-touch-target pointer-coarse:after:-inset-y-3.5';

export function CatalogTemplateRows({
  locale,
  onInstallCopied,
}: {
  locale: AccountLocale;
  onInstallCopied?: () => void;
}) {
  const t = COPY[locale];

  return (
    <div className="divide-y rounded-lg border">
      {PRO_TEMPLATES.map((template) => {
        const images = TEMPLATE_DEMOS[template.name];
        return (
          <div
            key={template.name}
            className="flex flex-col gap-2.5 p-3 lg:flex-row lg:items-center lg:gap-4"
            data-slot="catalog-template-card"
          >
            <div className="flex min-w-0 items-center gap-3 lg:w-60 lg:shrink-0">
              <div className="relative h-10 w-16 shrink-0 overflow-hidden rounded border">
                <Image
                  alt=""
                  className="size-full object-cover object-top dark:hidden"
                  height={80}
                  src={images.lightImage}
                  width={128}
                />
                <Image
                  alt=""
                  className="hidden size-full object-cover object-top dark:block"
                  height={80}
                  src={images.darkImage}
                  width={128}
                />
              </div>
              <div className="min-w-0">
                <h3
                  className="truncate text-sm font-medium"
                  title={
                    locale === 'cn'
                      ? PRO_TEMPLATE_DESC_CN[template.name]
                      : template.description
                  }
                >
                  {t.templateNames[template.name]}
                </h3>
                <p className="truncate text-xs text-muted-foreground">
                  {t.templateKinds[template.name]}
                </p>
              </div>
            </div>
            <CommandBar
              className="lg:flex-1"
              command={template.cloneCommand}
              copiedLabel={t.copied}
              copyLabel={t.copy}
              onCopied={onInstallCopied}
            />
            <div className="flex shrink-0 gap-5 text-xs text-muted-foreground *:hover:text-foreground max-sm:py-0.5">
              {template.demoHref && (
                <a
                  className={ROW_LINK}
                  href={template.demoHref}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t.demo}
                </a>
              )}
              <a
                className={ROW_LINK}
                href={template.repoUrl}
                rel="noreferrer"
                target="_blank"
              >
                GitHub
              </a>
              <Link
                className={ROW_LINK}
                href={hrefWithLocale(template.docsHref, locale)}
              >
                {t.docs}
              </Link>
            </div>
          </div>
        );
      })}
    </div>
  );
}
