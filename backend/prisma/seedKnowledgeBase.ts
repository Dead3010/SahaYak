/**
 * One-time importer: parse the bundled knowledge-base markdown file into the
 * KnowledgeBase table so the DB becomes the single source of truth. Each "### Q:"
 * entry becomes one row; the enclosing "## Section" heading decides its category.
 *
 * Run:  npm run db:seed:kb
 * Idempotent-ish: skips if the table already has entries (delete them first to re-import).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function categoryFor(section: string): string {
  const s = section.toLowerCase();
  if (s.includes('refund') || s.includes('billing') || s.includes('subscription')) return 'REFUND_REQUEST';
  if (
    s.includes('account') || s.includes('login') || s.includes('dashboard') || s.includes('ticket') ||
    s.includes('ai features') || s.includes('email') || s.includes('technical')
  ) return 'TECHNICAL_QUESTION';
  return 'GENERAL_QUESTION';
}

async function main() {
  const existing = await prisma.knowledgeBase.count();
  if (existing > 0) {
    console.log(`KnowledgeBase already has ${existing} entries — skipping. Delete them first to re-import.`);
    return;
  }

  const md = readFileSync(join(__dirname, '../src/services/knowledge-base (2).md'), 'utf-8');
  const lines = md.split('\n');

  const entries: Array<{ title: string; content: string; category: string }> = [];
  let currentSection = 'General';
  let cur: { title: string; body: string[] } | null = null;

  const flush = () => {
    if (cur) {
      const content = cur.body.join('\n').replace(/-{5,}/g, '').trim();
      if (content) entries.push({ title: cur.title, content, category: categoryFor(currentSection) });
    }
    cur = null;
  };

  for (const line of lines) {
    const sec = line.match(/^##\s+(.*)/);       // "## 1. Account & Login Issues"
    const q = line.match(/^###\s+(?:Q:\s*)?(.*)/); // "### Q: I forgot my password..."
    if (sec) { flush(); currentSection = sec[1].trim(); continue; }
    if (q) { flush(); cur = { title: q[1].trim(), body: [] }; continue; }
    if (cur) cur.body.push(line);
  }
  flush();

  if (entries.length === 0) {
    console.log('No entries parsed from the markdown file.');
    return;
  }

  await prisma.knowledgeBase.createMany({ data: entries });
  const byCat = entries.reduce<Record<string, number>>((m, e) => ((m[e.category] = (m[e.category] || 0) + 1), m), {});
  console.log(`Seeded ${entries.length} knowledge base entries:`, byCat);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
