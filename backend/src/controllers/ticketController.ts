import { Response, NextFunction } from 'express';
import { TicketStatus, TicketCategory, TicketPriority, TicketType } from '@prisma/client';
import { AuthRequest } from '../middleware/auth';
import { classifyTicket, summarizeTicket, suggestReply, autoResolveFromKB, scorePriority, detectAndTranslate, classifyIntent, parseAIError } from '../services/aiService';
import { getKbMarkdown, getKbEntries } from '../services/kbService';
import { isAutoReplyEnabled } from '../services/settingsStore';
import { sendEmail } from '../services/emailService';
import { sendWhatsAppMessage, sendWhatsAppMedia, getChatHistory, getContactName } from '../services/whatsappService';
import { saveAttachment, MAX_FILE_BYTES, MAX_TOTAL_BYTES, type IncomingAttachment, type AttachmentMeta } from '../lib/attachments';
import { prisma } from '../lib/prisma';

// Route a ticket to the right human team/agent. Used when the AI can't (or shouldn't)
// resolve — first attempt AND follow-up escalations both funnel through here.
async function assignTicketToHuman(ticketId: string, escalationReason?: string) {
  // Re-fetch to get category set by classifier (may have run concurrently)
  const fresh = await prisma.ticket.findUnique({ where: { id: ticketId } });
  if (!fresh) return;
  const category = fresh.category ?? 'GENERAL_QUESTION';

  // Leave an internal note explaining why the AI handed this to a human.
  if (escalationReason) {
    await prisma.reply.create({
      data: { body: `⚠️ Escalated to a human agent: ${escalationReason}`, isAI: true, isInternal: true, ticketId },
    }).catch(() => {});
  }

  let team = await prisma.team.findFirst({
    where: { category, ...(fresh.product ? { product: fresh.product } : {}) },
    include: { members: { where: { role: 'AGENT' } } },
  });

  // Fallback: any team for this category regardless of product
  if (!team || team.members.length === 0) {
    team = await prisma.team.findFirst({
      where: { category },
      include: { members: { where: { role: 'AGENT' } } },
    });
  }

  if (team && team.members.length > 0) {
    const agent = team.members[Math.floor(Math.random() * team.members.length)];
    console.log(`[AutoResolve] assigning ticket=${ticketId} to team="${team.name}" agent="${agent.name}"`);
    await prisma.ticket.update({
      where: { id: ticketId },
      data: { status: 'OPEN', assignedToId: agent.id, teamId: team.id },
    });
    const agentWithPhone = await prisma.user.findUnique({ where: { id: agent.id }, select: { phone: true } });
    if (agentWithPhone?.phone) {
      const appUrl = process.env.FRONTEND_URL || 'https://sahayak-production-683a.up.railway.app';
      sendWhatsAppMessage(
        agentWithPhone.phone,
        `🎫 New Ticket Assigned to You\n\nSubject: "${fresh.subject}"\nCategory: ${fresh.category.replace(/_/g, ' ')}\n\nPlease check it out ASAP!\n👉 ${appUrl}/tickets/${ticketId}`
      ).catch(() => {});
    }
  } else {
    console.log(`[AutoResolve] no team/agents found for category=${category}, leaving unassigned`);
    await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'OPEN' } });
  }
}

