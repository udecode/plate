export interface TelemetrySpan {
  readonly end: () => void;
  readonly name: string;
  readonly startMs: number;
}

export function startTelemetrySpan(name: string): TelemetrySpan {
  const startMs = Date.now();
  return {
    end: () => {},
    name,
    startMs,
  };
}
