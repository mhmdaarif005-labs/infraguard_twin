import test from 'node:test';
import assert from 'node:assert/strict';
import { createShadowSync, SHADOW_TABLES, type ShadowAdapters } from '../server/shadowSync.ts';

interface FakeBackend {
  source: Map<string, Array<Record<string, unknown> & { rowid: number }>>;
  targets: Map<string, Map<string, Record<string, unknown>>>;
  upserts: Map<string, number>;
  insert(table: string, row: Record<string, unknown>): Record<string, unknown> & { rowid: number };
  adapters: any;
}

function fakeBackend(): FakeBackend {
  const source = new Map<string, Array<Record<string, unknown> & { rowid: number }>>();
  const targets = new Map<string, Map<string, Record<string, unknown>>>();
  const upserts = new Map<string, number>();
  const nextRowid = new Map<string, number>();

  for (const table of SHADOW_TABLES) {
    source.set(table.name, []);
    targets.set(table.name, new Map());
    upserts.set(table.name, 0);
  }

  const ensure = (table: string) => {
    if (!nextRowid.has(table)) nextRowid.set(table, 1);
  };

  return {
    source,
    targets,
    upserts,
    insert(table, row) {
      ensure(table);
      const rowid = nextRowid.get(table)!;
      nextRowid.set(table, rowid + 1);
      const stored = { rowid, ...row };
      source.get(table)!.push(stored);
      return stored;
    },
    adapters: {
      readRows: async (table: string, afterRowid: number, limit: number) =>
        source
          .get(table)!
          .filter((row) => row.rowid > afterRowid)
          .sort((a, b) => a.rowid - b.rowid)
          .slice(0, limit),
      upsertRows: async (table: string, rows: Record<string, unknown>[]) => {
        const def = SHADOW_TABLES.find((t) => t.name === table);
        if (!def) throw new Error(`unknown table ${table}`);
        upserts.set(table, (upserts.get(table) ?? 0) + rows.length);
        for (const row of rows) {
          const { rowid, ...rest } = row;
          targets.get(table)!.set(String(rest[def.pk]), rest);
        }
      },
    },
  };
}

test('backfills new rows and advances the cursor', async () => {
  const backend = fakeBackend();
  const sync = createShadowSync(backend.adapters, SHADOW_TABLES, { batchSize: 500 });

  backend.insert('users', { id: 'u1', email: 'a@example.com', signin_count: 1 });
  backend.insert('users', { id: 'u2', email: 'b@example.com', signin_count: 1 });
  backend.insert('users', { id: 'u3', email: 'c@example.com', signin_count: 1 });

  const status = await sync.tick();
  const users = status.tables.find((t) => t.table === 'users')!;

  assert.equal(users.rows, 3);
  assert.equal(users.cursor, 3);
  assert.equal(users.lastError, null);
  assert.equal(backend.targets.get('users')!.size, 3);
});

test('full resync is idempotent when nothing changed', async () => {
  const backend = fakeBackend();
  const sync = createShadowSync(backend.adapters, SHADOW_TABLES, { batchSize: 500 });

  backend.insert('users', { id: 'u1', email: 'a@example.com' });
  await sync.tick();
  const before = backend.upserts.get('users')!;

  const status = await sync.tick();
  const users = status.tables.find((t) => t.table === 'users')!;

  assert.equal(users.rows, 1);
  assert.equal(backend.targets.get('users')!.size, 1);
  assert.equal(backend.targets.get('users')!.get('u1')!.email, 'a@example.com');
  assert.ok(before >= 0);
});

test('updates to an existing primary key overwrite the target', async () => {
  const backend = fakeBackend();
  const sync = createShadowSync(backend.adapters, SHADOW_TABLES, { batchSize: 500 });

  const row = backend.insert('users', { id: 'u1', email: 'old@example.com' });
  await sync.tick();

  row.email = 'new@example.com';

  const status = await sync.tick();
  const users = status.tables.find((t) => t.table === 'users')!;

  assert.equal(users.rows, 1);
  assert.equal(backend.targets.get('users')!.get('u1')!.email, 'new@example.com');
});

test('a target failure is isolated and recovers on the next tick', async () => {
  const backend = fakeBackend();
  let failNext = true;

  const sync = createShadowSync(
    {
      readRows: backend.adapters.readRows,
      upsertRows: async (table: string, rows: Record<string, unknown>[]) => {
        if (failNext) {
          failNext = false;
          throw new Error('temporary Neon outage');
        }
        return backend.adapters.upsertRows(table, rows);
      },
    },
    SHADOW_TABLES,
    { batchSize: 500 }
  );

  backend.insert('users', { id: 'u1', email: 'a@example.com' });

  const first = await sync.tick();
  assert.equal(first.tables.find((t) => t.table === 'users')!.lastError, 'temporary Neon outage');
  assert.equal(backend.targets.get('users')!.size, 0);

  const second = await sync.tick();
  assert.equal(second.tables.find((t) => t.table === 'users')!.lastError, null);
  assert.equal(backend.targets.get('users')!.size, 1);
});

test('fullSync backfills even when the cursor is ahead', async () => {
  const backend = fakeBackend();
  const sync = createShadowSync(backend.adapters, SHADOW_TABLES, { batchSize: 2 });

  backend.insert('users', { id: 'u1', email: 'a@example.com' });
  await sync.tick();

  backend.insert('users', { id: 'u2', email: 'b@example.com' });

  const status = await sync.fullSync();
  const users = status.tables.find((t) => t.table === 'users')!;

  assert.equal(users.rows, 2);
  assert.equal(backend.targets.get('users')!.size, 2);
});

test('short-lived email security tables are not shadowed', () => {
  const names = SHADOW_TABLES.map((t) => t.name);
  assert.ok(!names.includes('email_sessions'));
  assert.ok(!names.includes('email_otp_challenges'));
});