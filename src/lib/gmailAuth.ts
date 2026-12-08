import firebaseConfig from '../../firebase-applet-config.json';

/**
 * Gmail session for InfraGuard.
 *
 * Google sign-in is handled directly with Google Identity Services (GIS) instead of
 * Firebase Auth. Firebase Auth requires the app's current domain to be listed in
 * Firebase Console > Authentication > Settings > Authorized domains. A deployed
 * Render domain is easy to forget, and the old code then fell back to a second popup
 * that the browser had already allowed to close. GIS uses the same OAuth client but
 * does not depend on Firebase Auth's domain allow-list.
 *
 * The token lives in memory only (never localStorage/cookie) and is sent as a
 * Bearer token to the Google APIs. Sign-out revokes it at Google.
 */

export interface User {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  emailVerified: boolean;
  providerData: Array<{ providerId: string; email?: string | null }>;
}

const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GMAIL_METADATA_SCOPE = 'https://www.googleapis.com/auth/gmail.metadata';
const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
const GMAIL_LABELS_SCOPE = 'https://www.googleapis.com/auth/gmail.labels';
const USERINFO_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';
const USERINFO_PROFILE_SCOPE = 'https://www.googleapis.com/auth/userinfo.profile';

/** Least-privilege scopes used by the alert dispatch feature (send + identity). */
export const GMAIL_LOGIN_SCOPES = [
  GMAIL_SEND_SCOPE,
  USERINFO_EMAIL_SCOPE,
  USERINFO_PROFILE_SCOPE,
] as const;

/** Additional scopes required by the in-app Gmail workspace panel (read/modify/compose/labels). */
export const GMAIL_WORKSPACE_SCOPES = [
  GMAIL_METADATA_SCOPE,
  GMAIL_MODIFY_SCOPE,
  GMAIL_SEND_SCOPE,
  GMAIL_COMPOSE_SCOPE,
  GMAIL_LABELS_SCOPE,
  USERINFO_EMAIL_SCOPE,
  USERINFO_PROFILE_SCOPE,
] as const;

/** Kept for the UI's "N scopes ready" display. */
export const GMAIL_SCOPES = GMAIL_WORKSPACE_SCOPES;

let currentUser: User | null = null;
let cachedAccessToken: string | null = null;
const authListeners = new Set<(user: User | null, token: string | null) => void>();

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            prompt?: string;
            hint?: string;
            callback: (resp: { access_token?: string; error?: string; error_description?: string }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => { requestAccessToken: (overrideConfig?: { prompt?: string }) => void };
          revoke?: (token: string, callback: (response: any) => void) => void;
        };
      };
    };
  }
}

function emitAuthState(): void {
  for (const listener of authListeners) listener(currentUser, cachedAccessToken);
}

/**
 * Subscribe to the in-memory Gmail session. Kept as a drop-in replacement for the
 * old Firebase onAuthStateChanged wiring used by App.tsx.
 */
export function initGmailAuth(
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthSignedOut?: () => void
) {
  const listener = (user: User | null, token: string | null) => {
    if (user) onAuthSuccess?.(user, token);
    else onAuthSignedOut?.();
  };
  authListeners.add(listener);
  if (currentUser) onAuthSuccess?.(currentUser, cachedAccessToken);
  return () => {
    authListeners.delete(listener);
  };
}

function formatGisError(err: any): string {
  const type = String(err?.type || err?.error || '');
  const raw = String(err?.message || err?.error_description || err || 'Google sign-in failed.');

  if (type.includes('popup_failed_to_open') || type.includes('popup_blocked') || type.includes('popup_blocked_by_user')) {
    return 'Google sign-in popup was blocked. Allow popups for this site, or choose "Open in new tab" and sign in there.';
  }
  if (type.includes('popup_closed')) {
    return 'Google sign-in was cancelled before it finished.';
  }
  if (/has not completed the Google verification process|Access blocked/i.test(raw)) {
    return 'Google is blocking this app: its consent screen is still in Testing mode and this account is not an approved test user. In Google Cloud Console, add this Google account under APIs & Services > OAuth consent screen > Test users, or publish the app. Then sign in again.';
  }
  if (type.includes('access_denied')) {
    return 'Google denied the permission request. Accept the consent screen and try again; make sure this Google account is allowed to use the app.';
  }
  if (type.includes('origin_mismatch')) {
    return `This origin (${window.location.origin}) is not authorized for the Google OAuth client. Add it under Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client > Authorized JavaScript origins.`;
  }
  if (type.includes('invalid_client') || type.includes('invalid_request')) {
    return 'Google sign-in is misconfigured. The app administrator needs to check the OAuth client ID and configuration.';
  }
  if (type.includes('invalid_scope') || type.includes('unauthorized_client')) {
    return 'A requested Google permission is not enabled for this app. Use the send-only sign-in, or ask the administrator to add the Gmail scopes to the OAuth consent screen.';
  }
  return raw;
}

