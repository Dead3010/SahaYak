import type { Request, Response, NextFunction } from 'express';

// ─────────────────────────────────────────────────────────────────────────────
// Incident reporter → forwards SahaYak errors to the AILYSIS RCA platform.
//   Fire-and-forget: it must NEVER throw or slow down a request. If AILYSIS is
//   down or slow, the error is simply dropped (best-effort telemetry).
// ─────────────────────────────────────────────────────────────────────────────

const AILYSIS_URL = (process.env.AILYSIS_URL || 'http://localhost:8000').replace(/\/$/, '');
const ENABLED = (process.env.AILYSIS_ENABLED ?? 'true').toLowerCase() !== 'false';
const SERVICE_NAME = process.env.AILYSIS_SERVICE_NAME || 'sahayak-backend';
const TIMEOUT_MS = Number(process.env.AILYSIS_TIMEOUT_MS || 5000);

type Severity = 'critical' | 'high' | 'medium' | 'low';

// De-dupe identical errors so one flapping bug doesn't spam AILYSIS.
const recent = new Map<string, number>();
const DEDUPE_MS = Number(process.env.AILYSIS_DEDUPE_MS || 60_000);

function severityFromStatus(status?: number): Severity {
  if (!status || status >= 500) return 'high';
  if (status >= 400) return 'medium';
  return 'low';
}

function stackOf(err: unknown): string {
  if (err instanceof Error) return err.stack || `${err.name}: ${err.message}`;
  if (err == null) return '';
  return typeof err === 'string' ? err : JSON.stringify(err);
}

export async function reportIncident(opts: {
  title: string;
  error?: unknown;
  severity?: Severity;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  if (!ENABLED) return;

  try {
    const title = opts.title.slice(0, 200);
    const stack = stackOf(opts.error);

    // De-dupe by title + first stack line within the window.
    const sig = `${title}|${stack.split('\n')[0] ?? ''}`;
    const now = Date.now();
    const last = recent.get(sig);
    if (last && now - last < DEDUPE_MS) return;
    recent.set(sig, now);
    if (recent.size > 200) {
      for (const [k, v] of recent) if (now - v > DEDUPE_MS) recent.delete(k);
    }

    const rawLogs = [
      title,
      stack,
      opts.metadata ? `CONTEXT: ${JSON.stringify(opts.metadata)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    await fetch(`${AILYSIS_URL}/api/v1/incidents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        title,
        service_name: SERVICE_NAME,
        severity: opts.severity ?? 'high',
        raw_logs: rawLogs || title,
        metadata: opts.metadata ?? {},
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // best-effort: never let incident reporting break the app
  }
}

/**
 * Express error-handling middleware. Mount it AFTER the routes (and after the
 * Sentry error handler). It reports the error to AILYSIS, then re-throws so the
 * normal error response still happens.
 */
export function incidentErrorHandler(err: any, req: Request, _res: Response, next: NextFunction): void {
  const status = err?.status || err?.statusCode || 500;
  void reportIncident({
    title: `${req.method} ${req.path} — ${err?.message || 'Unhandled error'}`,
    error: err,
    severity: severityFromStatus(status),
    metadata: {
      method: req.method,
      path: req.originalUrl,
      status,
      ip: req.ip,
    },
  });
  next(err);
}

/**
 * Catch process-level crashes (unhandled promise rejections / exceptions) and
 * forward them as critical incidents before the process (maybe) dies.
 */
export function installProcessIncidentHandlers(): void {
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    void reportIncident({ title: `unhandledRejection — ${err.message}`, error: err, severity: 'critical' });
  });
  process.on('uncaughtException', (err) => {
    void reportIncident({ title: `uncaughtException — ${err.message}`, error: err, severity: 'critical' });
  });
}
