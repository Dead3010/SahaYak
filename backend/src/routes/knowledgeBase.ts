import { Router, Response } from 'express';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth';
import { prisma } from '../lib/prisma';

const router = Router();

// List — any logged-in user (agents read the KB via Suggest Reply / to check answers)
router.get('/', authenticate, async (_req: AuthRequest, res: Response) => {
  const entries = await prisma.knowledgeBase.findMany({ orderBy: { updatedAt: 'desc' } });
  res.json({ entries });
});

// Create / update / delete — admin only
router.post('/', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { title, content, category } = req.body;
  if (!title?.trim() || !content?.trim()) {
    res.status(400).json({ error: 'title and content are required' });
    return;
  }
  const entry = await prisma.knowledgeBase.create({
    data: { title: title.trim(), content: content.trim(), category: category || 'GENERAL_QUESTION' },
  });
  res.json({ entry });
});

router.patch('/:id', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { title, content, category } = req.body;
  const data: Record<string, string> = {};
  if (title !== undefined) data.title = String(title).trim();
  if (content !== undefined) data.content = String(content).trim();
  if (category !== undefined) data.category = category;
  try {
    const entry = await prisma.knowledgeBase.update({ where: { id: req.params.id as string }, data });
    res.json({ entry });
  } catch {
    res.status(404).json({ error: 'Entry not found' });
  }
});

router.delete('/:id', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await prisma.knowledgeBase.delete({ where: { id: req.params.id as string } });
    res.json({ message: 'Deleted' });
  } catch {
    res.status(404).json({ error: 'Entry not found' });
  }
});

export default router;
