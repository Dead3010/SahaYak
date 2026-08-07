// ─────────────────────────────────────────────────────────────────────────────
// Single source of truth for the knowledge base.
// Previously the KB was split-brained: auto-resolve read a markdown file while
// Ganga + suggest-reply read the DB. Everything now goes through here → the DB,
// with the bundled markdown file kept only as a fallback until the DB is seeded.
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync } from 'fs';
import { join } from 'path';
import { TicketCategory } from '@prisma/client';
import { prisma } from '../lib/prisma';

function fileKb(): string {
  try {
    return readFileSync(join(__dirname, 'knowledge-base (2).md'), 'utf-8');
  } catch {
    return '';
  }
}

// All KB entries as one markdown string ("### title\ncontent"), the shape
// retrieveKB / the LLM prompts expect. Falls back to the markdown file when the
// DB has no entries yet (fresh install before seeding).
export async function getKbMarkdown(): Promise<string> {
  const entries = await prisma.knowledgeBase.findMany({ orderBy: { createdAt: 'asc' } });
  if (entries.length > 0) {
    return entries.map((e) => `### ${e.title}\n${e.content}`).join('\n\n');
  }
  return fileKb() || 'No knowledge base available.';
}

// Entries for the agent "Suggest Reply" tool. Prefer the ticket's category, but
// fall back to all entries so the agent always gets some context to work with.
export async function getKbEntries(
  category?: TicketCategory
): Promise<Array<{ title: string; content: string }>> {
  if (category) {
    const scoped = await prisma.knowledgeBase.findMany({
      where: { category },
      orderBy: { createdAt: 'asc' },
    });
    if (scoped.length > 0) return scoped.map((e) => ({ title: e.title, content: e.content }));
  }
  const all = await prisma.knowledgeBase.findMany({ orderBy: { createdAt: 'asc' } });
  return all.map((e) => ({ title: e.title, content: e.content }));
}
