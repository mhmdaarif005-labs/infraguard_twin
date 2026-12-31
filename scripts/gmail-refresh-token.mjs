// One-time helper: obtain a Gmail refresh token for InfraGuard's Gmail API sender.
//
// Run this on YOUR computer, not on the server:
//   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... node scripts/gmail-refresh-token.mjs
//
// It prints a Google sign-in link. Sign in with the sender account, approve
// "Send email on your behalf", and the refresh token is printed in this terminal.
// Put it in Render's Environment as GMAIL_REFRESH_TOKEN. Nothing is saved to disk.
//
// Create the OAuth client in Google Cloud as a "Desktop app" so no redirect URI
// needs configuring. Enable the Gmail API for that project.

import http from 'node:http';

const clientId = (process.env.GMAIL_CLIENT_ID || '').trim();
const clientSecret = (process.env.GMAIL_CLIENT_SECRET || '').trim();
const PORT = Number(process.env.PORT || 8787);
const REDIRECT = `http://127.0.0.1:${PORT}/oauth2callback`;
const SCOPE = 'https://www.googleapis.com/auth/gmail.send';

if (!clientId || !clientSecret) {
  console.error('Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in your shell first.');
  process.exit(1);
}

const authUrl =
  'https://accounts.google.com/o/oauth2/v2/auth?' +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
  }).toString();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', REDIRECT);
  if (url.pathname !== '/oauth2callback') {
    res.writeHead(404).end();
    return;
  }
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  if (error || !code) {
    res.writeHead(400, { 'Content-Type': 'text/plain' }).end(`Sign-in cancelled or failed: ${error || 'no code'}`);
    console.error(`Sign-in cancelled or failed: ${error || 'no code'}`);
    server.close();
    return;
  }
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT,
        grant_type: 'authorization_code',
      }),
    });
    const json = await tokenRes.json();
    if (!tokenRes.ok || !json.refresh_token) {
      res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Token exchange failed. See the terminal.');
      console.error('Token exchange failed:', json.error || tokenRes.status, json.error_description || '');
      console.error('If no refresh_token was returned, revoke the app under myaccount.google.com/permissions and run again.');
    } else {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Done. You can close this tab and return to the terminal.');
      console.log('\nGMAIL_REFRESH_TOKEN (copy into Render Environment, do not share):\n');
      console.log(json.refresh_token);
      console.log('\nAlso set MAIL_FROM to the exact Gmail address you just signed in with.');
    }
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Token exchange error. See the terminal.');
    console.error('Token exchange error:', err?.message || err);
  }
  server.close();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Open this link in your browser and sign in with the sender account:\n');
  console.log(authUrl);
  console.log(`\nWaiting for Google to redirect to ${REDIRECT} ...`);
});
