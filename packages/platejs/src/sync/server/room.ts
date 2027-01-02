import type { Plugin } from '../../core/facet';
import { compileProgram } from '../../core/program';
import type { Change, Doc, DocumentJSON } from '../../core/types';
import { isAllowed, isExpired, type SyncGrant } from '../access';
import {
  Authority,
  BadBytesError,
  bytesOf,
  frames as F,
  Held,
  type Image,
  In,
  isClientName,
  type Store,
  type StoreError,
} from '../log';
import {
  type Channel,
  CLOSE,
  grantText,
  type Joinable,
  type Peer,
  type SyncRequest,
  wordsText,
} from '../transport';
import { userOf } from '../writer';
import {
  EMPTY,
  hasProposalEffect,
  openAuthority,
  pastOf,
} from './room-open.internal';

/** An edit submitted over a sync room connection. */
export interface RoomEdit<G extends SyncGrant = SyncGrant> {
  readonly room: string;
  readonly order: number;
  readonly writer: string;
  readonly user: string;
  readonly grant: G | null;
  readonly change: Change;
  readonly before: Doc;
  readonly doc: Doc;
  readonly beforeProposed: Doc;
  readonly proposedDoc: Doc;
}
type ProjectedRoomDocument =
  | DocumentJSON
  | Readonly<{
      children: ReadonlyArray<Readonly<Record<string, unknown>>>;
      meta?: Readonly<Record<string, unknown>> | undefined;
      records?: Readonly<Record<string, unknown>> | undefined;
      roots?:
        | Readonly<
            Record<string, ReadonlyArray<Readonly<Record<string, unknown>>>>
          >
        | undefined;
    }>;

/** Configuration options for opening an authoritative server sync room. */
export interface RoomOptions<G extends SyncGrant = SyncGrant> {
  readonly room: string;
  readonly plugins?: readonly Plugin[] | undefined;
  readonly value?: DocumentJSON | undefined;
  readonly store?: Store | undefined;
  readonly saved?: Image | null | undefined;
  readonly epoch?: string | undefined;
  /** Rewrites a stored document that the current schema rejects; drops log and suggestions. */
  readonly migrate?: ((value: DocumentJSON) => DocumentJSON) | undefined;
  readonly allow?: ((edit: RoomEdit<G>) => boolean) | undefined;
  readonly admit?:
    | ((edit: RoomEdit<G>) => boolean | Promise<boolean>)
    | undefined;
  readonly onEditRefused?:
    | ((edit: RoomEdit<G>, code: string) => void)
    | undefined;
  /** Projected document for read/comment grants and redaction boundary for guarded writers. */
  readonly projectRead?:
    | ((value: DocumentJSON, grant: G) => ProjectedRoomDocument)
    | undefined;
  readonly projectionKey?: ((grant: G) => string) | undefined;
  readonly onEdit?: ((edit: RoomEdit<G>) => void) | undefined;
  readonly onError?: ((error: unknown, writer: string) => void) | undefined;
  readonly onLost?: ((error: StoreError) => void) | undefined;
  readonly every?: number | undefined;
  readonly grace?: number | undefined;
  readonly limit?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly isCopy?: boolean | undefined;
  readonly onCheckpoint?: ((writer: string) => void) | undefined;
}
/** Error thrown when a room refuses a connection request. */
export class SyncRefusalError extends Error {
  override name = 'SyncRefusalError';
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
/** Serialized member state for a room connection. */
export interface Member<G extends SyncGrant = SyncGrant> {
  readonly writer: string;
  readonly grant: G | null;
  readonly presence: string;
}
/** Connected peer handle inside a server room exposing its latest presence payload. */
export interface RoomPeer extends Peer {
  readonly presence: string;
}
/** Authoritative document room managing peer connections, persistence, and checkpoints. */
export interface Room<G extends SyncGrant = SyncGrant> extends Joinable<G> {
  readonly name: string;
  readonly doc: Doc;
  readonly proposedDoc: Doc;
  readonly order: number;
  readonly horizon: number;
  readonly epoch: string;
  readonly schema: string;
  readonly isClosed: boolean;
  readonly members: ReadonlyArray<Member<G>>;
  connect(
    request: SyncRequest & Readonly<{ grant?: G | undefined }>,
    channel: Channel,
    known?: Member<G>
  ): RoomPeer;
  replay(writer: string, message: Uint8Array): string | null;
  hear(writer: string, message: Uint8Array | null): void;
  broadcast(text: string, match?: (member: Member<G>) => boolean): void;
  disconnect(
    match: (member: Member<G>) => boolean,
    code?: number,
    reason?: string
  ): void;
  rest(): boolean;
  saved(): Promise<void>;
  close(code?: number, reason?: string): void;
}
interface Projection<G extends SyncGrant> {
  readonly key: string;
  grant: G;
  authority: Authority;
  json: string;
  readonly seats: Set<Seat<G>>;
}
interface Seat<G extends SyncGrant> {
  readonly writer: string;
  readonly user: string;
  readonly grant: G | null;
  channel: Channel | null;
  seen: number;
  left: number;
  isLive: boolean;
  /** After a refusal, edits on their way build on one that never happened. */
  isBlocked: boolean;
  from: number;
  presence: string;
  box: Held[];
  projection: Projection<G> | null;
}

const LIMIT = 1024 * 1024;
type AuthorityVerdict = ReturnType<Authority['submit']>;
type Applied = Extract<AuthorityVerdict, { status: 'applied' }>;
type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNothing = (value: unknown): boolean =>
  value === undefined ||
  (isFields(value) && Object.values(value).every(isNothing));
/** Whether two documents hold the same. The order of keys can differ, and an empty collection can be missing. */
function isSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((each, i) => isSame(each, b[i]));
  }
  if (isFields(a) && isFields(b)) {
    return Object.keys({ ...a, ...b }).every((key) => isSame(a[key], b[key]));
  }
  return isNothing(a) && isNothing(b);
}
const text = (kind: number, ...parts: readonly string[]) =>
  bytesOf((out) => {
    out.u(kind);
    for (const part of parts) out.s(part);
  });

