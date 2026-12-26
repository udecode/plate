import { runWithInternalReadOnlyBypass } from './commit-pipeline';
import {
  type CapabilityInstance,
  type CapabilitySlot,
  READ_PROJECTION_RUNNER,
  type SessionHost,
} from './ports';
import type { ReadProjectionApi } from './read-projection';
import type { InternalSession } from './session';
import { bindHostToSession } from './trusted-remote';
import type { ReadView, ReplayMeta, Step } from './types';

type BaseSteps = SessionHost['steps'];

function makeSlotHost(
  s: InternalSession,
  o: symbol,
  stepsApi: BaseSteps
): SessionHost {
  const act = () => (s.detached ? null : s.host);
  const h: SessionHost = {
    applySteps: (steps: readonly Step[], meta: ReplayMeta) => {
      const host = act();
      return !host
        ? null
        : meta?.origin === 'local-sync:hydrate'
          ? runWithInternalReadOnlyBypass(s as any, () =>
              host.applySteps(steps, meta)
            )
          : host.applySteps(steps, meta);
    },
    canMutate: () => !s.detached && (s.host?.canMutate?.() ?? true),
    emitEffectCommit: (p) => {
      act()?.emitEffectCommit?.(p);
    },
    getEditor: () => s.host?.getEditor?.(),
    getPort: (t) => s.getPort(t),
    getSchemaIdentity: () => s.host?.getSchemaIdentity?.(),
    getSelection: () => s.selection,
    getValue: () => s.valueRef,
    invalidateRead: () => {
      s.invalidateRead();
      s.host?.invalidateRead?.();
    },
    isDryRun: () => s.host?.isDryRun?.() ?? false,
    isInTransaction: () => Boolean(s.host?.isInTransaction?.()),
    projectOtherReadCaps: (v: ReadView, id: symbol) => {
      const host = s.host as any;
      const caps = host?.getCapabilities?.() as
        | ReadonlyArray<CapabilitySlot<any, any>>
        | undefined;
      let prr: ReadProjectionApi | undefined;
      if (caps) {
        for (const c of caps) {
          prr ??= (c as any)[READ_PROJECTION_RUNNER];
        }
      }
      return caps && prr
        ? prr.runReadProjectionCaps(s, v, caps, new Set([id]))
        : (host?.projectOtherReadCaps?.(v, id) ?? v);
    },
    registerPort: (t, impl) => s.regOwnedPort(o, t, impl),
    reportError: (err) => s.host?.reportError?.(err),
    steps: stepsApi,
    get userId() {
      return s.host?.userId;
    },
  };
  bindHostToSession(h, s);
  return h;
}

function mountSessionCapabilities(
  s: InternalSession,
  slots: readonly CapabilitySlot[],
  replace = false,
  baseSteps?: BaseSteps
): void {
  if (!baseSteps) return;
  const caps = s.capabilityInstances;
  for (const slot of slots) {
    if (!replace && caps.has(slot.id)) continue;
    const prev = caps.get(slot.id);
    const saved: Array<readonly [symbol, unknown]> = [];
    if (prev && replace) s.rmOwnedPorts(slot.id, saved);
    let inst: CapabilityInstance<unknown>;
    try {
      inst = slot.createSessionState(makeSlotHost(s, slot.id, baseSteps));
    } catch (error) {
      s.rmOwnedPorts(slot.id);
      s.restoreOwnedPorts(slot.id, saved);
      throw error;
    }
    caps.set(slot.id, inst);
    if (prev && replace) {
      try {
        prev.onDestroy?.();
      } catch {
        // Ignore teardown errors when replacing a capability instance.
      }
    }
  }
}

export const CAPABILITY_RUNTIME =
  /*#__PURE__*/
  Object.freeze({
    mountSessionCapabilities,
  });
export type CapabilityRuntime = typeof CAPABILITY_RUNTIME;
