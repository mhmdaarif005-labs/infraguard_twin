import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

export const GMAIL_SCOPES = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
] as const;

const provider = new GoogleAuthProvider();
for (const scope of GMAIL_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({
  prompt: 'consent select_account',
});

let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedEmail: string | null = null;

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
        };
      };
    };
  }
}

export function initGmailAuth(
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthSignedOut?: () => void
) {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      cachedEmail = user.email || cachedEmail;
      if (!isSigningIn && onAuthSuccess) {
        onAuthSuccess(user, cachedAccessToken);
      }
    } else {
      cachedAccessToken = null;
      cachedEmail = null;
      if (onAuthSignedOut) onAuthSignedOut();
    }
  });
}

function formatReadableAuthError(err: any): string {
  const code = String(err?.code || err?.type || '');
  const rawMsg = String(err?.message || err || 'Unknown authentication error');

  if (code.includes('popup-blocked') || code.includes('popup_failed_to_open')) {
    return 'Browser popup was blocked inside the preview frame. Allow popups for this site or open the app URL in a standalone browser tab and retry.';
  }
  if (code.includes('popup-closed-by-user') || code.includes('popup_closed')) {
    return 'Google sign-in popup was closed before completing authorization.';
  }
  if (code.includes('unauthorized-domain')) {
    return `Current domain (${window.location.hostname}) is not authorized in Firebase Auth domains. Trying Google OAuth client directly or open in a supported origin.`;
  }
  if (rawMsg.includes('admin_policy_enforced') || rawMsg.includes('org_internal')) {
    return 'Your Google Workspace domain administrator blocks unverified external Gmail apps. Use a personal @gmail.com account or allow the app in Google Workspace Admin.';
  }
  return rawMsg;
}

async function requestGisAccessToken(loginHint?: string): Promise<string> {
  const oauth2 = window.google?.accounts?.oauth2;
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  if (!oauth2 || !clientId) {
    throw new Error('Google Identity Services OAuth client is not ready yet. Please refresh and try again.');
  }

  return new Promise<string>((resolve, reject) => {
    const scopeStr = [...GMAIL_SCOPES, 'https://www.googleapis.com/auth/userinfo.email'].join(' ');
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: scopeStr,
      prompt: 'consent',
      hint: loginHint || undefined,
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        if (!resp.access_token) {
          reject(new Error('Google did not return a Gmail access token.'));
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(formatReadableAuthError(err)));
      },
    });
    client.requestAccessToken({ prompt: 'consent' });
  });
}

export async function signInWithGisDirect(loginHint?: string): Promise<{
  user: User | null;
  email: string | null;
  accessToken: string;
}> {
  const gisToken = await requestGisAccessToken(loginHint);
  cachedAccessToken = gisToken;
  return {
    user: auth.currentUser,
    email: auth.currentUser?.email || loginHint || null,
    accessToken: gisToken,
  };
}

export async function signInWithGmail(loginHint?: string): Promise<{
  user: User | null;
  email: string | null;
  accessToken: string;
}> {
  isSigningIn = true;
  try {
    try {
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (credential?.accessToken) {
        cachedAccessToken = credential.accessToken;
        cachedEmail = result.user.email;
        return { user: result.user, email: result.user.email, accessToken: cachedAccessToken };
      }
      const gisToken = await requestGisAccessToken(result.user.email || loginHint);
      cachedAccessToken = gisToken;
      cachedEmail = result.user.email;
      return { user: result.user, email: result.user.email, accessToken: cachedAccessToken };
    } catch (firebaseErr: any) {
      const code = String(firebaseErr?.code || '');
      const msg = String(firebaseErr?.message || '');
      if (
        code.includes('popup-closed-by-user') ||
        code.includes('popup-blocked') ||
        code.includes('cancelled-popup-request')
      ) {
        throw new Error(formatReadableAuthError(firebaseErr));
      }
      try {
        const gisToken = await requestGisAccessToken(loginHint);
        cachedAccessToken = gisToken;
        return {
          user: auth.currentUser,
          email: auth.currentUser?.email || loginHint || null,
          accessToken: cachedAccessToken,
        };
      } catch (gisErr: any) {
        throw new Error(
          `${formatReadableAuthError(firebaseErr)} (Fallback: ${gisErr?.message || msg})`
        );
      }
    }
  } finally {
    isSigningIn = false;
  }
}

export function getGmailAccessToken(): string | null {
  return cachedAccessToken;
}

export function getCachedGmailEmail(): string | null {
  return cachedEmail || auth.currentUser?.email || null;
}

export function clearGmailAccessToken(): void {
  cachedAccessToken = null;
}

export async function signOutGmail(): Promise<void> {
  cachedAccessToken = null;
  cachedEmail = null;
  await auth.signOut();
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
