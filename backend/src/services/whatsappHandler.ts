// Shared handler for incoming WhatsApp messages → tickets.
// Called by the Baileys client (services/whatsappService) on every inbound message.
// Extracted from the old Green-API webhook so the routing/dedup/AI logic lives in one place.

import { prisma } from '../lib/prisma';
import { triggerAutoResolve } from '../controllers/ticketController';
import { scorePriority, classifyTicket, isSupportQuery, classifyIntent, analyzeWhatsAppImageBase64 } from './aiService';
import { sendWhatsAppMessage, getContactName } from './whatsappService';
import { Product } from '@prisma/client';

function detectProduct(name: string): Product | null {
  const n = name.toLowerCase();
  if (n.includes('sahayak')) return 'SAHAYAK';
  if (n.includes('sangam')) return 'SANGAM';
  if (n.includes('sanchay')) return 'SANCHAY';
  if (n.includes('sugam')) return 'SUGAM';
  if (n.includes('synapse')) return 'SYNAPSE';
  return null;
}

const GREETINGS = /^(hi+|he+y+|hello+|hlo|helo|hola|namaste|namaskar|sup|yo|wassup|howdy|greetings|good\s*(morning|afternoon|evening|night)|hii+|hiii+)[\s!?.]*$/i;

export interface IncomingWhatsApp {
  chatId: string;       // full jid, e.g. 12345@s.whatsapp.net or 12345@g.us
  senderPhone: string;  // digits of the individual sender
  senderName: string;
  text?: string;
  imageBase64?: string;
}

export async function processIncomingWhatsApp(msg: IncomingWhatsApp): Promise<void> {
  const { chatId, senderPhone, senderName } = msg;
  const isGroup = chatId.endsWith('@g.us');
  // Store the FULL jid (e.g. 12345@s.whatsapp.net or 12345@lid) as the reply target.
  // WhatsApp now hides real numbers behind LIDs; replying to just the digits picks the
  // wrong domain and silently fails to deliver, so we keep the exact address we received.
  const replyTarget = chatId;
  const displayName = isGroup ? `${senderName} (Group)` : senderName;

  // ── Image message (local vision model) ──────────────────────────────────────
  if (msg.imageBase64) {
    try {
      const analysis = await analyzeWhatsAppImageBase64(msg.imageBase64, senderName);

      let groupProduct: Product | null = null;
      if (isGroup) {
        const groupName = await getContactName(replyTarget).catch(() => null);
        if (groupName) groupProduct = detectProduct(groupName);
      }

      const ticket = await prisma.ticket.create({
        data: {
          subject: analysis.subject,
          body: analysis.body,
          fromEmail: `${senderPhone}@whatsapp`,
          fromName: displayName,
          fromPhone: replyTarget,
          source: 'WHATSAPP',
          ...(groupProduct ? { product: groupProduct } : {}),
        },
      });

      console.log(`[WhatsApp] Image ticket from ${senderName} (${senderPhone}): ${ticket.id}`);

      sendWhatsAppMessage(chatId, analysis.whatsappReply).catch(() => {});

      classifyIntent(analysis.subject, analysis.body)
        .then((type) => prisma.ticket.update({ where: { id: ticket.id }, data: { type } }))
        .catch(() => {});

      classifyTicket(ticket.subject, ticket.body)
        .then(async (category) => {
          await prisma.ticket.update({ where: { id: ticket.id }, data: { category, aiClassified: true } });
          scorePriority(ticket.subject, ticket.body, category)
            .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
            .catch(() => {});
        })
        .catch(() => {});
    } catch (err) {
      console.error('[WhatsApp] Image analysis error:', err instanceof Error ? err.message : err);
    }
    return;
  }

  // ── Text message ─────────────────────────────────────────────────────────────
  const text = (msg.text || '').trim();
  if (!text) return;

  // Greetings — instant reply, no AI, no ticket.
  if (GREETINGS.test(text)) {
    sendWhatsAppMessage(
      chatId,
      `👋 Hello ${senderName}! How can I help you today?\n\nPlease describe your support issue in detail and we'll get back to you shortly. 😊`
    ).catch(() => {});
    return;
  }

  // Skip very short or single-word casual messages ("Ha", "Ok", "Cool").
  if (text.length < 8 || /^[a-zA-Zऀ-ॿ]{1,6}[!?.]*$/.test(text)) return;

  // If a ticket is still being worked on (NEW/PROCESSING/OPEN), this is a follow-up —
  // thread it onto that ticket as a customer reply instead of dropping it or spawning a
  // duplicate. A RESOLVED/CLOSED ticket is NOT treated as active: a new message after
  // resolution is a new issue and gets its own ticket.
  const openTicket = await prisma.ticket.findFirst({
    where: { fromPhone: replyTarget, source: 'WHATSAPP', status: { in: ['NEW', 'PROCESSING', 'OPEN'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (openTicket) {
    await prisma.reply.create({
      data: { body: text, ticketId: openTicket.id, isAI: false, isInternal: false },
    });
    await prisma.ticket.update({ where: { id: openTicket.id }, data: { status: 'OPEN' } });
    console.log(`[WhatsApp] Threaded follow-up onto ticket ${openTicket.id} from ${senderName}`);
    return;
  }

  // Casual-chat / spam filter. If AI is unreachable we skip rather than dump junk into Tickets.
  let isSupport: boolean;
  try {
    isSupport = await isSupportQuery(text);
  } catch {
    console.log(`[WhatsApp] AI unavailable — skipping message from ${senderName}`);
    return;
  }
  if (!isSupport) {
    sendWhatsAppMessage(
      chatId,
      `🙏 Hi ${senderName}! This channel is for customer support only.\n\nPlease describe your support issue and we'll be happy to help! 😊`
    ).catch(() => {});
    return;
  }

  let groupProduct: Product | null = null;
  if (isGroup) {
    const groupName = await getContactName(replyTarget).catch(() => null);
    if (groupName) groupProduct = detectProduct(groupName);
  }

  const ticket = await prisma.ticket.create({
    data: {
      subject: text.length > 80 ? text.slice(0, 77) + '...' : text,
      body: text,
      fromEmail: `${senderPhone}@whatsapp`,
      fromName: displayName,
      fromPhone: replyTarget,
      source: 'WHATSAPP',
      ...(groupProduct ? { product: groupProduct } : {}),
    },
  });

  console.log(`[WhatsApp] New ticket from ${senderName} (${senderPhone}): ${ticket.id}`);

  classifyIntent(ticket.subject, ticket.body)
    .then((type) => prisma.ticket.update({ where: { id: ticket.id }, data: { type } }))
    .catch(() => {});

  classifyTicket(ticket.subject, ticket.body)
    .then(async (category) => {
      await prisma.ticket.update({ where: { id: ticket.id }, data: { category, aiClassified: true } });
      scorePriority(ticket.subject, ticket.body, category)
        .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
        .catch(() => {});
    })
    .catch(() => {})
    .finally(() => {
      triggerAutoResolve(ticket.id).catch(() => {});
    });
}
