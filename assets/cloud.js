"use strict";
// A signed-in workspace keeps the active document in memory. Only unsent
// revisions need a durable browser copy. Guest storage stays independent.
(() => {
const guest = TripStore;
let user = null, ai = null;
const $ = s => document.querySelector(s);
const dialog = $("#account");
const feedback = message => $("#account-feedback").textContent = message;
const accountButtons = document.querySelectorAll("[data-account]");
const uid = () => crypto.randomUUID();
let writer;
function headers() {
  return { "Content-Type": "application/json", "X-Trip-Client": "planner", "X-Trip-Account": user?.id || "" };
}
async function api(path, method = "GET", data) {
  const response = await fetch("api/" + path, {
    method, headers: headers(), body: data && JSON.stringify(data), cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error.message), { status: response.status, reason: body.error.reason });
  return body;
}
function status(label, detail = label) {
  accountButtons.forEach(button => {
    button.textContent = label;
    button.title = detail;
    button.setAttribute("aria-label", "Account · " + label);
  });
  $("#sync-state").textContent = detail;
}
function renderUsage() {
  $("#usage").textContent = ai
    ? ai.provider + " · " + ai.model + " · " + ai.used + " of " + ai.limit + " hosted requests today. " +
      (ai.input + ai.output).toLocaleString() + " tokens reported. Resets at midnight UTC."
    : "Hosted AI is unavailable for this account. You can use your own DeepSeek key in Settings.";
}

let namespace, activeKey, pendingPrefix, currentId, revision;
let summaries = [], conflict = null, running = null, timer, loading = true;
function pending(id) {
  const raw = localStorage.getItem(pendingPrefix + id);
  return raw ? JSON.parse(raw) : null;
}
function pendingIds() {
  return Object.keys(localStorage).filter(k => k.startsWith(pendingPrefix)).map(k => k.slice(pendingPrefix.length));
}
function setActive(id) {
  if (id) localStorage.setItem(activeKey, id);
  else localStorage.removeItem(activeKey);
}
function schedule() {
  clearTimeout(timer);
  status("Saving…", "Changes are queued on this device.");
  timer = setTimeout(sync, 300);
}
function enqueue(id, trip) {
  const base = id === currentId ? revision : summaries.find(s => s.id === id)?.revision || 0;
  const old = pending(id);
  if (old && (old.revision !== base || old.writer !== writer)) throw new Error("Reload to see changes made in another tab.");
  if (!trip && !base && !running) localStorage.removeItem(pendingPrefix + id);
  else localStorage.setItem(pendingPrefix + id, JSON.stringify({ trip, revision: base, operation: uid(), writer }));
  schedule();
}

function cloudStore() {
  return {
    ...guest,
    list() {
      const items = new Map(summaries.map(s => [s.id, s]));
      for (const id of pendingIds()) {
        const { trip } = pending(id);
        if (trip) items.set(id, { ...trip.meta, id });
        else items.delete(id);
      }
      return [...items.values()];
    },
    activeId: () => currentId,
    setActive,
    get: id => id === currentId ? window.TRIP_DATA : pending(id)?.trip,
    save(trip) {
      const updatedAt = new Date().toISOString();
      try { enqueue(trip.id, { ...trip, updatedAt }); } catch { return false; }
      trip.updatedAt = updatedAt;
      return true;
    },
    remove(id) {
      enqueue(id, null);
      summaries = summaries.filter(s => s.id !== id);
      if (id === currentId) currentId = summaries[0]?.id;
      localStorage.removeItem(namespace + "trip-chat:" + id);
    },
    open(id, tab) {
      setActive(id);
      if (tab) localStorage.setItem("trip-tab", JSON.stringify(tab));
      location.hash = "";
      location.reload();
    },
  };
}
async function push(id) {
  let entry;
  while ((entry = pending(id))) {
    let result;
    try {
      result = await api("trips/" + id, entry.trip ? "PUT" : "DELETE", entry);
    } catch (err) {
      if (err.reason === "conflict") {
        conflict = id;
        $("#resolve").hidden = false;
        $("#resolve").textContent = entry.trip ? "Save my changes as a separate trip" : "Cancel deletion and reload";
      }
      throw err;
    }
    if (currentId === id && entry.writer === writer) revision = result.revision;
    const next = pending(id);
    if (!next) return;
    if (next.operation === entry.operation) localStorage.removeItem(pendingPrefix + id);
    else if (next.writer === entry.writer) {
      // Another edit finished while the previous save was in flight.
      next.revision = result.revision;
      localStorage.setItem(pendingPrefix + id, JSON.stringify(next));
    }
  }
}
async function reconcile() {
  const errors = [];
  for (const id of pendingIds()) {
    try { await push(id); } catch (err) { errors.push(err); }
  }
  const rows = await api("trips");
  const changedList = rows.length !== summaries.length || rows.some(row =>
    !summaries.some(s => s.id === row.id && s.title === row.title));
  summaries = rows;
  if (changedList) dispatchEvent(new Event("trip-list-changed"));
  if (!loading && (currentId ? rows.find(s => s.id === currentId)?.revision !== revision : rows.length)) {
    $("#refresh-trips").hidden = false;
    status("Updated", "Another device changed your trips. Reload to see the latest version.");
  } else if (!pendingIds().length) status("Synced", "All changes saved · " + user.username);
  if (errors.length) throw errors[0];
}
function sync() {
  if (running) return running;
  const task = navigator.locks
    ? navigator.locks.request(namespace + "sync", reconcile)
    : reconcile();
  running = task.catch(err => {
    if (err.status === 401) $("#refresh-trips").hidden = false;
    status("Sync issue", err.message + " Unsent changes stay on this device.");
  }).finally(() => { running = null; });
  return running;
}
async function workspace() {
  writer = uid();
  namespace = "account:" + user.id + ":";
  activeKey = namespace + "active";
  pendingPrefix = namespace + "pending:";
  await sync();
  const wanted = localStorage.getItem(activeKey);
  const ids = pendingIds().filter(id => pending(id)?.trip);
  const available = summaries.filter(s => !pending(s.id));
  currentId = ids.includes(wanted) || available.some(s => s.id === wanted) ? wanted : ids[0] || available[0]?.id;
  if (currentId) {
    const row = pending(currentId) || await api("trips/" + currentId);
    revision = row.revision;
    if (row.operation) localStorage.setItem(pendingPrefix + currentId, JSON.stringify({ ...row, writer }));
    window.TRIP_DATA = row.trip;
    setActive(currentId);
  } else window.TRIP_DATA = null;
  window.TripStore = cloudStore();
  loading = false;
  $(".ob-lede").textContent = "Build a trip by hand or with AI. Trips in this account sync across devices.";
  $("#account-user").textContent = user.username;
  $("#account-id").textContent = "Account ID · " + user.id;
  $("#auth-form").hidden = true;
  $("#account-panel").hidden = false;
  const local = guest.list();
  $("#migrate").hidden = !local.length;
  $("#migrate").textContent = "Copy local trips (" + local.length + ")";
  if (local.length && !summaries.length && !currentId) dialog.showModal();
  renderUsage();
  setInterval(() => { if (!document.hidden) sync(); }, 30000);
  addEventListener("online", sync);
  addEventListener("focus", sync);
}
async function action(fn) {
  feedback("");
  const controls = dialog.querySelectorAll("button:not([data-dismiss])");
  controls.forEach(b => b.disabled = true);
  try { await fn(); } catch (error) { feedback(error.message); }
  finally { controls.forEach(b => b.disabled = false); }
}
$("#auth-form").onsubmit = e => {
  e.preventDefault();
  const login = e.submitter?.value || "login";
  const data = Object.fromEntries(new FormData(e.target));
  action(async () => {
    await api(login, "POST", data);
    localStorage.setItem("account-change", uid());
    location.reload();
  });
};
$("#account-settings").onclick = () => { dialog.close(); TripSettings.open(); };
$("#logout").onclick = () => action(async () => {
  await sync();
  if (pendingIds().length && !confirm("Unsent changes will remain on this browser until you sign back in. Sign out?")) return;
  await api("logout", "POST");
  localStorage.setItem("account-change", uid());
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(namespace) && !key.startsWith(pendingPrefix)) localStorage.removeItem(key);
  }
  location.reload();
});
$("#sync-now").onclick = () => action(async () => {
  await sync();
  const session = await api("session");
  if (session.user?.id === user.id) { ai = session.ai; renderUsage(); }
});
$("#refresh-trips").onclick = () => location.reload();
$("#resolve").onclick = () => action(async () => {
  const entry = pending(conflict);
  if (entry?.trip) {
    const trip = Planner.imported(entry.trip);
    trip.meta.title += " (device copy)";
    await api("trips/" + trip.id, "PUT", { revision: 0, operation: uid(), trip });
    setActive(trip.id);
  }
  if (pending(conflict)?.operation === entry?.operation) localStorage.removeItem(pendingPrefix + conflict);
  location.reload();
});
$("#migrate").onclick = () => action(async () => {
  if (!confirm("Copy all local trips, including notes and traveller preferences, into this account? Originals stay on this device. Chat and keys stay private.")) return;
  let copied = 0;
  const skipped = [];
  const existing = new Set((await api("trips")).map(s => s.id));
  for (const { id, title } of guest.list()) {
    if (existing.has(id)) continue;
    try {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid trip ID.");
      const trip = Planner.imported(guest.get(id), id);
      await api("trips/" + id, "PUT", { revision: 0, operation: uid(), trip });
      existing.add(id);
      copied++;
    } catch (error) {
      if (error.status === 401 || error.status === 429 || error.status >= 500) throw error;
      skipped.push((title || id) + " — " + error.message);
    }
  }
  if (skipped.length) {
    await sync();
    feedback("Copied " + copied + ". These trips remain local only. " + skipped.join(" · "));
    return;
  }
  if (copied) location.reload();
  else feedback("These trips are already in your account.");
});

async function initialize() {
  let session;
  try { session = await api("session"); }
  catch {
    status("Local", "Account service unavailable. Local trips are still available.");
    $("#auth-form").hidden = true;
    feedback("The account service is unavailable. Reload to reconnect.");
  }
  user = session?.user;
  ai = session?.ai;
  if (user) await workspace();
  accountButtons.forEach(button => button.onclick = () => {
    dialog.showModal();
    if (user) $("#sync-now").click();
  });
  addEventListener("storage", e => {
    if (e.key === "account-change") location.reload();
  });
}
async function checkAllowance(count) {
  const session = await api("session");
  if (!session.ai || session.user?.id !== user?.id) throw new Error("Hosted AI is unavailable. Reload and check your account.");
  ai = session.ai;
  renderUsage();
  if (ai.limit - ai.used < count) throw new Error("This trip needs " + count + " hosted requests. You have " +
    Math.max(0, ai.limit - ai.used) + " left today. Choose fewer days or try again after midnight UTC.");
}
window.Cloud = { initialize, headers, checkAllowance, get prefix() { return namespace || ""; }, get ai() { return ai; }, get user() { return user; } };
})();
