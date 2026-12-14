// Thin async wrapper with a better-sqlite3 style API (db.prepare(sql).get/all/run), backed by
// Cloudflare D1. Usage: const db = wrap(c.env.DB); const row = await db.prepare(sql).get(a, b);

// Running tally of rows written (exposed only when DEBUG_WRITES is set, for local measurement).
export const stats = { rowsWritten: 0, statements: 0 };

export function wrap(D1) {
  return {
    prepare(sql) {
      const stmt = D1.prepare(sql);
      return {
        async get(...params) {
          return stmt.bind(...params).first();
        },
        async all(...params) {
          const res = await stmt.bind(...params).all();
          return res.results || [];
        },
        async run(...params) {
          const res = await stmt.bind(...params).run();
          const meta = res.meta || {};
          stats.statements++; stats.rowsWritten += meta.rows_written || 0;
          return { lastInsertRowid: meta.last_row_id, changes: meta.changes };
        },
        // Unexecuted statement, for D1.batch().
        bind(...params) {
          return stmt.bind(...params);
        }
      };
    },
    // Runs several statements in one round trip, atomically.
    async batch(statements) {
      if (!statements.length) return [];
      return D1.batch(statements);
    }
  };
}

// D1 stores UTC as 'YYYY-MM-DD HH:MM:SS'.
export function parseUtc(value) {
  return value ? Date.parse(String(value).replace(' ', 'T') + 'Z') : 0;
}

export function sqlTime(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}
