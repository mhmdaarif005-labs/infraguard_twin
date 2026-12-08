import {
  CheckCircle2,
  FileEdit,
  Inbox,
  Mail,
  MailCheck,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  createGmailDraft,
  fetchGmailProfile,
  GMAIL_SCOPES,
  GmailLabel,
  GmailMessageSummary,
  GmailProfile,
  listGmailLabels,
  listGmailMessages,
  modifyGmailMessageLabels,
  sendGmailDirect,
  trashGmailMessage,
} from '../lib/gmailAuth';

interface GmailWorkspacePanelProps {
  gmailConnected: boolean;
  defaultRecipient: string;
  onSignInGmail: (fullAccess?: boolean) => Promise<{ token?: string | null; error?: string } | void>;
  onNotify?: (msg: string) => void;
}

type PendingMutation =
  | { kind: 'send'; to: string; subject: string; body: string }
  | { kind: 'draft'; to: string; subject: string; body: string }
  | { kind: 'trash'; message: GmailMessageSummary }
  | { kind: 'mark_read'; message: GmailMessageSummary };

export const GmailWorkspacePanel: React.FC<GmailWorkspacePanelProps> = ({
  gmailConnected,
  defaultRecipient,
  onSignInGmail,
  onNotify,
}) => {
  const [profile, setProfile] = useState<GmailProfile | null>(null);
  const [labels, setLabels] = useState<GmailLabel[]>([]);
  const [messages, setMessages] = useState<GmailMessageSummary[]>([]);
  const [selectedLabel, setSelectedLabel] = useState<string>('INBOX');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loadingInbox, setLoadingInbox] = useState(false);
    const [workspaceError, setWorkspaceError] = useState<string | null>(null);
    const [needsFullAccess, setNeedsFullAccess] = useState(false);

  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTo, setComposeTo] = useState(defaultRecipient);
  const [composeSubject, setComposeSubject] = useState('[InfraGuard Ops] Bridge Telemetry Advisory');
  const [composeBody, setComposeBody] = useState(
    'Bridge status summary and inspection dispatch notice from InfraGuard Digital Twin.'
  );

  const [pendingAction, setPendingAction] = useState<PendingMutation | null>(null);
  const [executingAction, setExecutingAction] = useState(false);

  useEffect(() => {
    if (defaultRecipient && !composeTo) {
      setComposeTo(defaultRecipient);
    }
  }, [defaultRecipient, composeTo]);

  const loadMailbox = useCallback(async () => {
    if (!gmailConnected) return;
    setLoadingInbox(true);
    setWorkspaceError(null);
    try {
      const [prof, lbls, msgs] = await Promise.all([
        fetchGmailProfile(),
        listGmailLabels(),
        listGmailMessages({ q: searchQuery, labelId: selectedLabel, maxResults: 8 }),
      ]);
      setProfile(prof);
      setLabels(lbls);
      setMessages(msgs);
    } catch (err: any) {
          const message = err?.message || 'Unable to load Gmail mailbox.';
          setWorkspaceError(message);
          setNeedsFullAccess(/missing permission|insufficient permission|Gmail API 403/i.test(message));
        } finally {
          setLoadingInbox(false);
        }
      }, [gmailConnected, searchQuery, selectedLabel]);

      const handlePanelSignIn = async (fullAccess: boolean) => {
        setWorkspaceError(null);
        try {
          const result = await onSignInGmail(fullAccess);
          if (result && typeof result === 'object' && 'error' in result && (result as { error?: string }).error) {
            setWorkspaceError(String((result as { error: string }).error));
            return;
          }
          await loadMailbox();
        } catch (err: any) {
          setWorkspaceError(err?.message || 'Sign-in failed.');
        }
      };

  useEffect(() => {
    if (gmailConnected) {
      loadMailbox();
    } else {
      setProfile(null);
      setLabels([]);
      setMessages([]);
    }
  }, [gmailConnected, loadMailbox]);

  const executeConfirmedAction = async () => {
    if (!pendingAction) return;
    setExecutingAction(true);
    setWorkspaceError(null);
    try {
      if (pendingAction.kind === 'send') {
        await sendGmailDirect({
          to: pendingAction.to,
          subject: pendingAction.subject,
          body: pendingAction.body,
        });
        onNotify?.(`Email sent via Gmail to ${pendingAction.to}`);
        setComposeOpen(false);
      } else if (pendingAction.kind === 'draft') {
        await createGmailDraft({
          to: pendingAction.to,
          subject: pendingAction.subject,
          body: pendingAction.body,
        });
        onNotify?.(`Draft saved in Gmail for ${pendingAction.to}`);
        setComposeOpen(false);
      } else if (pendingAction.kind === 'trash') {
        await trashGmailMessage(pendingAction.message.id);
        onNotify?.(`Moved message "${pendingAction.message.subject}" to Gmail Trash`);
      } else if (pendingAction.kind === 'mark_read') {
        await modifyGmailMessageLabels(pendingAction.message.id, { removeLabelIds: ['UNREAD'] });
        onNotify?.(`Marked "${pendingAction.message.subject}" as read`);
      }
      setPendingAction(null);
      await loadMailbox();
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Gmail action failed.');
    } finally {
      setExecutingAction(false);
    }
  };

  if (!gmailConnected) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Gmail Workspace Mailbox &amp; Compose
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sign in with Google to inspect bridge alert threads, manage labels, save drafts, or send operational emails with confirmation.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            {GMAIL_SCOPES.length} Gmail API scopes ready
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handlePanelSignIn(true)}
          className="gsi-material-button inline-flex items-center gap-3 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium text-slate-800 dark:text-slate-100 shadow-xs cursor-pointer"
        >
          <span className="w-5 h-5 block shrink-0">
            <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
          </span>
          <span>Sign in with Google</span>
        </button>
      </div>
    );
  }

  const quickLabels = labels.filter((l) =>
    ['INBOX', 'SENT', 'DRAFT', 'IMPORTANT', 'STARRED'].includes(l.id)
  );

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Inbox className="w-4 h-4 text-sky-600" />
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Gmail Workspace Mailbox
            </h2>
          </div>
          <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            {profile
              ? `${profile.emailAddress} · ${profile.messagesTotal.toLocaleString()} messages · ${labels.length} labels`
              : 'Loading Gmail profile...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setComposeOpen((o) => !o)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
          >
            <FileEdit className="w-3.5 h-3.5" />
            {composeOpen ? 'Hide Compose' : 'Compose / Draft'}
          </button>
          <button
            type="button"
            disabled={loadingInbox}
            onClick={loadMailbox}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingInbox ? 'animate-spin' : ''}`} />
            Refresh Inbox
          </button>
        </div>
      </div>

      {workspaceError && (
              <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-300 space-y-2">
                <div>{workspaceError}</div>
                {needsFullAccess && (
                  <button
                    type="button"
                    onClick={() => void handlePanelSignIn(true)}
                    className="rounded-lg border border-rose-300 dark:border-rose-700 px-2.5 py-1.5 font-semibold text-rose-700 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 cursor-pointer"
                  >
                    Grant Gmail Read &amp; Manage Access
                  </button>
                )}
              </div>
            )}

      {composeOpen && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                Recipient Email *
              </label>
              <input
                type="email"
                value={composeTo}
                onChange={(e) => setComposeTo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                Subject *
              </label>
              <input
                type="text"
                value={composeSubject}
                onChange={(e) => setComposeSubject(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Message Body
            </label>
            <textarea
              rows={3}
              value={composeBody}
              onChange={(e) => setComposeBody(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={!composeTo.trim() || !composeSubject.trim()}
              onClick={() =>
                setPendingAction({
                  kind: 'draft',
                  to: composeTo.trim(),
                  subject: composeSubject.trim(),
                  body: composeBody,
                })
              }
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              Save Gmail Draft
            </button>
            <button
              type="button"
              disabled={!composeTo.trim() || !composeSubject.trim()}
              onClick={() =>
                setPendingAction({
                  kind: 'send',
                  to: composeTo.trim(),
                  subject: composeSubject.trim(),
                  body: composeBody,
                })
              }
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              Send Email
            </button>
          </div>
        </div>
      )}

      {/* Search & Label Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 overflow-x-auto max-w-full">
          {(['ALL', ...(quickLabels.length > 0 ? quickLabels.map((l) => l.id) : ['INBOX', 'SENT'])] as const).map(
            (lbl) => (
              <button
                key={lbl}
                type="button"
                onClick={() => setSelectedLabel(lbl)}
                className={`px-2.5 py-1 rounded-md font-mono text-[11px] cursor-pointer whitespace-nowrap ${
                  selectedLabel === lbl
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-semibold shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {lbl}
              </button>
            )
          )}
        </div>
        <div className="flex-1 min-w-[200px] flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadMailbox();
              }}
              placeholder="Search Gmail (e.g. InfraGuard, CRITICAL)..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
          <button
            type="button"
            onClick={loadMailbox}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium cursor-pointer"
          >
            Filter
          </button>
        </div>
      </div>

      {/* Message List */}
      <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
        {messages.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            {loadingInbox ? 'Loading Gmail messages...' : 'No Gmail messages match the active label and search query.'}
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className="p-3.5 flex flex-wrap items-start justify-between gap-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/50"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {msg.unread && (
                    <span className="font-mono text-[10px] font-semibold text-sky-600 dark:text-sky-400">
                      UNREAD
                    </span>
                  )}
                  <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {msg.subject}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {msg.from} · {msg.date}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">{msg.snippet}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {msg.unread && (
                  <button
                    type="button"
                    onClick={() => setPendingAction({ kind: 'mark_read', message: msg })}
                    className="flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <MailCheck className="w-3 h-3" />
                    Mark Read
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPendingAction({ kind: 'trash', message: msg })}
                  className="flex items-center gap-1 px-2.5 py-1 rounded border border-rose-300 dark:border-rose-900 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  Trash
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Mandatory Explicit User Confirmation Modal for All Gmail Mutations */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <div className="flex items-center gap-2">
              {pendingAction.kind === 'trash' ? (
                <Trash2 className="w-4 h-4 text-rose-600" />
              ) : (
                <Mail className="w-4 h-4 text-sky-600" />
              )}
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                {pendingAction.kind === 'send'
                  ? 'Confirm Sending Gmail Message'
                  : pendingAction.kind === 'draft'
                  ? 'Confirm Saving Gmail Draft'
                  : pendingAction.kind === 'mark_read'
                  ? 'Confirm Mark Message as Read'
                  : 'Confirm Move Message to Trash'}
              </h3>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs space-y-1 text-slate-700 dark:text-slate-300">
              {(pendingAction.kind === 'send' || pendingAction.kind === 'draft') ? (
                <>
                  <div>
                    <span className="text-slate-500">To:</span>{' '}
                    <span className="font-mono font-semibold">{pendingAction.to}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Subject:</span>{' '}
                    <span className="font-semibold">{pendingAction.subject}</span>
                  </div>
                  <p className="text-slate-500 dark:text-slate-400 line-clamp-3 pt-1">
                    {pendingAction.body}
                  </p>
                </>
              ) : (
                <>
                  <div>
                    <span className="text-slate-500">Subject:</span>{' '}
                    <span className="font-semibold">{pendingAction.message.subject}</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    From: {pendingAction.message.from}
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={executingAction}
                onClick={() => setPendingAction(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={executingAction}
                onClick={executeConfirmedAction}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  pendingAction.kind === 'trash'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-sky-600 hover:bg-sky-700'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {executingAction
                  ? 'Executing...'
                  : pendingAction.kind === 'trash'
                  ? 'Move to Trash'
                  : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
