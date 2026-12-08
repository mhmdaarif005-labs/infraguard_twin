import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Mail,
  MessageSquare,
  Radio,
  RefreshCw,
  Usb,
  Wifi,
} from 'lucide-react';
import { webSerialAdapter } from '../lib/webSerialEsp32';
import { useTwinStore } from '../store/twinStore';
import { RoutingSettings } from '../types/infraguard';

export interface ConnectionStatusSnapshot {
  checked_at: string;
  sse_clients: number;
  sqlite: {
    ok: boolean;
    wal_enabled: boolean;
    rows_total: number;
    sync_files: number;
    last_synced_at: string;
  };
  mqtt: {
    connected: boolean;
    broker_url: string;
    topic: string;
    last_message_at: string | null;
    last_error: string | null;
  };
  telegram: {
    token_configured: boolean;
    chat_id_set: boolean;
    dry_run: boolean;
  };
  whatsapp: {
    webhook_configured: boolean;
    webhook_policy_safe: boolean;
    target_set: boolean;
    dry_run: boolean;
  };
  gemini: {
    configured: boolean;
    fallback_active: boolean;
  };
  webhook_secret_required: boolean;
}

interface ConnectionHealthMatrixProps {
  settings: RoutingSettings;
  gmailConnected?: boolean;
  mqttBrokerUrl?: string;
  mqttTopic?: string;
  onSignInGmail?: () => Promise<unknown>;
  onSendRealtimeEmail?: () => Promise<void>;
  onOrganizeAndSync?: () => Promise<void>;
  compact?: boolean;
}

type ChannelTestKey = 'sync_root' | 'nodered_loopback' | 'mqtt' | 'telegram' | 'whatsapp';

