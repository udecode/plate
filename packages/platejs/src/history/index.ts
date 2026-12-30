export {
  createHistoryCoordinator,
  type HistoryCoordinator,
  type HistoryCoordinatorAction,
  type HistoryCoordinatorEntry,
  type HistoryCoordinatorOptions,
  type HistoryCoordinatorResult,
  type HistoryRevealHandler,
  type HistoryRevealInfo,
  type HistoryRevealResult,
} from './coordinator';
export { HistoryPlugin } from './plugin';
export {
  createCrossPageRevealHandler,
  type HistoryAttachmentTarget,
  waitForHistoryCoordinatorAttachment,
} from './reveal';
export type { EditorHistory, HistoryOptions } from '../core/history';
