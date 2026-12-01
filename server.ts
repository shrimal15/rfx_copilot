import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getResponseExtractionStatus,
  startResponseExtractionJob,
  StepError,
} from './server/extractJob.ts';
import { narrateAnalystResults, planAnalystQuestion } from './server/analystService.ts';
import { copilotTurn } from './server/copilotService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  app.use(express.json({ limit: '25mb' }));

  // All /api routes are registered before Vite / SPA static fallback
  app.get('/api/health', (_req, res) => {
    try {
      res.json({
        ok: true,
        service: 'rfx-copilot',
        geminiReady: Boolean(process.env.GEMINI_API_KEY),
        model: 'gemini-4-hydrogen',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Health check failed.',
        step: 'health',
      });
    }
  });

  app.post('/api/extract', async (req, res) => {
    try {
      const body = req.body as { responseId?: unknown } | undefined;
      const responseId =
        typeof body?.responseId === 'string' ? body.responseId.trim() : '';

      if (!responseId) {
        res.status(400).json({
          error: 'Invalid extraction request: "responseId" string is required.',
          step: 'validate_request',
        });
        return;
      }

      const result = await startResponseExtractionJob(responseId);
      res.status(result.alreadyRunning ? 200 : 202).json(result);
    } catch (err) {
      if (err instanceof StepError) {
        res.status(err.status).json({
          error: err.message,
          step: err.step,
        });
        return;
      }
      const status =
        err &&
        typeof err === 'object' &&
        'status' in err &&
        typeof (err as { status?: unknown }).status === 'number'
          ? (err as { status: number }).status
          : 500;
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unexpected error starting AI extraction.',
        step: 'extract_handler',
      });
    }
  });

  app.get('/api/extract/status/:responseId', async (req, res) => {
    try {
      const responseId = String(req.params.responseId || '').trim();
      if (!responseId) {
        res.status(400).json({
          error: 'Missing responseId parameter.',
          step: 'validate_request',
        });
        return;
      }
      const statusPayload = await getResponseExtractionStatus(responseId);
      res.json(statusPayload);
    } catch (err) {
      if (err instanceof StepError) {
        res.status(err.status).json({
          error: err.message,
          step: err.step,
        });
        return;
      }
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to read extraction status.',
        step: 'status_lookup',
      });
    }
  });

  // Analyst: Gemini plans which deterministic operations to run (no maths)...
  app.post('/api/analyst/plan', async (req, res) => {
    try {
      const body = req.body as { question?: unknown; history?: unknown; context?: unknown } | undefined;
      const question = typeof body?.question === 'string' ? body.question.trim() : '';
      if (!question || !body?.context) {
        res.status(400).json({ error: 'question and context are required', step: 'validate_request' });
        return;
      }
      const history = Array.isArray(body.history) ? (body.history as Array<{ role: 'user' | 'assistant'; text: string }>) : [];
      const result = await planAnalystQuestion({ question, history, context: body.context as never });
      res.json(result);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      res.status(typeof status === 'number' && status >= 400 && status < 600 ? status : 500).json({
        error: err instanceof Error ? err.message : 'Analyst planning failed.',
        step: 'analyst_plan',
      });
    }
  });

  // ...and then writes the answer around the computed results (it may only quote those numbers)
  app.post('/api/analyst/narrate', async (req, res) => {
    try {
      const body = req.body as { question?: unknown; results?: unknown; rfxId?: unknown; buyerName?: unknown } | undefined;
      const question = typeof body?.question === 'string' ? body.question.trim() : '';
      if (!question || !body?.results) {
        res.status(400).json({ error: 'question and results are required', step: 'validate_request' });
        return;
      }
      const result = await narrateAnalystResults({
        question,
        results: body.results,
        rfxId: typeof body.rfxId === 'string' ? body.rfxId : '',
        buyerName: typeof body.buyerName === 'string' ? body.buyerName : '',
      });
      res.json(result);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      res.status(typeof status === 'number' && status >= 400 && status < 600 ? status : 500).json({
        error: err instanceof Error ? err.message : 'Analyst narration failed.',
        step: 'analyst_narrate',
      });
    }
  });

  // RFx co-pilot: updates the draft RFx and asks clarifying questions
  app.post('/api/copilot/turn', async (req, res) => {
    try {
      const body = req.body as { messages?: unknown; draft?: unknown; readinessIssues?: unknown } | undefined;
      const messages = Array.isArray(body?.messages) ? (body!.messages as Array<{ role: 'user' | 'assistant'; text: string }>) : [];
      if (messages.length === 0) {
        res.status(400).json({ error: 'messages are required', step: 'validate_request' });
        return;
      }
      const result = await copilotTurn({
        messages,
        draft: (body?.draft as never) || null,
        readinessIssues: Array.isArray(body?.readinessIssues) ? (body!.readinessIssues as string[]) : [],
      });
      res.json(result);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      res.status(typeof status === 'number' && status >= 400 && status < 600 ? status : 500).json({
        error: err instanceof Error ? err.message : 'Co-pilot failed.',
        step: 'copilot_turn',
      });
    }
  });

  // Catch-all for unknown /api routes so they never fall through to SPA HTML
  app.use('/api', (req, res) => {
    res.status(404).json({
      error: `API route not found: ${req.method} ${req.originalUrl}`,
      step: 'api_not_found',
    });
  });

  // Global JSON error handler for /api & Express parser errors (SyntaxError, PayloadTooLargeError, etc.)
  app.use(
    (err: unknown, req: Request, res: Response, next: NextFunction): void => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const anyErr = err as {
        status?: number;
        statusCode?: number;
        type?: string;
        message?: string;
      };
      const status =
        typeof anyErr?.status === 'number'
          ? anyErr.status
          : typeof anyErr?.statusCode === 'number'
            ? anyErr.statusCode
            : 500;
      const step =
        anyErr?.type === 'entity.too.large'
          ? 'payload_too_large'
          : anyErr?.type === 'entity.parse.failed'
            ? 'json_parse'
            : 'server_middleware';
      const message =
        anyErr?.message || 'Unexpected server error handling request.';

      if (req.originalUrl.startsWith('/api') || status >= 400) {
        res.status(status >= 400 && status < 600 ? status : 500).json({
          error: message,
          step,
        });
        return;
      }
      next(err);
    }
  );

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).json({
          error: 'Production build not found. Run npm run build.',
          step: 'static_fallback',
        });
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`RFx Copilot server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start RFx Copilot server:', err);
  process.exit(1);
});
