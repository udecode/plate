import type {
  ExportTelemetryToOtelOptions,
  ExportTelemetryToOtelResult,
  OtelTracerLike,
  TelemetrySink,
} from './types';

// Standard OpenTelemetry SpanStatusCode values (OK = 1, ERROR = 2).
const OTEL_STATUS_OK = 1;
const OTEL_STATUS_ERROR = 2;

/**
 * Lazily export completed ring-buffer spans into any OpenTelemetry-compatible tracer
 * off the hot path. Uses `sinceSpanId` cursor reads so multiple exporters never steal
 * spans from each other. Because `OtelTracerLike` has no parent-context carrier,
 * `parentSpanId` is exported as the `editor.parent_span_id` attribute.
 */
export const exportTelemetryToOtel = (
  sink: TelemetrySink,
  tracer: OtelTracerLike,
  options: ExportTelemetryToOtelOptions = {}
): ExportTelemetryToOtelResult => {
  const namePrefix = options.namePrefix ?? 'editor';
  const timeOriginMs = options.timeOriginMs ?? 0;
  const snap = sink.snapshot({ sinceSpanId: options.sinceSpanId });

  let exported = 0;

  for (const record of snap.spans) {
    const spanName = namePrefix
      ? `${namePrefix}.${record.opName}`
      : record.opName;
    const attributes: Record<string, boolean | number | string> = {
      'editor.domain': record.domain,
      'editor.op': record.opName,
      'editor.span_id': record.spanId,
      'editor.work_count': record.workCount,
    };

    if (record.parentSpanId > 0) {
      attributes['editor.parent_span_id'] = record.parentSpanId;
    }
    if (record.detail !== undefined) {
      attributes['editor.detail'] = record.detail;
    }

    try {
      const otelSpan = tracer.startSpan(spanName, {
        attributes,
        startTime: timeOriginMs + record.startMs,
      });

      otelSpan.setStatus?.({
        code: record.status === 'error' ? OTEL_STATUS_ERROR : OTEL_STATUS_OK,
      });
      otelSpan.end(timeOriginMs + record.endMs);
      exported += 1;
    } catch {
      // Never allow external telemetry exporter failures to disrupt application execution.
    }
  }

  return Object.freeze({
    exported,
    lastSpanId: snap.lastSpanId,
  });
};
