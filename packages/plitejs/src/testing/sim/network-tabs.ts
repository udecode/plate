import { cloneValue } from '../../core/clone';
import {
  createMemoryLocks,
  type SyncLocks,
  type SyncRelease,
} from '../../sync/wire/locks';
import {
  createMemoryMultiTabHub,
  createMultiTabCoordinator,
} from '../../sync/wire/multi-tab-coordinator';
import type {
  MultiTabChannel,
  MultiTabCoordinator,
} from '../../sync/wire/multi-tab-types';
import type { SimRng } from '../core/rng';
import type { SimClockScope } from './clock';
import {
  type DatagramFaultProfile,
  pickRange,
  type SimNetworkCounters,
  type SimTabGroupHandle,
} from './network-types';

type TabRecord = {
  channelDetached: boolean;
  coordinator: MultiTabCoordinator;
  crashed: boolean;
  heldReleases: Set<SyncRelease>;
  isolated: boolean;
  listeners: Set<(event: Readonly<{ data: unknown }>) => void>;
  locks: SyncLocks;
  pendingAborts: Set<AbortController>;
  role: string;
  scope: SimClockScope;
  tabId: string;
  unsubStatus: () => void;
};

export const createSimTabGroup = (
  scope: string,
  faults: DatagramFaultProfile,
  deps: Readonly<{
    allScopes: Set<SimClockScope>;
    counters: SimNetworkCounters;
    newScope: () => SimClockScope;
    rootRng: SimRng;
  }>
): SimTabGroupHandle => {
  const { allScopes, counters, newScope, rootRng } = deps;
  const hub = createMemoryMultiTabHub();
  const groupRng = rootRng.fork(`tab-group:${scope}`);
  const groupLocks = createMemoryLocks();
  const tabs = new Map<string, TabRecord>();
  let leaderChanges = 0;
  let maxConcurrentLeaders = 0;

  const recomputeLeaders = () => {
    let count = 0;

    for (const tab of tabs.values()) {
      if (!tab.crashed && tab.role === 'leader') count += 1;
    }
    if (count > maxConcurrentLeaders) maxConcurrentLeaders = count;
  };

  return Object.freeze({
    crashTab: (tabId) => {
      const tab = tabs.get(tabId);

      if (!tab || tab.crashed) return;
      tab.crashed = true;
      tab.channelDetached = true;
      tab.listeners.clear();
      tab.scope.kill();
      allScopes.delete(tab.scope);
      for (const controller of [...tab.pendingAborts]) {
        controller.abort();
      }
      tab.pendingAborts.clear();
      for (const release of [...tab.heldReleases]) {
        release();
      }
      tab.heldReleases.clear();
      tab.unsubStatus();
      tabs.delete(tabId);
      recomputeLeaders();
    },
    createTab: (tabId, tabOptions = {}) => {
      if (tabs.has(tabId)) {
        throw new Error(
          `sim-network: tab "${tabId}" already exists in group "${scope}".`
        );
      }
      const tabScope = newScope();
      const heldReleases = new Set<SyncRelease>();
      const pendingAborts = new Set<AbortController>();
      const listeners = new Set<(event: Readonly<{ data: unknown }>) => void>();

      const tabLocks: SyncLocks = {
        hold: async (name, externalSignal) => {
          const localAbort = new AbortController();
          const onExternalAbort = () => localAbort.abort();

          if (externalSignal?.aborted) {
            localAbort.abort();
          } else {
            externalSignal?.addEventListener('abort', onExternalAbort, {
              once: true,
            });
          }
          pendingAborts.add(localAbort);
          try {
            const rawRelease = await groupLocks.hold(name, localAbort.signal);

            if (!rawRelease) return null;
            let released = false;
            const tracked: SyncRelease = () => {
              if (released) return;
              released = true;
              heldReleases.delete(tracked);
              rawRelease();
            };

            heldReleases.add(tracked);

            return tracked;
          } finally {
            pendingAborts.delete(localAbort);
            externalSignal?.removeEventListener('abort', onExternalAbort);
          }
        },
        holdIfFree: async (name) => {
          const rawRelease = await groupLocks.holdIfFree(name);

          if (!rawRelease) return null;
          let released = false;
          const tracked: SyncRelease = () => {
            if (released) return;
            released = true;
            heldReleases.delete(tracked);
            rawRelease();
          };

          heldReleases.add(tracked);

          return tracked;
        },
      };

      const channel: MultiTabChannel = Object.freeze({
        close: () => {
          record.channelDetached = true;
          listeners.clear();
        },
        postMessage: (data) => {
          if (record.channelDetached || record.isolated) {
            counters.dropped += 1;

            return;
          }
          for (const peer of tabs.values()) {
            if (
              peer.tabId === tabId ||
              peer.crashed ||
              peer.channelDetached ||
              peer.isolated
            ) {
              continue;
            }
            if ((faults.dropRate ?? 0) > 0 && groupRng.bool(faults.dropRate)) {
              counters.dropped += 1;
              continue;
            }
            const baseDelay = pickRange(faults.latencyMs, groupRng);
            const waitMs =
              (faults.reorderRate ?? 0) > 0 && groupRng.bool(faults.reorderRate)
                ? (() => {
                    counters.reordered += 1;

                    return baseDelay + groupRng.int(1, 20);
                  })()
                : baseDelay;

            const deliver = (delayMs: number) => {
              counters.sent += 1;
              counters.inFlight += 1;
              peer.scope.wait(delayMs, () => {
                counters.inFlight = Math.max(0, counters.inFlight - 1);
                if (peer.crashed || peer.channelDetached || peer.isolated) {
                  counters.dropped += 1;

                  return;
                }
                counters.delivered += 1;
                const event = { data: cloneValue(data) };

                for (const listener of [...peer.listeners]) {
                  listener(event);
                }
              });
            };

            deliver(waitMs);
            if (
              (faults.duplicateRate ?? 0) > 0 &&
              groupRng.bool(faults.duplicateRate)
            ) {
              counters.duplicated += 1;
              deliver(waitMs + groupRng.int(1, 10));
            }
          }
        },
        subscribe: (listener) => {
          if (record.channelDetached) return () => {};
          listeners.add(listener);

          return () => {
            listeners.delete(listener);
          };
        },
      });

      const record: TabRecord = {
        channelDetached: false,
        coordinator: null as unknown as MultiTabCoordinator,
        crashed: false,
        heldReleases,
        isolated: false,
        listeners,
        locks: tabLocks,
        pendingAborts,
        role: 'initializing',
        scope: tabScope,
        tabId,
        unsubStatus: () => {},
      };

      tabs.set(tabId, record);

      const coordinator = createMultiTabCoordinator({
        ...tabOptions,
        channel,
        clock: tabScope,
        epochCounter: hub.epochCounter,
        locks: tabLocks,
        scope,
        tabId,
      });

      record.coordinator = coordinator;
      record.role = coordinator.status().role;
      recomputeLeaders();
      record.unsubStatus = coordinator.subscribeStatus((status) => {
        if (record.role !== status.role) {
          if (status.role === 'leader') leaderChanges += 1;
          record.role = status.role;
          recomputeLeaders();
        }
      });

      return Object.freeze({
        coordinator,
        locks: tabLocks,
        tabId,
      });
    },
    destroy: async () => {
      for (const tab of [...tabs.values()]) {
        tab.unsubStatus();
        await tab.coordinator.close().catch(() => {});
        tab.scope.kill();
        allScopes.delete(tab.scope);
      }
      tabs.clear();
    },
    isolateTab: (tabId, isolated) => {
      const tab = tabs.get(tabId);

      if (tab && !tab.crashed) {
        tab.isolated = isolated;
      }
    },
    stats: () =>
      Object.freeze({
        activeTabs: Object.freeze([...tabs.keys()]),
        leaderChanges,
        maxConcurrentLeaders,
      }),
  });
};
