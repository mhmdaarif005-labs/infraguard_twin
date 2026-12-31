import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let server: http.Server;
let base = '';
let sent: { auth: string | undefined; raw: string }[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ access_token: 'tok123', expires_in: 3600 }));
      }
      if (req.url === '/send') {
        sent.push({ auth: req.headers.authorization, raw: JSON.parse(body).raw });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'msg-1' }));
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.GMAIL_TOKEN_URL = `${base}/token`;
  process.env.GMAIL_SEND_URL = `${base}/send`;
  process.env.GMAIL_CLIENT_ID = 'cid';
  process.env.GMAIL_CLIENT_SECRET = 'csecret';
  process.env.GMAIL_REFRESH_TOKEN = 'rtoken';
  process.env.MAIL_FROM = 'sender@example.com';
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
});

after(() => {
  server.close();
});

test('Gmail API transport sends over HTTPS with a refreshed token and attachment', async () => {
  const { sendSharedMailerMessage, isSharedMailerConfigured, getMailerStatus } = await import('../server/mailer.ts');
  assert.equal(isSharedMailerConfigured(), true);
  assert.equal(getMailerStatus().transport, 'gmail-api');

  const res = await sendSharedMailerMessage({
    to: 'handler@example.com',
    subject: '[CRITICAL ALARM] ALT-1 — test',
    html: '<p>hi</p>',
    text: 'hi',
    attachments: [{ filename: 'ALT-1-incident.json', contentType: 'application/json', content: '{"alert_id":"ALT-1"}' }],
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.messageId, 'msg-1');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].auth, 'Bearer tok123');

  const mime = Buffer.from(sent[0].raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.match(mime, /To: handler@example\.com/);
  assert.match(mime, /Reply-To: /);
  assert.match(mime, /multipart\/mixed/);
  assert.match(mime, /filename="ALT-1-incident\.json"/);
  const marker = 'Content-Transfer-Encoding: base64\r\n\r\n';
  const start = mime.indexOf(marker) + marker.length;
  const end = mime.indexOf('\r\n--', start);
  assert.equal(Buffer.from(mime.slice(start, end).replace(/\r\n/g, ''), 'base64').toString('utf8'), '{"alert_id":"ALT-1"}');
});