function loadGisScript(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.oauth2) resolve();
      else reject(new Error('Google Identity Services did not initialize. Refresh the page and try again.'));
    };
    script.onerror = () => reject(new Error('Could not load Google Identity Services. Check your connection and try again.'));
    document.head.appendChild(script);
  });
}

/**
 * Opens the Google popup synchronously inside the click handler. Do not add an
 * await before client.requestAccessToken(): a popup opened after the user gesture
 * expires is blocked by the browser.
 */
function requestGisAccessToken(
  loginHint: string | undefined,
  scopes: readonly string[],
  fullAccess: boolean
): Promise<string> {
  const oauth2 = window.google?.accounts?.oauth2;
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;

  if (!oauth2 || !clientId) {
    return Promise.reject(
      new Error('Google sign-in is still loading. Wait a moment and click Sign in with Google again, or refresh the page.')
    );
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: scopes.join(' '),
      prompt: fullAccess ? 'consent' : 'select_account',
      hint: loginHint || undefined,
      callback: (resp) => {
        if (resp.error) {
          finish(() => reject(new Error(formatGisError(resp))));
          return;
        }
        if (!resp.access_token) {
          finish(() => reject(new Error('Google did not return an access token.')));
          return;
        }
        const accessToken = resp.access_token;
        finish(() => resolve(accessToken));
      },
      error_callback: (err) => finish(() => reject(new Error(formatGisError(err)))),
    });

    client.requestAccessToken({ prompt: fullAccess ? 'consent' : 'select_account' });
  });
}

interface GoogleUserinfo {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

async function fetchGoogleUser(token: string): Promise<GoogleUserinfo> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error('Google did not grant the account permissions needed to finish sign-in. Sign in again and approve the permissions.');
    }
    throw new Error(`Could not read your Google profile (HTTP ${res.status}). Please try again.`);
  }
  return (await res.json()) as GoogleUserinfo;
}

function toGmailUser(profile: GoogleUserinfo): User {
  const email = profile.email || null;
  return {
    uid: profile.sub || email || `google-${Date.now()}`,
    email,
    displayName: profile.name || (email ? email.split('@')[0] : 'Google User'),
    photoURL: profile.picture || null,
    emailVerified: Boolean(profile.email_verified),
    providerData: [{ providerId: 'google.com', email }],
  };
}

/**
 * Sign in with Google and return a verified Google profile plus a Gmail access token.
 *
 * `fullAccess: true` requests the scopes needed by the in-app Gmail mailbox panel.
 * The default (dispatch) path only asks for gmail.send + identity, which is the
 * least-privilege option and is much less likely to hit consent-screen scope errors.
 */
export async function signInWithGmail(
  loginHint?: string,
  options: { fullAccess?: boolean } = {}
): Promise<{ user: User; email: string | null; accessToken: string }> {
  const fullAccess = Boolean(options.fullAccess);
  const scopes = fullAccess ? GMAIL_WORKSPACE_SCOPES : GMAIL_LOGIN_SCOPES;
  const token = await requestGisAccessToken(loginHint, scopes, fullAccess);
  const profile = await fetchGoogleUser(token);
  const user = toGmailUser(profile);

  currentUser = user;
  cachedAccessToken = token;
  emitAuthState();

  return { user, email: user.email, accessToken: token };
}

export function getGmailAccessToken(): string | null {
  return cachedAccessToken;
}

export function getCachedGmailEmail(): string | null {
  return currentUser?.email || null;
}

export function clearGmailAccessToken(): void {
  cachedAccessToken = null;
}

export async function signOutGmail(): Promise<void> {
  const token = cachedAccessToken;
  currentUser = null;
  cachedAccessToken = null;
  emitAuthState();

  if (token) {
    const revoke = window.google?.accounts?.oauth2?.revoke;
    if (revoke) {
      try {
        revoke(token, () => {
          /* Revocation is best-effort; local state is already cleared. */
        });
      } catch {
        /* Ignore revocation failures. */
      }
    }
  }
}

