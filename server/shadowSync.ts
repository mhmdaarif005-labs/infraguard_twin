export interface ShadowRow {
  rowid: number;
  [key: string]: unknown;
}

export interface ShadowAdapters {
  readRows(table: string, afterRowid: number, limit: number): Promise<ShadowRow[]>;
  upsertRows(table: string, rows: ShadowRow[]): Promise<void>;
}

export interface ShadowTableDef {
  name: string;
  columns: string[];
  pk: string;
  /** How often ticks re-scan the whole table to catch updates/deletes. */
  fullEveryTicks?: number;
}

// Deliberately excludes email_sessions and email_otp_challenges: short-lived
// security tokens, not business data, and not needed for a shadow copy.
export const SHADOW_TABLES: ShadowTableDef[] = [
  {
    name: 'routing_settings',
    pk: 'id',
    columns: [
      'id', 'dry_run', 'gmail_recipients_json', 'escalation_gmail', 'duplicate_test_gmail',
      'telegram_chat_id', 'whatsapp_target', 'dedupe_cooldown_sec', 'sla_critical_minutes',
      'sla_warning_minutes', 'mqtt_broker_url', 'mqtt_topic', 'rain_adc_inverted',
    ],
  },
  {
    name: 'users',
    pk: 'id',
    columns: [
      'id', 'google_sub', 'email', 'display_name', 'photo_url', 'email_verified',
      'provider', 'created_at', 'last_seen_at', 'signin_count',
    ],
  },
  {
    name: 'acknowledgments',
    pk: 'ack_id',
    columns: [
      'ack_id', 'alert_id', 'acknowledged_by', 'action_taken', 'notes', 'channel',
      'acknowledged_at', 'response_seconds',
    ],
  },
  {
    name: 'notification_logs',
    pk: 'delivery_id',
    fullEveryTicks: 20,
    columns: [
      'delivery_id', 'alert_id', 'digest_id', 'profile_mode', 'channel', 'recipient',
      'status', 'attempts', 'last_attempt_at', 'error_message', 'payload_preview', 'mailer',
    ],
  },
  {
    name: 'compliance_reports',
    pk: 'report_id',
    columns: [
      'report_id', 'generated_at', 'period_start', 'period_end', 'source_mode',
      'zone_filter', 'summary_json', 'format', 'certified',
    ],
  },
  {
    name: 'signin_events',
    pk: 'event_id',
    columns: ['event_id', 'user_id', 'email', 'provider', 'signed_in_at'],
  },
  {
    name: 'vehicle_routing_rules',
    pk: 'bridge_id',
    columns: [
      'bridge_id', 'mode', 'reason', 'trigger_source', 'maintenance_mode', 'speed_limit_kmh',
      'allowed_classes_json', 'blocked_classes_json', 'gantry_headline', 'gantry_subline',
      'severity', 'linked_alert_id', 'scenario_id', 'updated_at',
    ],
  },
];

export interface ShadowSyncOptions {
  batchSize?: number;
  logger?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface ShadowTableStatus {
  table: string;
  rows: number;
  cursor: number;
  lastError: string | null;
}

export interface ShadowSyncStatus {
  tables: ShadowTableStatus[];
  lastRunAt: string | null;
}

export function createShadowSync(
  adapters: ShadowAdapters,
  tables: ShadowTableDef[] = SHADOW_TABLES,
  options: ShadowSyncOptions = {}
): {
  tick: () => Promise<ShadowSyncStatus>;
  fullSync: () => Promise<ShadowSyncStatus>;
  getStatus: () => ShadowSyncStatus;
} {
  const batchSize = Math.max(1, options.batchSize ?? 500);
  const log = options.logger ?? (() => {});
  let tickCount = 0;
  const cursors = new Map<string, number>(tables.map((t) => [t.name, 0]));
  const results = new Map<string, ShadowTableStatus>(
    tables.map((t) => [t.name, { table: t.name, rows: 0, cursor: 0, lastError: null }])
  );
  let lastRunAt: string | null = null;

  async function syncTable(def: ShadowTableDef, fullOverride: boolean): Promise<void> {
    const full =
      fullOverride ||
      tickCount % Math.max(1, def.fullEveryTicks ?? 1) === 0;
    let cursor = full ? 0 : cursors.get(def.name) ?? 0;
    let total = 0;

    try {
      for (;;) {
        const rows = await adapters.readRows(def.name, cursor, batchSize);
        if (rows.length === 0) break;

        await adapters.upsertRows(def.name, rows);
        const maxRowid = Math.max(...rows.map((r) => Number(r.rowid)));
        cursor = Math.max(cursor, maxRowid);
        total += rows.length;

        if (rows.length < batchSize) break;
      }

      cursors.set(def.name, cursor);
      results.set(def.name, { table: def.name, rows: total, cursor, lastError: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.set(def.name, { table: def.name, rows: total, cursor, lastError: message });
      log(`shadow sync failed for ${def.name}: ${message}`);
    }
  }

  const getStatus = () => ({ tables: [...results.values()], lastRunAt });

  return {
    async tick() {
      tickCount += 1;
      for (const def of tables) await syncTable(def, false);
      lastRunAt = new Date().toISOString();
      return getStatus();
    },
    async fullSync() {
      for (const def of tables) await syncTable(def, true);
      lastRunAt = new Date().toISOString();
      return getStatus();
    },
    getStatus() {
      return { tables: [...results.values()], lastRunAt };
    },
  };
}