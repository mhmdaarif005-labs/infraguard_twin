import { initializeApp, getApps } from 'firebase/app';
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

const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

const provider = new GoogleAuthProvider();
provider.addScope(GMAIL_SEND_SCOPE);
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
    return 'Your Google Workspace domain administrator blocks unverified external Gmail apps. Use a personal @gmail.com account to send or open the alert in your mail client.';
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
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: `${GMAIL_SEND_SCOPE} https://www.googleapis.com/auth/userinfo.email`,
      prompt: 'consent',
      hint: loginHint || undefined,
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        if (!resp.access_token) {
          reject(new Error('Google did not return a Gmail send access token.'));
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
      // Signed in to Firebase, but Google token was omitted -> request via GIS
      const gisToken = await requestGisAccessToken(result.user.email || loginHint);
      cachedAccessToken = gisToken;
      cachedEmail = result.user.email;
      return { user: result.user, email: result.user.email, accessToken: cachedAccessToken };
    } catch (firebaseErr: any) {
      const code = String(firebaseErr?.code || '');
      const msg = String(firebaseErr?.message || '');
      // Do not retry if the user explicitly closed the popup or the browser blocked popups
      if (
        code.includes('popup-closed-by-user') ||
        code.includes('popup-blocked') ||
        code.includes('cancelled-popup-request')
      ) {
        throw new Error(formatReadableAuthError(firebaseErr));
      }
      // Fall back to direct GIS Token Client for domain, storage-partitioning, or handler errors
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
