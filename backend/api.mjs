import cities from "city-timezones";
import { auth } from "./auth.mjs";
import { database, fail, limit, one } from "./database.mjs";
import { inference } from "./inference.mjs";
import "../assets/planner.js";

async function json(req, max) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") fail(415, "Send JSON.");
  if (+req.headers["content-length"] > max) fail(413, "Request too large.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, "Request too large.");
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  fail(400, "Invalid JSON.");
}

async function saveTrip(db, owner, id, body, deleting) {
  const { revision, operation } = body;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision > 2147483646 ||
      typeof operation !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operation)) fail(400, "Invalid trip revision.");
  let document = null;
  if (!deleting) {
    if (body.trip?.id !== id) fail(400, "Trip ID mismatch.");
    try {
      document = Planner.imported(body.trip, id);
      if (Number.isFinite(Date.parse(body.trip.createdAt))) document.createdAt = new Date(body.trip.createdAt).toISOString();
      document.updatedAt = new Date().toISOString();
    } catch { fail(422, "Invalid trip. Check dates, places and activity times."); }
  }
  return db.transaction(async tx => {
    // Serialize creation and enforce the storage allowance per owner.
    await one(tx, "SELECT id FROM accounts WHERE id=$1 FOR UPDATE", [owner]);
    const prev = await one(tx, "SELECT revision, operation, document IS NULL AS deleted FROM trips WHERE owner=$1 AND id=$2", [owner, id]);
    if (prev?.operation === operation) return { revision: prev.revision };
    if (prev?.deleted || revision !== (prev?.revision || 0) || (!prev && deleting)) fail(409, "This trip changed on another device.", "conflict");
    if (!prev) {
      const { count } = await one(tx, "SELECT count(*) FROM trips WHERE owner=$1 AND document IS NOT NULL", [owner]);
      if (+count >= 100) fail(409, "The account already has 100 trips.");
    }
    return one(tx, `INSERT INTO trips (owner,id,operation,document) VALUES ($1,$2,$3,$4)
      ON CONFLICT (owner,id) DO UPDATE SET revision=trips.revision+1, document=excluded.document,
      operation=excluded.operation, updated_at=now() RETURNING revision`, [owner, id, operation, document && JSON.stringify(document)]);
  });
}

export async function createApi(env = process.env) {
  const origin = env.APP_ORIGIN && new URL(env.APP_ORIGIN).origin;
  if (env.NODE_ENV === "production" && !origin?.startsWith("https://")) throw new Error("Set HTTPS APP_ORIGIN for production.");
  const tiles = env.MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  if (!tiles.startsWith("https://")) throw new Error("Use HTTPS for MAP_TILE_URL.");
  const mapConfig = {
    tiles, attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>' +
      (env.MAP_ATTRIBUTION ? " · " + env.MAP_ATTRIBUTION.replace(/[<>&]/g, "") : ""),
    centers: [...cities.cityMapping].sort((a, b) => b.pop - a.pop).map(c => [c.city, c.lat, c.lng]),
  };
  const db = await database(env);
  const accounts = auth(db, !!origin?.startsWith("https://"));
  const ai = inference(db, env);
  async function route(req, res, path) {
    const method = req.method;
    const expected = origin || "http://" + req.headers.host;
    if (!origin && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host)) fail(403, "Set APP_ORIGIN for this host.");
    if ((req.headers.origin && req.headers.origin !== expected) || req.headers["sec-fetch-site"] === "cross-site" ||
        req.headers["x-trip-client"] !== "planner") fail(403, "Use the planner on the same origin.");
    if (method === "POST" && ["/api/register", "/api/login"].includes(path)) {
      return accounts.login(req, res, await json(req, 2048), path === "/api/register");
    }
    if (method === "GET" && path === "/api/map") {
      res.setHeader("Cache-Control", "public, max-age=86400");
      return mapConfig;
    }
    const user = await accounts.session(req);
    if (path === "/api/session" && method === "GET") return { user, ai: user && await ai.status(user.id) };
    if (!user || user.id !== req.headers["x-trip-account"]) fail(401, "Session changed. Reload and sign in again.");
    const owner = user.id;
    if (path === "/api/logout" && method === "POST") {
      await accounts.logout(req, res);
      return { ok: true };
    }
    if (path === "/api/ai" && method === "POST") return ai.run(owner, await json(req, 128 * 1024), res);
    if (path === "/api/trips" && method === "GET") {
      const { rows } = await db.query(`SELECT id, revision, updated_at AS "updatedAt", document->'meta'->>'title' AS title,
        document->'meta'->>'emoji' AS emoji, document->'meta'->>'start' AS start, document->'meta'->>'end' AS "end"
        FROM trips WHERE owner=$1 AND document IS NOT NULL ORDER BY updated_at DESC`, [owner]);
      return rows;
    }
    const id = /^\/api\/trips\/([a-zA-Z0-9_-]{1,100})$/.exec(path)?.[1];
    if (id && method === "GET") {
      const row = await one(db, "SELECT document AS trip, revision FROM trips WHERE owner=$1 AND id=$2 AND document IS NOT NULL", [owner, id]);
      if (!row) fail(404, "Trip not found.");
      return row;
    }
    if (id && ["PUT", "DELETE"].includes(method)) {
      await limit(db, "writes:" + owner, 180);
      return saveTrip(db, owner, id, await json(req, 5 * 1024 * 1024 + 1024), method === "DELETE");
    }
    fail(404, "Unknown endpoint.");
  }
  return {
    close: () => db.close(),
    async handle(req, res, path) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      try {
        const result = await route(req, res, path);
        if (!res.writableEnded) res.end(JSON.stringify(result));
      } catch (err) {
        if (res.headersSent) return res.destroy();
        const status = err.status || 500;
        if (!err.status) console.error("API error", err.code || err.name);
        res.writeHead(status);
        res.end(JSON.stringify({ error: { message: err.status ? err.message : "Could not complete that request.", reason: err.reason } }));
      }
    },
  };
}
