import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { JSDOM, VirtualConsole } from "jsdom";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail("Timed out waiting for " + check);
}

test("guest to account migration, device sync, conflicts and local fallback", async t => {
  const server = spawn(process.execPath, ["server.mjs", "--no-open"], {
    cwd: new URL("../", import.meta.url),
    env: { DATA_DIR: "memory://", PORT: "32701", AI_API_KEY: "mock-server-secret" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => server.kill());
  const ready = await Promise.race([once(server.stdout, "data"), once(server, "exit")]);
  const url = String(ready[0]).match(/http:\/\/127.0.0.1:\d+/)?.[0];
  assert.ok(url, "server started");
  assert.equal((await fetch(url + "/vendor/leaflet.js")).status, 200);
  assert.equal((await fetch(url + "/vendor/leaflet.css")).status, 200);
  const map = await (await fetch(url + "/api/map", { headers: { "X-Trip-Client": "planner" } })).json();
  assert.match(map.tiles, /^https:\/\/tile\.openstreetmap\.org\//);
  assert.match(map.attribution, /OpenStreetMap contributors/);
  assert.ok(map.centers.some(([name, lat, lng]) => name === "Lisbon" && Math.abs(lat - 38.7) < 1 && Math.abs(lng + 9.1) < 1));
  for (const file of ["backend/schema.sql", ".env", "server.mjs", ".trip-data/PG_VERSION", ".git/config"]) {
    assert.equal((await fetch(url + "/" + file)).status, 404);
  }
  const html = await (await fetch(url)).text();
  const errors = [];
  async function boot(device) {
    const logs = new VirtualConsole();
    logs.on("jsdomError", err => { if (!err.message.includes("navigation")) errors.push(err.message); });
    const { window: w } = new JSDOM(html, { url, pretendToBeVisual: true, runScripts: "outside-only", virtualConsole: logs });
    t.after(() => w.close());
    Object.assign(w.localStorage, device.storage);
    w.structuredClone = structuredClone;
    w.AbortSignal = AbortSignal;
    w.confirm = () => true;
    w.matchMedia = () => ({ matches: false, addEventListener() {} });
    w.HTMLElement.prototype.scrollTo = () => {};
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    w.fetch = async (path, options = {}) => {
      assert.ok(!path.startsWith("https:"), "no live provider calls");
      if (device.offline) throw new Error("offline");
      const res = await fetch(new URL(path, url), { ...options, headers: { ...options.headers, Cookie: device.cookie || "" } });
      if (res.headers.has("set-cookie")) device.cookie = res.headers.get("set-cookie").split(";")[0];
      return res;
    };
    for (const script of w.document.scripts) {
      if (script.type !== "module") w.eval(read(script.getAttribute("src")));
    }
    await w.Cloud.initialize();
    for (const name of JSON.parse(read("assets/boot.js").match(/of (\[.*?\])/)[1])) w.eval(read("assets/" + name + ".js"));
    const $ = s => w.document.querySelector(s);
    const click = s => $(s).click();
    const close = () => { device.storage = { ...w.localStorage }; w.close(); };
    return { w, $, click, close };
  }
  const first = {}, second = {};
  let app = await boot(first);
  const trip = app.w.Planner.blank("Lisbon", "Lisbon", "2027-01-03", "2027-01-05", "Europe/Lisbon");
  app.w.TripStore.save(trip);
  const broken = { ...trip, id: "broken", meta: { ...trip.meta, title: "Damaged trip" }, days: [] };
  app.w.TripStore.save(broken);
  app.w.TripStore.setActive(trip.id);
  app.w.localStorage.setItem("deepseek-key", "personal-secret");
  const password = randomUUID();
  async function login(page, type) {
    page.click("[data-account]");
    const fields = page.$("#auth-form").elements;
    fields.username.value = "traveller";
    fields.password.value = password;
    page.click('[value="' + type + '"]');
    await until(() => page.w.localStorage.getItem("account-change") || page.$("#account-feedback").textContent || errors.length);
    assert.deepEqual(errors, []);
    assert.equal(page.$("#account-feedback").textContent, "");
    page.close();
  }
  await login(app, "register");
  app = await boot(first);
  assert.equal(app.w.TRIP_DATA, null, "no silent migration");
  assert.equal(app.w.TripSettings.deepseekKey(), "");
  assert.equal(app.w.TripSettings.enabled(), false);
  app.click("#migrate");
  await until(() => !app.$("#migrate").disabled);
  assert.match(app.$("#account-feedback").textContent, /Copied 1.*Damaged trip/);
  assert.equal(app.w.TripStore.list().length, 1);
  assert.ok(app.w.localStorage.getItem("trip:broken"));
  app.click("#migrate");
  await until(() => !app.$("#migrate").disabled);
  assert.match(app.$("#account-feedback").textContent, /Copied 0.*Damaged trip/);
  app.close();
  app = await boot(first);
  assert.equal(app.w.TRIP_DATA.meta.title, "Lisbon");
  assert.equal(app.w.TripSettings.enabled(), false);
  app.click("#top-settings");
  app.$("#ai-source").value = "hosted";
  app.click("#save-key");
  assert.ok(app.w.TripAI.connect().hosted);
  assert.ok(!JSON.stringify(app.w.localStorage).includes("mock-server-secret"));
  await login(await boot(second), "login");
  const device = await boot(second);
  assert.equal(device.w.TRIP_DATA.id, trip.id);
  device.w.TripUI.edit(draft => draft.meta.title = "From device two");
  await until(() => device.$("[data-account]").textContent === "Synced");
  app.w.TripUI.edit(draft => draft.meta.title = "From device one");
  await until(() => !app.$("#resolve").hidden);
  app.click("#resolve");
  await until(() => !app.$("#resolve").disabled);
  app.close();
  app = await boot(first);
  assert.equal(app.w.TripStore.list().length, 2);
  assert.equal(app.w.TRIP_DATA.meta.title, "From device one (device copy)");
  assert.ok(app.w.TripStore.list().some(s => s.title === "From device two"));
  first.offline = true;
  app.w.TripUI.edit(d => d.meta.title = "Offline");
  await until(() => app.$("[data-account]").textContent === "Sync issue");
  app.close();
  first.offline = false;
  app = await boot(first);
  assert.equal(app.w.TRIP_DATA.meta.title, "Offline");
  assert.equal(app.w.TripStore.list().find(s => s.id === app.w.TRIP_DATA.id).title, "Offline");
  app.click("#logout");
  await until(() => first.cookie === "travel=");
  app.close();
  app = await boot(first);
  assert.equal(app.w.TRIP_DATA.meta.title, "Lisbon");
  assert.equal(app.w.TripSettings.deepseekKey(), "personal-secret");
  assert.deepEqual(errors, []);
});
