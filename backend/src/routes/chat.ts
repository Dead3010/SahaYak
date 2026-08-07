import { Router, Request, Response } from 'express';
import { chatWithGanga } from '../services/aiService';
import { getKbMarkdown } from '../services/kbService';

const router = Router();

router.post('/', async (req: Request, res: Response) => {
  try {
    const { message, history = [] } = req.body;
    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'message is required' });
      return;
    }

    const kbContext = await getKbMarkdown();

    const reply = await chatWithGanga(message, history, kbContext);
    res.json({ reply });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

export default router;
