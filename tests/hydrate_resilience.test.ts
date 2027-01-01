import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { restoreSnapshotPayload } from '../server/restoreTable.ts';

test('restores the tables it can and skips the one it cannot', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE good (id INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE bad (id INTEGER PRIMARY KEY, value TEXT);
  `);

  const snapshot = {
    good: [{ id: 1, value: 'keep' }],
    bad: [{ id: 1, value: 'drop', unexpected_column: 'x' }],
  };

  const result = restoreSnapshotPayload(db as any, snapshot, new Set(['good', 'bad']));

  assert.deepEqual(result.restored, ['good']);
  assert.deepEqual(result.failed.map((f) => f.table), ['bad']);
  assert.equal((db.prepare('SELECT value FROM good WHERE id = 1').get() as any).value, 'keep');
  assert.equal((db.prepare('SELECT count(*) AS c FROM bad').get() as any).c, 0);

  db.close();
});

test('a snapshot with no restorable tables reports restored=false', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE only (id INTEGER PRIMARY KEY, value TEXT)');

  const result = restoreSnapshotPayload(
    db as any,
    { only: [{ id: 1, value: 'ok', extra: 1 }] },
    new Set(['only'])
  );

  assert.equal(result.restored.length, 0);
  assert.equal(result.failed.length, 1);
  db.close();
});