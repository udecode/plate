'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

import type {
  ExampleResetController,
  ExampleResetMountOptions,
} from '../../../editor-example-reset';
import {
  type PliteExampleId,
  pliteExampleComponents,
  preloadPliteExample,
} from '../plite-example-loaders';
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
  'check-lists',
  'code-highlighting',
  'comment-mode',
  'content-completion',
  'cross-editor-drag',
  'custom-placeholder',
  'decorations-async',
  'document-state',
  'dom-coverage-boundaries',
  'editable-voids',
  'embeds',
  'external-text',
  'focus-render',
  'forced-layout',
  'hidden-content-blocks',
  'hovering-toolbar',
  'huge-document',
  'iframe',
  'images',
  'inline-void-drag',
  'inlines',
  'linting',
  'markdown-preview',
  'markdown-shortcuts',
  'mentions',
  'multi-root-document',
  'pagination',
  'paste-html',
  'persistent-annotation-anchors',
  'plaintext',
  'plate-schema-descriptors',
  'read-only',
  'render-contract',
  'richtext',
  'schema-reconfiguration',
  'search-highlighting',
  'shadow-dom',
  'styling',
  'sync-collaboration',
  'synced-blocks',
  'tables',
  'unknown-preserve',
  'widget-replace-decorations',
]);

function SearchParamsMirror({
  onSearchChange,
}: {
  onSearchChange: (search: string) => void;
}) {
  const searchParams = useSearchParams();
  const search = searchParams.toString();

  useEffect(() => {
    onSearchChange(search);
  }, [onSearchChange, search]);

  return null;
}

export function PliteExampleClient({
  exampleId,
}: {
  exampleId: PliteExampleId;
}) {
  const [instance, setInstance] = useState<{
    epoch: number;
    exampleId: PliteExampleId;
    mounted: boolean;
  }>({ epoch: 0, exampleId, mounted: true });
  const observedSearchRef = useRef('');
  const pendingSearchWaiterRef = useRef<{
    resolve: () => void;
    target: string;
  } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const instanceRef = useRef(instance);

  useEffect(() => {
    instanceRef.current = instance;
  }, [instance]);

  const handleSearchChange = useCallback((search: string) => {
    observedSearchRef.current = search;
    const waiter = pendingSearchWaiterRef.current;
    if (waiter && waiter.target === search) {
      pendingSearchWaiterRef.current = null;
      waiter.resolve();
    }
  }, []);

  const activeExampleId = instance.exampleId;
  const Example = pliteExampleComponents[activeExampleId];
  const title = exampleLabels.get(activeExampleId) ?? activeExampleId;

  useEffect(() => {
    if (!IN_PAGE_RESET_EXAMPLES.has(exampleId)) {
      return undefined;
    }

    const controller: ExampleResetController = {
      exampleId,
      supportsExample: (targetId: string) =>
        IN_PAGE_RESET_EXAMPLES.has(targetId as PliteExampleId),
      mount: async (options?: ExampleResetMountOptions | string) => {
        const resolvedOptions =
          typeof options === 'string' ? { url: options } : options;
        const nextExampleId = (resolvedOptions?.exampleId ??
          instanceRef.current.exampleId) as PliteExampleId;
        if (!IN_PAGE_RESET_EXAMPLES.has(nextExampleId)) {
          throw new Error(`Example "${nextExampleId}" does not support reset`);
        }

        const preloadPromise = preloadPliteExample(nextExampleId);

        if (instanceRef.current.mounted) {
          flushSync(() => {
            setInstance((current) => {
              const next = { ...current, mounted: false };
              instanceRef.current = next;
              return next;
            });
          });
        }

        if (typeof resolvedOptions?.url === 'string') {
          const parsed = new URL(resolvedOptions.url, window.location.origin);
          const nextRelative = `${parsed.pathname}${parsed.search}${parsed.hash}`;
          const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
          const targetSearch = parsed.searchParams.toString();

          if (currentRelative !== nextRelative) {
            window.history.replaceState(null, '', nextRelative);
          }
          // Always dispatch popstate so nuqs cancels any throttled query flush
          // queued before unmount, even when window.location has not updated yet.
          window.dispatchEvent(new PopStateEvent('popstate'));

          if (observedSearchRef.current !== targetSearch) {
            await new Promise<void>((resolve) => {
              const timer = window.setTimeout(() => {
                if (pendingSearchWaiterRef.current?.target === targetSearch) {
                  pendingSearchWaiterRef.current = null;
                }
                resolve();
              }, 250);
              pendingSearchWaiterRef.current = {
                resolve: () => {
                  window.clearTimeout(timer);
                  resolve();
                },
                target: targetSearch,
              };
            });
          }
        }

        await preloadPromise;

        const nextTitle = exampleLabels.get(nextExampleId) ?? nextExampleId;
        document.title = `${nextTitle} - Plite`;
        controller.exampleId = nextExampleId;

        flushSync(() => {
          setInstance((current) => {
            const next = {
              epoch: current.epoch + 1,
              exampleId: nextExampleId,
              mounted: true,
            };
            instanceRef.current = next;
            return next;
          });
        });
      },
      unmount: () => {
        flushSync(() => {
          setInstance((current) => {
            const next = { ...current, mounted: false };
            instanceRef.current = next;
            return next;
          });
        });
        window.dispatchEvent(new PopStateEvent('popstate'));
        const main = mainRef.current;
        if (main) {
          main.removeAttribute('style');
          main.scrollTop = 0;
          main.scrollLeft = 0;
        }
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
      data-editor-example={activeExampleId}
      data-editor-scope="proof-route"
      ref={mainRef}
    >
      <Suspense fallback={null}>
        <SearchParamsMirror onSearchChange={handleSearchChange} />
      </Suspense>
      <h1 className="example-page-title text-3xl font-semibold tracking-tight">
        {title}
      </h1>
      {instance.mounted ? (
        <Example key={`${activeExampleId}:${instance.epoch}`} />
      ) : null}
      <PliteExampleNavigation activeExample={activeExampleId} />
    </main>
  );
}

function PliteExampleNavigationBase({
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

const PliteExampleNavigation = memo(PliteExampleNavigationBase);
PliteExampleNavigation.displayName = 'PliteExampleNavigation';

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
