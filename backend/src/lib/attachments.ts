import path from 'path';
import fs from 'fs';

// Files/images attached to a reply are written here and served by Express at
// /api/media/attachments so the ticket thread (and outgoing email/WhatsApp) can use them.
export const ATTACHMENTS_DIR = path.join(__dirname, '../../uploads/attachments');

export interface AttachmentMeta {
  filename: string;   // original name shown to users
  url: string;        // served path, e.g. /api/media/attachments/<file>
  mimeType: string;
  size: number;       // bytes
}

export interface SavedAttachment {
  meta: AttachmentMeta;
  buffer: Buffer;     // kept in memory only for sending via email/WhatsApp
}

export interface IncomingAttachment {
  filename?: string;
  mimeType?: string;
  dataBase64: string; // raw base64 (no data: URI prefix)
}

// Per-file and total size caps to keep base64-in-JSON payloads sane.
export const MAX_FILE_BYTES = 15 * 1024 * 1024;   // 15 MB per file
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;  // 25 MB per reply

// Strip a leading data: URI prefix if the client sent one.
function stripDataUri(b64: string): string {
  const comma = b64.indexOf(',');
  return b64.startsWith('data:') && comma !== -1 ? b64.slice(comma + 1) : b64;
}

export function saveAttachment(input: IncomingAttachment): SavedAttachment {
  fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  const buffer = Buffer.from(stripDataUri(input.dataBase64), 'base64');
  const mimeType = input.mimeType || 'application/octet-stream';
  const safeBase = (input.filename || `file-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeBase}`;
  fs.writeFileSync(path.join(ATTACHMENTS_DIR, unique), buffer);
  return {
    meta: { filename: input.filename || safeBase, url: `/api/media/attachments/${unique}`, mimeType, size: buffer.length },
    buffer,
  };
}
