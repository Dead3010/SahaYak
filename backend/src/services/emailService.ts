import { Resend } from 'resend';
import nodemailer from 'nodemailer';

export interface SendEmailOptions {
  to: string;
  toName: string;
  subject: string;
  body: string;
  replyToTicketId?: string;
}

export async function sendEmail(options: SendEmailOptions): Promise<void> {
  const fromName = process.env.EMAIL_FROM_NAME || 'HelpDesk Support';
  const subject = options.subject.startsWith('Re:') ? options.subject : `Re: ${options.subject}`;
  const html = options.body.replace(/\n/g, '<br>');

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
    // Mark as auto-generated so any inbox monitor can tell this is a support reply,
    // not a fresh request — prevents auto-reply loops.
    headers: { 'Auto-Submitted': 'auto-generated' },
  });
  if (error) throw new Error(error.message);
}
