import { TicketCategory, TicketPriority, TicketType } from '@prisma/client';

// ─────────────────────────────────────────────────────────────────────────────
// Local AI backends — no API key, no rate limits.
//   • Intent (Lead/Report/General)  → your own classifier (Python) in /ml
//   • Everything generative          → Ollama (local LLM)
// ─────────────────────────────────────────────────────────────────────────────
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llama3.2:3b';
const OLLAMA_VISION_MODEL = process.env.OLLAMA_VISION_MODEL || 'llava';
const CLASSIFIER_URL = process.env.CLASSIFIER_URL || 'http://localhost:8001';

async function ollamaGenerate(
  prompt: string,
  opts: { system?: string; json?: boolean; temperature?: number } = {}
): Promise<string> {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      prompt,
      ...(opts.system ? { system: opts.system } : {}),
      ...(opts.json ? { format: 'json' } : {}),
      stream: false,
      keep_alive: '30m', // keep the model loaded in RAM to avoid cold-start delays
      options: { temperature: opts.temperature ?? 0.3 },
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text().catch(() => '')}`);
  const data = (await res.json()) as { response?: string };
  return (data.response || '').trim();
}

async function ollamaChat(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  temperature = 0.4
): Promise<string> {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, messages, stream: false, keep_alive: '30m', options: { temperature } }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}`);
  const data = (await res.json()) as { message?: { content?: string } };
  return (data.message?.content || '').trim();
}

const stripFences = (text: string): string =>
  text.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/i, '').trim();

export function parseAIError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('ECONNREFUSED') || msg.toLowerCase().includes('fetch failed') || msg.includes('11434'))
    return 'Local AI (Ollama) is not reachable. Make sure Ollama is running (ollama serve).';
  if (msg.toLowerCase().includes('model') && msg.toLowerCase().includes('not found'))
    return `Ollama model "${OLLAMA_MODEL}" not found. Run: ollama pull ${OLLAMA_MODEL}`;
  return `AI error: ${msg}`;
}

// ── Intent: Lead / Report / General ─────────────────────────────────────────
// Clear sales / pre-sales signals. Small models often mislabel a short pricing
// question as GENERAL, so if the text obviously shows buying interest we treat it
// as a LEAD — but never override a REPORT (a bug/complaint that happens to mention
// "plan" or "cost" is still a report).
const LEAD_KEYWORDS =
  /\b(pric(?:e|ing)|quote|quotation|demo|trial|purchase|\bbuy\b|how\s+much|\bcost\b|\bplans?\b|subscri(?:be|ption)|pre-?sales|get\s+started|sign\s+up|interested\s+in|enquir|inquir)\b/i;

