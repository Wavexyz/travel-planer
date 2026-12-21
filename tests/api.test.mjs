import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi } from "../backend/api.mjs";

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: "http://127.0.0.1:" + server.address().port, close: () => server.close() };
}

function client(url) {
  let cookie, account;
  return async (path, method = "GET", body, code = 200, extra = {}) => {
    const headers = { "X-Trip-Client": "planner", "Content-Type": "application/json", ...extra };
    if (cookie) headers.cookie = cookie;
    if (account) headers["X-Trip-Account"] = account;
    const res = await fetch(url + "/api/" + path, { headers, method, body: body && JSON.stringify(body) });
    const text = await res.text();
    assert.ok([code].flat().includes(res.status), res.status + " " + path + " " + text.slice(0, 150));
    assert.equal(res.headers.get("cache-control"), "no-store");
    const data = res.headers.get("content-type").includes("event-stream") ? text : JSON.parse(text);
    if (res.headers.has("set-cookie")) {
      const value = res.headers.get("set-cookie");
      assert.match(value, /HttpOnly; SameSite=Lax/);
      cookie = value.split(";")[0];
      account = data.id;
    }
    return data;
  };
}

test("sessions and trips survive a restart, hosted access requires a grant", async t => {
  const dir = await mkdtemp(join(tmpdir(), "trip-storage-"));
  const config = { DATA_DIR: dir, AI_API_KEY: "mock", AI_ACCOUNT_IDS: "" };
  let api = await createApi(config);
  const server = await serve((req, res) => api.handle(req, res, req.url));
  t.after(async () => {
    server.close();
    await api?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const account = client(server.url);
  const { id } = await account("register", "POST", { username: "traveller", password: randomUUID() });
  assert.equal((await account("session")).ai, null);
  await account("ai", "POST", {}, 403);
  const trip = JSON.parse(readFileSync(new URL("../samples/japan-in-autumn.json", import.meta.url)));
  trip.id = "persistent";
  await account("trips/persistent", "PUT", { trip, revision: 0, operation: randomUUID() });
  await api.close();
  api = null;
  api = await createApi({ ...config, AI_ACCOUNT_IDS: id });
  const session = await account("session");
  assert.equal(session.user.id, id);
  assert.equal(session.ai.used, 0);
  assert.equal((await account("trips/persistent")).trip.meta.title, trip.meta.title);
  const other = client(server.url);
  await other("register", "POST", { username: "unlisted", password: randomUUID() });
  assert.equal((await other("session")).ai, null);
  await other("ai", "POST", {}, 403);
});

test("accounts, trip sync and hosted inference", async t => {
  const calls = [];
  const mock = await serve(async (req, res) => {
    let content = "";
    for await (const chunk of req) content += chunk;
    const data = JSON.parse(content);
    calls.push({ key: req.headers.authorization, data });
    const usage = { prompt_tokens: 123, completion_tokens: 45 };
    if (data.stream) {
      res.write('data: {"choices":[{"delta":{"content":"Rome"}}]}\n\n');
      res.end("data: " + JSON.stringify({ usage }) + "\n\ndata: [DONE]\n\n");
    } else res.end(JSON.stringify({ choices: [{ message: { content: '{"days":[]}' } }], usage }));
  });
  let databaseURL;
  if (process.env.TEST_DATABASE_URL) {
    const { Client } = await import("pg");
    const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.connect();
    const schema = "test_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE SCHEMA " + schema);
    const connection = new URL(process.env.TEST_DATABASE_URL);
    connection.searchParams.set("options", "-c search_path=" + schema);
    databaseURL = connection.href;
    t.after(async () => {
      await admin.query("DROP SCHEMA " + schema + " CASCADE");
      await admin.end();
    });
  }
  const api = await createApi({
    DATA_DIR: "memory://", DATABASE_URL: databaseURL,
    AI_PROVIDER: "compatible", AI_ENDPOINT: mock.url, AI_API_KEY: "server-only",
    AI_MODEL: "configured-model", AI_DAILY_REQUESTS: 3, AI_GLOBAL_DAILY_REQUESTS: 4,
  });
  const server = await serve((req, res) => api.handle(req, res, req.url));
  t.after(async () => { server.close(); mock.close(); await api.close(); });
  const first = client(server.url), second = client(server.url), other = client(server.url);
  const creds = { username: "test-" + randomUUID().slice(0, 8), password: randomUUID() };
  const sample = JSON.parse(readFileSync(new URL("../samples/japan-in-autumn.json", import.meta.url)));
  sample.id = "test-trip";
  sample.days[0].items[0].pin = [2, 3];
  sample.places.tokyo.url = "untrusted";
  sample.apiKey = "personal";
  const path = "trips/" + sample.id;
  const write = revision => ({ revision, operation: randomUUID(), trip: sample });

  await t.test("sign in, enforce origin, distinguish users and reject wrong passwords", async () => {
    assert.equal((await first("session")).user, null);
    await first("trips", "GET", null, 401);
    await first("register", "POST", creds, 403, { Origin: "https://other.example" });
    const account = await first("register", "POST", creds);
    assert.equal(account.username, creds.username);
    await second("register", "POST", creds, 409);
    await second("login", "POST", { ...creds, password: randomUUID() }, 401);
    assert.equal((await second("login", "POST", creds)).id, account.id);
    await other("register", "POST", { ...creds, username: "other-" + creds.username });
    const session = await first("session");
    assert.equal(session.ai.model, "configured-model");
    assert.ok(!JSON.stringify(session).includes("server-only"));
  });

  await t.test("a validated trip syncs to another session and remains isolated from other accounts", async () => {
    const invalid = write(0);
    invalid.trip = { ...sample, days: [] };
    await first(path, "PUT", invalid, 422);
    const original = write(0);
    assert.equal((await first(path, "PUT", original)).revision, 1);
    assert.equal((await first(path, "PUT", original)).revision, 1);
    assert.equal((await second("trips"))[0].title, sample.meta.title);
    const { trip } = await second(path);
    assert.equal(trip.days.length, 18);
    assert.deepEqual(trip.days[0].items[0].pin, [2, 3]);
    assert.equal(trip.places.tokyo.url, undefined);
    assert.equal(trip.chat, undefined);
    assert.equal(trip.apiKey, undefined);
    assert.deepEqual(await other("trips"), []);
    await other(path, "GET", null, 404);
    await other(path, "DELETE", write(1), 409);
  });

  await t.test("stale writes cannot overwrite changes or resurrect deleted trips", async () => {
    sample.meta.title = "Renamed";
    assert.equal((await second(path, "PUT", write(1))).revision, 2);
    await first(path, "PUT", write(1), 409);
    assert.equal((await first(path)).trip.meta.title, "Renamed");
    const deletion = write(2);
    await first(path, "DELETE", deletion);
    await first(path, "DELETE", deletion);
    await second(path, "PUT", write(2), 409);
    await second(path, "PUT", write(0), 409);
    assert.deepEqual(await second("trips"), []);
  });

  await t.test("server controls credentials, model, output budget and streaming usage", async () => {
    const ask = { task: "chat", model: "ignored", messages: [{ role: "system", content: "Planner" }, { role: "user", content: "Plan Rome" }] };
    await first("ai", "POST", { ...ask, task: "unknown" }, 400);
    const result = await first("ai", "POST", { ...ask, task: "outline" });
    assert.equal(result.choices[0].message.content, '{"days":[]}');
    assert.equal(calls[0].key, "Bearer server-only");
    assert.equal(calls[0].data.model, "configured-model");
    assert.equal(calls[0].data.max_tokens, 6000);
    const stream = await second("ai", "POST", ask);
    assert.match(stream, /Rome/);
    assert.match(stream, /\[DONE\]/);
    const usage = (await first("session")).ai;
    assert.equal(usage.used, 2);
    assert.equal(usage.input, 246);
    assert.equal(usage.output, 90);
    const requests = await Promise.all([first, second].map(fn => fn("ai", "POST", { ...ask, task: "days" }, [200,429])));
    assert.equal(requests.filter(r => r.error).length, 1);
    assert.equal(calls.length, 3);
    await other("ai", "POST", ask);
    await other("ai", "POST", ask, 429);
    assert.equal((await other("session")).ai.used, 1);
  });
  await t.test("sign out invalidates this session", async () => {
    await first("logout", "POST");
    await first("trips", "GET", null, 401);
    assert.ok((await second("session")).user);
  });
});