export const ConnectionHealthMatrix: React.FC<ConnectionHealthMatrixProps> = ({
  settings,
  gmailConnected = false,
  mqttBrokerUrl,
  mqttTopic,
  onSignInGmail,
  onSendRealtimeEmail,
  onOrganizeAndSync,
  compact = false,
}) => {
  const [snapshot, setSnapshot] = useState<ConnectionStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; detail: string }>>({});

  const serialConnected = useTwinStore((s) => s.serialConnected);
  const serialLogsCount = useTwinStore((s) => s.serialLogs.length);
  const webSerialSupported = webSerialAdapter.isSupported();

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/connections/status');
      if (res.ok) {
        const data: ConnectionStatusSnapshot = await res.json();
        setSnapshot(data);
      }
    } catch {
      // ignore transient poll error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus, settings.mqtt_broker_url, settings.mqtt_topic, settings.dry_run, settings.telegram_chat_id, settings.whatsapp_target]);

  const runChannelTest = async (channel: ChannelTestKey) => {
    setTestingKey(channel);
    try {
      const body: Record<string, string> = { channel };
      if (channel === 'mqtt') {
        body.mqtt_broker_url = mqttBrokerUrl ?? settings.mqtt_broker_url ?? '';
        body.mqtt_topic = mqttTopic ?? settings.mqtt_topic ?? 'infraguard/sensors';
      }
      const res = await fetch('/api/connections/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      setFeedback((prev) => ({
        ...prev,
        [channel]: {
          ok: Boolean(data.ok),
          detail: data.detail || data.error || (res.ok ? 'Connection check completed.' : `Failed (HTTP ${res.status})`),
        },
      }));
      if (channel === 'sync_root' && onOrganizeAndSync) {
        await onOrganizeAndSync().catch(() => {});
      }
      await refreshStatus();
    } catch (err: any) {
      setFeedback((prev) => ({
        ...prev,
        [channel]: { ok: false, detail: err?.message || 'Connection test error.' },
      }));
    } finally {
      setTestingKey(null);
    }
  };

  const renderBadge = (state: 'LIVE' | 'READY' | 'STANDBY' | 'FALLBACK') => {
    const cls =
      state === 'LIVE'
        ? 'text-emerald-600 dark:text-emerald-400'
        : state === 'READY'
        ? 'text-sky-600 dark:text-sky-400'
        : state === 'FALLBACK'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-slate-500 dark:text-slate-400';
    return <span className={`text-[11px] font-mono font-semibold whitespace-nowrap ${cls}`}>{state}</span>;
  };

  const items = [
    {
      key: 'sync_root' as const,
      title: 'SQLite WAL + Sync Root',
      icon: Database,
      state: snapshot?.sqlite.ok ? ('LIVE' as const) : ('STANDBY' as const),
      meta: snapshot
        ? `${snapshot.sqlite.rows_total} DB rows · ${snapshot.sqlite.sync_files} files in infraguard_data/`
        : 'Checking SQLite WAL & sync folder...',
      actionLabel: 'Verify & Resync',
      onTest: () => runChannelTest('sync_root'),
    },
    {
      key: 'nodered_loopback' as const,
      title: 'Node-RED / Webhook Loopback',
      icon: Cpu,
      state: snapshot?.webhook_secret_required ? ('READY' as const) : ('LIVE' as const),
      meta: snapshot?.webhook_secret_required
        ? 'Signed secret required on /api/ingest/* · Loopback verified internally'
        : 'Open ingest on /api/ingest/nodered & /api/ingest/esp32',
      actionLabel: 'Run Loopback Packet',
      onTest: () => runChannelTest('nodered_loopback'),
    },
    {
      key: 'mqtt' as const,
      title: 'MQTT Broker Bridge',
      icon: Radio,
      state: snapshot?.mqtt.connected ? ('LIVE' as const) : settings.mqtt_broker_url ? ('READY' as const) : ('STANDBY' as const),
      meta: snapshot?.mqtt.last_error
        ? snapshot.mqtt.last_error
        : snapshot?.mqtt.broker_url
        ? `${snapshot.mqtt.broker_url} (${snapshot.mqtt.topic})`
        : 'Set mqtt:// / wss:// broker URL to subscribe',
      actionLabel: 'Test MQTT',
      onTest: () => runChannelTest('mqtt'),
    },
    {
      key: 'gmail' as const,
      title: 'Gmail OAuth Dispatch',
      icon: Mail,
      state: gmailConnected ? ('LIVE' as const) : ('STANDBY' as const),
      meta: gmailConnected
        ? `Authorized token ready -> ${settings.gmail_recipients.filter(Boolean).join(', ') || 'configured recipients'}`
        : 'Sign in with Google to authorize live Gmail delivery',
      actionLabel: gmailConnected ? 'Send Test Mail' : 'Authorize Gmail',
      onTest: async () => {
        if (!gmailConnected && onSignInGmail) {
          await onSignInGmail();
        } else if (onSendRealtimeEmail) {
          await onSendRealtimeEmail();
        }
      },
    },
    {
      key: 'telegram' as const,
      title: 'Telegram & WhatsApp Relay',
      icon: MessageSquare,
      state:
        snapshot?.telegram.token_configured || snapshot?.whatsapp.webhook_configured
          ? ('LIVE' as const)
          : settings.dry_run
          ? ('FALLBACK' as const)
          : ('STANDBY' as const),
      meta: `DRY_RUN ${settings.dry_run ? 'ON' : 'OFF'} · TG ${
        snapshot?.telegram.token_configured ? 'token set' : 'local log'
      } · WA ${snapshot?.whatsapp.webhook_configured ? 'webhook set' : 'local log'}`,
      actionLabel: 'Test Telegram',
      onTest: () => runChannelTest('telegram'),
    },
    {
      key: 'serial' as const,
      title: 'ESP32 USB Web Serial',
      icon: Usb,
      state: serialConnected ? ('LIVE' as const) : webSerialSupported ? ('READY' as const) : ('STANDBY' as const),
      meta: serialConnected
        ? `Streaming 115200 baud (${serialLogsCount} buffered frames)`
        : webSerialSupported
        ? 'Browser Web Serial API supported — connect ESP32 in Hardware'
        : 'Requires Chromium/Edge on localhost or HTTPS',
      actionLabel: 'Test WhatsApp',
      onTest: () => runChannelTest('whatsapp'),
    },
  ];

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-sky-600 shrink-0" />
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Connection Health Matrix &amp; Safe Channel Testers
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
            {snapshot
              ? `SSE Streams: ${snapshot.sse_clients} · Gemini AI: ${
                  snapshot.gemini.configured ? 'Live Key' : 'Deterministic Fallback'
                } · Checked ${new Date(snapshot.checked_at).toLocaleTimeString()}`
              : 'Polling connection status...'}
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={refreshStatus}
          className="flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-2 lg:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-3'} gap-3`}>
        {items.map((item) => {
          const Icon = item.icon;
          const fb = feedback[item.key] || (item.key === 'serial' ? feedback['whatsapp'] : undefined);
          const isTesting = testingKey === item.key || (item.key === 'serial' && testingKey === 'whatsapp');
          return (
            <div
              key={item.key}
              className="min-w-0 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 flex flex-col justify-between gap-2.5"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    <Icon className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                    <span className="truncate">{item.title}</span>
                  </span>
                  {renderBadge(item.state)}
                </div>
                <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400 break-words leading-snug">
                  {item.meta}
                </p>
              </div>

              <div className="space-y-1.5">
                {((item.key !== 'gmail') || onSignInGmail || onSendRealtimeEmail) && (
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={item.onTest}
                    className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    {isTesting ? 'Running Check...' : item.actionLabel}
                  </button>
                )}
                {fb && (
                  <div
                    className={`flex items-start gap-1 text-[11px] leading-snug ${
                      fb.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    <CheckCircle2 className="w-3 h-3 shrink-0 mt-0.5" />
                    <span className="break-words">{fb.detail}</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
