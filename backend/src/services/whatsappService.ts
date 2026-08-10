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

        pushRecent(chatId, {
          type: 'incoming',
          textMessage: text,
          timestamp: Number(m.messageTimestamp) || Math.floor(Date.now() / 1000),
          senderName,
          isMedia: !!imageMessage,
          mediaType: imageMessage ? 'imageMessage' : undefined,
        });

        if (imageMessage) {
          const buf = (await downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock!.updateMediaMessage })) as Buffer;
          await processIncomingWhatsApp({ chatId, senderPhone, senderName, imageBase64: buf.toString('base64') });
        } else if (text) {
          await processIncomingWhatsApp({ chatId, senderPhone, senderName, text });
        }
      } catch (err) {
        console.error('[WhatsApp] incoming error:', err instanceof Error ? err.message : err);
      }
    }
  });
}
