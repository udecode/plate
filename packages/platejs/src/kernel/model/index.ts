import { attachHistory as engineAttachHistory } from '../engine/model/capabilities';
import {
  connectReplica as engineConnectReplica,
  openAuthority as engineOpenAuthority,
} from '../engine/model/collab';
import { readGrid as engineReadGrid } from '../engine/model/grid-plan';
import { openLedger as engineOpenLedger } from '../engine/model/ledger';
import { openSession as engineOpenSession } from '../engine/model/session';
import type {
  OpenSession,
  AttachHistory,
  OpenAuthority,
  ConnectReplica,
  ReadGrid,
  OpenLedger,
} from './types';

export type {
  Json,
  NodeJSON,
  DocumentJSON,
  NodeKey,
  Point,
  Span,
  Selection,
  Slice,
  Doc,
  Schema,
  Rule,
  Step,
  Change,
  Anchor,
  Mapping,
  Receipt,
  EditorState,
  Transaction,
  Command,
  Result,
  DocumentSession,
  Program,
  CapabilitySlot,
  History,
  Turn,
  Update,
  Ack,
  Checkpoint,
  Authority,
  Received,
  Replica,
  Grid,
  GridPlan,
  Lens,
  Proposal,
  Ledger,
  DOMSpec,
} from './types';

const openSession: OpenSession = engineOpenSession;
const attachHistory: AttachHistory = engineAttachHistory;
const openAuthority: OpenAuthority = engineOpenAuthority;
const connectReplica: ConnectReplica = engineConnectReplica;
const readGrid: ReadGrid = engineReadGrid;
const openLedger: OpenLedger = engineOpenLedger;

export {
  openSession,
  attachHistory,
  openAuthority,
  connectReplica,
  readGrid,
  openLedger,
};
