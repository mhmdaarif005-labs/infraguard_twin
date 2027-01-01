import { db, getPgPool } from './db.ts';
import type { ShadowAdapters, ShadowRow, ShadowTableDef } from './shadowSync.ts';

const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;

export function createShadowAdapters(tables: ShadowTableDef[]): ShadowAdapters {
  const byName = new Map(tables.map((t) => [t.name, t]));

  return {
    async readRows(table, afterRowid, limit) {
      // These tables are ordinary rowid tables. rowid lets the shadow copy
      // pick up new inserts without an extra updated_at column.
      const rows = db
        .prepare(
          `SELECT rowid AS __rowid, * FROM ${quote(table)}
           WHERE rowid > ? ORDER BY rowid LIMIT ?`
        )
        .all(afterRowid, limit) as Array<Record<string, unknown> & { __rowid: number }>;

      return rows.map(({ __rowid, ...rest }) => ({ rowid: Number(__rowid), ...rest }));
    },

    async upsertRows(table, rows) {
      const def = byName.get(table);
      if (!def) throw new Error(`unknown shadow table: ${table}`);

      const pool = getPgPool();
      if (!pool) throw new Error('DATABASE_URL is not configured');

      const updates = def.columns
        .filter((column) => column !== def.pk)
        .map((column) => `${quote(column)} = EXCLUDED.${quote(column)}`)
        .join(', ');

      const sql =
        `INSERT INTO ${quote(table)} (${def.columns.map(quote).join(', ')}) ` +
        `VALUES (${def.columns.map((_, i) => `$${i + 1}`).join(', ')}) ` +
        `ON CONFLICT (${quote(def.pk)}) DO UPDATE SET ${updates}`;

      for (const row of rows) {
        await pool.query(sql, def.columns.map((column) => row[column] ?? null));
      }
    },
  };
}