export async function triggerAutoResolve(ticketId: string) {
  try {
    console.log(`[AutoResolve] START ticket=${ticketId}`);
    // Global kill-switch: when auto-reply is OFF we never message the customer —
    // just route the ticket to a human so an agent handles it manually.
    if (!isAutoReplyEnabled()) {
      console.log(`[AutoResolve] auto-reply is OFF — routing ticket=${ticketId} to a human`);
      await assignTicketToHuman(ticketId);
      return;
    }
    await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'PROCESSING' } });
    const ticket = await prisma.ticket.findUnique({ where: { id: ticketId } });
    if (!ticket) { console.log(`[AutoResolve] ticket not found`); return; }
    console.log(`[AutoResolve] calling AI for subject="${ticket.subject}"`);
    const knowledgeBase = await getKbMarkdown();
    const result = await autoResolveFromKB(ticket.subject, ticket.body, knowledgeBase);
    console.log(`[AutoResolve] ticket=${ticketId} result=${result.status}${result.status === 'escalate' ? ` reason=${result.reason}` : ''}`);
    if (result.status === 'resolved') {
      const isWhatsApp = ticket.source === 'WHATSAPP';
      await prisma.reply.create({
        data: { body: result.reply, isAI: true, sentViaEmail: !isWhatsApp, sentViaWhatsApp: isWhatsApp, ticketId },
      });
      await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'RESOLVED', aiResolved: true } });
      if (isWhatsApp && ticket.fromPhone) {
        sendWhatsAppMessage(ticket.fromPhone, result.reply)
          .then(() => console.log(`[AutoResolve] WhatsApp sent to ${ticket.fromPhone}`))
          .catch((e) => console.error(`[AutoResolve] WhatsApp FAILED: ${e.message}`));
      } else {
        sendEmail({ to: ticket.fromEmail, toName: ticket.fromName, subject: ticket.subject, body: result.reply, replyToTicketId: ticketId })
          .then(() => console.log(`[AutoResolve] email sent to ${ticket.fromEmail}`))
          .catch((e) => console.error(`[AutoResolve] email FAILED: ${e.message}`));
      }
    } else {
      // Outside the knowledge base — don't fabricate an answer. Hand to a human AND
      // send the customer a warm acknowledgement so they know it's registered.
      await assignTicketToHuman(ticketId);
      const isWhatsApp = ticket.source === 'WHATSAPP';
      const ackMessage = `🙏 Thank you for reaching out! Your query has been registered and Mishra sir will personally look into the matter and get back to you soon. We appreciate your patience. 😊`;
      await prisma.reply.create({
        data: { body: ackMessage, isAI: true, sentViaEmail: !isWhatsApp, sentViaWhatsApp: isWhatsApp, ticketId },
      }).catch(() => {});
      if (isWhatsApp && ticket.fromPhone) {
        sendWhatsAppMessage(ticket.fromPhone, ackMessage)
          .then(() => console.log(`[AutoResolve] acknowledgement sent to ${ticket.fromPhone}`))
          .catch((e) => console.error(`[AutoResolve] ack FAILED: ${e.message}`));
      } else {
        sendEmail({ to: ticket.fromEmail, toName: ticket.fromName, subject: ticket.subject, body: ackMessage, replyToTicketId: ticketId })
          .catch((e) => console.error(`[AutoResolve] ack email FAILED: ${e.message}`));
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[AutoResolve] ERROR for ticket ${ticketId}: ${msg}`);
    await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'OPEN' } }).catch(() => {});
  }
}

// A customer replied to an existing ticket (detected via email threading headers).
// We do NOT create a new ticket — we record their message on the original ticket and,
// per the "AI first, then human" policy, let the AI try ONCE more with full conversation
// context. If it still can't help (or the ticket is already with a human), a human takes over.
export async function handleEmailFollowUp(ticketId: string, customerMessage: string) {
  try {
    console.log(`[FollowUp] START ticket=${ticketId}`);
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      include: { replies: { orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) { console.log(`[FollowUp] ticket not found`); return; }

    // Record the customer's incoming reply on the ticket (isAI:false + no author = from customer)
    await prisma.reply.create({
      data: { body: customerMessage, isAI: false, isInternal: false, sentViaEmail: false, ticketId },
    });
    await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'PROCESSING' } });

    // Already with a human agent → keep it there. Just re-open and ping the agent.
    if (ticket.assignedToId && !ticket.aiResolved) {
      await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'OPEN' } });
      const agent = await prisma.user.findUnique({ where: { id: ticket.assignedToId }, select: { phone: true } });
      if (agent?.phone) {
        const appUrl = process.env.FRONTEND_URL || 'https://sahayak-production-683a.up.railway.app';
        sendWhatsAppMessage(
          agent.phone,
          `💬 Customer replied on a ticket\n\nSubject: "${ticket.subject}"\n\n"${customerMessage.slice(0, 160)}"\n\n👉 ${appUrl}/tickets/${ticketId}`
        ).catch(() => {});
      }
      console.log(`[FollowUp] ticket=${ticketId} already with human agent — re-opened`);
      return;
    }

    // Auto-reply OFF → don't let the AI respond; hand the follow-up to a human.
    if (!isAutoReplyEnabled()) {
      console.log(`[FollowUp] auto-reply is OFF — routing ticket=${ticketId} to a human`);
      await assignTicketToHuman(ticketId);
      return;
    }

    // Build the conversation transcript so the AI won't repeat what it already said.
    const convo = [
      `Customer: ${ticket.body}`,
      ...ticket.replies.filter((r) => !r.isInternal).map((r) => `${r.isAI ? 'Support' : 'Customer'}: ${r.body}`),
      `Customer: ${customerMessage}`,
    ].join('\n\n');

    const knowledgeBase = await getKbMarkdown();
    const result = await autoResolveFromKB(ticket.subject, customerMessage, knowledgeBase, convo);
    console.log(`[FollowUp] ticket=${ticketId} result=${result.status}${result.status === 'escalate' ? ` reason=${result.reason}` : ''}`);

    if (result.status === 'resolved') {
      const isWhatsApp = ticket.source === 'WHATSAPP';
      await prisma.reply.create({
        data: { body: result.reply, isAI: true, sentViaEmail: !isWhatsApp, sentViaWhatsApp: isWhatsApp, ticketId },
      });
      await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'RESOLVED', aiResolved: true } });
      if (isWhatsApp && ticket.fromPhone) {
        sendWhatsAppMessage(ticket.fromPhone, result.reply).catch((e) => console.error(`[FollowUp] WhatsApp FAILED: ${e.message}`));
      } else {
        sendEmail({ to: ticket.fromEmail, toName: ticket.fromName, subject: ticket.subject, body: result.reply, replyToTicketId: ticketId })
          .catch((e) => console.error(`[FollowUp] email FAILED: ${e.message}`));
      }
    } else {
      // AI couldn't solve on the retry → hand to a human agent.
      const reason = result.status === 'escalate' ? result.reason : "AI's earlier suggestion did not resolve the issue";
      await assignTicketToHuman(ticketId, reason);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[FollowUp] ERROR for ticket ${ticketId}: ${msg}`);
    await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'OPEN' } }).catch(() => {});
  }
}

