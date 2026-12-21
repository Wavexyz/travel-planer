import { readFile } from "node:fs/promises";

export async function database({ DATABASE_URL, DATA_DIR = ".trip-data", NODE_ENV }) {
  let db;
  if (DATABASE_URL) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: DATABASE_URL, max: 10, connectionTimeoutMillis: 5000 });
    pool.on("error", err => console.error("PostgreSQL connection failed", err.code));
    db = {
      query: (sql, args) => pool.query(sql, args),
      close: () => pool.end(),
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn(client);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      },
    };
  } else {
    if (NODE_ENV === "production") throw new Error("Set DATABASE_URL for production.");
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite(DATA_DIR);
  }
  const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await db.transaction(async tx => {
    for (const sql of schema.split(";")) if (sql.trim()) await tx.query(sql);
  });
  return db;
}

export async function one(db, sql, args = []) {
  return (await db.query(sql, args)).rows[0];
}

export function fail(status, message, reason) {
  throw Object.assign(new Error(message), { status, reason });
}

export async function limit(db, key, max, seconds = 60) {
  const result = await one(db, `
    INSERT INTO request_limits AS r VALUES ($1, 1, now() + $2 * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN r.expires <= now() THEN 1 ELSE r.count + 1 END,
      expires = CASE WHEN r.expires <= now() THEN excluded.expires ELSE r.expires END
    RETURNING count`, [key, seconds]);
  if (result.count > max) fail(429, "Too many requests. Try again later.");
}
