export {
  createHistoryCoordinator,
  type Footprint,
  type HistoryCoordinator,
  type HistoryCoordinatorAction,
  type HistoryCoordinatorEntry,
  type HistoryCoordinatorOptions,
  type HistoryCoordinatorResult,
  type HistoryRevealHandler,
  type HistoryRevealInfo,
  type HistoryRevealResult,
  type PendingHistoryCoordinator,
  type PendingInverse,
  type PendingReservation,
  type ReplayAnswer,
  type ReplayContext,
  type ReplayOutcome,
  type ReplayUnanswered,
  type ReserveOptions,
} from './coordinator';
export { HistoryPlugin } from './plugin';
export {
  createCrossPageRevealHandler,
  type HistoryAttachmentTarget,
  waitForHistoryCoordinatorAttachment,
} from './reveal';
export type { EditorHistory, HistoryOptions } from '../core/history';
