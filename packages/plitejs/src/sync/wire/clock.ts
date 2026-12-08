import { randomUuid } from '../../internal/random-uuid';
import type { SyncTransport } from './transport';

/** Clock interface accepted by deterministic sync servers, clients, and multi-tab coordinators. */
export type SyncClock = Readonly<{
  now: () => number;
  random: () => number;
  wait: (ms: number, fire: () => void) => () => void;
}>;

export type BoundTransportClock = Readonly<{
  clock: SyncClock;
  coalesceMs?: number;
}>;

const TRANSPORT_CLOCKS = new WeakMap<SyncTransport, BoundTransportClock>();
const DETERMINISTIC_CLOCKS = new WeakSet<SyncClock>();

export const markDeterministicClock = <T extends SyncClock>(clock: T): T => {
  DETERMINISTIC_CLOCKS.add(clock);

  return clock;
};

export const isDeterministicClock = (clock: SyncClock | undefined): boolean =>
  clock !== undefined && DETERMINISTIC_CLOCKS.has(clock);

export const bindTransportClock = (
  transport: SyncTransport,
  clock: SyncClock,
  options?: Readonly<{ coalesceMs?: number }>
): void => {
  TRANSPORT_CLOCKS.set(transport, {
    clock,
    ...(options?.coalesceMs === undefined
      ? {}
      : { coalesceMs: options.coalesceMs }),
  });
};

export const getTransportClock = (
  transport: SyncTransport
): BoundTransportClock | undefined => TRANSPORT_CLOCKS.get(transport);

const hexByte = (value: number): string =>
  (value & 0xff).toString(16).padStart(2, '0');

/**
 * Generates an RFC 4122 v4 UUID string. Uses native `randomUuid()` on
 * `systemClock` and derives deterministic bytes from `clock.random()` otherwise.
 */
export const uuidForClock = (clock: SyncClock = systemClock): string => {
  if (clock === systemClock) return randomUuid();

  const bytes = new Uint8Array(16);
  let allSame = true;

  for (let index = 0; index < 16; index += 1) {
    const byte = Math.floor(clock.random() * 256) & 0xff;

    bytes[index] = byte;
    if (index > 0 && byte !== bytes[0]) {
      allSame = false;
    }
  }
  // Constant-return mock clocks (e.g. `random: () => 0.5` for deterministic backoff
  // jitter) cannot mint unique writer/room IDs; fall back to `randomUuid()`.
  if (allSame) return randomUuid();

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return `${hexByte(bytes[0])}${hexByte(bytes[1])}${hexByte(bytes[2])}${hexByte(bytes[3])}-${hexByte(bytes[4])}${hexByte(bytes[5])}-${hexByte(bytes[6])}${hexByte(bytes[7])}-${hexByte(bytes[8])}${hexByte(bytes[9])}-${hexByte(bytes[10])}${hexByte(bytes[11])}${hexByte(bytes[12])}${hexByte(bytes[13])}${hexByte(bytes[14])}${hexByte(bytes[15])}`;
};

const MAX_TIMEOUT_MS = 2_147_483_647;

export const systemClock: SyncClock = {
  now: () => Date.now(),
  random: () => Math.random(),
  wait: (ms, fire) => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const boundedMs = Math.max(0, ms);
    const target = Date.now() + boundedMs;

    const arm = (delay: number) => {
      timer = setTimeout(() => {
        timer = null;
        if (cancelled) return;
        const left = target - Date.now();

        if (left > 0 && delay === MAX_TIMEOUT_MS) {
          arm(Math.min(left, MAX_TIMEOUT_MS));
        } else {
          fire();
        }
      }, delay);
    };

    arm(Math.min(boundedMs, MAX_TIMEOUT_MS));

    return () => {
      cancelled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  },
};