export const listTickets = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
  const {
    status,
    category,
    priority,
    type,
    search,
    sortBy = 'createdAt',
    sortOrder = 'desc',
    page = '1',
    limit = '20',
    assignedToId,
  } = req.query as Record<string, string>;

  const where: Record<string, unknown> = {};
  if (status) where.status = status as TicketStatus;
  if (category) where.category = category as TicketCategory;
  if (priority) where.priority = priority as TicketPriority;
  if (type) where.type = type as TicketType;
  if (assignedToId) where.assignedToId = assignedToId;
  if (search) {
    const or: Record<string, unknown>[] = [
      { subject: { contains: search, mode: 'insensitive' } },
      { fromEmail: { contains: search, mode: 'insensitive' } },
      { fromName: { contains: search, mode: 'insensitive' } },
    ];
    // Also match the human-readable ticket number in any form the user might type:
    // "42", "#42", "0042", or the padded "#0042" all find ticket number 42.
    const digits = search.replace(/^#/, '').trim();
    if (/^\d+$/.test(digits)) {
      or.push({ number: parseInt(digits, 10) });
    }
    where.OR = or;
  }
  const { dateFrom, dateTo } = req.query as Record<string, string>;
  if (dateFrom || dateTo) {
    const range: { gte?: Date; lte?: Date } = {};
    if (dateFrom) range.gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      range.lte = end;
    }
    where.createdAt = range;
  }

  const pageNum = Math.max(1, parseInt(page));
  const take = Math.min(100, parseInt(limit));
  const skip = (pageNum - 1) * take;

  const validSortFields = ['createdAt', 'updatedAt', 'status', 'category', 'subject'];
  const orderBy = validSortFields.includes(sortBy)
    ? { [sortBy]: sortOrder === 'asc' ? 'asc' : ('desc' as const) }
    : { createdAt: 'desc' as const };

  const [tickets, total] = await Promise.all([
    prisma.ticket.findMany({
      where,
      orderBy,
      skip,
      take,
      include: {
        assignedTo: { select: { id: true, name: true, email: true } },
        team: { select: { id: true, name: true } },
        _count: { select: { replies: true } },
      },
    }),
    prisma.ticket.count({ where }),
  ]);

  res.json({ tickets, total, page: pageNum, totalPages: Math.ceil(total / take) });
  } catch (err) {
    next(err);
  }
};