// ---------- Gmail Workspace REST API Client Helpers ----------

export interface GmailProfile {
  emailAddress: string;
  messagesTotal: number;
  threadsTotal: number;
}

export interface GmailLabel {
  id: string;
  name: string;
  type?: string;
  messagesTotal?: number;
  messagesUnread?: number;
}

export interface GmailMessageSummary {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  labelIds: string[];
  unread: boolean;
}

function requireToken(): string {
  if (!cachedAccessToken) {
    throw new Error('Gmail session not connected. Please click Sign in with Google.');
  }
  return cachedAccessToken;
}

async function gmailFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = requireToken();
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Gmail API ${res.status}: Session expired or missing permission. Re-sign in with Google.`);
    }
    throw new Error(`Gmail API ${res.status}: ${errText.slice(0, 180) || res.statusText}`);
  }
  if (res.status === 204) return {} as T;
  return res.json();
}

export async function fetchGmailProfile(): Promise<GmailProfile> {
  return gmailFetch<GmailProfile>('/profile');
}

export async function listGmailLabels(): Promise<GmailLabel[]> {
  const data = await gmailFetch<{ labels?: GmailLabel[] }>('/labels');
  return data.labels || [];
}

function getHeader(headers: Array<{ name: string; value: string }> | undefined, key: string): string {
  return headers?.find((h) => h.name.toLowerCase() === key.toLowerCase())?.value || '';
}

export async function listGmailMessages(params?: {
  q?: string;
  labelId?: string;
  maxResults?: number;
}): Promise<GmailMessageSummary[]> {
  const qs = new URLSearchParams();
  qs.set('maxResults', String(params?.maxResults ?? 8));
  if (params?.q?.trim()) qs.set('q', params.q.trim());
  if (params?.labelId && params.labelId !== 'ALL') qs.append('labelIds', params.labelId);

  const list = await gmailFetch<{ messages?: Array<{ id: string; threadId: string }> }>(
    `/messages?${qs.toString()}`
  );
  const refs = list.messages || [];
  if (refs.length === 0) return [];

  const details = await Promise.all(
    refs.map((ref) =>
      gmailFetch<{
        id: string;
        threadId: string;
        snippet?: string;
        labelIds?: string[];
        payload?: { headers?: Array<{ name: string; value: string }> };
      }>(
        `/messages/${encodeURIComponent(ref.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`
      )
    )
  );

  return details.map((d) => {
    const headers = d.payload?.headers;
    const labels = d.labelIds || [];
    return {
      id: d.id,
      threadId: d.threadId,
      subject: getHeader(headers, 'Subject') || '(No Subject)',
      from: getHeader(headers, 'From') || 'Unknown Sender',
      date: getHeader(headers, 'Date') || '',
      snippet: d.snippet || '',
      labelIds: labels,
      unread: labels.includes('UNREAD'),
    };
  });
}

function encodeRfc2822Base64Url(to: string, subject: string, body: string): string {
  const cleanTo = to.replace(/[\r\n]+/g, ' ').trim();
  const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim();
  const raw = [
    `To: ${cleanTo}`,
    `Subject: ${cleanSubject}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    '',
    body,
  ].join('\r\n');

  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sendGmailDirect(input: {
  to: string;
  subject: string;
  body: string;
}): Promise<{ id: string }> {
  const raw = encodeRfc2822Base64Url(input.to, input.subject, input.body);
  return gmailFetch<{ id: string }>('/messages/send', {
    method: 'POST',
    body: JSON.stringify({ raw }),
  });
}

export async function createGmailDraft(input: {
  to: string;
  subject: string;
  body: string;
}): Promise<{ id: string }> {
  const raw = encodeRfc2822Base64Url(input.to, input.subject, input.body);
  return gmailFetch<{ id: string }>('/drafts', {
    method: 'POST',
    body: JSON.stringify({ message: { raw } }),
  });
}

export async function modifyGmailMessageLabels(
  messageId: string,
  payload: { addLabelIds?: string[]; removeLabelIds?: string[] }
): Promise<void> {
  await gmailFetch(`/messages/${encodeURIComponent(messageId)}/modify`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function trashGmailMessage(messageId: string): Promise<void> {
  await gmailFetch(`/messages/${encodeURIComponent(messageId)}/trash`, {
    method: 'POST',
  });
}
