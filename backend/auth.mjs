import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { fail, limit, one } from "./database.mjs";

const derive = promisify(scrypt);
const random = () => randomBytes(32).toString("hex");
const hash = s => createHash("sha256").update(s).digest("hex");
const lifetime = 30 * 86400;
let active = 0;
async function passwordKey(password, salt) {
  if (active >= 3) fail(503, "Sign-in is busy. Try again shortly.");
  active++;
  try { return await derive(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }); }
  finally { active--; }
}

export function auth(db, secure) {
  const name = secure ? "__Host-travel" : "travel";
  function cookie(req) {
    const token = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(name + "="));
    return token && hash(token.slice(name.length + 1));
  }
  function set(res, token) {
    res.setHeader("Set-Cookie", name + "=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
      (token ? lifetime : 0) + (secure ? "; Secure" : ""));
  }
  return {
    async session(req) {
      const key = cookie(req);
      if (!key) return null;
      return await one(db, `SELECT id, username FROM sessions JOIN accounts ON accounts.id = sessions.owner
        WHERE digest = $1 AND expires > now()`, [key]) || null;
    },
    async login(req, res, body, register) {
      await limit(db, "auth:" + req.socket.remoteAddress, 30, 60);
      const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
      const { password } = body;
      if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(username)) fail(400, "Use 3–32 letters, numbers, underscores or hyphens for your username.");
      if (typeof password !== "string" || password.length < 12 || password.length > 256) fail(400, "Use a password of 12–256 characters.");
      await limit(db, "login:" + username, 10, 300);
      const account = await one(db, "SELECT * FROM accounts WHERE username = $1", [username]);
      const [salt, expected] = !register && account ? account.password_hash.split(":") : [random()];
      const key = await passwordKey(password, salt);
      if (!register && (!expected || !timingSafeEqual(key, Buffer.from(expected, "hex")))) fail(401, "Incorrect username or password.");
      const id = register ? randomUUID() : account.id;
      const token = random();
      await db.transaction(async tx => {
        if (register) {
          const row = await one(tx, "INSERT INTO accounts VALUES ($1,$2,$3,now()) ON CONFLICT DO NOTHING RETURNING id",
            [id, username, salt + ":" + key.toString("hex")]);
          if (!row) fail(409, "This username is taken.");
        }
        await tx.query("DELETE FROM sessions WHERE digest = $1 OR expires <= now()", [cookie(req) || ""]);
        await tx.query("DELETE FROM request_limits WHERE expires <= now()");
        await tx.query("INSERT INTO sessions VALUES ($1,$2,now() + $3 * interval '1 second')", [hash(token), id, lifetime]);
      });
      set(res, token);
      return { id, username };
    },
    async logout(req, res) {
      await db.query("DELETE FROM sessions WHERE digest=$1", [cookie(req) || ""]);
      set(res, "");
    },
  };
}
