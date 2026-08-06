import { ImapFlow } from 'imapflow';
import { simpleParser, ParsedMail } from 'mailparser';
import { prisma } from '../lib/prisma';
import { classifyTicket, scorePriority, isGenuineSupportEmail, classifyIntent, describeEmailImage } from './aiService';
import { triggerAutoResolve, handleEmailFollowUp } from '../controllers/ticketController';

const POLL_INTERVAL_MS = 30_000;

// Only process emails that arrive after the server starts
const SERVER_START_TIME = new Date();

// Our outgoing replies carry a Message-ID like <sahayak-ticket-<id>-<ts>@sahayak.support>.
// When a customer replies, their mail client echoes it in In-Reply-To / References — so we
// can tell this email is a follow-up to an existing ticket, not a brand-new request.
function extractFollowUpTicketId(parsed: ParsedMail): string | null {
  const refs = [
    parsed.inReplyTo,
    ...(Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : []),
  ].filter(Boolean).join(' ');
  const m = refs.match(/sahayak-ticket-([a-z0-9]+)-\d+@/i);
  return m ? m[1] : null;
}

async function fetchUnreadEmails() {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) return;

  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: {
      user: process.env.GMAIL_USER,
      pass: process.env.GMAIL_APP_PASSWORD,
    },
    logger: false,
  });

  // Prevent socket errors from becoming unhandled exceptions that crash the server
  client.on('error', (err: Error) => {
    console.error('[GmailPoller] Socket error:', err.message || JSON.stringify(err));
  });

  try {
    await client.connect();
  } catch (err) {
    const detail = err instanceof Error ? (err.message || err.stack || JSON.stringify(err)) : String(err);
    console.error('[GmailPoller] Connection error:', detail);
    return;
  }

  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      // Only fetch unread emails received since the server started — ignores old inbox history
      const uids: number[] = await client.search({ seen: false, since: SERVER_START_TIME }, { uid: true }) as number[];

      if (uids && uids.length > 0) {
        for await (const msg of client.fetch(uids, { source: true }, { uid: true })) {
          try {
            if (!msg.source) continue;

            const parsed: ParsedMail = await new Promise((resolve, reject) =>
              simpleParser(msg.source as Buffer, (err, mail) => err ? reject(err) : resolve(mail))
            );

            const fromRaw = parsed.from?.value?.[0];
            const fromEmail = fromRaw?.address || '';
            const fromName = fromRaw?.name || fromEmail;
            const subject = (typeof parsed.subject === 'string' ? parsed.subject : '') || '(no subject)';
            let body = parsed.text || (typeof parsed.html === 'string' ? parsed.html.replace(/<[^>]+>/g, '') : '') || '';

            // Image attachments (screenshots of the issue) — analysed below and folded
            // into the ticket body so a photo-only email still becomes a useful ticket.
            const imageAttachments = (parsed.attachments || []).filter(
              (a) => a.contentType?.toLowerCase().startsWith('image/') && a.content && a.content.length > 0
            );

            // Accept the email if it has text OR at least one image to read.
            if (!fromEmail || (!body.trim() && imageAttachments.length === 0)) continue;

            const supportAddr = (process.env.GMAIL_USER || '').toLowerCase().trim();
            const isFromSelf = !!supportAddr && fromEmail.toLowerCase().trim() === supportAddr;

            // ── Reply-loop guard ─────────────────────────────────────────────
            // Our own AI replies carry an "Auto-Submitted: auto-generated" header, so the
            // auto-generated filter below catches them and breaks the reply loop. We do NOT
            // blanket-skip every email from our own address — that would also drop genuine
            // test emails a user sends from the support inbox itself.
            //
            // Skip auto-generated mail (auto-replies, out-of-office, bounces, bulk).
            // These would otherwise trigger the same reply loop with external servers.
            const autoSubmitted = String(parsed.headers?.get('auto-submitted') || '').toLowerCase();
            const precedence = String(parsed.headers?.get('precedence') || '').toLowerCase();
            if ((autoSubmitted && autoSubmitted !== 'no') || ['bulk', 'auto_reply', 'list', 'junk'].includes(precedence)) {
              console.log(`[GmailPoller] Skipped auto-generated email: "${subject}"`);
              client.messageFlagsAdd({ uid: msg.uid } as unknown as number[], ['\\Seen'], { uid: true }).catch(() => {});
              continue;
            }

            // Read any attached images (screenshots of the issue) with the vision model
            // and fold their description into the body BEFORE anything else runs — so the
            // spam filter, classification, priority and auto-resolve all "see" the picture.
            if (imageAttachments.length > 0) {
              const descriptions: string[] = [];
              for (const att of imageAttachments.slice(0, 3)) {
                try {
                  const base64 = (att.content as Buffer).toString('base64');
                  const desc = await describeEmailImage(base64, fromName, att.contentType);
                  if (desc) descriptions.push(`**${att.filename || 'attached image'}:** ${desc}`);
                } catch (e) {
                  console.error(`[GmailPoller] Image analysis failed: ${e instanceof Error ? e.message : e}`);
                }
              }
              if (descriptions.length > 0) {
                const imageSection = `📎 Attached image(s):\n${descriptions.join('\n\n')}`;
                body = body.trim() ? `${body.trim()}\n\n---\n${imageSection}` : imageSection;
              }
            }

            // ── Follow-up on an existing ticket? ─────────────────────────────
            // If this email threads back to a ticket we already replied to, don't make a
            // NEW ticket — route it into the conversation (AI retries with context, then
            // hands to a human). This stops the "same canned reply again" problem.
            // (Ignore the follow-up token on mail from our own address — that would be one
            // of our replies that somehow lost its Auto-Submitted header; don't loop it.)
            const followUpTicketId = isFromSelf ? null : extractFollowUpTicketId(parsed);
            if (followUpTicketId) {
              const existing = await prisma.ticket.findUnique({ where: { id: followUpTicketId } });
              if (existing && existing.status !== 'CLOSED') {
                console.log(`[GmailPoller] Follow-up on ticket=${followUpTicketId} from ${fromEmail}`);
                client.messageFlagsAdd({ uid: msg.uid } as unknown as number[], ['\\Seen'], { uid: true }).catch(() => {});
                await handleEmailFollowUp(followUpTicketId, body).catch((e) =>
                  console.error(`[GmailPoller] Follow-up handling failed: ${e instanceof Error ? e.message : e}`)
                );
                continue;
              }
            }

            // Spam / newsletter filter. If the AI is unreachable we do NOT create a
            // ticket — the email is left unread and retried on the next poll once the AI
            // is back, so no junk ticket is dumped into the Tickets section meanwhile.
            let genuine: boolean;
            try {
              genuine = await isGenuineSupportEmail(subject, body, fromEmail);
            } catch {
              console.log(`[GmailPoller] AI unavailable — leaving "${subject}" unread to retry next poll`);
              continue; // not marked as \\Seen → retried when the AI recovers
            }
            if (!genuine) {
              console.log(`[GmailPoller] Skipped non-support email: "${subject}" from ${fromEmail}`);
              client.messageFlagsAdd({ uid: msg.uid } as unknown as number[], ['\\Seen'], { uid: true }).catch(() => {});
              continue;
            }

            // Extract product from subject tag e.g. "[Sangam]"
            const SUBJECT_PRODUCT_MAP: Record<string, string> = {
              'sahayak ai': 'SAHAYAK', sahayak: 'SAHAYAK',
              sangam: 'SANGAM', sanchay: 'SANCHAY',
              sugam: 'SUGAM', synapse: 'SYNAPSE',
            };
            const tagMatch = subject.match(/\[([^\]]+)\]\s*$/i);
            const detectedProduct = tagMatch
              ? SUBJECT_PRODUCT_MAP[tagMatch[1].toLowerCase().trim()] ?? null
              : null;

            const ticket = await prisma.ticket.create({
              data: { subject, body, fromEmail, fromName, source: 'EMAIL', ...(detectedProduct ? { product: detectedProduct as import('@prisma/client').Product } : {}) },
            });

            // Mark as read best-effort — must not block auto-resolve
            client.messageFlagsAdd({ uid: msg.uid } as unknown as number[], ['\\Seen'], { uid: true }).catch(() => {});

            // Detect intent (Lead / Report / General) — routes the ticket to the right section
            classifyIntent(subject, body)
              .then((type) => prisma.ticket.update({ where: { id: ticket.id }, data: { type } }))
              .catch(() => {});

            classifyTicket(subject, body)
              .then(async (category) => {
                await prisma.ticket.update({ where: { id: ticket.id }, data: { category, aiClassified: true } });
                scorePriority(subject, body, category)
                  .then((priority) => prisma.ticket.update({ where: { id: ticket.id }, data: { priority } }))
                  .catch(() => {});
              })
              .catch(() => {})
              .finally(() => {
                triggerAutoResolve(ticket.id).catch(() => {});
              });
          } catch {
            // skip malformed messages
          }
        }
      }
    } finally {
      lock.release();
    }
  } catch (err) {
    console.error('[GmailPoller] Error:', err instanceof Error ? err.message : err);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export function startGmailPoller() {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
    console.log('[GmailPoller] GMAIL_USER or GMAIL_APP_PASSWORD not set — poller disabled.');
    return;
  }

  console.log(`[GmailPoller] Started — polling every ${POLL_INTERVAL_MS / 1000}s`);
  fetchUnreadEmails();
  setInterval(fetchUnreadEmails, POLL_INTERVAL_MS);
}
