'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

import type { PliteExampleId } from '../plite-example-loaders';
import { pliteExampleComponents } from '../plite-example-loaders';
import {
  EXAMPLE_NAMES_AND_PATHS,
  getPliteExampleStatus,
  NON_HIDDEN_EXAMPLES,
} from '../plite-example-registry';

const exampleLabels = new Map(
  EXAMPLE_NAMES_AND_PATHS.map(([name, slug]) => [slug, name])
);

const IN_PAGE_RESET_EXAMPLES = new Set<PliteExampleId>([
  'authored-changes',
  'comment-mode',
  'multi-root-document',
  'persistent-annotation-anchors',
  'sync-collaboration',
  'synced-blocks',
]);

declare global {
  interface Window {
    __EDITOR_EXAMPLE_RESET__?: {
      exampleId: string;
      mount: (query?: string) => Promise<void> | void;
      unmount: () => Promise<void> | void;
    };
  }
}

export function PliteExampleClient({
  exampleId,
}: {
  exampleId: PliteExampleId;
}) {
  const Example = pliteExampleComponents[exampleId];
  const title = exampleLabels.get(exampleId) ?? exampleId;
  const [instance, setInstance] = useState({ epoch: 0, mounted: true });

  useEffect(() => {
    if (!IN_PAGE_RESET_EXAMPLES.has(exampleId)) {
      return undefined;
    }

    const controller = {
      exampleId,
      mount: () => {
        flushSync(() => {
          setInstance((current) => ({
            epoch: current.epoch + 1,
            mounted: true,
          }));
        });
      },
      unmount: () => {
        flushSync(() => {
          setInstance((current) => ({
            epoch: current.epoch,
            mounted: false,
          }));
        });
      },
    };
    window.__EDITOR_EXAMPLE_RESET__ = controller;

    return () => {
      if (window.__EDITOR_EXAMPLE_RESET__ === controller) {
        delete window.__EDITOR_EXAMPLE_RESET__;
      }
    };
  }, [exampleId]);

  return (
    <main
      className="mx-auto flex max-w-5xl min-w-0 flex-col gap-6 px-6 py-8"
      data-editor-example={exampleId}
      data-editor-scope="proof-route"
    >
      <h1 className="example-page-title text-3xl font-semibold tracking-tight">
        {title}
      </h1>
      {instance.mounted ? <Example key={instance.epoch} /> : null}
      <PliteExampleNavigation activeExample={exampleId} />
    </main>
  );
}

function PliteExampleNavigation({
  activeExample,
}: {
  activeExample: PliteExampleId;
}) {
  return (
    <>
      <details data-editor-example-mobile-nav>
        <summary>Examples</summary>
        <PliteExampleLinks activeExample={activeExample} />
      </details>
      <nav
        aria-label="Plite examples"
        data-editor-example-sidebar
        data-editor-desktop-nav
      >
        <PliteExampleLinks activeExample={activeExample} />
      </nav>
    </>
  );
}

function PliteExampleLinks({
  activeExample,
}: {
  activeExample: PliteExampleId;
}) {
  return (
    <div className="flex flex-wrap gap-3">
      {NON_HIDDEN_EXAMPLES.map(([name, slug]) => {
        const status = getPliteExampleStatus(slug);

        return (
          <Link
            data-active={activeExample === slug}
            data-editor-example-nav-link={slug}
            href={`/examples/plite/${slug}`}
            key={slug}
            prefetch={false}
          >
            <span>{name}</span>
            {status === 'experimental' ? (
              <span data-editor-example-experimental={slug}>Experimental</span>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}
