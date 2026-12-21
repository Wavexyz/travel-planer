import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
function load(...scripts) {
  const storage = new Map();
  const ctx = vm.createContext({
    structuredClone, setTimeout, clearTimeout, console,
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
  });
  ctx.window = ctx;
  for (const file of ["trips", "planner", ...scripts]) vm.runInContext(read("assets/" + file + ".js"), ctx);
  return ctx;
}
const { Planner: P } = load();
const blank = () => P.blank("", "Rome", "2028-02-28", "2028-03-01", "Europe/Rome");
const lunch = () => ({ t: "Lunch", s: "12:00", e: "13:00" });

test("manual trips allow empty days and cross leap days, DST and years", () => {
  const t = P.validate(blank());
  assert.equal(t.meta.title, "Rome");
  assert.equal(t.days[1].date, "2028-02-29");
  assert.equal(t.days[2].items.length, 0);
  assert.equal(P.dates("2027-03-27", "2027-03-29").length, 3);
  assert.equal(P.dates("2027-12-31", "2028-01-01").length, 2);
  for (const [start, end] of [["2027-02-29", "2027-03-01"], ["2027-03-01", "2027-02-28"], ["2027-01-01", "2027-01-31"]]) {
    assert.throws(() => P.dates(start, end));
  }
});

test("changing dates keeps activities by day number and updates duration", () => {
  const t = blank();
  P.put(t, 2, lunch());
  P.schedule(t, "Holiday", "2027-06-01", "2027-06-04", t.meta.timeZone);
  P.validate(t);
  assert.equal(t.meta.nights, 3);
  assert.equal(t.days[1].date, "2027-06-02");
  assert.equal(t.days[1].items[0].t, "Lunch");
  assert.equal(t.days[3].items.length, 0);
  P.schedule(t, "Short", "2027-06-01", "2027-06-01", t.meta.timeZone);
  assert.equal(P.validate(t).days.length, 1);
});

test("editing, moving and removing keep live view references and undo in order", () => {
  const t = blank();
  const { days, places, meta } = t;
  const h = P.history(t, () => true);
  const { sid } = h.edit(d => P.put(d, 1, lunch()));
  h.edit(d => P.put(d, 2, { sid, t: "Walk", allDay: true }));
  assert.equal(days[0].items.length, 0);
  assert.equal(days[1].items[0].t, "Walk");
  h.edit(d => P.remove(d, sid));
  h.undo();
  assert.equal(days[1].items[0].sid, sid);
  h.undo();
  assert.equal(days[0].items[0].t, "Lunch");
  h.redo();
  assert.equal(days[1].items[0].t, "Walk");
  h.edit(d => d.wishlist.push("destination"));
  assert.equal(h.canRedo, false);
  h.undo();
  assert.equal(t.wishlist.length, 0);
  assert.equal(t.days, days);
  assert.equal(t.places, places);
  assert.equal(t.meta, meta);
});

test("adjacent and all-day events coexist, conflicting and invalid edits roll back", () => {
  const t = blank();
  const h = P.history(t, () => true);
  h.edit(d => {
    P.put(d, 1, lunch());
    P.put(d, 1, { t: "Visit", s: "11:00", e: "12:00" });
    P.put(d, 1, { t: "Festival", allDay: true });
  });
  assert.equal(t.days[0].items[0].t, "Festival");
  for (const item of [lunch(), { ...lunch(), s: "14:00" }, { ...lunch(), e: "24:10" }, { t: "No times" }]) {
    assert.throws(() => h.edit(d => P.put(d, 1, item)));
    assert.equal(t.days[0].items.length, 3);
  }
  h.undo();
  assert.equal(t.days[0].items.length, 0);
});

test("invalid multi-operation proposals never apply a partial deletion", () => {
  const t = blank();
  const { sid } = P.put(t, 1, lunch());
  const h = P.history(t, () => true);
  const propose = change => h.edit(d => P.aiChanges(d, [{ op: "remove", sid }, change]));
  assert.throws(() => propose({ op: "add", day: 1, placeId: "unknown", start: "12:00", end: "13:00" }));
  assert.throws(() => propose({ op: "add", day: 3, placeId: "destination", start: "13:00", end: "12:00" }));
  assert.equal(h.canUndo, false);
  assert.equal(t.days[0].items[0].sid, sid);
  propose({ op: "add", day: 2, placeId: "destination", start: "12:00", end: "13:00" });
  assert.equal(t.days[0].items.length, 0);
  assert.equal(t.days[1].items.length, 1);
  h.undo();
  assert.equal(t.days[0].items[0].sid, sid);
});

test("the assistant cannot alter locked activities", () => {
  const t = blank();
  const { sid } = P.put(t, 1, { ...lunch(), locked: true });
  for (const op of ["remove", "edit", "move"]) {
    assert.throws(() => P.aiChanges(t, [{ op, sid }]), /Unlock/);
  }
});

