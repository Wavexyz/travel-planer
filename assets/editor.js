"use strict";
(() => {
const $ = s => document.querySelector(s);
const ui = window.TripUI, data = window.TRIP_DATA;
let timer;
function notice(message) {
  clearTimeout(timer);
  $("#notice").textContent = message;
  $("#notice").hidden = false;
  timer = setTimeout(() => $("#notice").hidden = true, 5500);
}
function error(form, message) { form.querySelector('[role="alert"]').textContent = message; }
function show(form, submit) {
  const dialog = form.closest("dialog");
  error(form, "");
  form.onsubmit = e => {
    e.preventDefault();
    try {
      if (submit() !== false) dialog.close();
    } catch (err) { error(form, err.message); }
  };
  dialog.showModal();
}
document.querySelectorAll("[data-dismiss]").forEach(b => b.onclick = () => b.closest("dialog").close());

function openNew(t) {
  Planner.validate(t);
  if (!TripStore.save(t)) throw new Error("Could not save this trip. Free some browser storage and try again.");
  TripStore.open(t.id, "itinerary");
}
function duplicate() {
  try {
    const copy = Planner.imported(structuredClone(data));
    copy.meta.title += " (copy)";
    openNew(copy);
  } catch (err) { notice(err.message); }
}
function download() {
  const { chat, ...trip } = data;
  const blob = new Blob([JSON.stringify(trip, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = data.meta.title.replace(/[^\p{L}\p{N}-]+/gu, "-").slice(0, 80) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
$("#ob-import").onclick = () => $("#import-file").click();
$("#import-file").onchange = async e => {
  const [file] = e.target.files;
  e.target.value = "";
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("Choose a trip file smaller than 5 MB.");
    openNew(Planner.imported(JSON.parse(await file.text())));
  } catch (err) { notice(err instanceof SyntaxError ? "This file is not valid JSON." : err.message); }
};
$("#ob-manual").onclick = () => trip(false);

function trip(editing) {
  const form = $("#trip-form"), f = form.elements;
  form.reset();
  $("#trip-heading").textContent = editing ? "Edit trip" : "Create a trip";
  $("#trip-explain").textContent = editing ? "Activities stay on their day numbers when the trip moves." : "Start with empty days and add activities at your own pace.";
  $("#trip-destination").hidden = f.destination.disabled = editing;
  $("#trip-save").textContent = editing ? "Save changes" : "Create trip";
  f.title.required = editing;
  if (editing) {
    f.title.value = data.meta.title;
    f.start.value = data.meta.start;
    f.end.value = data.meta.end;
  }
  f.start.onchange = () => {
    if (!editing && (!f.end.value || f.end.value < f.start.value)) f.end.value = f.start.value;
  };
  f.zone.value = (editing && data.meta.timeZone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = $("#time-zones");
  if (!zones.options.length) {
    for (const zone of ["UTC", ...Intl.supportedValuesOf?.("timeZone") || []]) zones.append(new Option(zone));
  }
  show(form, () => {
    const args = [f.start.value, f.end.value, f.zone.value.trim()];
    if (!editing) return openNew(Planner.blank(f.title.value.trim(), f.destination.value, ...args));
    const count = Planner.dates(args[0], args[1]).length;
    if (count < data.days.length && !confirm("Shortening the trip will remove all days after Day " + count + " and their activities. Continue?")) return false;
    ui.edit(draft => {
      if (draft.meta.timeZone !== args[2]) draft.days.forEach(d => d.tz = args[2]);
      Planner.schedule(draft, f.title.value, ...args);
    });
  });
}
window.TripEditor = { trip, duplicate, download, activity, notice };
if (!data) return;

function buttons() {
  $("#undo").disabled = !ui.canUndo;
  $("#redo").disabled = !ui.canRedo;
  $("#wishlist").textContent = "Wishlist" + (data.wishlist?.length ? " · " + data.wishlist.length : "");
}
buttons();
addEventListener("trip-edited", buttons);
for (const action of ["undo", "redo"]) $("#" + action).onclick = () => {
  try { ui[action](); } catch (err) { notice(err.message); }
};
document.addEventListener("keydown", e => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.target.closest("input, textarea, select, [contenteditable]") ||
      $("dialog[open]") || document.body.dataset.mode !== "trip") return;
  if (e.key.toLowerCase() !== "z") return;
  e.preventDefault();
  $(e.shiftKey ? "#redo" : "#undo").click();
});
function days(select, exclude) {
  select.replaceChildren();
  for (const d of data.days) {
    if (d.d !== exclude) select.add(new Option("Day " + d.d + " · " + ui.fmtDay(d.date), d.d));
  }
}
function copyDay(from) {
  const form = $("#copy-form"), select = form.elements.day;
  if (!data.days[from - 1].items.length) return notice("Add some activities before copying this day.");
  if (data.days.length === 1) return notice("Extend the trip from the Trips menu to copy this day.");
  days(select, from);
  $("#copy-heading").textContent = "Copy Day " + from + " activities";
  show(form, () => {
    const to = +select.value;
    ui.edit(draft => {
      for (const original of draft.days[from - 1].items) {
        const { sid, uid, ...item } = original;
        Planner.put(draft, to, item);
      }
    }, to);
    ui.openDay(to);
  });
}
$("#itin-list").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.edit) activity({ sid: b.dataset.edit });
  if (b.dataset.addDay) activity({ day: +b.dataset.addDay });
  if (b.dataset.copyDay) copyDay(+b.dataset.copyDay);
});
const labels = { sight: "Sight", food: "Food", nature: "Nature", transport: "Transport", city: "City", shop: "Shop", hotel: "Stay",
  walk: "Walk", rail: "Train", bus: "Bus", car: "Car", flight: "Flight" };
const activityForm = $("#activity-form");
for (const kind of Planner.kinds) activityForm.elements.category.add(new Option(labels[kind], kind));
activityForm.elements.mode.add(new Option("Unspecified", ""));
for (const mode of Planner.modes) activityForm.elements.mode.add(new Option(labels[mode], mode));

function defaultTime(day) {
  const timed = data.days[day - 1].items.filter(i => !i.allDay);
  const end = timed.at(-1)?.e || "09:00";
  if (end >= "23:00") return ["", ""];
  return [end, String(+end.slice(0, 2) + 1).padStart(2, "0") + end.slice(2)];
}
function activity({ sid, day = ui.currentDay, start, end, place }) {
  const form = activityForm, f = form.elements;
  const hit = sid && Planner.find(data, sid);
  const old = hit?.item || {};
  if (hit) day = hit.day.d;
  let selected = place || data.places[old.p];
  let pin;
  const setPin = point => {
    pin = point;
    $("#pin-place").textContent = pin ? "Move pin" : "Pin on map";
    $("#clear-pin").hidden = !pin;
  };
  setPin(old.pin);
  $("#pin-place").onclick = () => OpenMap.open(+f.day.value, setPin, pin);
  $("#clear-pin").onclick = () => setPin(undefined);
  form.reset();
  $("#activity-heading").textContent = sid ? "Edit activity" : "Add activity";
  days(f.day);
  f.day.value = day;
  f.title.value = old.t || selected?.name || "";
  f.place.value = selected?.name || "";
  $("#trip-places").replaceChildren(...Object.values(data.places).map(p => new Option(p.name, p.name)));
  f.category.value = old.c || selected?.kind || "sight";
  f.mode.value = old.mode || "";
  f.notes.value = old.n || "";
  f.link.value = old.link || "";
  f.locked.checked = !!old.locked;
  let [first, last] = defaultTime(day);
  f.day.onchange = () => {
    if (!sid && !start && !f.allDay.checked && f.start.value === first && f.end.value === last) {
      [first, last] = defaultTime(+f.day.value);
      f.start.value = first;
      f.end.value = last;
    }
  };
  f.start.value = start || old.s || first;
  f.end.value = end || old.e || last;
  f.allDay.checked = !!old.allDay;
  f.allDay.onchange = () => {
    $("#activity-times").hidden = f.start.disabled = f.end.disabled = f.allDay.checked;
  };
  f.allDay.onchange();
  $("#choose-place").onclick = () => places(f.place.value, p => {
    selected = p;
    f.place.value = p.name;
    if (!f.title.value.trim()) f.title.value = p.name;
    f.category.value = p.kind;
  });
  $("#activity-delete").hidden = !sid;
  $("#activity-delete").onclick = () => {
    try {
      ui.edit(draft => Planner.remove(draft, sid), day);
      $("#activity-dialog").close();
      notice("Activity deleted. Use Undo to restore it.");
    } catch (err) { error(form, err.message); }
  };
  show(form, () => {
    const to = +f.day.value;
    ui.edit(draft => {
      const name = f.place.value.trim();
      const item = { ...old, pin, t: f.title.value.trim(), n: f.notes.value.trim(), c: f.category.value,
        mode: f.mode.value || undefined, locked: f.locked.checked, link: f.link.value.trim(), allDay: f.allDay.checked };
      if (item.c !== old.c) item.k = labels[item.c];
      if (item.mode !== old.mode) delete item.tr;
      if (item.allDay) { delete item.s; delete item.e; }
      else { item.s = f.start.value; item.e = f.end.value; }
      if (name) {
        const p = selected?.name === name ? selected : lookup(name) || newPlace(name, item.c);
        item.p = p.id;
        draft.places[p.id] ||= { ...p, city: p.city || draft.days[to - 1].city };
      } else delete item.p;
      Planner.put(draft, to, item);
    }, to);
    if (to !== day && ui.currentTab === "itinerary") ui.openDay(to);
  });
}

function lookup(name) {
  return Object.values(data.places).find(p => p.name.toLowerCase() === name.toLowerCase());
}
function newPlace(name, kind = "sight") { return { id: "p-" + TripStore.newId(), name, kind }; }
$("#wishlist").onclick = () => places("");
function places(initial, choose) {
  const form = $("#places-form"), input = form.elements.query;
  const results = $("#place-results"), shortcuts = $("#place-shortcuts");
  $("#places-heading").textContent = choose ? "Choose a place" : "Places & wishlist";
  input.value = initial;
  $("#search-google").hidden = !TripGoogle.hasKey();
  let matches = [], request = 0;
  function row(place) {
    const saved = data.wishlist?.includes(place.id);
    const el = document.createElement("div");
    el.className = "place-result";
    const info = document.createElement("div"), hint = document.createElement("small");
    info.textContent = place.name;
    hint.textContent = place.address || [labels[place.kind], data.places[place.city]?.name].filter(Boolean).join(" · ");
    info.append(hint);
    const pin = document.createElement("button"), add = document.createElement("button");
    pin.type = add.type = "button";
    pin.className = "btn-s";
    pin.textContent = saved ? "Remove" : "Save";
    pin.setAttribute("aria-label", saved ? "Remove " + place.name + " from wishlist" : "Save " + place.name + " to wishlist");
    const { address, ...p } = place;
    pin.onclick = () => {
      try {
        ui.edit(draft => {
          draft.places[p.id] ||= p;
          draft.wishlist ||= [];
          if (saved) draft.wishlist = draft.wishlist.filter(id => id !== p.id);
          else draft.wishlist.push(p.id);
        });
        render();
      } catch (err) { error(form, err.message); }
    };
    add.className = "btn";
    add.textContent = choose ? "Select" : "Schedule";
    add.onclick = () => {
      $("#places-dialog").close();
      if (choose) choose(p); else activity({ place: p });
    };
    el.append(info, pin, add);
    return el;
  }
  function render() {
    shortcuts.replaceChildren();
    results.replaceChildren();
    const q = input.value.trim(), all = Object.values(data.places);
    const filtered = all.filter(p => (p.name + " " + (data.places[p.city]?.name || "")).toLowerCase().includes(q.toLowerCase()));
    function section(title, items) {
      if (!items.length) return;
      const h = document.createElement("h3");
      h.textContent = title;
      results.append(h, ...items.map(row));
    }
    if (q) {
      const link = document.createElement("a");
      link.href = ui.gmapsUrl({ name: q });
      link.className = "link";
      link.textContent = "Search in Google Maps ↗";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      shortcuts.append(link);
    }
    section("Google Maps", matches.filter(p => !data.places[p.id]));
    if (q && !lookup(q)) section("Add by name", [newPlace(q)]);
    section("Wishlist", filtered.filter(p => data.wishlist?.includes(p.id)));
    section("Trip places", filtered.filter(p => !data.wishlist?.includes(p.id)));
  }
  const handler = () => { request++; matches = []; error(form, ""); render(); };
  input.oninput = handler;
  render();
  show(form, () => {
    const q = input.value.trim();
    if (!q || !TripGoogle.hasKey()) return false;
    const token = ++request;
    error(form, "Searching…");
    TripGoogle.searchMany(q).then(hits => {
      if (token !== request || input.oninput !== handler) return;
      matches = hits.map(hit => {
        const existing = Object.values(data.places).find(p => p.placeId === hit.placeId);
        return existing || { ...newPlace(hit.name), ...hit };
      });
      error(form, matches.length ? "" : "No matches. Try including the city.");
      render();
    }).catch(err => { if (token === request && input.oninput === handler) error(form, err.message); });
    return false;
  });
}
})();
