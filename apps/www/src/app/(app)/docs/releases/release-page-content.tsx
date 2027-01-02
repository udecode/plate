import type { ReactNode } from 'react';

import { IconRss } from '@tabler/icons-react';
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CircleArrowUpIcon,
  CreditCardIcon,
  DownloadIcon,
  RefreshCwIcon,
} from 'lucide-react';
import Link from 'next/link';

import {
  ReleaseIndex,
  type PlateUiReleaseChange,
} from '@/components/release-index';
import { PlateUiReleases } from '@/components/release-plate-ui';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ReleaseIndexRelease } from '@/lib/releases';

const tabClassName =
  'px-3 max-md:min-h-9 dark:data-[state=active]:bg-input/60';

const RELEASES_HREF = '/docs/releases';

const guides = [
  {
    href: '/docs/installation',
    icon: DownloadIcon,
    label: 'Installation',
  },
  {
    href: '/docs/migration-v54',
    icon: CircleArrowUpIcon,
    label: 'Upgrade to v54',
  },
  {
    href: '/docs/installation/plate-ui#sync-copied-files',
    icon: RefreshCwIcon,
    label: 'Sync guide',
  },
  { href: '/pricing', icon: CreditCardIcon, label: 'Pricing' },
] as const;

export function ReleasePageContent({
  after,
  archive,
  description,
  plateUiChanges,
  releases,
  title,
}: {
  after?: ReactNode;
  /** Marks an older major and points back to the current releases. */
  archive?: { latestTag?: string; major: string };
  description: string;
  plateUiChanges: PlateUiReleaseChange[];
  releases: ReleaseIndexRelease[];
  title: string;
}) {
  return (
    <div
      className="flex scroll-mt-24 items-stretch pb-8 xl:w-full"
      data-slot="docs"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <Tabs
          className="mx-auto w-full min-w-0 max-w-5xl flex-1 gap-0 px-4 py-6 text-foreground sm:px-6 lg:py-8"
          defaultValue="packages"
        >
          {archive ? (
            <Link
              className="extend-touch-target mb-3 inline-flex w-fit items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              href={RELEASES_HREF}
            >
              <ArrowLeftIcon aria-hidden className="size-4" />
              All releases
            </Link>
          ) : null}
          <h1 className="scroll-m-24 font-semibold text-3xl tracking-tight">
            {title}
          </h1>
          <p className="mt-2 text-balance text-base text-muted-foreground">
            {description}
          </p>
          <nav
            aria-label="Install and upgrade"
            className="-mx-2 mt-3 grid grid-cols-2 sm:flex sm:flex-wrap sm:gap-x-2"
          >
            {guides.map(({ href, icon: Icon, label }) => (
              <Button
                key={href}
                asChild
                className="justify-start px-2 has-[>svg]:px-2 max-sm:h-10 pointer-coarse:h-10"
                size="sm"
                variant="ghost"
              >
                <Link href={href}>
                  <Icon aria-hidden className="text-muted-foreground" />
                  {label}
                </Link>
              </Button>
            ))}
          </nav>
          {archive ? (
            <p className="mt-4 flex items-start gap-2.5 rounded-lg border bg-surface px-3.5 py-2.5 text-sm leading-5 tabular-nums">
              <ArchiveIcon
                aria-hidden
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              <span>
                <span className="text-foreground/75">
                  You are reading the v{archive.major} archive.
                </span>{' '}
                <Link
                  className="extend-touch-target rounded-sm font-medium underline decoration-foreground/25 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  href={RELEASES_HREF}
                >
                  See the latest releases
                  {archive.latestTag ? ` (${archive.latestTag})` : null}
                </Link>
              </span>
            </p>
          ) : null}
          <div className="mt-6 flex items-center justify-between gap-3 border-border/70 border-b pb-3">
            <TabsList className="max-md:group-data-[orientation=horizontal]/tabs:h-auto">
              <TabsTrigger className={tabClassName} value="packages">
                Packages
              </TabsTrigger>
              <TabsTrigger className={tabClassName} value="plate-ui">
                Plate UI
              </TabsTrigger>
            </TabsList>
            <Button
              asChild
              className="extend-touch-target text-muted-foreground"
              size="icon-sm"
              variant="ghost"
            >
              <a
                aria-label="RSS feed"
                href="/rss.xml"
                rel="noopener noreferrer"
                target="_blank"
                title="RSS feed"
              >
                <IconRss />
              </a>
            </Button>
          </div>
          <TabsContent value="packages">
            <ReleaseIndex releases={releases} />
          </TabsContent>
          <TabsContent value="plate-ui">
            {plateUiChanges.length > 0 ? (
              <PlateUiReleases changes={plateUiChanges} />
            ) : (
              <p className="py-6 text-muted-foreground text-sm">
                No Plate UI updates are recorded for these releases.
              </p>
            )}
          </TabsContent>
          {after}
        </Tabs>
      </div>
    </div>
  );
}
