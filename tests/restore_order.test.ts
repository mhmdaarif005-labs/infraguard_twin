import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db.ts';
import { ensurePlatformSchema } from '../server/platform/store.ts';

// Regression test for the restore failure:
//   "[durable-db] hydrate failed: table users has no column named role"
// A saved snapshot contains users.role. Restoring it only works when the
// platform schema (which adds that column) has already been created.
test('platform schema adds users.role before a restore can use it', () => {
  ensurePlatformSchema();
  const cols = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
  assert.ok(cols.includes('role'), 'users.role must exist after ensurePlatformSchema()');
  // Idempotent: running again must not fail.
  ensurePlatformSchema();
});
