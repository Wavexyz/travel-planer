"use strict";
// This layer uses only locally matched city centers and user-placed pins.
// Google data belongs to the separate Google Maps view.
(() => {
const dialog = document.querySelector("#open-map");
const canvas = document.querySelector("#open-canvas");
let map, resources;
function load() {
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "vendor/leaflet.css";
  document.head.append(css);
  const script = document.createElement("script");
  const ready = new Promise((resolve, reject) => {
    script.onload = resolve;
    script.onerror = reject;
  });
  script.src = "vendor/leaflet.js";
  document.head.append(script);
  return Promise.all([ready, fetch("api/map", { headers: Cloud.headers() }).then(r => r.json())]);
}
dialog.addEventListener("close", () => { map?.remove(); map = null; });
async function open(day, select, pin) {
  const hint = document.querySelector("#map-hint");
  const apply = document.querySelector("#apply-pin");
  const wanted = TRIP_DATA.days.filter(d => !day || d.d === day);
  const markers = [], cities = new Set();
  for (const d of wanted) {
    const city = TRIP_DATA.places[d.city]?.name;
    if (city) cities.add(city.split(",")[0].trim().toLowerCase());
    for (const it of d.items) if (it.pin) markers.push({ point: it.pin, label: "Day " + d.d + " · " + it.t });
  }
  document.querySelector("#map-heading").textContent = select ? "Pin activity" : "Trip map";
  apply.hidden = !select;
  apply.disabled = true;
  hint.textContent = "Loading map…";
  dialog.showModal();
  try {
    const [, { tiles, attribution, centers }] = await (resources ||= load());
    if (!dialog.open) return;
    map = L.map(canvas, { worldCopyJump: true });
    L.tileLayer(tiles, { maxZoom: 19, attribution }).addTo(map);
    const bounds = [];
    const add = (point, label, color) => {
      const title = document.createElement("b");
      title.textContent = label;
      L.circleMarker(point, { radius: 8, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1 }).bindTooltip(title).addTo(map);
      bounds.push(point);
    };
    for (const city of cities) {
      const match = centers.find(c => c[0].toLowerCase() === city);
      if (match) add(match.slice(1), match[0] + " · approximate center", "#8464b6");
    }
    if (!select) for (const m of markers) add(m.point, m.label, "#196ec5");
    hint.textContent = select ? "Click to place a pin, then confirm it. Save the activity to keep it." :
      "Purple dots are approximate city centers. Blue dots are your activity pins. Edit an activity to add a pin.";
    if (pin) map.setView(pin, 15);
    else if (bounds.length) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 12 });
    else map.setView([20, 0], 2);
    if (select) {
      let marker;
      function point(coords) {
        marker?.remove();
        marker = L.circleMarker(coords, { color: "#196ec5", fillOpacity: 0.9 }).addTo(map);
        apply.disabled = false;
        apply.onclick = () => { select(coords); dialog.close(); };
      }
      if (pin) point(pin);
      map.on("click", e => {
        const { lat, lng } = e.latlng.wrap();
        point([lat, lng]);
      });
    }
    requestAnimationFrame(() => map?.invalidateSize());
  } catch {
    resources = null;
    hint.textContent = "The map service is unavailable. Your saved locations are unchanged.";
  }
}
window.OpenMap = { open };
})();