// Primary path: your OWN local classifier (no API key, no rate limit).
// Falls back to the local LLM if that service is down, then to GENERAL.
export async function classifyIntent(subject: string, body: string): Promise<TicketType> {
  let result: TicketType | null = null;

  try {
    const res = await fetch(`${CLASSIFIER_URL}/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject, body }),
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = (await res.json()) as { intent?: string };
      const t = (data.intent || '').toUpperCase();
      if (t === 'LEAD' || t === 'REPORT' || t === 'GENERAL') result = t as TicketType;
    }
  } catch {
    // local classifier unavailable — fall through to the LLM
  }

  if (!result) {
    try {
      result = await classifyIntentLLM(subject, body);
    } catch {
      result = 'GENERAL';
    }
  }

  // Deterministic safety net: an obvious sales/pricing enquiry is a LEAD even if the
  // model labelled it GENERAL (e.g. "what is your yearly plan").
  if (result === 'GENERAL' && LEAD_KEYWORDS.test(`${subject} ${body}`)) result = 'LEAD';

  return result;
}

async function classifyIntentLLM(subject: string, body: string): Promise<TicketType> {
  const text = await ollamaGenerate(
    `Classify the sender's intent into exactly one of: LEAD, REPORT, GENERAL.
- LEAD: sales/business interest — wants to buy, pricing, quote, demo request, product enquiry, partnership.
- REPORT: an existing user reporting a problem — bug, error, complaint, technical issue, refund/billing.
- GENERAL: greetings, how-to, general info, or anything that does not clearly fit LEAD or REPORT.

Subject: ${subject}
Body: ${body}

Respond with ONLY one word: LEAD, REPORT, or GENERAL.`,
    { temperature: 0 }
  );
  const t = text.toUpperCase();
  if (t.includes('LEAD')) return 'LEAD';
  if (t.includes('REPORT')) return 'REPORT';
  return 'GENERAL';
}

// ── Category ─────────────────────────────────────────────────────────────────
export async function classifyTicket(subject: string, body: string): Promise<TicketCategory> {
  const text = (await ollamaGenerate(
    `Classify this support ticket into exactly one of these categories: GENERAL_QUESTION, TECHNICAL_QUESTION, REFUND_REQUEST.

Subject: ${subject}
Body: ${body}

Respond with ONLY the category name, nothing else.`,
    { temperature: 0 }
  )).toUpperCase();

  if (text.includes('REFUND')) return 'REFUND_REQUEST';
  if (text.includes('TECHNICAL')) return 'TECHNICAL_QUESTION';
  return 'GENERAL_QUESTION';
}

// ── Priority ─────────────────────────────────────────────────────────────────
export async function scorePriority(
  subject: string,
  body: string,
  category: TicketCategory
): Promise<TicketPriority> {
  const text = (await ollamaGenerate(
    `You are a support triage system. Score the priority of this ticket as exactly one of: LOW, MEDIUM, HIGH, URGENT.

Guidelines:
- URGENT: legal threats, security breach, chargeback dispute, complete inability to access the product, or extreme frustration
- HIGH: billing errors (double charge, wrong amount), refund requests, account locked, business-critical issue
- MEDIUM: general technical issues, feature questions, moderate frustration
- LOW: general inquiries, how-to questions, calm tone, no time pressure

Category context: ${category.replace(/_/g, ' ')}
Subject: ${subject}
Body: ${body}

Respond with ONLY the priority level, nothing else.`,
    { temperature: 0 }
  )).toUpperCase();

  if (text.includes('URGENT')) return 'URGENT';
  if (text.includes('HIGH')) return 'HIGH';
  if (text.includes('LOW')) return 'LOW';
  return 'MEDIUM';
}

// ── Summary ──────────────────────────────────────────────────────────────────
export async function summarizeTicket(subject: string, body: string): Promise<string> {
  return ollamaGenerate(
    `Summarize this support ticket in 2-3 concise sentences. Focus on the core issue and what the customer needs.

Subject: ${subject}
Body: ${body}

Write only the summary, no preamble.`
  );
}

// ── Auto-resolve from knowledge base ─────────────────────────────────────────
export type AutoResolveResult =
  | { status: 'resolved'; reply: string }
  | { status: 'escalate'; reason: string }
  | { status: 'unresolved' };

// Lightweight retrieval: pull only the few most relevant KB Q&A entries for a query.
// Small local models are far more accurate with a short, focused context than with
// the entire knowledge base dumped in.
const KB_STOP = new Set([
  'the', 'a', 'an', 'to', 'how', 'do', 'i', 'my', 'is', 'it', 'and', 'or', 'for', 'of',
  'in', 'on', 'can', 'you', 'your', 'me', 'with', 'get', 'not', 'am', 'are', 'this', 'that', 'if',
]);

function retrieveKB(query: string, kb: string, topK = 4): string {
  const parts = kb.split(/\n(?=###\s)/g).map((s) => s.trim()).filter(Boolean);
  const qWords = new Set(
    (query.toLowerCase().match(/[a-z]+/g) || []).filter((w) => w.length > 2 && !KB_STOP.has(w))
  );
  const scored = parts.map((p) => {
    const pw = p.toLowerCase().match(/[a-z]+/g) || [];
    let score = 0;
    for (const w of pw) if (qWords.has(w)) score++;
    return { p, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score > 0).slice(0, topK).map((s) => s.p);
  return (top.length ? top : parts.slice(0, topK)).join('\n\n');
}

export async function autoResolveFromKB(
  subject: string,
  body: string,
  knowledgeBase: string,
  priorConversation?: string
): Promise<AutoResolveResult> {
  const relevant = retrieveKB(`${subject} ${body} ${priorConversation || ''}`, knowledgeBase, 4);

  // When this is a follow-up (the customer already got one reply and came back),
  // the earlier suggestion clearly didn't work — so we must NOT repeat it. Either
  // give a genuinely different KB-based fix, or escalate to a human agent.
  const followUpBlock = priorConversation
    ? `

CONVERSATION SO FAR (oldest first):
${priorConversation}

IMPORTANT — this is a FOLLOW-UP. The customer has already received the advice above and it did NOT solve their problem.
- Do NOT repeat any suggestion already given in the conversation.
- Only respond RESOLVE if the knowledge base has a CLEARLY DIFFERENT, more specific fix that has not been tried yet.
- Otherwise respond ESCALATE (reason: "AI's first suggestion did not resolve the issue") so a human agent can take over.`
    : '';

  const text = stripFences(await ollamaGenerate(
    `You are a support agent. Using ONLY the knowledge base entries below, answer the customer.

KNOWLEDGE BASE (most relevant entries):
${relevant}

TICKET SUBJECT: ${subject}
TICKET BODY: ${body}${followUpBlock}

Rules:
- Detect the language of the ticket and respond in the same language.
- If a relevant entry answers the ticket, respond RESOLVE with a warm, helpful, professional reply based on it. Write the reply in plain text only (no HTML tags, no markdown).
- Respond ESCALATE only for legal threats, refunds outside 30 days, chargeback disputes, account-security issues${priorConversation ? ', or when your earlier suggestion has already failed' : ''}.
- Respond UNRESOLVED only if nothing in the entries relates to the ticket.

Respond in this exact JSON format (no markdown, no code fences):
{"decision":"RESOLVE","reply":"<reply text here>"}
or
{"decision":"ESCALATE","reason":"<short reason>"}
or
{"decision":"UNRESOLVED"}`,
    { json: true }
  ));

  try {
    const parsed = JSON.parse(text);
    if (parsed.decision === 'RESOLVE' && parsed.reply)
      return { status: 'resolved', reply: String(parsed.reply).replace(/<[^>]+>/g, '').trim() };
    if (parsed.decision === 'ESCALATE' && parsed.reason) return { status: 'escalate', reason: parsed.reason };
    return { status: 'unresolved' };
  } catch {
    return { status: 'unresolved' };
  }
}

// ── Language detection + translation ─────────────────────────────────────────
export interface LanguageDetectionResult {
  language: string;
  languageName: string;
  translatedSubject?: string;
  translatedBody?: string;
}

export async function detectAndTranslate(
  subject: string,
  body: string
): Promise<LanguageDetectionResult> {
  const text = stripFences(await ollamaGenerate(
    `Detect the language of this support ticket. If it is NOT English, translate the subject and body to English.

Subject: ${subject}
Body: ${body}

Respond in this exact JSON format (no markdown, no code fences):
If already English:
{"language":"en","languageName":"English"}

If non-English:
{"language":"<ISO 639-1 code>","languageName":"<English name of language>","translatedSubject":"<English translation>","translatedBody":"<English translation>"}`,
    { json: true }
  ));

  try {
    const parsed = JSON.parse(text);
    if (parsed.language && parsed.languageName) return parsed as LanguageDetectionResult;
  } catch { /* fall through */ }

  return { language: 'en', languageName: 'English' };
}

// ── Bug analysis (Sentry crashes) ────────────────────────────────────────────
export interface BugAnalysisResult {
  rootCause: string;
  likelyCause: string;
  confidence: number;
  suggestedFix: string;
}

export async function analyzeBug(
  errorTitle: string,
  stepsText: string
): Promise<BugAnalysisResult> {
  const text = stripFences(await ollamaGenerate(
    `You are a senior software engineer analyzing a bug report.

Error: ${errorTitle}

Steps leading to the error:
${stepsText}

Respond in this exact JSON format (no markdown, no code fences):
{
  "rootCause": "<1 sentence: what caused this error technically>",
  "likelyCause": "<1 sentence: what the user did that triggered it>",
  "confidence": <number 0-100>,
  "suggestedFix": "<1 sentence: how to fix it>"
}`,
    { json: true }
  ));

  try {
    const parsed = JSON.parse(text);
    if (parsed.rootCause && parsed.likelyCause && parsed.suggestedFix) {
      return {
        rootCause: parsed.rootCause,
        likelyCause: parsed.likelyCause,
        confidence: Number(parsed.confidence) || 80,
        suggestedFix: parsed.suggestedFix,
      };
    }
  } catch { /* fall through */ }

  return {
    rootCause: 'Could not analyze automatically.',
    likelyCause: 'Unknown trigger.',
    confidence: 0,
    suggestedFix: 'Review the error and steps manually.',
  };
}

// ── Spam / genuineness filters ───────────────────────────────────────────────
// Strong support signals — if any of these appear, it's a genuine request and we
// always create a ticket (deterministic, no reliance on the model missing it when
// the request is wrapped in casual small-talk).
const SUPPORT_KEYWORDS =
  /\b(password|log\s?-?in|sign\s?-?in|log\s?out|account|reset|unlock|locked|otp|verif|refund|billing|invoice|payment|charged|subscription|renew|cancel|error|bug|crash|glitch|not\s+working|doesn'?t\s+work|can'?t|cannot|unable|broken|failed|failure|not\s+able|issue|problem|help\s+with|support|complaint|feature\s+request|pric(?:e|ing)|plan|plans|quote|quotation|demo|trial|buy|purchase|cost|upgrade|enquir|inquir|interested|subscribe|sales)\b/i;

export async function isGenuineSupportEmail(subject: string, body: string, fromEmail: string): Promise<boolean> {
  const combined = `${subject} ${body}`;
  // Fast path: any clear support signal → always create a ticket
  if (SUPPORT_KEYWORDS.test(combined)) return true;

  const text = await ollamaGenerate(
    `You are a support inbox filter. Decide if this email contains a genuine customer support request that deserves a ticket.

From: ${fromEmail}
Subject: ${subject}
Body (first 500 chars): ${body.slice(0, 500)}

Answer only YES or NO.

Answer YES if the email contains ANY genuine customer need, INCLUDING BOTH:
- a support request — a question or problem about an account, login, password, product, billing, refund, bug, or feature; OR
- a sales / pre-sales enquiry — interest in pricing, plans, quotes, a demo, a trial, or buying/subscribing to the product (e.g. "what is your yearly plan", "how much does it cost", "I'd like a demo").
Answer YES even if it is short or mixed with casual greetings or small talk.

Answer NO only if the email has NO support or sales request at all, i.e. it is purely: casual chit-chat, newsletters, marketing/promotions the SENDER is pushing, automated notifications, receipts, spam, phishing, or out-of-office replies.`,
    { temperature: 0 }
  );
  return text.toUpperCase().startsWith('YES');
}

export async function isSupportQuery(message: string): Promise<boolean> {
  // Fast path: any clear support signal → treat as a genuine query
  if (SUPPORT_KEYWORDS.test(message)) return true;

  const text = await ollamaGenerate(
    `Does this message contain a genuine customer support OR sales enquiry? Answer only YES or NO.

Message: "${message}"

Answer YES if it either:
- asks about or reports a problem with an account, login, password, product, billing, refund, bug, or feature; OR
- is a sales / pre-sales enquiry — pricing, plans, a quote, a demo, a trial, or interest in buying/subscribing (e.g. "what is your yearly plan", "how much does it cost").
Answer YES even if it is short or mixed with greetings or small talk.
Answer NO only if it is purely casual greetings, random chit-chat, personal conversation, emojis only, gibberish, or a test message with no support or sales request.`,
    { temperature: 0 }
  );
  return text.toUpperCase().includes('YES');
}

// ── Ganga chatbot ────────────────────────────────────────────────────────────
export async function chatWithGanga(
  message: string,
  history: Array<{ role: 'user' | 'model'; parts: string }>,
  kbContext: string
): Promise<string> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    {
      role: 'system',
      content: `You are Ganga, a friendly and helpful support assistant for SahaYak AI.
Answer questions ONLY based on the knowledge base provided below.
If the knowledge base does not contain a relevant answer, politely say you don't have that information and suggest the user submit a support ticket.
Be warm, concise, and helpful. Use simple language.

KNOWLEDGE BASE:
${kbContext}`,
    },
    ...history.map((h) => ({
      role: (h.role === 'model' ? 'assistant' : 'user') as 'assistant' | 'user',
      content: h.parts,
    })),
    { role: 'user', content: message },
  ];

  return ollamaChat(messages);
}

// ── Suggested reply for agents ───────────────────────────────────────────────
export async function suggestReply(
  subject: string,
  body: string,
  category: TicketCategory,
  knowledgeBase: Array<{ title: string; content: string }>
): Promise<string> {
  const kbContext =
    knowledgeBase.length > 0
      ? knowledgeBase.map((k) => `### ${k.title}\n${k.content}`).join('\n\n')
      : 'No relevant knowledge base articles found.';

  return ollamaGenerate(
    `You are a helpful support agent. Write a professional, friendly reply to this support ticket.
Detect the language of the ticket and respond in the same language.
Use the knowledge base articles below to provide accurate information.
Do not invent information not present in the knowledge base.
Be empathetic, concise, and solution-focused.

Category: ${category.replace(/_/g, ' ')}

Ticket Subject: ${subject}
Ticket Body: ${body}

Knowledge Base:
${kbContext}

Write only the reply email body (no subject line, no "From/To" headers). Start with a greeting.`,
    { temperature: 0.5 }
  );
}

// ── Email image attachment analysis (local vision model via Ollama) ──────────
// Reads an image a customer attached to a support email and returns a short plain-text
// description of what it shows (error screens, messages, the problem visible, etc.)
// so it can be folded into the ticket body — the AI classification, auto-resolve and
// human agents then all "see" what was in the picture.
export async function describeEmailImage(
  base64: string,
  senderName: string,
  _mimeType = 'image/jpeg'
): Promise<string> {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_VISION_MODEL,
      prompt: `You are a customer support agent. A user named "${senderName}" attached this image to a support email. Look carefully at the image and describe, in 2-4 sentences, exactly what it shows: any error messages (quote them verbatim), the screen or feature involved, and the problem that is visible. Write plain text only — no markdown, no preamble.`,
      images: [base64],
      stream: false,
      keep_alive: 0, // unload the heavy vision model right after — frees ~5 GB RAM (attachments are rare)
      options: { temperature: 0.2 },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Ollama vision ${res.status}: ${await res.text().catch(() => '')}`);
  const data = (await res.json()) as { response?: string };
  return (data.response || '').trim();
}

// ── WhatsApp image analysis (local vision model via Ollama) ──────────────────
export interface ImageAnalysisResult {
  subject: string;
  body: string;
  whatsappReply: string;
}

export async function analyzeWhatsAppImage(
  imageUrl: string,
  senderName: string,
  _mimeType = 'image/jpeg'
): Promise<ImageAnalysisResult> {
  const response = await fetch(imageUrl);
  if (!response.ok) throw new Error(`Failed to download image: ${response.status}`);
  const base64 = Buffer.from(await response.arrayBuffer()).toString('base64');
  return analyzeWhatsAppImageBase64(base64, senderName);
}

// Ask the vision model ONLY to describe the image(s) in plain text — the one thing it's
// reliably good at. (Making llava emit a complex multi-field JSON in one shot is flaky:
// it drops fields like `whatsappReply`, which forced a generic fallback.)
// Accepts multiple images: WhatsApp albums arrive as several photos of ONE issue, so we
// pass them all to the model at once and ask for a single combined description.
async function describeImagesBase64(images: string[], senderName: string): Promise<string> {
  const many = images.length > 1;
  const prompt = many
    ? `A user named "${senderName}" sent these ${images.length} images, which all relate to the SAME issue. Look at ALL of them together and describe, in 4-6 sentences, what they COLLECTIVELY show: any error or text messages (quote them verbatim), the app/screen/feature involved, and the single overall problem. Treat them as one issue, not separate ones. Plain text only — no markdown, no preamble.`
    : `A user named "${senderName}" sent this image to a support chat. Look carefully and describe, in 3-5 sentences, exactly what it shows: any error or text messages (quote them verbatim), the app/screen/feature involved, and the problem that is visible. Plain text only — no markdown, no preamble.`;
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_VISION_MODEL,
      prompt,
      images,
      stream: false,
      keep_alive: 0, // unload the heavy vision model right after — frees ~5 GB RAM (images are rare)
      options: { temperature: 0.2 },
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`Ollama vision ${res.status}: ${await res.text().catch(() => '')}`);
  const data = (await res.json()) as { response?: string };
  return (data.response || '').trim();
}

// Same as analyzeWhatsAppImage but takes the image bytes directly as base64 — used by
// the Baileys client, which downloads WhatsApp media into a Buffer (no public URL).
// Accepts a single base64 OR an array (a multi-photo album for ONE issue) so a burst of
// photos produces ONE combined understanding, ONE ticket, and ONE reply.
//
// Two-step so ANY photo gets an understanding-based reply (not a canned one, and not
// limited to the knowledge base): (1) vision model describes the image(s); (2) the text
// model — which follows JSON instructions far more reliably — turns that description
// into a subject, a structured ticket body, and a friendly WhatsApp reply.
export async function analyzeWhatsAppImageBase64(
  input: string | string[],
  senderName: string,
  captionText?: string
): Promise<ImageAnalysisResult> {
  const images = Array.isArray(input) ? input : [input];
  const count = images.length;

  let description = '';
  try {
    description = await describeImagesBase64(images, senderName);
  } catch (err) {
    // Vision model unreachable — still return a result so the customer gets a reply.
    console.error('[AI] image describe failed:', err instanceof Error ? err.message : err);
    return {
      subject: count > 1 ? `Image support request (${count} photos)` : 'Image support request',
      body: `## Issue from Image\n\nUser: ${senderName}\n\n(Could not analyze the image${count > 1 ? 's' : ''} automatically — vision model unavailable. Please review manually.)`,
      whatsappReply: `Hi ${senderName}! We received your image${count > 1 ? 's' : ''} and our team will review it shortly. 🙏`,
    };
  }

  const captionBlock = captionText ? `\n\nThe customer also wrote: "${captionText}"` : '';
  const imagesNote = count > 1
    ? `The customer sent ${count} images of the SAME issue; the description below already combines all of them. Write ONE reply for the whole issue.`
    : '';

  // Structure the visual description with the text model.
  try {
    const text = stripFences(await ollamaGenerate(
      `A customer named "${senderName}" sent ${count > 1 ? `${count} images` : 'an image'} to support. ${imagesNote} Here is what ${count > 1 ? 'they' : 'it'} show(s):

"${description}"${captionBlock}

Reply to the customer based on what is in the image${count > 1 ? 's' : ''}. Respond ONLY with JSON in exactly this shape (no markdown, no code fences):
{"subject":"<short 1-line title of the issue>","body":"<2-4 sentences: what is visible, the likely cause, and a fix — plain text>","whatsappReply":"<warm, helpful WhatsApp reply to ${senderName} that explains what you can see and gives a concrete next step or fix, max 3-4 lines>"}`,
      { json: true, temperature: 0.4 }
    ));
    const parsed = JSON.parse(text);
    if (parsed.subject && parsed.whatsappReply) {
      return {
        subject: String(parsed.subject),
        body: String(parsed.body || description),
        whatsappReply: String(parsed.whatsappReply),
      };
    }
  } catch { /* fall through to a description-based reply */ }

  // Structuring failed — still reply with what we actually saw in the image(s).
  const shortDesc = description.length > 400 ? description.slice(0, 400) + '…' : description;
  return {
    subject: (description.split(/[.!?]/)[0] || 'Image support request').slice(0, 77),
    body: `## Issue from Image${count > 1 ? 's' : ''}\n\nUser: ${senderName}\n\n**What is visible:** ${description}`,
    whatsappReply: `Hi ${senderName}! 👋 From your image${count > 1 ? 's' : ''} I can see: ${shortDesc}\n\nCould you share a bit more detail so we can help you resolve it? 🙏`,
  };
}
