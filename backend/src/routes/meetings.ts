import { Router, Response } from 'express';
import { MeetingStatus, Prisma } from '@prisma/client';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth';
import { prisma } from '../lib/prisma';
import { saveAttachment } from '../lib/attachments';
import { sendWhatsAppMessage, isWhatsAppReady } from '../services/whatsappService';
import { sendEmail } from '../services/emailService';

const router = Router();

const VALID_STATUS: MeetingStatus[] = ['UPCOMING', 'DONE', 'CANCELLED'];

// List — newest meetings first so ingested meetings appear at the top.
router.get('/', authenticate, async (_req: AuthRequest, res: Response) => {
  const meetings = await prisma.meeting.findMany({
    orderBy: [{ scheduledAt: 'desc' }],
    include: { createdBy: { select: { id: true, name: true } } },
  });
  res.json({ meetings });
});

// Single meeting detail.
router.get('/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const meeting = await prisma.meeting.findUnique({
    where: { id: req.params.id as string },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  if (!meeting) { res.status(404).json({ error: 'Meeting not found' }); return; }
  res.json({ meeting });
});

// Create — admin only.
router.post('/', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { title, scheduledAt, withName, withContact, agenda, status } = req.body;
  if (!title?.trim() || !scheduledAt || !withName?.trim()) {
    res.status(400).json({ error: 'title, scheduledAt and withName are required' });
    return;
  }
  const when = new Date(scheduledAt);
  if (isNaN(when.getTime())) { res.status(400).json({ error: 'Invalid date/time' }); return; }

  const meeting = await prisma.meeting.create({
    data: {
      title: title.trim(),
      scheduledAt: when,
      withName: withName.trim(),
      withContact: withContact?.trim() || null,
      agenda: agenda?.trim() || null,
      status: VALID_STATUS.includes(status) ? status : 'UPCOMING',
      createdById: req.user!.id,
    },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  res.status(201).json({ meeting });
});

// Update — admin only.
router.patch('/:id', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { title, scheduledAt, withName, withContact, agenda, status } = req.body;
  const data: Record<string, unknown> = {};
  if (title !== undefined) data.title = String(title).trim();
  if (withName !== undefined) data.withName = String(withName).trim();
  if (withContact !== undefined) data.withContact = String(withContact).trim() || null;
  if (agenda !== undefined) data.agenda = String(agenda).trim() || null;
  if (status !== undefined && VALID_STATUS.includes(status)) data.status = status;
  if (scheduledAt !== undefined) {
    const when = new Date(scheduledAt);
    if (isNaN(when.getTime())) { res.status(400).json({ error: 'Invalid date/time' }); return; }
    data.scheduledAt = when;
  }
  try {
    const meeting = await prisma.meeting.update({
      where: { id: req.params.id as string },
      data,
      include: { createdBy: { select: { id: true, name: true } } },
    });
    res.json({ meeting });
  } catch {
    res.status(404).json({ error: 'Meeting not found' });
  }
});

