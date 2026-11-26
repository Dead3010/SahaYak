// WhatsApp integration via Baileys (self-hosted, no gateway, no per-number quota).
// Links a WhatsApp account by scanning a QR once; the session is persisted to disk
// so it stays logged in across restarts. Public API is unchanged from the old
// Green-API implementation (sendWhatsAppMessage / getChatHistory / getContactName)
// so callers (ticketController, webhooks) keep working without changes.

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  type WASocket,
  type WAMessage,
} from '@whiskeysockets/baileys';
import path from 'path';
import fs from 'fs';
import qrcode from 'qrcode-terminal';
import QRCode from 'qrcode';
import pino from 'pino';

const logger = pino({ level: 'silent' });
const AUTH_DIR = path.join(__dirname, '../../.baileys_auth');

// Incoming WhatsApp media is written here and served by Express at /api/media/whatsapp
// so the ticket chat view can render the actual image (not just a "Media" placeholder).
export const WA_MEDIA_DIR = path.join(__dirname, '../../uploads/whatsapp');

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
  'image/webp': 'webp', 'image/gif': 'gif',
};

// Persist a media buffer to disk and return the URL the frontend can load it from.
function saveMedia(buf: Buffer, id: string | null | undefined, mimetype?: string | null): string {
  fs.mkdirSync(WA_MEDIA_DIR, { recursive: true });
  const ext = MIME_EXT[(mimetype || '').toLowerCase()] || 'jpg';
  const safeId = (id || `${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `${safeId}.${ext}`;
  fs.writeFileSync(path.join(WA_MEDIA_DIR, fileName), buf);
  return `/api/media/whatsapp/${fileName}`;
}

export interface WhatsAppMessage {
  type: 'incoming' | 'outgoing';
  textMessage: string;
  timestamp: number;
  senderName: string;
  isMedia: boolean;
  mediaType?: string;
  downloadUrl?: string;
  caption?: string;
}

let sock: WASocket | null = null;
let isReady = false;
let latestQr: string | null = null;

// In-memory rolling buffer of recent messages per chat (WhatsApp has no history API).
const recentMessages = new Map<string, WhatsAppMessage[]>();
const contactNames = new Map<string, string>(); // digits -> pushName

// ── Image batching ───────────────────────────────────────────────────────────
// A WhatsApp album (multiple photos of ONE issue) is delivered as several separate
// messages within a second or two. We buffer a chat's incoming images and flush them
// as a single batch after a short quiet period, so they become ONE ticket + ONE reply
// instead of one per photo.
const IMAGE_BATCH_MS = Number(process.env.WA_IMAGE_BATCH_MS || 4000);

interface ImageBatch {
  senderPhone: string;
  senderName: string;
  images: string[];   // base64
  captions: string[];
  timer: NodeJS.Timeout;
}
const pendingImageBatches = new Map<string, ImageBatch>(); // key: chatId

function queueIncomingImage(
  chatId: string,
  senderPhone: string,
  senderName: string,
  base64: string,
  caption?: string
): void {
  const existing = pendingImageBatches.get(chatId);
  if (existing) {
    clearTimeout(existing.timer);
    existing.images.push(base64);
    if (caption) existing.captions.push(caption);
    existing.senderName = senderName; // keep the most recent display name
    existing.timer = setTimeout(() => void flushImageBatch(chatId), IMAGE_BATCH_MS);
    return;
  }
  pendingImageBatches.set(chatId, {
    senderPhone,
    senderName,
    images: [base64],
    captions: caption ? [caption] : [],
    timer: setTimeout(() => void flushImageBatch(chatId), IMAGE_BATCH_MS),
  });
}

async function flushImageBatch(chatId: string): Promise<void> {
  const batch = pendingImageBatches.get(chatId);
  if (!batch) return;
  pendingImageBatches.delete(chatId);
  try {
    const { processIncomingWhatsApp } = await import('./whatsappHandler');
    await processIncomingWhatsApp({
      chatId,
      senderPhone: batch.senderPhone,
      senderName: batch.senderName,
      imagesBase64: batch.images,
      text: batch.captions.join('\n') || undefined,
    });
    if (batch.images.length > 1) console.log(`[WhatsApp] Batched ${batch.images.length} images from ${batch.senderName} into one ticket`);
  } catch (err) {
    console.error('[WhatsApp] image batch error:', err instanceof Error ? err.message : err);
  }
}

// ── jid helpers ──────────────────────────────────────────────────────────────
function digitsOf(jid: string): string {
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '');
}

// Accepts a full jid (…@s.whatsapp.net / …@g.us) OR a bare phone/group number.
function toJid(to: string): string {
  if (to.includes('@')) return to;
  const digits = to.replace(/\D/g, '');
  // Green-API group ids were 18+ digits; personal numbers are 10–15.
  return digits.length > 15 ? `${digits}@g.us` : `${digits}@s.whatsapp.net`;
}

function pushRecent(jid: string, msg: WhatsAppMessage) {
  const arr = recentMessages.get(jid) || [];
  arr.push(msg);
  if (arr.length > 200) arr.shift();
  recentMessages.set(jid, arr);
}

async function waitForSock(timeoutMs = 8000): Promise<WASocket> {
  const start = Date.now();
  while (!isReady || !sock) {
    if (Date.now() - start > timeoutMs) throw new Error('WhatsApp (Baileys) is not connected. Scan the QR in the backend terminal.');
    await new Promise((r) => setTimeout(r, 250));
  }
  return sock;
}

// ── Public API (unchanged signatures) ────────────────────────────────────────
export async function sendWhatsAppMessage(phone: string, message: string): Promise<void> {
  const s = await waitForSock();
  const jid = toJid(phone);
  await s.sendMessage(jid, { text: message });
  pushRecent(jid, { type: 'outgoing', textMessage: message, timestamp: Math.floor(Date.now() / 1000), senderName: 'Support', isMedia: false });
}

// Send a file/image to a WhatsApp chat. Images go as photo messages, videos as video,
// everything else as a document. Also recorded in the rolling buffer so it shows in the
// in-app chat view (with downloadUrl when provided).
export async function sendWhatsAppMedia(
  phone: string,
  buffer: Buffer,
  mimetype: string,
  filename: string,
  opts: { caption?: string; downloadUrl?: string } = {}
): Promise<void> {
  const s = await waitForSock();
  const jid = toJid(phone);
  const isImage = mimetype.startsWith('image/');
  const isVideo = mimetype.startsWith('video/');
  const content = isImage
    ? { image: buffer, caption: opts.caption }
    : isVideo
      ? { video: buffer, caption: opts.caption }
      : { document: buffer, mimetype, fileName: filename, caption: opts.caption };
  await s.sendMessage(jid, content as any);
  pushRecent(jid, {
    type: 'outgoing',
    textMessage: opts.caption || filename,
    timestamp: Math.floor(Date.now() / 1000),
    senderName: 'Support',
    isMedia: true,
    mediaType: isImage ? 'imageMessage' : isVideo ? 'videoMessage' : 'documentMessage',
    downloadUrl: opts.downloadUrl,
    caption: opts.caption,
  });
}

export async function getChatHistory(phone: string, count = 50): Promise<WhatsAppMessage[]> {
  const arr = recentMessages.get(toJid(phone)) || [];
  return arr.slice(-count);
}

export async function getContactName(phone: string): Promise<string | null> {
  const jid = toJid(phone);
  if (jid.endsWith('@g.us')) {
    try {
      const meta = await sock?.groupMetadata(jid);
      return meta?.subject || null;
    } catch {
      return null;
    }
  }
  return contactNames.get(digitsOf(jid)) || null;
}

export function isWhatsAppReady(): boolean {
  return isReady;
}

export function getWhatsAppQr(): string | null {
  return latestQr;
}

// ── Connection ───────────────────────────────────────────────────────────────
export async function startWhatsApp(): Promise<void> {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined as any }));

  sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: ['SahaYak Helpdesk', 'Chrome', '1.0.0'],
    syncFullHistory: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQr = qr;
      console.log('\n[WhatsApp] Scan this QR with WhatsApp → Linked Devices → Link a Device:\n');
      qrcode.generate(qr, { small: true });
      // Also write a scannable PNG next to the auth dir for easier onboarding.
      const qrPng = path.join(AUTH_DIR, 'qr.png');
      fs.mkdirSync(AUTH_DIR, { recursive: true });
      QRCode.toFile(qrPng, qr, { width: 400, margin: 2 }).catch(() => {});
    }

    if (connection === 'open') {
      isReady = true;
      latestQr = null;
      console.log('[WhatsApp] Connected ✅ (Baileys)');
    }

    if (connection === 'close') {
      isReady = false;
      const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      console.log(`[WhatsApp] Connection closed (code ${statusCode}).${loggedOut ? ' Logged out — delete .baileys_auth and re-scan.' : ' Reconnecting…'}`);
      if (!loggedOut) setTimeout(() => startWhatsApp().catch((e) => console.error('[WhatsApp] reconnect failed', e)), 3000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    // Lazy import avoids a load-time circular dependency (handler imports this module).
    const { processIncomingWhatsApp } = await import('./whatsappHandler');

    for (const m of messages as WAMessage[]) {
      try {
        if (!m.message || m.key.fromMe) continue;
        const chatId = m.key.remoteJid || '';
        if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@newsletter')) continue;

        const isGroup = chatId.endsWith('@g.us');
        const senderJid = isGroup ? m.key.participant || '' : chatId;
        const senderPhone = digitsOf(senderJid);
        const senderName = m.pushName || senderPhone;
        if (senderPhone && senderName) contactNames.set(senderPhone, senderName);
        console.log(`[WhatsApp] incoming jid=${chatId} sender=${senderName}`);

        const imageMessage = m.message.imageMessage;
        const text =
          m.message.conversation ||
          m.message.extendedTextMessage?.text ||
          imageMessage?.caption ||
          '';

        // Download + persist the image FIRST so the chat message can carry a real
        // downloadUrl — otherwise the frontend has nothing to render and shows a
        // generic "Media" placeholder.
        let downloadUrl: string | undefined;
        let imageBase64: string | undefined;
        if (imageMessage) {
          const buf = (await downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock!.updateMediaMessage })) as Buffer;
          imageBase64 = buf.toString('base64');
          downloadUrl = saveMedia(buf, m.key.id, imageMessage.mimetype);
        }

        pushRecent(chatId, {
          type: 'incoming',
          textMessage: text,
          timestamp: Number(m.messageTimestamp) || Math.floor(Date.now() / 1000),
          senderName,
          isMedia: !!imageMessage,
          mediaType: imageMessage ? 'imageMessage' : undefined,
          downloadUrl,
          caption: imageMessage?.caption || undefined,
        });

        if (imageMessage && imageBase64) {
          // Don't process each photo on its own — a WhatsApp album for ONE issue arrives
          // as several messages in quick succession. Buffer them and flush as a batch.
          queueIncomingImage(chatId, senderPhone, senderName, imageBase64, imageMessage.caption || undefined);
        } else if (text) {
          await processIncomingWhatsApp({ chatId, senderPhone, senderName, text });
        }
      } catch (err) {
        console.error('[WhatsApp] incoming error:', err instanceof Error ? err.message : err);
      }
    }
  });
}
