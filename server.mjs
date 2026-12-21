#!/usr/bin/env node
/* The API and public planner assets share one origin. */
import { createApi } from "./backend/api.mjs";
import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exec } from "node:child_process";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || "127.0.0.1";
if (HOST !== "127.0.0.1" && !process.env.APP_ORIGIN) throw new Error("Set APP_ORIGIN when listening outside localhost.");
const api = await createApi();
const START_PORT = Number(process.env.PORT) || 4173;
const OPEN = HOST === "127.0.0.1" && process.env.NODE_ENV !== "production" && !process.argv.includes("--no-open") && process.env.NO_OPEN !== "1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".pbf": "application/x-protobuf",
  ".pmtiles": "application/octet-stream",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};
function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return false;
  const [, a, b] = m;
  if (a === "" && b === "") return false;
  if (a === "") {
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return false;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  const end = b === "" ? size - 1 : Number(b);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return false;
  return { start, end: Math.min(end, size - 1) };
}

async function resolveFile(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes("\0")) return null;
  if (p === "/" || p === "") p = "/index.html";
  if (/^\/vendor\/leaflet\.(js|css)$/.test(p)) p = "/node_modules/leaflet/dist/" + path.basename(p);
  else if (!/^\/(index\.html|assets\/[\w-]+\.(js|css|svg)|icons\/[\w-]+\.png|samples\/[\w-]+\.json|skills\/itinerary\.md)$/.test(p)) return null;
  const abs = path.resolve(ROOT, "." + p);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) return null;

  try {
    const s = await stat(abs);
    if (s.isDirectory()) {
      const index = path.join(abs, "index.html");
      const si = await stat(index);
      return { abs: index, size: si.size, mtime: si.mtimeMs };
    }
    if (!s.isFile()) return null;
    return { abs, size: s.size, mtime: s.mtimeMs };
  } catch { return null; }
}

async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  const urlPath = new URL(req.url, "http://localhost").pathname;
  if (urlPath.startsWith("/api/")) return api.handle(req, res, urlPath);
  if (req.method !== "GET" && req.method !== "HEAD") {
    return send(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
  }
  const file = await resolveFile(urlPath);
  if (!file) return send(res, 404, "Not found");

  const ext = path.extname(file.abs).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const etag = `"${file.size.toString(16)}-${Math.round(file.mtime).toString(16)}"`;
  const baseHeaders = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    ETag: etag,
    "Last-Modified": new Date(file.mtime).toUTCString(),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  };

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, baseHeaders);
    return res.end();
  }

  const range = parseRange(req.headers.range, file.size);
  if (range === false) {
    res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${file.size}` });
    return res.end();
  }
  if (range) {
    const length = range.end - range.start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${range.start}-${range.end}/${file.size}`,
      "Content-Length": length,
    });
    if (req.method === "HEAD") return res.end();
    const stream = createReadStream(file.abs, { start: range.start, end: range.end });
    stream.on("error", () => res.destroy());
    return stream.pipe(res);
  }

  res.writeHead(200, { ...baseHeaders, "Content-Length": file.size });
  if (req.method === "HEAD") return res.end();
  const stream = createReadStream(file.abs);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

function openBrowser(url) {
  if (!OPEN) return;
  const cmd = process.platform === "darwin" ? `open "${url}"`
    : process.platform === "win32" ? `start "" "${url}"`
    : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

function listen(port, attempts = 12) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handler(req, res).catch(err => {
        console.error(err);
        if (!res.headersSent) send(res, 500, "Server error");
        else res.destroy();
      });
    });
    server.once("error", err => {
      if (err.code === "EADDRINUSE" && attempts > 0 && !process.env.APP_ORIGIN) {
        listen(port + 1, attempts - 1).then(resolve, reject);
      } else reject(err);
    });
    server.listen(port, HOST, () => resolve(server));
  });
}

const server = await listen(START_PORT);
const port = server.address().port;
const url = `http://${HOST}:${port}/`;
console.log(`\n  Travel planner\n  ${url}\n  Serving ${ROOT}\n  Press Ctrl+C to stop.\n`);
openBrowser(url);

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { server.close(async () => { await api.close(); process.exit(0); }); });
}