export const getTicket = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({
      where: { id: (req.params.id as string) },
      include: {
        assignedTo: { select: { id: true, name: true, email: true } },
        team: { select: { id: true, name: true } },
        replies: {
          orderBy: { createdAt: 'asc' },
          include: { author: { select: { id: true, name: true } } },
        },
      },
    });
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    res.json({ ticket });
  } catch (err) {
    console.error('getTicket error:', err);
    res.status(500).json({ error: 'Failed to fetch ticket' });
  }
};

export const createTicket = async (req: AuthRequest, res: Response) => {
  const { subject, body, fromEmail, fromName, product, type } = req.body;
  if (!subject || !body || !fromEmail || !fromName) {
    res.status(400).json({ error: 'subject, body, fromEmail, and fromName are required' });
    return;
  }

  const ticket = await prisma.ticket.create({
    data: { subject, body, fromEmail, fromName, source: 'MANUAL', ...(product ? { product } : {}), ...(type ? { type: type as TicketType } : {}) },
  });

  // If the caller didn't force a type, let AI detect the intent (Lead / Report / General)
  if (!type) {
    classifyIntent(subject, body)
      .then((t) => prisma.ticket.update({ where: { id: ticket.id }, data: { type: t } }))
      .catch(() => {});
  }

  triggerAutoResolve(ticket.id).catch(() => {});

  scorePriority(subject, body, ticket.category)
    .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
    .catch(() => {});

  detectAndTranslate(subject, body)
    .then((r) => prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        detectedLanguage: r.language,
        detectedLanguageName: r.languageName,
        ...(r.translatedSubject ? { translatedSubject: r.translatedSubject } : {}),
        ...(r.translatedBody ? { translatedBody: r.translatedBody } : {}),
      },
    }))
    .catch(() => {});

  res.status(201).json({ ticket });
};

export const updateTicket = async (req: AuthRequest, res: Response) => {
  const { status, category, assignedToId, priority, product, type } = req.body;
  const data: Record<string, unknown> = {};
  if (status) data.status = status;
  if (category) data.category = category;
  if (priority) data.priority = priority as TicketPriority;
  if (type) data.type = type as TicketType;
  if (assignedToId !== undefined) data.assignedToId = assignedToId || null;
  if (product !== undefined) data.product = product || null;

  const ticket = await prisma.ticket.update({
    where: { id: (req.params.id as string) },
    data,
    include: { assignedTo: { select: { id: true, name: true, email: true, phone: true } } },
  });

  if (assignedToId && ticket.assignedTo?.phone) {
    const appUrl = process.env.FRONTEND_URL || 'https://sahayak-production-683a.up.railway.app';
    sendWhatsAppMessage(
      ticket.assignedTo.phone,
      `🎫 New Ticket Assigned to You\n\nSubject: "${ticket.subject}"\nCategory: ${ticket.category.replace(/_/g, ' ')}\n\nPlease check it out ASAP!\n👉 ${appUrl}/tickets/${ticket.id}`
    ).catch(() => {});
  }

  res.json({ ticket });
};

export const deleteTicket = async (req: AuthRequest, res: Response) => {
  const ticket = await prisma.ticket.findUnique({ where: { id: (req.params.id as string) } });
  if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }
  await prisma.ticket.delete({ where: { id: (req.params.id as string) } });
  res.json({ message: 'Ticket deleted' });
};

