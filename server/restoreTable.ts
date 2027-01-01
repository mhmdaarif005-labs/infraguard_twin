export interface RestoreTarget {
  transaction<T>(fn: () => T): any;
  prepare(sql: string): { run(...params: unknown[]): unknown };
}

export function restoreSnapshotPayload(
  target: RestoreTarget,
  snapshot: Record<string, unknown[]>,
  localTables: Set<string>
): { restored: string[]; failed: { table: string; error: string }[] } {
  const restored: string[] = [];
  const failed: { table: string; error: string }[] = [];

  for (const [table, rows] of Object.entries(snapshot)) {
    if (!localTables.has(table) || !Array.isArray(rows) || rows.length === 0) continue;

    const columns = Object.keys(rows[0] as Record<string, unknown>).filter((column) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(column)
    );
    const localColumns = new Set(
          (target as any).prepare(`PRAGMA table_info(${table})`).all().map((column: any) => column.name)
        );
        if (rows.some((row) => Object.keys(row as Record<string, unknown>).some((key) => !localColumns.has(key)))) {
          failed.push({ table, error: 'row contains columns not present in the local table' });
          console.error(`[durable-db] restore failed for table ${table}: row contains unknown columns`);
          continue;
        }
    if (!columns.length) continue;

    try {
      target.transaction(() => {
        const quotedColumns = columns.map((column) => '"' + column + '"').join(', ');
        const placeholders = columns.map(() => '?').join(', ');
        const insert = target.prepare(
          'INSERT OR REPLACE INTO "' + table + '" (' + quotedColumns + ') VALUES (' + placeholders + ')'
        );
        for (const item of rows as Record<string, unknown>[]) {
          insert.run(...columns.map((column) => item[column] ?? null));
        }
      })();
      restored.push(table);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed.push({ table, error: message });
      console.error('[durable-db] restore failed for table ' + table + ':', message);
    }
  }

  return { restored, failed };
}