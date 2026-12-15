import {
  context,
  logs,
  metrics,
  SeverityNumber,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { startNodeSdk } from "@opentelemetry/sdk-node";

const endpointConfigured =
  typeof process.env.OTEL_EXPORTER_OTLP_ENDPOINT === "string" &&
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT.length > 0;

const telemetry = startNodeSdk({
  resourceDetectors: [],
  resourceAttributes: {
    "service.name": process.env.OTEL_SERVICE_NAME ?? "grafana-bank",
    "service.namespace": "demo",
    "deployment.environment.name": "demo",
    "service.version": process.env.DEMO_COMMIT ?? "unversioned",
    "vcs.repository.url": "https://github.com/gowthamsandaka/grafana-bank-demo",
    "vcs.ref.head.name": process.env.DEMO_BRANCH ?? "local",
  },
  ...(endpointConfigured
    ? {}
    : {
        spanProcessors: [],
        metricReaders: [],
        logRecordProcessors: [],
      }),
});

export const demoTracer = trace.getTracer("grafana-bank");
export const demoMeter = metrics.getMeter("grafana-bank");

const appLogger = logs.getLogger("grafana-bank");

export function emitLog(
  severity: "info" | "warn" | "error",
  message: string,
  attributes: Record<string, string | number | boolean> = {},
): void {
  attributes = {
    ...attributes,
    service_version: process.env.DEMO_COMMIT ?? "unversioned",
    code_repository: "gowthamsandaka/grafana-bank-demo",
    code_branch: process.env.DEMO_BRANCH ?? "local",
  };
  const severityNumber =
    severity === "error"
      ? SeverityNumber.ERROR
      : severity === "warn"
        ? SeverityNumber.WARN
        : SeverityNumber.INFO;
  appLogger.emit({
    severityNumber,
    severityText: severity.toUpperCase(),
    body: message,
    attributes,
  });
  console.log(JSON.stringify({ level: severity, message, ...attributes }));
}

export function finishTelemetry(): Promise<void> {
  return telemetry.shutdown();
}

export function markSpanError(error: unknown): void {
  const span = trace.getSpan(context.active());
  if (!span) {
    return;
  }
  span.setStatus({ code: SpanStatusCode.ERROR });
  if (error instanceof Error) {
    span.recordException(error);
  }
}
