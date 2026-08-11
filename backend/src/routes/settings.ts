import { Router, Request, Response } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth';
import { AuthRequest } from '../middleware/auth';
import { prisma } from '../lib/prisma';
import { scorePriority } from '../services/aiService';
import { triggerAutoResolve } from '../controllers/ticketController';
import { isAutoReplyEnabled, setAutoReplyEnabled } from '../services/settingsStore';
import { Product } from '@prisma/client';

const router = Router();

// ── Auto-reply toggle ────────────────────────────────────────────────────────
// Any authenticated user can read the current state; only admins can flip it.
router.get('/auto-reply', authenticate, (_req: AuthRequest, res: Response) => {
  res.json({ autoReply: isAutoReplyEnabled() });
});

router.put('/auto-reply', authenticate, requireAdmin, (req: AuthRequest, res: Response) => {
  const { autoReply } = req.body;
  if (typeof autoReply !== 'boolean') {
    res.status(400).json({ error: 'autoReply (boolean) is required' });
    return;
  }
  const settings = setAutoReplyEnabled(autoReply);
  console.log(`[Settings] auto-reply turned ${settings.autoReply ? 'ON' : 'OFF'}`);
  res.json({ autoReply: settings.autoReply });
});

// Best-effort: map the "interested in" text to one of our products
function interestToProduct(interest?: string): Product | null {
  if (!interest) return null;
  const s = interest.toLowerCase();
  if (s.includes('sahayak')) return 'SAHAYAK';
  if (s.includes('sangam')) return 'SANGAM';
  if (s.includes('sanchay')) return 'SANCHAY';
  if (s.includes('sugam')) return 'SUGAM';
  if (s.includes('synapse')) return 'SYNAPSE';
  return null;
}

router.get('/', authenticate, requireAdmin, (_req: AuthRequest, res: Response) => {
  res.json({
    supportEmail: process.env.SUPPORT_EMAIL || process.env.EMAIL_FROM || '',
    webhookPath: '/api/webhooks/email',
  });
});

router.post('/report-issue', async (req: Request, res: Response) => {
  const { name, email, message } = req.body;
  if (!name || !email || !message) {
    res.status(400).json({ error: 'name, email and message are required' });
    return;
  }

  try {
    // A reported login/access issue is a support report — create it directly as a
    // REPORT ticket (deterministic, works even when the AI is unavailable).
    const body = `Login / access issue reported:\n\nName: ${name}\nEmail: ${email}\n\nIssue:\n${message}`;
    const ticket = await prisma.ticket.create({
      data: {
        subject: `Login Issue from ${name}`,
        body,
        fromEmail: email,
        fromName: name,
        source: 'MANUAL',
        type: 'REPORT',
        category: 'TECHNICAL_QUESTION',
      },
    });

    // Auto-process like an incoming ticket: auto-reply from KB if possible, else assign to a team
    triggerAutoResolve(ticket.id).catch(() => {});

    scorePriority(ticket.subject, body, ticket.category)
      .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
      .catch(() => {});

    res.json({ ok: true });
  } catch (err) {
    console.error('report-issue error:', err);
    res.status(500).json({ error: 'Failed to submit report' });
  }
});

const PRODUCT_LABELS: Record<string, string> = {
  SAHAYAK: 'SahaYak AI',
  SANGAM: 'Sangam',
  SANCHAY: 'Sanchay',
  SUGAM: 'Sugam',
  SYNAPSE: 'Synapse',
};

router.post('/report-bug', async (req: Request, res: Response) => {
  const { name, email, description, area, product } = req.body;
  if (!name || !email || !description) {
    res.status(400).json({ error: 'name, email and description are required' });
    return;
  }

  try {
    // A bug report is a support report — create it directly as a REPORT ticket
    // (deterministic; no AI needed, works even when the AI quota is exhausted).
    const isKnownProduct = product ? !!PRODUCT_LABELS[product as string] : false;
    const productLabel = isKnownProduct ? PRODUCT_LABELS[product as string] : null;
    const subjectTag = productLabel ? ` [${productLabel}]` : '';
    const body =
      `Bug report:\n\n` +
      `Name: ${name}\n` +
      `Email: ${email}` +
      `${productLabel ? `\nProduct: ${productLabel}` : ''}` +
      `${area ? `\nAffected Area: ${area}` : ''}\n\n` +
      `Bug Description:\n${description}`;

    const ticket = await prisma.ticket.create({
      data: {
        subject: `Bug Report from ${name}${subjectTag}`,
        body,
        fromEmail: email,
        fromName: name,
        source: 'MANUAL',
        type: 'REPORT',
        category: 'TECHNICAL_QUESTION',
        ...(isKnownProduct ? { product: product as Product } : {}),
      },
    });

    // Auto-process like an incoming ticket: auto-reply from KB if possible, else assign to a team
    triggerAutoResolve(ticket.id).catch(() => {});

    scorePriority(ticket.subject, body, ticket.category)
      .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
      .catch(() => {});

    res.json({ ok: true });
  } catch (err) {
    console.error('report-bug error:', err);
    res.status(500).json({ error: 'Failed to submit bug report' });
  }
});

router.post('/demo-inquiry', async (req: Request, res: Response) => {
  const { name, contact, email, org, interest } = req.body;
  if (!name || !email) {
    res.status(400).json({ error: 'name and email are required' });
    return;
  }

  try {
    // A demo inquiry is, by definition, a sales lead — so create it directly as a
    // LEAD ticket (no reliance on AI classification, no email→poller round-trip that
    // would otherwise land it in the General/Tickets section as a duplicate).
    const product = interestToProduct(interest);
    const body =
      `New demo inquiry:\n\n` +
      `Name: ${name}\n` +
      `Contact: ${contact || '—'}\n` +
      `Email: ${email}\n` +
      `Organization: ${org || '—'}\n` +
      `Interested in: ${interest || '—'}`;

    const ticket = await prisma.ticket.create({
      data: {
        subject: `Demo Inquiry from ${name}${org ? ` (${org})` : ''}`,
        body,
        fromEmail: email,
        fromName: name,
        source: 'MANUAL',
        type: 'LEAD',
        ...(product ? { product } : {}),
      },
    });

    // Score the lead's priority in the background (don't block the response)
    scorePriority(ticket.subject, body, ticket.category)
      .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
      .catch(() => {});

    res.json({ ok: true });
  } catch (err) {
    console.error('demo-inquiry error:', err);
    res.status(500).json({ error: 'Failed to submit inquiry' });
  }
});

export default router;
