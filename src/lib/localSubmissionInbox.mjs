import { mkdir, appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Development-only inbox. Static production builds use the configured web app.
export default function localSubmissionInbox() {
  return {
    name: 'local-submission-inbox',
    configureServer(server) {
      server.middlewares.use('/__local/submissions', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const reply = (status, body) => {
          res.statusCode = status;
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST') return reply(405, { ok: false });
        try {
          let body = '';
          req.setEncoding('utf8');
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 130000) return reply(413, { ok: false });
          }
          const data = JSON.parse(body);
          if (data.website_url && String(data.website_url).trim()) {
            return reply(200, { ok: true });
          }
          const name = String(data.name || '').trim();
          const email = String(data.email || '').trim();
          const title = String(data.title || '').trim();
          const genre = String(data.genre || '');
          const writing = String(data.writing || '').trim();
          const bio = String(data.bio || '').trim();
          if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
              email.length > 254 || !title || title.length > 180 ||
              !['Essay', 'Poem', 'Letter', 'Other'].includes(genre) ||
              !writing || writing.length > 20000 || bio.length > 500 || data.consent !== true) {
            return reply(400, { ok: false, error: 'Please check the submission fields.' });
          }
          const dir = resolve('.local-submissions');
          await mkdir(dir, { recursive: true });
          await appendFile(resolve(dir, 'inbox.jsonl'), JSON.stringify({
            receivedAt: new Date().toISOString(), status: 'Pending', name, email, title, genre, writing, bio,
          }) + '\n', 'utf8');
          reply(200, { ok: true });
        } catch {
          reply(500, { ok: false, error: 'Could not save your submission.' });
        }
      });
    },
  };
}
