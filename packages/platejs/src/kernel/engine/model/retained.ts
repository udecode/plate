import type { DocumentSession } from '../../model/types';
import { refuse, sameJson } from './canonical';
import { type DocumentJSON as Seed, toJSON } from './doc';
import type { Op } from './op';
import { getInternalSession, isOwn, saveHeader } from './session';
import type { Trace } from './trace';

export type Retained = ReturnType<typeof saveHeader> & {
  local?: { doc: Seed; ops: readonly Op[] };
  /** How a history switches edits that the log has forgotten, by their names. */
  traces?: Record<string, readonly Trace[]>;
};

export function retained(
  session: DocumentSession,
  traces?: ReadonlyMap<string, readonly Trace[]>
): Retained {
  const rec = getInternalSession(session);
  const { core, seen } = rec;
  return {
    ...saveHeader(rec),
    ...(traces?.size && { traces: Object.fromEntries(traces) }),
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
  if (!('core' in engine) || !isOwn(rec, data, anyActor)) {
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
  if (!sameJson(rec.wrap(restored).toJSON(), session.state.doc.toJSON())) {
    refuse('wrong-session');
  }
  rec.engine = restored;
  if (sameActor) [rec.clock, rec.writer] = [data.clock, data.writer];
  rec.connect(data.room);
}
