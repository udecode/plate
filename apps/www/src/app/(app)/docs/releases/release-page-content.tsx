import type { ReactNode } from 'react';

import { IconRss } from '@tabler/icons-react';
import Link from 'next/link';

import {
  ReleaseIndex,
  type PlateUiReleaseChange,
} from '@/components/release-index';
import { releaseLinkClassName } from '@/components/release-markdown';
import { PlateUiReleases } from '@/components/release-plate-ui';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ReleaseIndexRelease } from '@/lib/releases';

const tabClassName =
  'px-3 max-md:min-h-9 dark:data-[state=active]:bg-input/60';

export function ReleasePageContent({
  after,
  description,
  plateUiChanges,
  releases,
  title,
}: {
  after?: ReactNode;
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
          <h1 className="scroll-m-24 font-semibold text-3xl tracking-tight">
            {title}
          </h1>
          <p className="mt-2 text-balance text-base text-muted-foreground">
            {description}
          </p>
          <nav
            aria-label="Upgrade guides"
            className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm"
          >
            <Link className={releaseLinkClassName} href="/docs/migration-v54">
              Upgrade to v54
            </Link>
            <Link
              className={releaseLinkClassName}
              href="/docs/installation/plate-ui#sync-copied-files"
            >
              Sync guide
            </Link>
          </nav>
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