/** The server side of one shared document. The kernel decides about edits, and the room decides who hears what. */
export function createRoom<G extends SyncGrant = SyncGrant>(
  options: RoomOptions<G>
): Room<G> {
  const {
    room: name,
    store,
    allow,
    admit,
    onEdit,
    onEditRefused,
    projectRead,
    projectionKey,
    isCopy = false,
  } = options;
  const {
    every = 256,
    grace = 60_000,
    limit = LIMIT,
    now = Date.now,
  } = options;
  const program = compileProgram(options.plugins ?? []);
  const seats = new Map<string, Seat<G>>();
  const projections = new Map<string, Projection<G>>();
  let isClosed = false;
  let mayHaveProposals = Boolean(options.saved);
  let probeMode = false;
  /** `admit` has let the edit at hand in. */
  let isApproved = false;
  let queue: Promise<void> = Promise.resolve();
  let inFlight = 0;
  const enqueue = (run: () => Promise<void> | void): Promise<void> => {
    inFlight += 1;
    const next = queue.then(run, run).finally(() => {
      inFlight -= 1;
    });
    queue = next.catch(() => {});
    return next;
  };
  interface TrackedEdit {
    readonly edit: RoomEdit<G>;
    /** Why it is refused, when that is not about what its writer may do. */
    refusal?: string;
    prepareCommit(): void;
    markCommitted(): void;
  }
  /** The edit at hand, once it was let in or refused after authorize. */
  let tracked: TrackedEdit | null = null;
  let probedEdit: TrackedEdit | null = null;
  const takeTracked = () => {
    const made = tracked;
    tracked = null;
    return made;
  };
  const takeProbed = () => {
    const made = probedEdit;
    probedEdit = null;
    return made;
  };
  const makeTrackedEdit = (
    seat: Seat<G>,
    change: Change,
    doc: Doc,
    proposed: () => Doc
  ): TrackedEdit => {
    const { grant, user, writer } = seat;
    const order = authority.order + 1;
    const before = authority.doc;
    const hasProposals = mayHaveProposals || hasProposalEffect(change);
    let beforeProposedCache: Doc | null = hasProposals ? null : before;
    let proposedDocCache: Doc | null = hasProposals ? null : doc;
    let committed = false;
    const roomEdit: RoomEdit<G> = {
      room: name,
      order,
      writer,
      user,
      grant,
      change,
      before,
      doc,
      get beforeProposed(): Doc {
        if (beforeProposedCache !== null) return beforeProposedCache;
        beforeProposedCache = committed ? before : authority.proposedDoc;
        return beforeProposedCache;
      },
      get proposedDoc(): Doc {
        proposedDocCache ??= proposed();
        return proposedDocCache;
      },
    };
    return {
      edit: roomEdit,
      prepareCommit() {
        if (hasProposals && onEdit && beforeProposedCache === null) {
          beforeProposedCache = authority.proposedDoc;
        }
      },
      markCommitted() {
        committed = true;
      },
    };
  };
  const authority: Authority = openAuthority(
    {
      ...options,
      program,
      authorize(writer, change, doc, proposed) {
        mayHaveProposals ||= hasProposalEffect(change);
        const seat = seats.get(writer);
        if (!seat) {
          if (!isCopy || !allow) return isCopy;
          const made = makeTrackedEdit(seatOf(writer), change, doc, proposed);
          return allow(made.edit);
        }
        if (isApproved) return true;
        const made = makeTrackedEdit(seat, change, doc, proposed);
        tracked = made;
        const allowed =
          (!seat.grant || isAllowed(seat.grant, change, made.edit.before)) &&
          allow?.(made.edit) !== false;
        if (!allowed) return false;
        if (hides(seat, () => textsOf(made.edit), true)) {
          made.refusal = 'redacted';
          return false;
        }
        if (probeMode) {
          probedEdit = made;
          return false;
        }
        made.prepareCommit();
        return true;
      },
      onLost(error) {
        close(CLOSE.restart, 'restart');
        options.onLost?.(error);
      },
    },
    options.saved ?? null
  );
  let floorAt = now();

  const isRedacted = (grant: G | null): grant is G =>
    Boolean(
      projectRead && (grant?.access === 'read' || grant?.access === 'comment')
    );
  /** Whether a grant gets the document itself without the right to see all of it. */
  const isGuarded = (grant: G | null): grant is G =>
    Boolean(
      projectRead &&
      (grant?.access === 'suggest' ||
        (grant?.access === 'edit' && grant.decide === false))
    );
  const normalizeProjected = (
    projected: ProjectedRoomDocument
  ): DocumentJSON => {
    const doc = projected as unknown as DocumentJSON;
    return doc.children.length > 0 ? doc : { ...doc, children: EMPTY.children };
  };
  const openProjectionAuthority = (projected: DocumentJSON): Authority =>
    new Authority({
      program,
      room: name,
      value: projected,
      epoch: crypto.randomUUID(),
      onError: options.onError,
      authorize: () => false,
    });
  /** What a connection that can edit reads in a document: what is in it, and what is suggested. */
  const textsOf = (at: Pick<Room, 'doc' | 'proposedDoc'>) => [
    at.doc.toJSON(),
    ...(mayHaveProposals ? [at.proposedDoc.toJSON()] : []),
  ];
  /** Whether a guarded connection would get something with these documents that it may not see. */
  const hides = (
    { grant, writer }: Seat<G>,
    documents: () => Iterable<DocumentJSON>,
    submitting = false
  ): boolean => {
    if (!projectRead || !isGuarded(grant)) return false;
    try {
      for (const value of documents()) {
        const seen = normalizeProjected(projectRead(value, grant));
        if (!isSame(seen, value)) return true;
      }
      return false;
    } catch (error) {
      if (submitting) throw error;
      options.onError?.(error, writer);
      return true;
    }
  };
  const broadcastProjection = (
    projection: Projection<G>,
    held: Held,
    except?: Seat<G>
  ) => {
    for (const member of projection.seats) {
      if (member.isLive && member !== except) member.box.push(held);
    }
  };
  /** Everything that a connection needs to go on with a projection it did not have. */
  const wholeOf = ({ authority: own }: Projection<G>): readonly Held[] => {
    const { base, after } = own.snapshot();
    const live = bytesOf((out) => out.u(F.LIVE).u(own.order));
    return [base, own.names(), after, new Held([live])];
  };
  const rotateProjection = (
    projection: Projection<G>,
    value: DocumentJSON,
    json: string
  ) => {
    projection.authority = openProjectionAuthority(value);
    projection.json = json;
    for (const member of projection.seats) {
      if (member.isLive) {
        projection.authority.name(member.writer);
        member.isBlocked = false;
        member.from = projection.authority.endOf(member.writer);
      }
    }
    const whole = wholeOf(projection);
    for (const member of projection.seats) {
      if (member.isLive) member.box.push(...whole);
    }
  };
  const projectFor = (
    project: (value: DocumentJSON, grant: G) => ProjectedRoomDocument,
    grant: G
  ): { value: DocumentJSON; json: string } => {
    const value = normalizeProjected(project(authority.doc.toJSON(), grant));
    return { value, json: JSON.stringify(value) };
  };
  const attachProjection = (seat: Seat<G>, grant: G): Projection<G> => {
    if (!projectRead) {
      throw new Error('attachProjection requires projectRead');
    }
    const key = projectionKey ? projectionKey(grant) : seat.writer;
    const { value, json } = projectFor(projectRead, grant);
    const existing = projections.get(key);
    if (existing) {
      if (json !== existing.json) {
        existing.grant = grant;
        rotateProjection(existing, value, json);
      }
      existing.seats.add(seat);
      seat.projection = existing;
      return existing;
    }
    const created: Projection<G> = {
      key,
      grant,
      authority: openProjectionAuthority(value),
      json,
      seats: new Set([seat]),
    };
    projections.set(key, created);
    seat.projection = created;
    return created;
  };
  const detachProjection = (seat: Seat<G>) => {
    const { projection } = seat;
    if (!projection) return;
    seat.projection = null;
    projection.seats.delete(seat);
    if (projection.seats.size === 0) projections.delete(projection.key);
  };
  const isOpen = (seat: Seat<G>) => {
    if (!seat.channel) return false;
    if (!isExpired(seat.grant, now())) return true;
    drop(seat, CLOSE.expired, 'expired');
    return false;
  };
  const broadcastCanonical = (held: Held, except?: Seat<G>) => {
    for (const seat of seats.values()) {
      if (seat.isLive && !seat.projection && seat !== except) {
        seat.box.push(held);
      }
    }
  };
  /**
   * Presence says where in a document somebody is, so only those who have the same document hear of it. Which one that
   * was is unknown for somebody who left while the room slept, and then all of them hear it.
   */
  const tellPresence = (
    { writer, presence }: Seat<G>,
    projection: Projection<G> | null | undefined
  ) => {
    const held = new Held([text(F.PRESENCE, writer, presence)]);
    for (const seat of seats.values()) {
      const isWith = projection === undefined || seat.projection === projection;
      if (seat.isLive && isWith && seat.writer !== writer) seat.box.push(held);
    }
  };
  /** Sends an edit that is in the document to all who may see it. */
  function publish(seat: Seat<G>, { frame, ack }: Applied) {
    let texts: DocumentJSON[] | null = null;
    for (const each of seats.values()) {
      // The author of an edit was asked about before it came in.
      if (each === seat || !each.isLive) continue;
      if (hides(each, () => (texts ??= textsOf(authority)))) {
        drop(each, CLOSE.forbidden, 'redacted');
      }
    }
    broadcastCanonical(frame, seat);
    seat.box.push(ack);
    if (projectRead && projections.size) syncProjections(projectRead);
  }
  function syncProjections(
    project: (value: DocumentJSON, grant: G) => ProjectedRoomDocument
  ) {
    const current = authority.doc.toJSON();
    for (const projection of [...projections.values()]) {
      if (projection.seats.size === 0) {
        projections.delete(projection.key);
        continue;
      }
      let value: DocumentJSON;
      let json: string;
      try {
        value = normalizeProjected(project(current, projection.grant));
        json = JSON.stringify(value);
      } catch (error) {
        for (const member of [...projection.seats]) {
          drop(member, CLOSE.forbidden, 'revoked');
          options.onError?.(error, member.writer);
        }
        projections.delete(projection.key);
        continue;
      }
      if (json === projection.json) continue;
      rotateProjection(projection, value, json);
    }
  }
  /** Sends what waits. Each client gets at most one message for each incoming one, unless it has a lot to catch up. */
  function flush() {
    for (const seat of seats.values()) {
      const { box, channel } = seat;
      if (!box.length) continue;
      seat.box = [];
      if (!channel || !isOpen(seat)) continue;
      authority.release(box, (messages) => {
        if (seat.channel === channel) {
          for (const message of messages) channel.send(message);
        }
      });
    }
  }
  function leave(seat: Seat<G>) {
    const { projection } = seat;
    detachProjection(seat);
    if (!seat.channel) return;
    seat.channel = null;
    seat.isLive = false;
    seat.box = [];
    seat.left = now();
    if (seats.get(seat.writer) !== seat || !seat.presence) return;
    seat.presence = '';
    tellPresence(seat, projection);
  }
  function drop(seat: Seat<G>, code: number, reason: string) {
    const { channel } = seat;
    leave(seat);
    channel?.close(code, reason);
  }
  function close(code: number = CLOSE.restart, reason = 'closed') {
    isClosed = true;
    for (const seat of seats.values()) drop(seat, code, reason);
    seats.clear();
    projections.clear();
  }
  /** Whether no connected client can still send an edit from before the last checkpoint. */
  function isSettled() {
    const { floor, isSettling } = authority;
    if (isSettling) return false;
    const time = now();
    for (const [writer, seat] of seats) {
      if (!seat.channel && time - seat.left > grace) seats.delete(writer);
      else if (
        !seat.projection &&
        seat.seen < floor &&
        time - Math.max(floorAt, seat.left) <= grace
      ) {
        return false;
      }
    }
    return true;
  }
  function settle(writer: string) {
    if (authority.order - authority.floor < every) return;
    // Time and connections differ between copies, and the order does not.
    if (!isCopy && !isSettled()) return;
    broadcastCanonical(authority.checkpoint());
    floorAt = now();
    options.onCheckpoint?.(writer);
  }
  const isLiveSeat = (seat: Seat<G>) =>
    !isClosed && seats.get(seat.writer) === seat && isOpen(seat);
  const joinLive = (
    seat: Seat<G>,
    own: Authority,
    at: readonly [number, string] | null,
    epoch: string,
    names: number,
    peers: Iterable<Pick<Seat<G>, 'writer' | 'presence' | 'projection'>>,
    onlyCanonical: boolean,
    baseOverride?: Held
  ) => {
    const known = at && epoch === own.identity.epoch && own.since(...at);
    if (known) seat.box.push(own.names(names - 1), known);
    else {
      const { base, after } = own.snapshot();
      seat.box.push(baseOverride ?? base, own.names(), after);
    }
    seat.seen = 0;
    seat.isLive = true;
    seat.isBlocked = false;
    seat.from = own.endOf(seat.writer);
    const live = bytesOf((out) => {
      out.u(F.LIVE).u(own.order);
      for (const { writer, presence, projection } of peers) {
        if (
          presence &&
          (!onlyCanonical || !projection) &&
          writer !== seat.writer
        ) {
          out.u(F.PRESENCE).s(writer).s(presence);
        }
      }
    });
    seat.box.push(new Held([live]));
  };
  function welcome(seat: Seat<G>, input: In) {
    const [schema, epoch, names] = [input.s(), input.s(), input.u()];
    const at = names ? ([input.u(), F.readSum(input)] as const) : null;
    const { identity } = authority;
    if (schema !== identity.schema) {
      seat.box.push(new Held([text(F.CLOSED, 'schema-mismatch')]));
      return;
    }
    if (isRedacted(seat.grant)) {
      let projection: Projection<G>;
      try {
        projection = seat.projection ?? attachProjection(seat, seat.grant);
      } catch (error) {
        drop(seat, CLOSE.forbidden, 'revoked');
        options.onError?.(error, seat.writer);
        return;
      }
      broadcastProjection(projection, projection.authority.name(seat.writer));
      joinLive(
        seat,
        projection.authority,
        at,
        epoch,
        names,
        projection.seats,
        false
      );
      return;
    }
    const past = isGuarded(seat.grant) ? pastOf(program, authority) : null;
    // It gets every edit since the checkpoint, so what somebody has deleted since then counts too.
    if (past && hides(seat, () => past.documents())) {
      drop(seat, CLOSE.forbidden, 'redacted');
      return;
    }
    // In a copy, a writer has a number from the first edit on that all copies take.
    if (!isCopy) broadcastCanonical(authority.name(seat.writer));
    joinLive(
      seat,
      authority,
      at,
      epoch,
      names,
      seats.values(),
      true,
      past?.base()
    );
  }
  const readPendingOp = (
    seat: Seat<G>,
    input: In,
    own: Authority,
    allowCopy: boolean
  ) => {
    const op = own.read(input, seat.writer);
    const clock = Number(op.id.slice(op.id.lastIndexOf(':') + 1));
    const isRepeated =
      clock < own.endOf(seat.writer) && (allowCopy || clock >= seat.from);
    return isRepeated || (seat.isBlocked && !allowCopy) ? null : op;
  };
  function submitProjected(seat: Seat<G>, input: In): string | null {
    const { projection, writer } = seat;
    if (!projection) return null;
    const op = readPendingOp(seat, input, projection.authority, false);
    if (!op) return null;
    const verdict = projection.authority.submit(writer, op);
    if (verdict.status === 'refused') return refuse(seat, verdict.code);
    broadcastProjection(projection, verdict.frame, seat);
    seat.box.push(verdict.ack);
    return null;
  }
  function refuse(
    seat: Seat<G>,
    reason: string,
    refused?: TrackedEdit | null
  ): string {
    const code = refused?.refusal ?? reason;
    if (refused) onEditRefused?.(refused.edit, code);
    if (seat.isBlocked) return code;
    seat.isBlocked = true;
    const { authority: own } = seat.projection ?? { authority };
    const end = own.endOf(seat.writer);
    seat.box.push(
      new Held([bytesOf((out) => out.u(F.REFUSED).u(end).s(code))])
    );
    return code;
  }
  function submit(seat: Seat<G>, input: In): string | null {
    const { writer } = seat;
    if (seat.projection) return submitProjected(seat, input);
    const op = readPendingOp(seat, input, authority, isCopy);
    if (!op) return null;
    seat.seen = Math.max(seat.seen, op.seen);
    takeTracked();
    const verdict = authority.submit(writer, op);
    if (verdict.status === 'refused') {
      return refuse(seat, verdict.code, takeTracked());
    }
    const made = takeTracked();
    made?.markCommitted();
    publish(seat, verdict);
    if (made && onEdit) {
      if (store) {
        authority.saved().then(
          () => onEdit(made.edit),
          () => {}
        );
      } else onEdit(made.edit);
    }
    settle(writer);
    return null;
  }
  async function submitAsync(seat: Seat<G>, input: In): Promise<string | null> {
    const { writer } = seat;
    if (seat.projection) return submitProjected(seat, input);
    const op = readPendingOp(seat, input, authority, isCopy);
    if (!op) return null;
    seat.seen = Math.max(seat.seen, op.seen);
    if (!op.acts.length) {
      const verdict = authority.submit(writer, op);
      if (verdict.status === 'refused') return refuse(seat, verdict.code);
      publish(seat, verdict);
      settle(writer);
      return null;
    }

    takeTracked();
    takeProbed();
    probeMode = true;
    let probeVerdict: AuthorityVerdict;
    try {
      probeVerdict = authority.submit(writer, op);
    } finally {
      probeMode = false;
    }
    const candidate = takeProbed();
    const refused = takeTracked();
    if (!candidate) {
      const code =
        probeVerdict.status === 'refused' ? probeVerdict.code : 'unauthorized';
      return refuse(seat, code, refused);
    }

    let isAdmitted = false;
    try {
      isAdmitted = Boolean(await admit?.(candidate.edit));
    } catch (error) {
      options.onError?.(error, writer);
    }
    if (!isLiveSeat(seat)) return null;
    if (!isAdmitted) return refuse(seat, 'unauthorized', candidate);

    candidate.prepareCommit();
    isApproved = true;
    let verdict: AuthorityVerdict;
    try {
      verdict = authority.submit(writer, op);
    } finally {
      isApproved = false;
    }
    if (verdict.status === 'refused') {
      return refuse(seat, verdict.code, candidate);
    }
    candidate.markCommitted();
    publish(seat, verdict);
    if (onEdit) {
      if (store) {
        try {
          await authority.saved();
          onEdit(candidate.edit);
        } catch {
          // Store lost the write; onLost handles teardown.
        }
      } else onEdit(candidate.edit);
    }
    settle(writer);
    return null;
  }
  function hear(seat: Seat<G>, input: In) {
    seat.presence = input.s();
    tellPresence(seat, seat.projection);
  }
  function handleControl(seat: Seat<G>, kind: number, input: In) {
    if (kind === F.HELLO) welcome(seat, input);
    else if (!seat.isLive) throw new BadBytesError('It has not said hello');
    else if (kind === F.SEEN) {
      const seen = input.u();
      const maxOrder = seat.projection
        ? seat.projection.authority.order
        : authority.order;
      if (seen > maxOrder) throw new BadBytesError('Nobody has seen that yet');
      if (!seat.projection) {
        seat.seen = Math.max(seat.seen, seen);
        settle(seat.writer);
      }
    } else if (kind === F.RESUME) seat.isBlocked = false;
    else if (kind === F.PRESENCE) hear(seat, input);
    else throw new BadBytesError('Unknown message');
  }
  function handle(seat: Seat<G>, input: In) {
    const kind = input.u();
    if (kind === F.EDIT && seat.isLive) submit(seat, input);
    else handleControl(seat, kind, input);
  }
  async function handleAsync(seat: Seat<G>, input: In): Promise<void> {
    const kind = input.u();
    if (kind === F.EDIT && seat.isLive) await submitAsync(seat, input);
    else handleControl(seat, kind, input);
  }
  const seatOf = (writer: string, more: Partial<Seat<G>> = {}): Seat<G> => ({
    writer,
    user: userOf(writer),
    grant: null,
    channel: null,
    seen: authority.order,
    left: now(),
    isLive: false,
    isBlocked: false,
    from: 0,
    presence: '',
    box: [],
    projection: null,
    ...more,
  });
  const connected = () => [...seats.values()].filter(({ channel }) => channel);
  const memberOf = ({ writer, grant, presence }: Seat<G>): Member<G> => ({
    writer,
    grant,
    presence,
  });

  return {
    name,
    get doc() {
      return authority.doc;
    },
    get proposedDoc() {
      return authority.proposedDoc;
    },
    get order() {
      return authority.order;
    },
    get horizon() {
      return authority.horizon;
    },
    get epoch() {
      return authority.identity.epoch;
    },
    get schema() {
      return authority.identity.schema;
    },
    get isClosed() {
      return isClosed;
    },
    get members() {
      return connected().map(memberOf);
    },
    connect({ writer, grant }, channel, known) {
      if (isClosed) throw new SyncRefusalError(CLOSE.restart, 'closed');
      if (!isClientName(writer)) {
        throw new SyncRefusalError(CLOSE.forbidden, 'bad-writer');
      }
      if (isExpired(grant, now())) {
        // A grant that ran out while the host slept is replaced like any other, and a new one was never good.
        const code = known ? CLOSE.expired : CLOSE.unauthorized;
        throw new SyncRefusalError(code, 'expired');
      }
      const user = userOf(writer);
      if (grant && grant.actor !== user) {
        throw new SyncRefusalError(CLOSE.forbidden, 'writer-mismatch');
      }
      const last = seats.get(writer);
      const seat = seatOf(writer, {
        grant: grant ?? null,
        channel,
        // A connection that was open all the time is taken to be up to date. An edit from before that is moved along.
        seen: known ? authority.order : (last?.seen ?? authority.order),
        isLive: !!known,
        from: known ? authority.endOf(writer) : 0,
        presence: known?.presence ?? '',
      });
      if (isRedacted(seat.grant)) {
        try {
          const projection = attachProjection(seat, seat.grant);
          if (known) {
            broadcastProjection(projection, projection.authority.name(writer));
            seat.from = projection.authority.endOf(writer);
            // The room has slept since, and nobody has kept the projection that this connection had.
            seat.box = [...wholeOf(projection)];
          }
        } catch (error) {
          options.onError?.(error, writer);
          throw new SyncRefusalError(CLOSE.forbidden, 'revoked');
        }
      }
      if (last) drop(last, CLOSE.replaced, 'replaced');
      seats.set(writer, seat);
      if (grant && !known) channel.tell(grantText(grant));
      if (known) flush();
      return {
        get presence() {
          return seat.presence;
        },
        receive(bytes) {
          const checkSize = () => {
            if (bytes.length <= limit) return true;
            drop(seat, CLOSE.tooLarge, 'too-large');
            return false;
          };
          const failReceive = (error: unknown) => {
            // What it sent before that in the same message counts.
            drop(seat, CLOSE.restart, 'malformed');
            options.onError?.(error, writer);
          };
          if (!admit) {
            if (seats.get(writer) !== seat || !isOpen(seat)) return undefined;
            try {
              if (!checkSize()) return undefined;
              const input = new In(bytes);
              while (input.more && seat.channel) handle(seat, input);
            } catch (error) {
              failReceive(error);
            } finally {
              flush();
            }
            return undefined;
          }
          return enqueue(async () => {
            if (!isLiveSeat(seat)) return;
            try {
              if (!checkSize()) return;
              const input = new In(bytes);
              while (input.more && isLiveSeat(seat)) {
                await handleAsync(seat, input);
              }
            } catch (error) {
              failReceive(error);
            } finally {
              flush();
            }
          });
        },
        close() {
          if (admit && inFlight > 0) {
            void enqueue(() => {
              leave(seat);
              flush();
            });
            return;
          }
          leave(seat);
          flush();
        },
      };
    },
    replay(writer, message) {
      if (!isClientName(writer)) return 'malformed';
      const own = seats.get(writer);
      const seat = own?.isLive ? own : seatOf(writer);
      let code: string | null = null;
      try {
        const input = new In(message);
        while (input.more) {
          const kind = input.u();
          if (kind === F.RESUME) seat.isBlocked = false;
          else if (kind === F.EDIT) {
            broadcastCanonical(authority.name(writer));
            code ??= submit(seat, input);
          } else throw new BadBytesError('Not an edit');
        }
      } catch (error) {
        code ??= 'malformed';
        drop(seat, CLOSE.restart, 'malformed');
        options.onError?.(error, writer);
      }
      flush();
      return code;
    },
    hear(writer, message) {
      const known = seats.get(writer);
      if (known?.channel || !isClientName(writer)) return;
      if (message) {
        const input = new In(message);
        if (input.u() !== F.PRESENCE) return;
        const seat = known ?? seatOf(writer);
        seats.set(writer, seat);
        hear(seat, input);
      } else {
        seats.delete(writer);
        if (!known) tellPresence(seatOf(writer), undefined);
        else if (known.presence) {
          known.presence = '';
          tellPresence(known, known.projection);
        }
      }
      flush();
    },
    broadcast(message, match = () => true) {
      const marked = wordsText(message);
      for (const seat of connected()) {
        if (match(memberOf(seat)) && isOpen(seat)) seat.channel?.tell(marked);
      }
    },
    disconnect(match, code = CLOSE.forbidden, reason = 'access') {
      for (const seat of connected()) {
        if (match(memberOf(seat))) drop(seat, code, reason);
      }
      flush();
    },
    rest: () => authority.rest(),
    saved: () => authority.saved(),
    close,
  };
}
/** Opens a room on what its store has. */
export async function openRoom<G extends SyncGrant = SyncGrant>(
  options: Omit<RoomOptions<G>, 'saved'>
): Promise<Room<G>> {
  return createRoom({ ...options, saved: await options.store?.load() });
}
