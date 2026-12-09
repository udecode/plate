type ReactRenderKind =
  | 'core-time'
  | 'dom-text-sync'
  | 'editable'
  | 'element'
  | 'group'
  | 'leaf'
  | 'root-plan'
  | 'runtime-time'
  | 'selector'
  | 'spacer'
  | 'text'
  | 'void';

export type ReactRenderProfilerEvent = {
  kind: ReactRenderKind;
  duration?: number;
  id?: string | null;
  nodeKey?: string | null;
};

type PliteReactRenderProfiler = {
  record: (event: ReactRenderProfilerEvent) => void;
};

declare global {
  var __EDITOR_REACT_RENDER_PROFILER__: PliteReactRenderProfiler | undefined;
}

export const recordPliteReactRender = (event: ReactRenderProfilerEvent) => {
  globalThis.__EDITOR_REACT_RENDER_PROFILER__?.record(event);
};

const now = () => globalThis.performance?.now?.() ?? Date.now();

export const profilePliteReactDuration = <T>(
  id: string,
  callback: () => T
): T => {
  if (!globalThis.__EDITOR_REACT_RENDER_PROFILER__) return callback();
  const start = now();
  try {
    return callback();
  } finally {
    recordPliteReactRender({
      duration: now() - start,
      id,
      kind: 'runtime-time',
    });
  }
};
