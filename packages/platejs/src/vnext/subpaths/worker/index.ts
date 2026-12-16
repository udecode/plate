export interface WorkerChannelMessage {
  readonly id: string;
  readonly payload: unknown;
  readonly type: string;
}

export function createWorkerMessage(
  id: string,
  type: string,
  payload: unknown
): WorkerChannelMessage {
  return { id, payload, type };
}