export const classifyTicketHandler = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: (req.params.id as string) } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

    const category = await classifyTicket(ticket.subject, ticket.body);
    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: { category, aiClassified: true },
    });
    res.json({ ticket: updated, category });
  } catch (err) {
    console.error('classifyTicket error:', err);
    res.status(500).json({ error: parseAIError(err) });
  }
};

export const summarizeTicketHandler = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: (req.params.id as string) } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

    const summary = await summarizeTicket(ticket.subject, ticket.body);
    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: { summary },
    });
    res.json({ ticket: updated, summary });
  } catch (err) {
    console.error('summarizeTicket error:', err);
    res.status(500).json({ error: parseAIError(err) });
  }
};

export const suggestReplyHandler = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: (req.params.id as string) } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

    const kbEntries = await getKbEntries(ticket.category);

    const suggestedReply = await suggestReply(
      ticket.subject,
      ticket.body,
      ticket.category,
      kbEntries
    );

    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: { suggestedReply },
    });
    res.json({ ticket: updated, suggestedReply });
  } catch (err) {
    console.error('suggestReply error:', err);
    res.status(500).json({ error: parseAIError(err) });
  }
};

export const addReply = async (req: AuthRequest, res: Response) => {
  const { body, sendEmail: doSend, attachments: rawAttachments } = req.body as {
    body?: string; sendEmail?: boolean; attachments?: IncomingAttachment[];
  };
  const incoming = Array.isArray(rawAttachments) ? rawAttachments.filter((a) => a?.dataBase64) : [];
  // A reply must have text OR at least one attachment.
  if (!body?.trim() && incoming.length === 0) {
    res.status(400).json({ error: 'A reply needs text or at least one attachment.' });
    return;
  }

  const ticket = await prisma.ticket.findUnique({ where: { id: (req.params.id as string) } });
  if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

  // Persist attachments to disk; keep buffers in memory for sending out.
  const savedMeta: AttachmentMeta[] = [];
  const buffers: { filename: string; content: Buffer; contentType: string }[] = [];
  let totalBytes = 0;
  for (const a of incoming) {
    const saved = saveAttachment(a);
    if (saved.meta.size > MAX_FILE_BYTES) {
      res.status(413).json({ error: `"${saved.meta.filename}" is too large (max 15 MB per file).` });
      return;
    }
    totalBytes += saved.meta.size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      res.status(413).json({ error: 'Attachments exceed the 25 MB total limit.' });
      return;
    }
    savedMeta.push(saved.meta);
    buffers.push({ filename: saved.meta.filename, content: saved.buffer, contentType: saved.meta.mimeType });
  }

  const replyText = body?.trim() || '';

  let sentViaEmail = false;
  let sentViaWhatsApp = false;
  if (doSend) {
    if (ticket.source === 'WHATSAPP' && ticket.fromPhone) {
      if (replyText) await sendWhatsAppMessage(ticket.fromPhone, replyText);
      for (let i = 0; i < buffers.length; i++) {
        const b = buffers[i];
        await sendWhatsAppMedia(ticket.fromPhone, b.content, b.contentType, b.filename, {
          // Attach the text as a caption on the first media if there was no separate text message.
          caption: !replyText && i === 0 ? undefined : undefined,
          downloadUrl: savedMeta[i].url,
        });
      }
      sentViaWhatsApp = true;
    } else {
      await sendEmail({
        to: ticket.fromEmail,
        toName: ticket.fromName,
        subject: ticket.subject,
        body: replyText || '(see attachment)',
        replyToTicketId: ticket.id,
        attachments: buffers,
      });
      sentViaEmail = true;
    }
  }

  const reply = await prisma.reply.create({
    data: {
      body: replyText,
      isAI: false,
      sentViaEmail,
      sentViaWhatsApp,
      attachments: savedMeta.length ? (savedMeta as unknown as object[]) : undefined,
      ticketId: ticket.id,
      authorId: req.user!.id,
    },
    include: { author: { select: { id: true, name: true } } },
  });

  if (doSend) {
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { status: 'RESOLVED' },
    });
  }

  res.status(201).json({ reply });
};

