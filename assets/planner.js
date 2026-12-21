"use strict";
/* Trip rules shared by the editor, imports, generation and assistant. */
(() => {
const kinds = ["sight", "nature", "food", "hotel", "shop", "transport", "city"];
const modes = ["walk", "rail", "bus", "car", "flight"];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const validId = id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id) && !(id in Object.prototype);
const isText = s => typeof s === "string" && s.trim().length > 0;
const record = o => o && typeof o === "object" && !Array.isArray(o);
const uid = () => "i-" + TripStore.newId();
function check(ok, message) { if (!ok) throw new Error(message); }
function dates(start, end) {
  const valid = s => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s && s >= "1000-01-01";
  check(valid(start) && valid(end), "Choose valid start and end dates.");
  const count = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
  check(count >= 1 && count <= 30, "Choose between 1 and 30 consecutive days.");
  return Array.from({ length: count }, (_, i) => new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10));
}

function schedule(trip, title, start, end, timeZone) {
  check(isText(title), "Give the trip a name.");
  const range = dates(start, end);
  const last = trip.days.at(-1);
  trip.days = range.map((date, i) => ({
    title: "Day " + (i + 1), items: [], city: last?.city || (trip.places.destination ? "destination" : null), tz: last?.tz || timeZone,
    ...trip.days[i], d: i + 1, date,
  }));
  Object.assign(trip.meta, { title: title.trim(), start, end, days: range.length, nights: range.length - 1, timeZone });
  if (trip.answers) {
    Object.assign(trip.answers, { start, end });
    trip.profile = trip.profile?.replace(/^Dates:.*$/m, "Dates: " + start + " to " + end);
  }
}
function blank(title, destination, start, end, timeZone) {
  check(isText(destination), "Enter your destination.");
  const name = destination.trim();
  const trip = {
    id: TripStore.newId(), createdAt: new Date().toISOString(),
    meta: { route: [name], routeLine: name }, days: [], wishlist: [],
    places: { destination: { id: "destination", name, kind: "city", city: "destination" } },
    profile: "Destination: " + name,
  };
  schedule(trip, title || name, start, end, timeZone);
  return trip;
}

