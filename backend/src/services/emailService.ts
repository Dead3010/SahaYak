import { Resend } from 'resend';
import nodemailer from 'nodemailer';

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendEmailOptions {
  to: string;
  toName: string;
  subject: string;
  body: string;
  replyToTicketId?: string;
  attachments?: EmailAttachment[];
}

// A Message-ID that embeds the ticket id. When the customer replies, their mail
// client copies this into the In-Reply-To / References headers, letting the poller
// recognise the reply as a follow-up to THIS ticket instead of a brand-new one.
export function threadMessageId(ticketId: string): string {
  return `<sahayak-ticket-${ticketId}-${Date.now()}@sahayak.support>`;
}

export async function sendEmail(options: SendEmailOptions): Promise<void> {
  const fromName = process.env.EMAIL_FROM_NAME || 'HelpDesk Support';
  const subject = options.subject.startsWith('Re:') ? options.subject : `Re: ${options.subject}`;
  const html = options.body.replace(/\n/g, '<br>');
  const messageId = options.replyToTicketId ? threadMessageId(options.replyToTicketId) : undefined;

  // Use Gmail SMTP when Resend is not configured or in development
  if (process.env.NODE_ENV !== 'production' && process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
    });
    await transporter.sendMail({
      from: `${fromName} <${process.env.GMAIL_USER}>`,
      to: options.to.trim(),
      subject,
      text: options.body,
      html,
      ...(messageId ? { messageId } : {}),
      ...(options.attachments?.length
        ? { attachments: options.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })) }
        : {}),
      // Mark as auto-generated so any inbox monitor (incl. our own poller) can tell
      // this is a support reply, not a fresh request — prevents auto-reply loops.
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    return;
  }

  // Production: use Resend
  const resend = new Resend(process.env.RESEND_API_KEY);
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
  const { error } = await resend.emails.send({
    from: `${fromName} <${fromEmail}>`,
    to: options.to.trim(),
    subject,
    text: options.body,
    html,
    ...(options.attachments?.length
      ? { attachments: options.attachments.map((a) => ({ filename: a.filename, content: a.content })) }
      : {}),
    // Mark as auto-generated so any inbox monitor can tell this is a support reply,
    // not a fresh request — prevents auto-reply loops. The Message-ID embeds the ticket
    // id so the customer's reply threads back to the right ticket.
    headers: {
      'Auto-Submitted': 'auto-generated',
      ...(messageId ? { 'Message-ID': messageId } : {}),
    },
  });
  if (error) throw new Error(error.message);
}
