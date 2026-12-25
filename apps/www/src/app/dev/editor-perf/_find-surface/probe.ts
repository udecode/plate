import type { FindRefreshMode } from '../find-workload';

export const counters = {
  inputEvents: 0,
  insertTextAt: 0,
  keydownAt: 0,
  keydownKey: '',
  leafCommits: 0,
  storeWrites: 0,
  untrustedInputs: 0,
};

export const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export const beforeDeferredRefresh = (callback: () => void) => {
  setTimeout(callback, 0);
};

// Headless Chromium on a loaded host sometimes stops producing frames, so
// nothing the harness waits on depends on a frame arriving.
export const nextPresentation = (limitMs: number, onFirstFrame?: () => void) =>
  Promise.race([
    new Promise<number>((resolve) => {
      requestAnimationFrame(() => {
        onFirstFrame?.();
        requestAnimationFrame(() => resolve(performance.now()));
      });
    }),
    delay(limitMs).then(() => null),
  ]);

export const PRESENTATION_LIMIT_MS = 1000;

export const EXPECTED_ACTIVE_MATCH = 0;

export const busyWait = (ms: number) => {
  const until = performance.now() + ms;

  while (performance.now() < until) {
    // Planted slowdown for the paired-timing arm that must fail.
  }
};

type DecorationRefresh = Readonly<{ nodeKeys: readonly string[] | 'all' }>;

type DecorationSourceLike = Readonly<{
  id: string;
  observe?: (context: {
    editor?: object;
    refresh: (input: DecorationRefresh) => void;
  }) => () => void;
  read: unknown;
}>;

export type DecorationManagerLike = Readonly<{
  getMetrics: () => Readonly<{ sourceCount: number; sourceReadCount: number }>;
  setSources: (sources: readonly DecorationSourceLike[]) => void;
}>;

export const probe = {
  refreshedKeys: null as Set<string> | null,
  detached: false,
  droppedCalls: 0,
  installed: false,
  mode: 'pass' as FindRefreshMode,
  refreshAllCalls: 0,
  refreshCalls: 0,
  refreshKeys: 0,
  refreshReads: 0,
  replacement: (_mode: FindRefreshMode): readonly string[] => [],
};

const isManager = (value: unknown): value is DecorationManagerLike =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as DecorationManagerLike).getMetrics === 'function' &&
  typeof (value as DecorationManagerLike).setSources === 'function';

const isSourceList = (value: unknown): value is DecorationSourceLike[] =>
  Array.isArray(value) &&
  value.some((source) => (source as DecorationSourceLike)?.id === 'find');

type FiberLike = {
  memoizedProps?: { value?: unknown };
  return: FiberLike | null;
};

export function installRefreshProbe(editable: HTMLElement) {
  const fiberKey = Object.keys(editable).find((key) =>
    key.startsWith('__reactFiber$')
  );
  let fiber = fiberKey
    ? (Reflect.get(editable, fiberKey) as FiberLike | null)
    : null;
  let manager: DecorationManagerLike | null = null;
  let sources: DecorationSourceLike[] | null = null;

  while (fiber && !(manager && sources)) {
    const value = fiber.memoizedProps?.value;

    if (!manager && isManager(value)) manager = value;
    if (!sources && isSourceList(value)) sources = value;
    fiber = fiber.return;
  }
  if (!manager || !sources) {
    throw new Error('Refresh probe found no decoration manager or Find source');
  }

  const owner = manager;
  const wrapped = sources.map((source) => {
    const { observe } = source;

    if (source.id !== 'find') return source;
    if (!observe) throw new Error('Find decoration source has no observe');

    return {
      ...source,
      observe: (context: Parameters<NonNullable<typeof observe>>[0]) => {
        const cleanup = observe({
          ...context,
          refresh: (input) => {
            if (probe.mode === 'drop') {
              probe.droppedCalls += 1;

              return;
            }

            const forwarded: DecorationRefresh =
              probe.mode === 'pass' || input.nodeKeys === 'all'
                ? input
                : { nodeKeys: probe.replacement(probe.mode) };
            const before = owner.getMetrics().sourceReadCount;

            probe.refreshCalls += 1;
            if (forwarded.nodeKeys === 'all') {
              probe.refreshAllCalls += 1;
            } else {
              probe.refreshKeys += forwarded.nodeKeys.length;
              for (const key of forwarded.nodeKeys) {
                probe.refreshedKeys?.add(key);
              }
            }
            context.refresh(forwarded);
            probe.refreshReads += owner.getMetrics().sourceReadCount - before;
          },
        });

        return () => {
          probe.detached = true;
          cleanup();
        };
      },
    };
  });

  owner.setSources(wrapped);
  probe.detached = false;
  probe.installed = true;

  return owner;
}

export type Highlight = Readonly<{
  active: boolean;
  block: number;
  offset: number;
  text: string;
}>;

const describe = (highlight: Highlight | undefined) =>
  highlight
    ? `block ${highlight.block} offset ${highlight.offset} "${highlight.text}"${
        highlight.active ? ' active' : ''
      }`
    : 'nothing';

export function paintedHighlights(root: HTMLElement): Highlight[] {
  const blockIndex = new Map<Element, number>();

  Array.from(root.children).forEach((child, index) => {
    blockIndex.set(child, index);
  });

  return Array.from(root.querySelectorAll('[data-find-match]'), (element) => {
    let block: Element = element;

    while (block.parentElement && block.parentElement !== root) {
      block = block.parentElement;
    }

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let offset = 0;

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (element.contains(node)) break;
      offset += node.textContent?.length ?? 0;
    }

    return {
      active: element.hasAttribute('data-find-active'),
      block: blockIndex.get(block) ?? -1,
      offset,
      text: element.textContent ?? '',
    };
  }).sort((a, b) => a.block - b.block || a.offset - b.offset);
}

export function scanText(text: string, query: string) {
  const offsets: number[] = [];
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase();

  if (!needle) return offsets;
  for (
    let at = haystack.indexOf(needle);
    at !== -1;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    offsets.push(at);
  }

  return offsets;
}

export function firstMismatch(painted: Highlight[], fresh: Highlight[]) {
  const length = Math.max(painted.length, fresh.length);

  for (let index = 0; index < length; index++) {
    const a = painted[index];
    const b = fresh[index];

    if (
      a?.block !== b?.block ||
      a?.offset !== b?.offset ||
      a?.text.toLowerCase() !== b?.text.toLowerCase() ||
      a?.active !== b?.active
    ) {
      return `highlight ${index}: painted ${describe(a)}, fresh search ${describe(
        b
      )}`;
    }
  }

  return null;
}

export type Snapshot = Readonly<{
  inputEvents: number;
  leafCommits: number;
  probe: Omit<typeof probe, 'refreshedKeys' | 'replacement'>;
  sourceReads: number;
  storeWrites: number;
  untrustedInputs: number;
}>;

export type EditedBlock = Readonly<{
  activeId: string | null;
  activeKey: string | null;
  keys: readonly string[];
}>;

export type BurstState = {
  before: Snapshot;
  children: unknown;
  changedSteps: number;
  edited: EditedBlock | null;
  firstFrameChecks: number;
  firstFrameMismatch: string | null;
  presentationMs: number | null;
};