function strings(obj, fields) {
  for (const k of fields.split(" ")) check(obj[k] == null || typeof obj[k] === "string", "Invalid value for " + k + ".");
}
function validate(trip, { generated = false } = {}) {
  check(record(trip) && record(trip.meta) && record(trip.places) && Array.isArray(trip.days), "Expected a trip with metadata, places and days.");
  const { meta, days, places, wishlist = [] } = trip;
  strings(meta, "title emoji version updated budget budgetNote routeLine timeZone");
  strings(trip, "profile plan");
  check(!trip.answers || record(trip.answers), "Invalid trip preferences.");
  const range = dates(meta.start, meta.end);
  check(isText(meta.title) && days.length === range.length && meta.days === days.length && meta.nights === days.length - 1, "Check the trip name, dates and day count.");
  check(!meta.route || (Array.isArray(meta.route) && meta.route.every(isText)), "Invalid trip route.");
  const zones = new Set([meta.timeZone, ...days.map(d => d?.tz)]);
  for (const timeZone of zones) {
    if (!timeZone) continue;
    try { new Intl.DateTimeFormat("en", { timeZone }); }
    catch { throw new Error("Choose a valid time zone, such as Europe/Paris."); }
  }
  const known = id => validId(id) && Object.hasOwn(places, id);
  for (const [id, p] of Object.entries(places)) {
    check(known(id) && record(p) && id === p.id && isText(p.name) && kinds.includes(p.kind), "Invalid place in the catalogue.");
    check(!p.city || validId(p.city), "Invalid city identifier.");
    if (p.lat != null || p.lng != null) {
      check(Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lng) && Math.abs(p.lng) <= 180, "Invalid coordinates for " + p.name);
    }
    check(!p.placeId || (typeof p.placeId === "string" && /^[\w-]+$/.test(p.placeId)), "Invalid Google place ID.");
  }
  check(Array.isArray(wishlist) && wishlist.every(known) && new Set(wishlist).size === wishlist.length, "Invalid wishlist.");
  const seen = new Set();
  days.forEach((day, i) => {
    const label = "Day " + (i + 1);
    check(record(day) && day.d === i + 1 && day.date === range[i] && Array.isArray(day.items), label + " has an invalid date or activity list.");
    strings(day, "title purpose tz theme walking spend");
    check((!day.city || known(day.city)) && (!day.stay || known(day.stay)), label + " has an unknown city or hotel.");
    check(!day.alts || (Array.isArray(day.alts) && day.alts.every(known)), label + " has invalid alternatives.");
    for (const list of [day.planB, day.watch]) check(!list || (Array.isArray(list) && list.every(s => typeof s === "string")), label + " has invalid notes.");
    check(!generated || day.items.length, label + " is missing activities. Generate the trip again.");
    for (const it of day.items) {
      check(record(it) && isText(it.t), label + " needs an activity title.");
      strings(it, "s e n k tr link");
      for (const k of ["allDay", "locked", "added", "approx"]) {
        check(it[k] == null || typeof it[k] === "boolean", label + " has an invalid " + k + " flag.");
      }
      if (it.pin != null) check(Array.isArray(it.pin) && it.pin.length === 2 && it.pin.every(Number.isFinite) &&
        Math.abs(it.pin[0]) <= 90 && Math.abs(it.pin[1]) <= 180, "Invalid activity pin.");
      check(!it.p || known(it.p), label + " refers to an unknown place.");
      check((!it.c || kinds.includes(it.c)) && (!it.mode || modes.includes(it.mode)), label + " has an invalid category or travel mode.");
      check(!it.link || (typeof it.link === "string" && /^https?:\/\/[^\s]+$/i.test(it.link)), "Use a link beginning with https:// or http://.");
      if (it.sid != null) {
        check(validId(it.sid) && !seen.has(it.sid), "Invalid or repeated activity ID.");
        seen.add(it.sid);
      }
      check(it.allDay === true || (clock.test(it.s) && clock.test(it.e) && it.s < it.e), label + " needs an end time after the start for “" + it.t + "”.");
    }
    day.items.sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || (a.s || "").localeCompare(b.s || ""));
    let prev;
    for (const it of day.items) {
      if (it.allDay) continue;
      if (prev && prev.e > it.s) throw new Error(label + " · “" + it.t + "” overlaps “" + prev.t + "” (" + prev.s + "–" + prev.e + ").");
      prev = it;
    }
  });
  return trip;
}

