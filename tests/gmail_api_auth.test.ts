import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let server: http.Server;

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid_grant' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.GMAIL_TOKEN_URL = `${base}/token`;
  process.env.GMAIL_SEND_URL = `${base}/send`;
  process.env.GMAIL_CLIENT_ID = 'cid';
  process.env.GMAIL_CLIENT_SECRET = 'csecret';
  process.env.GMAIL_REFRESH_TOKEN = 'revoked';
  process.env.MAIL_FROM = 'sender@example.com';
});

after(() => server.close());

test('revoked refresh token is reported as an auth error with a clear fix', async () => {
  const { sendSharedMailerMessage } = await import('../server/mailer.ts');
  const res = await sendSharedMailerMessage({ to: 'h@example.com', subject: 's', html: 'h', text: 't' });
  assert.equal(res.ok, false);
  assert.equal(res.authError, true);
  assert.match(res.error || '', /invalid_grant/);
  assert.match(res.error || '', /GMAIL_REFRESH_TOKEN/);
});