export const addComment = async (req: AuthRequest, res: Response) => {
  const { body } = req.body;
  if (!body) { res.status(400).json({ error: 'body is required' }); return; }

  const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id as string } });
  if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

  const comment = await prisma.reply.create({
    data: { body, isAI: false, isInternal: true, sentViaEmail: false, ticketId: ticket.id, authorId: req.user!.id },
    include: { author: { select: { id: true, name: true } } },
  });

  res.status(201).json({ comment });
};

export const detectLanguageHandler = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id as string } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

    const r = await detectAndTranslate(ticket.subject, ticket.body);
    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        detectedLanguage: r.language,
        detectedLanguageName: r.languageName,
        ...(r.translatedSubject ? { translatedSubject: r.translatedSubject } : {}),
        ...(r.translatedBody ? { translatedBody: r.translatedBody } : {}),
      },
      include: {
        assignedTo: { select: { id: true, name: true, email: true } },
        team: { select: { id: true, name: true } },
        replies: { orderBy: { createdAt: 'asc' }, include: { author: { select: { id: true, name: true } } } },
      },
    });
    res.json({ ticket: updated });
  } catch (err) {
    res.status(500).json({ error: parseAIError(err) });
  }
};

export const prioritizeTicketHandler = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id as string } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }

    const priority = await scorePriority(ticket.subject, ticket.body, ticket.category);
    const updated = await prisma.ticket.update({ where: { id: ticket.id }, data: { priority } });
    res.json({ ticket: updated, priority });
  } catch (err) {
    res.status(500).json({ error: parseAIError(err) });
  }
};

export const getWhatsAppChatHandler = async (req: AuthRequest, res: Response) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id as string } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }
    if (ticket.source !== 'WHATSAPP') { res.status(400).json({ error: 'Not a WhatsApp ticket' }); return; }
    if (!ticket.fromPhone) { res.status(400).json({ error: 'No phone number on this ticket' }); return; }

    const [allMessages, chatName] = await Promise.all([
      getChatHistory(ticket.fromPhone, 100),
      getContactName(ticket.fromPhone),
    ]);

    // 5-minute buffer before ticket creation to capture the triggering message
    const sinceMs = new Date(ticket.createdAt).getTime() - 5 * 60 * 1000;
    const senderLower = ticket.fromName.toLowerCase();
    const messages = allMessages
      .filter((m) => {
        if (m.timestamp * 1000 < sinceMs) return false;
        // For group chats: only show messages from the ticket's sender + all outgoing replies
        if (m.type === 'outgoing') return true;
        return m.senderName.toLowerCase().includes(senderLower) || senderLower.includes(m.senderName.toLowerCase());
      })
      .reverse();

    res.json({ messages, chatName });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
};

export const getDashboardStats = async (_req: AuthRequest, res: Response) => {
  const [total, newCount, processing, open, resolved, closed, byCategory, aiResolved, aiReplies, leads, reports] = await Promise.all([
    prisma.ticket.count(),
    prisma.ticket.count({ where: { status: 'NEW' } }),
    prisma.ticket.count({ where: { status: 'PROCESSING' } }),
    prisma.ticket.count({ where: { status: 'OPEN' } }),
    prisma.ticket.count({ where: { status: 'RESOLVED' } }),
    prisma.ticket.count({ where: { status: 'CLOSED' } }),
    prisma.ticket.groupBy({ by: ['category'], _count: { id: true } }),
    prisma.ticket.count({ where: { aiResolved: true } }),
    prisma.reply.count({ where: { isAI: true, isInternal: false } }),
    prisma.ticket.count({ where: { type: 'LEAD' } }),
    prisma.ticket.count({ where: { type: 'REPORT' } }),
  ]);

  const recent = await prisma.ticket.findMany({
    take: 5,
    orderBy: { createdAt: 'desc' },
    include: { assignedTo: { select: { name: true } } },
  });

  const resolvedTotal = resolved + closed;
  const aiResolutionRate = resolvedTotal > 0 ? Math.round((aiResolved / resolvedTotal) * 100) : 0;

  res.json({ total, new: newCount, processing, open, resolved, closed, byCategory, recent, aiResolved, aiReplies, aiResolutionRate, leads, reports });
};