// Only copy fields consumed by this app. In particular, live provider data,
// chat messages and arbitrary URLs on places must never enter the renderer.
function imported(raw, id = TripStore.newId()) {
  const pick = (obj, fields) => {
    check(record(obj), "Invalid trip record.");
    return Object.fromEntries(fields.split(" ").filter(k => Object.hasOwn(obj, k)).map(k => [k, obj[k]]));
  };
  const trip = pick(raw, "meta profile answers plan days places wishlist");
  check(Array.isArray(trip.days) && trip.days.length <= 30 && record(trip.places), "Choose a trip JSON file with up to 30 days.");
  trip.meta = pick(trip.meta, "title emoji version start end days nights updated budget budgetNote route routeLine timeZone");
  trip.places = Object.fromEntries(Object.entries(trip.places).map(([id, p]) =>
    [id, { ...pick(p, "name kind city lat lng placeId suggested query"), id }]));
  trip.days = trip.days.map(d => {
    const day = pick(d, "d date tz title city stay purpose theme walking items planB alts spend watch");
    check(Array.isArray(day.items), "Missing activities list.");
    day.items = day.items.map(item => {
      const it = pick(item, "sid t n p s e k c mode tr allDay approx added locked link addTravel pin");
      if (it.added) it.uid = it.sid;
      return it;
    });
    return day;
  });
  trip.wishlist ??= [];
  trip.id = id;
  trip.createdAt = new Date().toISOString();
  return validate(trip);
}
function find(trip, sid) {
  for (const day of trip.days) {
    const index = day.items.findIndex(it => it.sid === sid);
    if (index >= 0) return { day, item: day.items[index], index };
  }
  throw new Error("This activity no longer exists.");
}
function put(trip, dayNo, item) {
  const target = trip.days.find(d => d.d === dayNo);
  check(target, "Choose a day in the trip.");
  if (item.sid) {
    const hit = find(trip, item.sid);
    hit.day.items.splice(hit.index, 1);
  } else item.sid = uid();
  target.items.push(item);
  return item;
}
function remove(trip, sid) {
  const hit = find(trip, sid);
  hit.day.items.splice(hit.index, 1);
}
function aiChanges(trip, changes) {
  check(Array.isArray(changes) && changes.length, "No changes to apply.");
  const added = [], touched = new Set();
  for (const ch of changes) {
    check(record(ch) && ["add", "remove", "edit", "move"].includes(ch.op), "Unknown change type.");
    const add = ch.op === "add";
    check(add || validId(ch.sid), "Missing activity ID.");
    check(ch.day == null || Number.isInteger(ch.day), "Invalid day.");
    strings(ch, "title note start end placeId travelMode");
    if (ch.op === "move") {
      check(ch.placeId == null && ch.title == null && ch.note == null && ch.travelMode == null, "Propose separate moves and edits.");
    }
    const hit = add ? null : find(trip, ch.sid);
    if (ch.op === "edit") check(ch.day == null || ch.day === hit.day.d, "Use a move to change the day.");
    check(!hit?.item.locked, "Unlock the activity before asking the assistant to change it.");
    const day = ch.day == null ? hit?.day.d : Number(ch.day);
    check(Number.isInteger(day) && trip.days[day - 1], "Invalid day.");
    touched.add(day);
    if (hit) touched.add(hit.day.d);
    if (ch.op === "remove") { remove(trip, ch.sid); continue; }
    const it = add ? { added: true } : { ...hit.item };
    if (add || ch.placeId !== undefined) {
      const place = validId(ch.placeId) && trip.places[ch.placeId];
      check(place, "The proposed place is missing from the trip.");
      Object.assign(it, { p: place.id, c: place.kind, k: place.kind });
      if (add) it.t = "Visit " + place.name;
    }
    if (ch.title !== undefined) it.t = String(ch.title).slice(0, 180);
    if (ch.note !== undefined) it.n = String(ch.note).slice(0, 1000);
    if (ch.travelMode !== undefined) it.mode = ch.travelMode;
    if (ch.start !== undefined || ch.end !== undefined) {
      it.allDay = false;
      if (ch.start !== undefined) it.s = String(ch.start).padStart(5, "0");
      if (ch.end !== undefined) it.e = String(ch.end).padStart(5, "0");
    }
    put(trip, day, it);
    if (add) { it.uid = it.sid; added.push(it); }
  }
  return { added, touched: [...touched], focus: [...touched][0] };
}

// Commit a complete draft before publishing it. Keep the objects shared with
// the map, calendar and assistant stable across edits and history navigation.
function history(trip, save) {
  trip.wishlist ??= [];
  const past = [], future = [];
  function commit(draft, dest, source) {
    validate(draft);
    const previous = structuredClone(trip);
    check(save(draft), "Could not save the trip. Free some browser storage and try again.");
    dest.push(previous);
    if (dest.length > 30) dest.shift();
    if (source) source.pop(); else future.length = 0;
    for (const key of ["places", "meta"]) {
      const current = trip[key];
      for (const k of Object.keys(current)) delete current[k];
      Object.assign(current, draft[key]);
      draft[key] = current;
    }
    trip.days.splice(0, trip.days.length, ...draft.days);
    draft.days = trip.days;
    Object.assign(trip, draft);
  }
  return {
    edit(fn) {
      const draft = structuredClone(trip);
      const result = fn(draft);
      commit(draft, past);
      return result;
    },
    undo() { if (past.length) commit(past.at(-1), future, past); },
    redo() { if (future.length) commit(future.at(-1), past, future); },
    get canUndo() { return !!past.length; },
    get canRedo() { return !!future.length; },
  };
}
globalThis.Planner = { blank, schedule, dates, validate, imported, find, put, remove, aiChanges, history, kinds, modes };
})();
