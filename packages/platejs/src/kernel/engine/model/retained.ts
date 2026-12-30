import type { DocumentSession } from '../../model/types';
import { canonicalStringify, refuse } from './canonical';
import { type DocumentJSON as Seed, toJSON } from './doc';
import type { Op } from './op';
import { getInternalSession, saveHeader } from './session';

export type Retained = ReturnType<typeof saveHeader> & {
  local?: { doc: Seed; ops: readonly Op[] };
};

export function retained(session: DocumentSession): Retained {
  const rec = getInternalSession(session);
  const { core, seen } = rec;
  return {
    ...saveHeader(rec),
    ...(seen === undefined &&
      core.base.order === 0 && {
        local: {
          doc: toJSON(core.base.doc),
          ops: [...core.log.from()].map((e) => e.value),
        },
      }),
  };
}

export function resume(
  session: DocumentSession,
  data: Retained,
  anyActor = false
) {
  const rec = getInternalSession(session);
  const { engine } = rec;
  const sameActor = data.actor === rec.actor;
  if (
    !('core' in engine) ||
    data.version !== 1 ||
    data.schema !== session.state.schema.id ||
    (!anyActor && !sameActor) ||
    data.epoch !== rec.epoch ||
    data.room !== data.document ||
    !Number.isSafeInteger(data.clock) ||
    data.clock < 0
  ) {
    refuse('schema-mismatch');
  }
  if (
    sameActor &&
    rec.room === data.room &&
    rec.writer === data.writer &&
    rec.clock === data.clock &&
    rec.core.order === data.order
  ) {
    return;
  }
  if (
    !data.local ||
    rec.seen !== undefined ||
    session.state.version ||
    rec.core.order ||
    data.local.ops.length !== data.order
  ) {
    refuse('wrong-session');
  }
  const restored = engine.restore(data.local.doc, data.local.ops);
  if (
    canonicalStringify(rec.wrap(restored).toJSON()) !==
    canonicalStringify(session.state.doc.toJSON())
  ) {
    refuse('wrong-session');
  }
  rec.engine = restored;
  if (sameActor) [rec.clock, rec.writer] = [data.clock, data.writer];
  rec.connect(data.room);
}