// Ingest — a completed meeting's AI analysis coming from the MeetMind extension.
// Any authenticated agent can post this (not admin-only). Creates a DONE meeting.
router.post('/ingest', authenticate, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  if (!b.title?.trim()) { res.status(400).json({ error: 'title is required' }); return; }

  const memberNames = Array.isArray(b.memberNames)
    ? b.memberNames.filter(Boolean).map((n: unknown) => String(n))
    : [];
  const when = b.date && !isNaN(new Date(b.date).getTime()) ? new Date(b.date) : new Date();

  const meeting = await prisma.meeting.create({
    data: {
      title: String(b.title).trim(),
      scheduledAt: when,
      withName: (b.withName?.trim?.() || (memberNames.length ? memberNames.join(', ') : 'Google Meet')),
      agenda: b.agenda?.trim?.() || b.mom?.agenda || null,
      status: 'DONE',
      source: 'MEETMIND',
      summary: b.summary ?? null,
      topic: b.topic ?? null,
      priority: b.priority ?? null,
      sentiment: b.sentiment ?? null,
      conclusion: b.conclusion ?? null,
      durationEstimate: b.durationEstimate ?? b.duration_estimate ?? null,
      actionItems: b.actionItems ?? b.action_items ?? undefined,
      keyDecisions: b.keyDecisions ?? b.key_decisions ?? undefined,
      mom: b.mom ?? undefined,
      conversationFlow: b.conversationFlow ?? b.conversation_flow ?? undefined,
      speakerSentiments: b.speakerSentiments ?? b.speaker_sentiments ?? undefined,
      membersCount: typeof b.membersCount === 'number' ? b.membersCount : (memberNames.length || null),
      memberNames,
      transcript: b.transcript ?? null,
      createdById: req.user!.id,
    },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  res.status(201).json({ meeting });
});

// Attach a screenshot to a meeting (base64 image from MeetMind). Screenshots are
// APPENDED to a list so multiple can coexist — the generated-app preview AND the
// auto screen-share captures — instead of overwriting each other.
router.post('/:id/screenshot', authenticate, async (req: AuthRequest, res: Response) => {
  const { image, filename, mimeType, label, capturedAt } = req.body ?? {};
  if (!image) { res.status(400).json({ error: 'image (base64) is required' }); return; }
  try {
    const existing = await prisma.meeting.findUnique({
      where: { id: req.params.id as string },
      select: { screenshots: true },
    });
    if (!existing) { res.status(404).json({ error: 'Meeting not found' }); return; }

    const saved = saveAttachment({
      dataBase64: image,
      filename: filename || 'screenshot.png',
      mimeType: mimeType || 'image/png',
    });

    const list = Array.isArray(existing.screenshots) ? [...(existing.screenshots as unknown[])] : [];
    list.push({
      url: saved.meta.url,
      filename: filename || 'screenshot.png',
      label: label || 'Screenshot',
      capturedAt: capturedAt || new Date().toISOString(),
    });

    const meeting = await prisma.meeting.update({
      where: { id: req.params.id as string },
      data: {
        screenshots: list as unknown as Prisma.InputJsonValue,
        screenshotUrl: saved.meta.url, // keep latest for backward compatibility
      },
      include: { createdBy: { select: { id: true, name: true } } },
    });
    res.json({ meeting });
  } catch {
    res.status(404).json({ error: 'Meeting not found' });
  }
});

// Build a WhatsApp-friendly summary of a meeting.
function buildMeetingSummaryText(m: {
  title: string; scheduledAt: Date; summary: string | null;
  actionItems: unknown; keyDecisions: unknown; memberNames: string[];
}): string {
  const ai = Array.isArray(m.actionItems) ? (m.actionItems as string[]) : [];
  const kd = Array.isArray(m.keyDecisions) ? (m.keyDecisions as string[]) : [];
  const lines: string[] = [];
  lines.push(`*${m.title || 'Meeting Summary'}*`);
  if (m.scheduledAt) lines.push(new Date(m.scheduledAt).toLocaleString());
  if (m.summary) lines.push(`\n${m.summary}`);
  if (ai.length) lines.push(`\n*Action Items:*\n` + ai.map((a) => `• ${a}`).join('\n'));
  if (kd.length) lines.push(`\n*Key Decisions:*\n` + kd.map((d) => `• ${d}`).join('\n'));
  if (Array.isArray(m.memberNames) && m.memberNames.length) lines.push(`\n*Members:* ${m.memberNames.join(', ')}`);
  lines.push(`\n_Sent via SahaYak · MeetMind_`);
  return lines.join('\n');
}

// Plain-text meeting summary for email (no WhatsApp markdown).
function buildMeetingEmailBody(m: {
  title: string; scheduledAt: Date; summary: string | null;
  actionItems: unknown; keyDecisions: unknown; memberNames: string[];
}): string {
  const ai = Array.isArray(m.actionItems) ? (m.actionItems as string[]) : [];
  const kd = Array.isArray(m.keyDecisions) ? (m.keyDecisions as string[]) : [];
  const lines: string[] = [];
  lines.push(`Meeting: ${m.title || 'Meeting'}`);
  if (m.scheduledAt) lines.push(new Date(m.scheduledAt).toLocaleString());
  lines.push('');
  if (m.summary) { lines.push('Summary'); lines.push(m.summary); lines.push(''); }
  if (ai.length) { lines.push('Action Items'); ai.forEach((a) => lines.push(`- ${a}`)); lines.push(''); }
  if (kd.length) { lines.push('Key Decisions'); kd.forEach((d) => lines.push(`- ${d}`)); lines.push(''); }
  if (Array.isArray(m.memberNames) && m.memberNames.length) lines.push(`Members: ${m.memberNames.join(', ')}`);
  lines.push('');
  lines.push('— Sent via SahaYak · MeetMind');
  return lines.join('\n');
}

// Email a meeting's summary to an address.
router.post('/:id/email', authenticate, async (req: AuthRequest, res: Response) => {
  const email = String(req.body?.email ?? '').trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { res.status(400).json({ error: 'A valid email is required' }); return; }
  const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id as string } });
  if (!meeting) { res.status(404).json({ error: 'Meeting not found' }); return; }
  try {
    await sendEmail({
      to: email,
      toName: email.split('@')[0],
      subject: `Meeting Summary — ${meeting.title || 'Meeting'}`,
      body: buildMeetingEmailBody(meeting),
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message || 'Failed to send email' });
  }
});

// Send a meeting's summary to a phone number over WhatsApp (Baileys).
router.post('/:id/whatsapp', authenticate, async (req: AuthRequest, res: Response) => {
  const phone = String(req.body?.phone ?? '').trim();
  if (!phone) { res.status(400).json({ error: 'phone is required' }); return; }
  if (!isWhatsAppReady()) { res.status(503).json({ error: 'WhatsApp is not connected. Scan the QR in settings first.' }); return; }
  const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id as string } });
  if (!meeting) { res.status(404).json({ error: 'Meeting not found' }); return; }
  try {
    await sendWhatsAppMessage(phone, buildMeetingSummaryText(meeting));
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message || 'Failed to send WhatsApp message' });
  }
});

// Delete — admin only.
router.delete('/:id', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await prisma.meeting.delete({ where: { id: req.params.id as string } });
    res.json({ message: 'Deleted' });
  } catch {
    res.status(404).json({ error: 'Meeting not found' });
  }
});

export default router;