test("imports create a new trip and retain planner content without arbitrary fields", () => {
  const t = blank();
  t.wishlist.push("destination");
  t.places.destination.url = "untrusted";
  t.chat = [{ role: "ai", md: "untrusted" }];
  P.put(t, 1, { ...lunch(), locked: true, link: "https://example.org", n: "Note" });
  const copy = P.imported(JSON.parse(JSON.stringify(t)));
  assert.notEqual(copy.id, t.id);
  assert.equal(copy.wishlist[0], "destination");
  assert.equal(copy.days[0].items[0].n, "Note");
  assert.equal(copy.days[0].items[0].locked, true);
  assert.equal(copy.places.destination.url, undefined);
  assert.equal(copy.chat, undefined);
  for (const name of ["japan-in-autumn", "japan-unhurried"]) {
    assert.equal(P.imported(JSON.parse(read("samples/" + name + ".json"))).days.length, 18);
  }
});

test("invalid imports fail before reaching storage or rendering", () => {
  for (const mutate of [
    t => t.days[0].date = "2028-02-30",
    t => t.days[1].items.push({ ...lunch(), p: "missing" }),
    t => t.days[1].items.push({ ...lunch(), link: "javascript:invalid" }),
    t => t.days[1].items.push({ ...lunch(), c: "invalid" }),
    t => t.days[0].items.push({ ...lunch(), allDay: "false" }),
    t => t.wishlist.push("missing"),
    t => t.places.destination.lat = 999,
    t => t.meta.timeZone = "invalid",
    t => t.places.constructor = { name: "bad", kind: "city" },
    t => t.days[0].items.push({ ...lunch(), sid: "dup" }, { ...lunch(), sid: "dup" }),
  ]) {
    const t = blank();
    mutate(t);
    assert.throws(() => P.imported(t));
  }
});

test("a failed index write restores the previous stored trip and leaves history intact", () => {
  const { TripStore, localStorage } = load();
  const t = blank();
  assert.ok(TripStore.save(t));
  const h = P.history(t, TripStore.save);
  h.edit(d => P.put(d, 1, lunch()));
  const write = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key === "trips-v1") throw new Error("Quota exceeded");
    write(key, value);
  };
  assert.throws(() => h.undo(), /Could not save/);
  assert.equal(h.canUndo, true);
  assert.equal(h.canRedo, false);
  assert.equal(t.days[0].items.length, 1);
  assert.equal(TripStore.get(t.id).days[0].items.length, 1);
  const other = blank();
  assert.equal(TripStore.save(other), false);
  assert.equal(TripStore.get(other.id), null);
});

async function generate(days) {
  const ctx = load("inference", "generator");
  ctx.TripSettings = { enabled: () => true, hosted: () => false, deepseekKey: () => "mock", model: () => "chosen-model" };
  ctx.TripGoogle = { hasKey: () => false };
  const responses = [
    { title: "Rome", cities: [{ key: "rome", name: "Rome" }], days: [{ city: "rome" }, { city: "rome" }] },
    { days },
  ];
  ctx.fetch = async (url, opts) => {
    if (url.endsWith(".md")) return { ok: true, text: () => "Instructions" };
    assert.equal(JSON.parse(opts.body).model, "chosen-model");
    const content = JSON.stringify(responses.shift());
    return { ok: true, json: () => ({ choices: [{ message: { content } }] }) };
  };
  return ctx.TripGenerator.generate({ destination: "Rome", start: "2027-05-01", end: "2027-05-02" });
}
test("generation uses selected model and rejects partial days and overlaps", async () => {
  const first = { d: 1, items: [lunch()] };
  await assert.rejects(generate([first]), /Day 2/);
  await assert.rejects(generate([first, { d: 2, items: [lunch(), lunch()] }]), /overlaps/);
  const t = await generate([first, { d: 2, items: [{ s: "23:55", t: "Arrive" }] }]);
  assert.equal(t.days[1].items[0].e, "23:59");
});

test("driving fallback for a missing bus route is always labelled as estimated", async () => {
  const ctx = load("routing");
  ctx.TripGoogle = { key: () => "mock" };
  ctx.fetch = async (_, opts) => ({
    ok: true,
    json: () => ({ routes: JSON.parse(opts.body).travelMode === "DRIVE"
      ? [{ duration: "1200s", distanceMeters: 15000, polyline: { encodedPolyline: "????" } }] : [] }),
  });
  const result = await ctx.TripRouting.travel("bus", { lat: 45, lng: 12 }, { lat: 45.1, lng: 12.12 });
  assert.equal(result.source, "google-road");
  assert.equal(result.approximate, true);
});
