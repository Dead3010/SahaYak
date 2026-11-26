import dotenv from 'dotenv';
dotenv.config({ override: true });

import * as Sentry from '@sentry/node';
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.NODE_ENV || 'development',
  tracesSampleRate: 1.0,
});

import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import authRoutes from './routes/auth';
import ticketRoutes from './routes/tickets';
import userRoutes from './routes/users';
import settingsRoutes from './routes/settings';
import teamRoutes from './routes/teams';
import webhookRoutes from './routes/webhooks';
import chatRoutes from './routes/chat';
import knowledgeBaseRoutes from './routes/knowledgeBase';
import meetingRoutes from './routes/meetings';
import { startGmailPoller } from './services/gmailPoller';
import { startWhatsApp, WA_MEDIA_DIR } from './services/whatsappService';
import { ATTACHMENTS_DIR } from './lib/attachments';
import { incidentErrorHandler, installProcessIncidentHandlers } from './services/incidentReporter';

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({
  origin: process.env.FRONTEND_URL || true,
  credentials: true,
}));
// Raised limit: reply attachments are sent as base64 in the JSON body.
app.use(express.json({ limit: '30mb' }));

app.use('/api/auth', authRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/users', userRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/knowledge-base', knowledgeBaseRoutes);
app.use('/api/meetings', meetingRoutes);

// Serve persisted WhatsApp media (images) so the ticket chat view can render them.
app.use('/api/media/whatsapp', express.static(WA_MEDIA_DIR));

// Serve files/images attached to replies.
app.use('/api/media/attachments', express.static(ATTACHMENTS_DIR));

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// ─────────────────────────────────────────────────────────────────────────────
// Debug: throw a real request error so it flows through incidentErrorHandler and
// creates an incident in AILYSIS. Lets you verify the pipeline from the UI.
// Only mounts outside production.
// ─────────────────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'production') {
  app.get('/api/debug/error', (_req, _res) => {
    // Synchronous throw → Express forwards it to the error middleware chain
    // (Sentry handler, then incidentErrorHandler → AILYSIS).
    // Unique message each time so the incidentReporter's 60s de-dupe never swallows
    // repeated test triggers — every click should create a fresh AILYSIS incident.
    const nonce = new Date().toISOString();
    throw new Error(`Test error from /api/debug/error @ ${nonce} — AILYSIS pipeline check`);
  });
  console.log('[debug] /api/debug/error enabled → creates an AILYSIS incident');
}

const frontendDist = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

Sentry.setupExpressErrorHandler(app);

// Forward unhandled request errors to the AILYSIS RCA platform.
app.use(incidentErrorHandler);

// Final responder — return the REAL error to the client as JSON (in dev, with the
// stack) instead of Express's default HTML page, so callers see the actual error.
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err?.status || err?.statusCode || 500;
  res.status(status).json({
    error: err?.message || 'Internal Server Error',
    ...(process.env.NODE_ENV !== 'production' ? { stack: err?.stack } : {}),
  });
});

// Forward process-level crashes too.
installProcessIncidentHandlers();

app.listen(PORT, () => {
  console.log(`HelpDesk API running on port ${PORT}`);
  startGmailPoller();
  startWhatsApp().catch((e) => console.error('[WhatsApp] failed to start:', e instanceof Error ? e.message : e));
});

export default app;
