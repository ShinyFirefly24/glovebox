/* Glovebox: service records and fuel mileage.
   Everything you enter is stored in this browser (IndexedDB), never on GitHub. */
(() => {
'use strict';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const main = $('main');

/* The page, styles and code have to be from the same update. If they aren't, say so
   instead of leaving buttons that do nothing. Raise all three numbers together. */
const BUILD = '6';
if (document.documentElement.dataset.build !== BUILD || getComputedStyle(document.documentElement).getPropertyValue('--build').trim() !== BUILD) {
  main.innerHTML = `<div class="empty"><h2>This update is only partly here</h2><p>Close the app and open it again in a couple of minutes. If you still see this, upload index.html, styles.css and app.js to GitHub together. Your records are safe.</p></div>`;
  return;
}

/* ---------- Small helpers ---------- */

const pref = {
  get(k) { try { return localStorage.getItem('glovebox.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('glovebox.' + k, v); } catch { /* private mode */ } }
};
const pad = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoOf(new Date());
const toDate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const shortDate = iso => toDate(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const longDate = iso => toDate(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const money = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const miles = n => Math.round(n).toLocaleString('en-US');
/* Blank gives null. Anything that isn't a number of zero or more gives NaN. */
function readNumber(text) {
  const t = String(text).replace(/[$,\s]/g, '');
  if (!t) return null;
  return /^(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
}

/* ---------- Storage ---------- */

let db;
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('glovebox', 1);
    req.onupgradeneeded = () => ['vehicles', 'services', 'fuel', 'photos'].forEach(s => req.result.createObjectStore(s, { keyPath: 'id' }));
    req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); resolve(req.result); };
    req.onerror = () => reject(req.error);
  });
}
/* Runs one all-or-nothing change across the stores. */
function change(work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['vehicles', 'services', 'fuel', 'photos'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
    work(name => tx.objectStore(name));
  });
}
function read(store, method, arg) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store)[method](arg);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const state = {
  vehicles: [], services: [], fuel: [],
  vehicleId: pref.get('vehicle'),
  openId: null, listScroll: 0, showNumbers: false, tab: pref.get('tab') === 'fuel' ? 'fuel' : 'service', searchOpen: false, query: '',
  order: pref.get('order') === 'oldest' ? 'oldest' : 'newest'
};
async function load() {
  [state.vehicles, state.services, state.fuel] = await Promise.all(['vehicles', 'services', 'fuel'].map(s => read(s, 'getAll')));
  state.vehicles.sort((a, b) => a.createdAt - b.createdAt);
  if (!state.vehicles.some(v => v.id === state.vehicleId)) state.vehicleId = state.vehicles[0]?.id ?? null;
}
const vehicle = () => state.vehicles.find(v => v.id === state.vehicleId);
const mine = list => list.filter(x => x.vehicleId === state.vehicleId);

async function commit(work, message, undo) {
  try {
    await change(work);
  } catch (e) {
    toast(e?.name === 'QuotaExceededError' ? 'Not saved. This device is out of storage space.' : 'Not saved. The browser blocked storage.');
    return false;
  }
  await load();
  render();
  if (message) toast(message, undo);
  return true;
}
/* Saves a service that was just changed in place, without redrawing the page, so quick
   taps on a checklist never wait on each other and the keyboard stays open. */
async function saveService(s, also) {
  s.updatedAt = Date.now();
  try { await change(store => { also?.(store); store('services').put(s); }); return true; }
  catch (e) {
    await load(); render();
    toast(e?.name === 'QuotaExceededError' ? 'Not saved. This device is out of storage space.' : 'Not saved. The browser blocked storage.');
    return false;
  }
}
const allPhotos = s => [...(s.photos || []), ...(s.steps || []).flatMap(t => t.photos || [])];

/* ---------- Order of services ---------- */

/* A dated service sits on its date. An undated one sits on the day it was entered. */
const placeInTime = s => s.date || isoOf(new Date(s.createdAt));
const byTime = (a, b) => placeInTime(a).localeCompare(placeInTime(b)) || a.createdAt - b.createdAt;

/* ---------- Search that forgives spelling ---------- */

/* Real words, so a search for "tire" doesn't bring up "wire". */
const KNOWN = new Set(('oil change changed filter air cabin fuel tire tires wire wires wiper wipers brake brakes pad pads rotor rotors caliper battery ' +
  'alternator starter belt belts serpentine timing hose hoses coolant radiator thermostat pump water transmission fluid flush spark plug plugs ' +
  'coil coils alignment balance rotation rotate rotated inspection smog emissions registration muffler exhaust catalytic converter strut struts shock shocks ' +
  'suspension wheel wheels bearing bearings axle clutch steering rack tie rod ball joint sensor light lights headlight headlights taillight bulb bulbs ' +
  'fuse relay window windshield mirror door lock wash wax detail detailing paint dent engine head gasket valve cover seal leak charge recharge ' +
  'refrigerant heater blower motor differential transfer case tune tuneup diagnostic scan recall warranty tow towing patch repair replace replaced ' +
  'mount front rear left right new used parts labor shop dealer dealership').split(' '));
const wordsOf = t => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '').match(/[a-z]+|\d+(?:\.\d+)?/g) || [];

/* Number of slips between two words: a wrong, missing, extra or swapped letter counts as one. */
function slips(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
const letters = w => [...w].sort().join('');
function wordMatches(q, w) {
  if (w.startsWith(q)) return true;
  if (/\d/.test(q) || /\d/.test(w)) return false;
  if (q.length >= 4 && w.includes(q)) return true;
  if (w.length >= 4 && q.length > w.length && q.startsWith(w) && q.length - w.length <= 3) return true; // "brakes" finds "brake"
  if (q.length < 3 || w.length < 3 || (KNOWN.has(q) && KNOWN.has(w))) return false;
  if (q[0] === w[0] && letters(q) === letters(w)) return true;                                       // "break" finds "brake"
  const allowed = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  if (!allowed) return KNOWN.has(w) && w.length === 3 && q[0] === w[0] && slips(q, w) === 1;            // "oyl" finds "oil"
  if (q.length <= 4 && q[0] !== w[0]) return false;
  if (Math.abs(q.length - w.length) <= allowed && slips(q, w) <= allowed) return true;
  return q.length >= 5 && w.length > q.length && slips(q, w.slice(0, q.length)) <= 1;                 // still typing
}
const searchText = s => [s.service, s.place, s.notes, s.date ? longDate(s.date) : '', s.cost != null ? s.cost.toFixed(2) : '', s.odo ?? '',
  ...(s.checklist || []).map(c => c.text), ...(s.steps || []).map(t => t.note)].join(' \n ');
function serviceMatches(s, query) {
  const q = wordsOf(query);
  if (!q.length) return true;
  const words = wordsOf(searchText(s));
  const joined = words.slice(1).map((w, i) => words[i] + w);                                          // "oilchange" finds "oil change"
  return q.every(t => words.some(w => wordMatches(t, w)) || (t.length >= 6 && joined.some(j => !/\d/.test(j) && slips(t, j) <= 1)));
}
function highlight(text, query) {
  const q = wordsOf(query);
  if (!q.length) return esc(text);
  return String(text ?? '').split(/([\p{L}\p{M}\p{N}'’]+)/u).map((part, i) =>
    i % 2 && wordsOf(part).some(w => q.some(t => wordMatches(t, w))) ? `<mark>${esc(part)}</mark>` : esc(part)).join('');
}

/* ---------- Fuel maths ---------- */

/* Miles per gallon needs two full tanks: the miles between them, divided by
   every gallon added after the first, including part fills along the way. */
function withMpg(fills) {
  const list = fills.slice().sort((a, b) => a.odo - b.odo || a.createdAt - b.createdAt).map(f => ({ ...f }));
  let start = null, gallons = 0, cost = 0, priced = true;
  for (const f of list) {
    if (f.missed) { start = null; gallons = 0; cost = 0; priced = true; }
    if (start !== null) { gallons += f.gallons; if (f.total == null) priced = false; else cost += f.total; }
    if (!f.full) continue;
    if (start !== null) {
      if (f.odo <= start) continue;
      f.miles = f.odo - start; f.used = gallons; f.mpg = f.miles / gallons; f.spent = priced ? cost : null;
    }
    start = f.odo; gallons = 0; cost = 0; priced = true;
  }
  return list;
}

/* ---------- Header ---------- */

function renderHeader() {
  const v = vehicle();
  $('carName').textContent = v ? v.name : 'Glovebox';
  $('carSub').textContent = v ? [v.year, v.make, v.model].filter(Boolean).join(' ') : '';
  $('nextOil').hidden = !v;
  const next = v && nextOil(v).at;
  $('nextOil').setAttribute('aria-label', next ? `Next oil change at ${miles(next)} miles` : 'Next oil change, not set');
  const digits = next ? String(Math.round(next)).padStart(6, '0') : '      ';
  const odo = $('odo');
  if (odo.children.length !== digits.length) odo.innerHTML = [...digits].map(() => '<div class="drum"><span>\u00a0\n0\n1\n2\n3\n4\n5\n6\n7\n8\n9</span></div>').join('');
  void odo.offsetWidth; // lets new drums roll into place
  [...digits].forEach((d, i) => { odo.children[i].firstChild.style.transform = `translateY(${d === ' ' ? 0 : -(+d + 1) * 100 / 11}%)`; });
}

/* ---------- Next oil change ---------- */

/* An engine oil change goes by its name, spelling slips included. */
function isOilChange(s) {
  if (s.fuelId) return false; // an additive
  const words = wordsOf(s.service), has = q => words.some(w => wordMatches(q, w));
  return serviceMatches({ service: s.service }, 'oil change') && !['transmission', 'differential', 'gearbox', 'transfer'].some(has);
}
/* The odometer you entered at the last oil change, plus the interval set for that vehicle. */
function nextOil(v) {
  const changes = state.services.filter(s => s.vehicleId === v.id && isOilChange(s));
  const last = changes.filter(s => s.odo != null).sort((a, b) => b.odo - a.odo)[0];
  // A later oil change with no odometer means the older reading is out of date.
  const unread = changes.some(s => s.odo == null && s.date && (!last || s.date > placeInTime(last)));
  return { any: changes.length > 0, unread, last: unread ? null : last?.odo ?? null, at: v.oilInterval && last && !unread ? last.odo + v.oilInterval : null };
}
function oilNote(v) {
  const o = nextOil(v);
  if (o.at) return `Last at ${miles(o.last)}, next at ${miles(o.at)}`;
  if (!o.any) return 'No oil change logged yet';
  if (o.last == null) return 'Your last oil change has no odometer reading';
  return `Last at ${miles(o.last)}. Enter an interval to see the next one.`;
}
async function saveInterval(input) {
  const v = state.vehicles.find(x => x.id === input.dataset.interval), n = readNumber(input.value), note = input.closest('.interval').querySelector('small');
  if (Number.isNaN(n)) { note.textContent = 'Enter the miles as a number, like 5000.'; return; }
  const before = v.oilInterval;
  v.oilInterval = n || null; v.updatedAt = Date.now();
  input.value = v.oilInterval ?? '';
  try { await change(store => store('vehicles').put(v)); } catch { v.oilInterval = before; note.textContent = 'Not saved. The browser blocked storage.'; return; }
  note.textContent = oilNote(v);
  renderHeader();
}

/* ---------- Screens ---------- */

function render() {
  renderHeader();
  document.querySelectorAll('.tabs button').forEach(b => b.dataset.tab === state.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (state.tab === 'settings') renderSettings();
  else if (!vehicle()) main.innerHTML = `<div class="empty"><h2>Add your first vehicle</h2>
    <p>Then you can log its services, keep photos and track its gas mileage.</p>
    <button type="button" class="primary" data-act="add-vehicle">Add vehicle</button></div>`;
  else if (state.tab === 'service' && openService()) renderProject(openService());
  else if (state.tab === 'service') renderService();
  else renderFuel();
}

function renderService() {
  const any = mine(state.services).length;
  main.innerHTML = `<div class="top"><div class="bar"><h1>Service</h1>
      ${any ? `<button type="button" class="icon-button" id="searchToggle" aria-expanded="${state.searchOpen}" aria-controls="searchBox" aria-label="Search services">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg></button>` : ''}
      <button type="button" class="primary add" data-act="add-service">Add service</button></div>
    ${any ? `<div class="search${state.searchOpen ? ' open' : ''}" id="searchBox"><div>
      <input id="searchInput" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search services" placeholder="Try oil change" value="${esc(state.query)}"></div></div>` : ''}</div>
    <div id="serviceList"></div>`;
  renderServiceList();
}

function renderServiceList() {
  const all = mine(state.services);
  const box = $('serviceList');
  if (!all.length) {
    box.innerHTML = `<div class="empty"><h2>No services yet</h2><p>Add the last thing you had done. Only the service itself is required, so older work you can't date is fine too.</p></div>`;
    return;
  }
  const query = state.searchOpen ? state.query.trim() : '';
  const found = all.filter(s => serviceMatches(s, query)).sort(byTime);
  const spent = found.reduce((sum, s) => sum + (s.cost || 0), 0);
  const last = query && found.filter(s => s.date).at(-1);
  if (state.order === 'newest') found.reverse();
  if (!found.length) {
    box.innerHTML = `<div class="empty"><h2>Nothing matches “${esc(query)}”</h2><p>Search looks at the service, place, notes, date and cost for ${esc(vehicle().name)}. Try fewer words.</p></div>`;
    return;
  }
  let year = '';
  const rows = found.map(s => {
    const y = placeInTime(s).slice(0, 4);
    const head = y !== year ? `<li class="year">${y}</li>` : '';
    year = y;
    const place = [s.place && highlight(s.place, query), s.odo != null && !s.fuelId && `${miles(s.odo)} mi`].filter(Boolean).join(', '); // additives already say the mileage
    const work = [s.checklist?.length && `${s.checklist.filter(c => c.done).length} of ${s.checklist.length} checked off`,
      s.steps?.length && `${s.steps.length} disassembly ${s.steps.length === 1 ? 'step' : 'steps'}`].filter(Boolean).join(', ');
    // When the match is in a checklist or step, show the line it came from.
    const hit = query && [...(s.checklist || []).map(c => c.text), ...(s.steps || []).map(t => t.note)].map(t => highlight(t, query)).find(t => t.includes('<mark>'));
    return `${head}<li class="entry"><button type="button" class="entry-main" data-open="${esc(s.id)}">
      <span class="when">${s.date ? shortDate(s.date) : 'No date'}</span>
      <span class="what">${highlight(s.service, query)}</span>
      <span class="cost">${s.cost != null ? money(s.cost) : ''}</span>
      ${place || s.notes || work || hit ? `<span class="more">${place ? `<span>${place}</span>` : ''}${s.notes ? `<span class="notes">${highlight(s.notes, query)}</span>` : ''}${work ? `<span class="work">${work}</span>` : ''}${hit ? `<span class="notes">${hit}</span>` : ''}</span>` : ''}
      </button>${s.photos?.length ? `<div class="thumbs">${s.photos.map((p, i) => `<button type="button" class="thumb" data-photo="${i}" data-of="${esc(s.id)}" aria-label="View photo ${i + 1} for ${esc(s.service)}"><img src="${esc(p.thumb)}" alt=""></button>`).join('')}</div>` : ''}</li>`;
  }).join('');
  const count = `${found.length} ${query ? (found.length === 1 ? 'match' : 'matches') : (found.length === 1 ? 'service' : 'services')}, ${money(spent)}`;
  box.innerHTML = `<div class="under"><span aria-live="polite">${count}${last ? `. Last done ${longDate(last.date)}` : ''}</span>
    <button type="button" class="text-button" data-act="order">${state.order === 'newest' ? 'Newest first' : 'Oldest first'}</button></div>
    <ol class="log">${rows}</ol>`;
}

/* ---------- One service, opened ---------- */

const openService = () => state.openId && state.services.find(s => s.id === state.openId);
const thumbs = (s, photos, step = '') => photos?.length ? `<div class="shots">${photos.map((p, i) => `<button type="button" class="thumb" data-photo="${i}" data-of="${esc(s.id)}" data-step="${esc(step)}" aria-label="View photo ${i + 1}"><img src="${esc(p.thumb)}" alt=""></button>`).join('')}</div>` : '';

function renderProject(s) {
  const facts = [['When', s.date ? longDate(s.date) : 'No date'], ['Where or who', s.place], ['Cost', s.cost != null && money(s.cost)], ['Odometer', s.odo != null && `${miles(s.odo)} mi`]].filter(f => f[1]);
  main.innerHTML = `<div class="project"><div class="top"><div class="bar">
      <button type="button" class="text-button back" data-act="back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>All services</button>
      <span class="gap"></span><button type="button" class="text-button" data-act="edit-service">Edit details</button></div></div>
    <h1>${esc(s.service)}</h1>
    <dl class="details">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    ${s.notes ? `<p class="full-notes">${esc(s.notes)}</p>` : ''}
    <section><h2>Checklist <span id="checkCount"></span></h2>
      <ul class="checklist" id="checklist"></ul>
      <form class="add-check" id="checkForm"><input id="checkInput" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" aria-label="New checklist item" placeholder="Add an item"><button type="submit" class="plain">Add</button></form></section>
    <section><h2>Disassembly</h2>
      ${s.steps?.length ? `<ol class="steps">${s.steps.map((t, i) => `<li><div class="step-head"><h3>Step ${i + 1}</h3><button type="button" class="text-button" data-edit-step="${esc(t.id)}" aria-label="Edit step ${i + 1}">Edit</button></div>
        ${thumbs(s, t.photos, t.id)}${t.note ? `<p>${esc(t.note)}</p>` : ''}</li>`).join('')}</ol>`
      : '<p class="blurb">Photograph each part as it comes off, with a note if you need one. The steps stay in order for putting it back together.</p>'}
      <button type="button" class="primary wide" data-act="add-step">Add disassembly step</button></section>
    <section id="projectPhotos" data-id="${esc(s.id)}"><h2>Photos</h2>${thumbs(s, s.photos)}
      <div class="mini"><button type="button" data-take>Take photo</button><button type="button" data-choose>Choose photos</button></div>
      <p class="error" data-error="photos"></p>
      <input type="file" data-camera accept="image/*" capture="environment" hidden><input type="file" data-library accept="image/*" multiple hidden></section></div>`;
  renderChecklist(s);
}
function renderChecklist(s) {
  const list = s.checklist || [];
  $('checklist').innerHTML = list.map(c => `<li><label><input type="checkbox" data-check="${esc(c.id)}" ${c.done ? 'checked' : ''}><span>${esc(c.text)}</span></label>
    <button type="button" class="drop" data-drop="${esc(c.id)}" aria-label="Remove ${esc(c.text)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>`).join('');
  countChecks(s);
}
function countChecks(s) {
  const list = s.checklist || [], done = list.filter(c => c.done).length;
  $('checkCount').textContent = !list.length ? '' : done === list.length ? 'all done' : `${done} of ${list.length} done`;
}
function openProject(id) {
  state.listScroll = scrollY;
  state.openId = id;
  history.pushState({ project: id }, '');
  render(); scrollTo(0, 0); main.focus({ preventScroll: true });
}
/* The phone's own back button or swipe closes the page too. */
history.scrollRestoration = 'manual';
if (history.state) history.replaceState(null, '');
addEventListener('popstate', e => {
  const id = e.state?.project;
  if (!id && !state.openId) return;
  state.openId = id && state.services.some(s => s.id === id) ? id : null;
  if (state.openId) state.tab = 'service';
  render();
  scrollTo(0, state.openId ? 0 : state.listScroll);
});
main.addEventListener('submit', e => {
  if (e.target.id !== 'checkForm') return;
  e.preventDefault();
  const s = openService(), input = $('checkInput'), text = input.value.trim();
  input.focus();
  if (!text) return;
  (s.checklist ||= []).push({ id: newId(), text, done: false });
  input.value = '';
  renderChecklist(s);
  saveService(s);
});
function dropCheck(id) {
  const s = openService(), at = s.checklist.findIndex(c => c.id === id), [item] = s.checklist.splice(at, 1);
  renderChecklist(s); saveService(s);
  toast('Item removed', () => {
    const now = state.services.find(x => x.id === s.id);
    if (!now) return;
    (now.checklist ||= []).splice(at, 0, item);
    if (openService() === now) renderChecklist(now);
    saveService(now);
  });
}

function renderFuel() {
  const list = withMpg(mine(state.fuel));
  const tanks = list.filter(f => f.mpg);
  const sum = (a, k) => a.reduce((t, x) => t + x[k], 0);
  const avg = tanks.length ? sum(tanks, 'miles') / sum(tanks, 'used') : null;
  const priced = tanks.filter(f => f.spent != null);
  const paid = list.filter(f => f.total != null);
  const facts = [];
  if (tanks.length) {
    facts.push(['Average', `${avg.toFixed(1)} mpg`], ['Last tank', `${tanks.at(-1).mpg.toFixed(1)} mpg`]);
    if (priced.length) facts.push(['Per mile', `$${(sum(priced, 'spent') / sum(priced, 'miles')).toFixed(3)}`]);
  }
  if (paid.length) facts.push(['Total spent', money(sum(paid, 'total'))]);
  const rows = list.slice().reverse().map(f => `<li class="entry"><button type="button" class="entry-main fill-main" data-fuel="${esc(f.id)}">
      <span class="when">${shortDate(f.date)}<br>${f.date.slice(0, 4)}</span>
      <span><span class="what">${miles(f.odo)} mi</span><br>
        <span class="more">${f.gallons} gal${f.total != null ? ` for ${money(f.total)}` : ''}${f.full ? '' : ', part fill'}${f.additives?.length ? `<br>${esc(f.additives.map(a => a.name).join(', '))}` : ''}</span></span>
      <span class="cost">${f.mpg ? `${f.mpg.toFixed(1)} mpg` : ''}</span></button></li>`).join('');
  main.innerHTML = `<div class="bar"><h1>Fuel</h1><button type="button" class="primary add" data-act="add-fuel">Add fill-up</button></div>
    ${!list.length ? `<div class="empty"><h2>No fill-ups yet</h2><p>Next time you fill the tank, enter the odometer, gallons and price. Mileage shows up from your second full tank on.</p></div>` : `
      ${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
      ${tanks.length > 1 ? `<div class="chart" id="chart"></div>` : `<p class="under">${tanks.length ? 'One more full tank starts your mileage chart.' : 'Mileage shows up after your next full tank.'}</p>`}
      <h2 class="year">Fill-ups</h2><ol class="log">${rows}</ol>`}`;
  if (tanks.length > 1) drawChart($('chart'), tanks, avg);
}

function drawChart(box, tanks, avg) {
  const pts = tanks.slice().sort((a, b) => a.date.localeCompare(b.date) || a.odo - b.odo);
  const W = Math.max(280, box.clientWidth), H = 210, L = 34, R = 62, T = 14, B = 28;
  const vals = pts.map(p => p.mpg);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const step = [1, 2, 5, 10, 20, 50, 100].find(s => (hi - lo) / s <= 4) || 200;
  lo = Math.max(0, Math.floor(lo / step) * step - (lo % step === 0 ? step : 0)); hi = Math.ceil(hi / step) * step; if (hi - lo < step * 2) hi += step;
  const t0 = +toDate(pts[0].date), t1 = +toDate(pts.at(-1).date);
  const x = (p, i) => L + (t1 > t0 ? (toDate(p.date) - t0) / (t1 - t0) : i / (pts.length - 1)) * (W - L - R);
  const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const at = pts.map((p, i) => [x(p, i), y(p.mpg)]);
  let grid = '';
  for (let v = lo; v <= hi + 1e-9; v += step) grid += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  const label = iso => toDate(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  box.innerHTML = `<h2>Miles per gallon</h2>
    <svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Miles per gallon over time, from ${vals[0].toFixed(1)} to ${vals.at(-1).toFixed(1)}, average ${avg.toFixed(1)}. Every value is in the list below.">
      ${grid}<line class="avg" x1="${L}" x2="${W - R}" y1="${y(avg)}" y2="${y(avg)}"/><text x="${W - R + 8}" y="${y(avg) + 4}">avg ${avg.toFixed(1)}</text>
      <polyline class="line" points="${at.map(p => p.join(',')).join(' ')}"/>
      ${pts.length <= 40 ? at.map(p => `<circle class="dot" cx="${p[0]}" cy="${p[1]}" r="5"/>`).join('') : ''}
      <circle class="hot" r="7" visibility="hidden"/>
      <text x="${L}" y="${H - 6}">${label(pts[0].date)}</text>
      ${label(pts[0].date) !== label(pts.at(-1).date) ? `<text x="${W - R}" y="${H - 6}" text-anchor="end">${label(pts.at(-1).date)}</text>` : ''}
    </svg><div class="tip" hidden></div>`;
  const svg = box.querySelector('svg'), tip = box.querySelector('.tip'), hot = box.querySelector('.hot');
  const show = e => {
    const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width;
    let k = 0;
    at.forEach((p, i) => { if (Math.abs(p[0] - px) < Math.abs(at[k][0] - px)) k = i; });
    hot.setAttribute('cx', at[k][0]); hot.setAttribute('cy', at[k][1]); hot.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${pts[k].mpg.toFixed(1)} mpg</b><br>${longDate(pts[k].date)}`;
    tip.hidden = false;
    tip.style.top = `${svg.offsetTop + (at[k][1] > 80 ? at[k][1] - 66 : at[k][1] + 14)}px`;
    tip.style.left = `${Math.min(Math.max(0, at[k][0] - tip.offsetWidth / 2), box.clientWidth - tip.offsetWidth)}px`;
  };
  const hide = () => { tip.hidden = true; hot.setAttribute('visibility', 'hidden'); };
  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
}

/* Shows only the last few characters, enough to tell it's the right number. */
const hideMost = n => { const keep = n.length > 6 ? 3 : n.length > 2 ? 1 : 0; return '•'.repeat(n.length - keep) + n.slice(n.length - keep); };

function renderSettings() {
  const theme = pref.get('theme') || 'auto';
  const last = Number(pref.get('backup'));
  const v = vehicle(), license = pref.get('license') || '';
  const row = (key, label, shown, extra = '') => `<div class="number"><div><small>${label}</small>${shown ? `<b>${esc(shown)}</b>` : 'Not added'}</div>${shown ? extra : ''}
    ${shown ? `<button type="button" class="plain" data-copy="${key}" aria-label="Copy ${label}">Copy</button>` : `<button type="button" class="text-button" data-act="${key === 'license' ? 'license' : 'edit-vehicle'}" aria-label="Add ${label}">Add</button>`}</div>`;
  main.innerHTML = `<div class="settings"><section>${state.showNumbers ? '<h2>Quick copy</h2>' : ''}<div id="numbers" ${state.showNumbers ? '' : 'hidden'}>${!state.showNumbers ? '' : `
      ${v ? row('vin', `VIN, ${esc(v.name)}`, v.vin) + row('plate', `License plate, ${esc(v.name)}`, v.plate) + row('policy', `Insurance policy, ${esc(v.name)}`, v.policy) : ''}
      ${row('license', "Driver's license", hideMost(license), `<button type="button" class="text-button" data-act="license" aria-label="Edit driver's license">Edit</button>`)}`}</div>
      <div class="section-action"><button type="button" class="plain" data-act="numbers" aria-expanded="${state.showNumbers}" aria-controls="numbers">${state.showNumbers ? 'Hide' : 'Show'} quick copy</button></div></section>
    <section><h2>Vehicles</h2>
      ${state.vehicles.map(v => `<div class="vehicle"><label><input type="radio" name="vehicle" value="${esc(v.id)}" ${v.id === state.vehicleId ? 'checked' : ''}>
        <span><b>${esc(v.name)}</b><small>${esc([v.year, v.make, v.model].filter(Boolean).join(' '))}</small></span></label>
        <button type="button" class="text-button" data-vehicle="${esc(v.id)}" aria-label="Edit ${esc(v.name)}">Edit</button></div>`).join('')}
      ${state.vehicles.length ? '' : '<p>No vehicles yet.</p>'}
      <div class="section-action"><button type="button" class="primary" data-act="add-vehicle">Add vehicle</button></div></section>
    ${state.vehicles.length ? `<section><h2>Oil change interval</h2>
      ${state.vehicles.map(v => `<div class="interval"><label><b>${esc(v.name)}</b><input data-interval="${esc(v.id)}" inputmode="numeric" autocomplete="off" enterkeyhint="done" value="${esc(v.oilInterval ?? '')}" aria-label="Oil change interval for ${esc(v.name)}, in miles"> miles</label><small>${oilNote(v)}</small></div>`).join('')}</section>` : ''}
    <section><h2>Appearance</h2><div class="themes" role="radiogroup" aria-label="Appearance">
      ${[['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<label><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></section>
    <section><h2>Backup</h2>
      <p>Your records and photos are stored only on this device. Save a backup now and then, and use it to move everything to another phone or computer.</p>
      <p>Backup files aren't locked. They include your VINs, plates and policy numbers, so keep them somewhere private.</p>
      <label class="check"><input type="checkbox" id="backupLicense"> <span>Include my driver's license number</span></label>
      <p>Last backup: ${last ? longDate(isoOf(new Date(last))) : 'never'}</p>
      <div class="section-action"><button type="button" class="primary" data-act="export">Save backup</button>
        <button type="button" class="plain" data-act="import">Restore backup</button></div>
      <input type="file" id="importInput" accept=".json,application/json" hidden></section></div>`;
}

/* ---------- Toast ---------- */

let toastTimer;
function toast(text, action, label = 'Undo') {
  $('toastText').textContent = text;
  $('toastAction').hidden = !action;
  $('toastAction').textContent = label;
  $('toastAction').onclick = action ? () => { $('toast').hidden = true; action(); } : null;
  // An open form covers the page, so the message has to sit inside it.
  (document.querySelector('dialog[open]') || document.body).append($('toast'));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, action ? 9000 : 4000);
}

/* ---------- Forms ---------- */

const fill = (form, values) => { for (const [k, v] of Object.entries(values)) { const f = form.elements[k]; if (f.type === 'checkbox') f.checked = !!v; else f.value = v ?? ''; } };
const showError = (form, name, text) => {
  form.querySelector(`[data-error="${name}"]`).textContent = text;
  return text;
};
const clearErrors = form => form.querySelectorAll('.error').forEach(e => { e.textContent = ''; });
const snapshot = form => JSON.stringify([...form.elements].filter(e => e.name).map(e => e.type === 'checkbox' ? e.checked : e.value)) + (form.querySelector('.photos') ? draftPhotos.map(p => p.id).join() : '');

function openForm(dialogId, title, editing) {
  const dialog = $(dialogId), form = dialog.querySelector('form');
  clearErrors(form);
  form.querySelector('h2').textContent = title;
  form.querySelector('[data-delete]').hidden = !editing;
  dialog.showModal();
  if (editing) form.querySelector('h2').focus(); // no keyboard until a field is tapped
  dialog.scrollTop = 0;
  form.dataset.clean = snapshot(form);
}
function askToClose(dialog) {
  const form = dialog.querySelector('form');
  if (snapshot(form) === form.dataset.clean || confirm('Discard what you entered?')) dialog.close();
}
document.querySelectorAll('dialog:not(.viewer)').forEach(d => {
  d.addEventListener('cancel', e => { if (e.target === d) { e.preventDefault(); askToClose(d); } });
  d.querySelector('[data-cancel]').addEventListener('click', () => askToClose(d));
});
document.querySelectorAll('dialog').forEach(d => d.addEventListener('close', () => { if (d.contains($('toast'))) document.body.append($('toast')); }));

/* On phones the keyboard covers the page, so open forms shrink to the space above it. */
const phone = matchMedia('(max-width: 859px)');
if (window.visualViewport) {
  const vv = visualViewport, root = document.documentElement.style;
  const fit = () => {
    if (vv.scale > 1.05) return; // pinch zoom, not the keyboard
    root.setProperty('--view-height', `${vv.height}px`);
    root.setProperty('--view-top', `${vv.offsetTop}px`);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
}
/* The keyboard's Next key moves through the form instead of saving it half done. */
document.querySelectorAll('.sheet').forEach(form => {
  const steps = [...form.querySelectorAll('input[name]:not([type=checkbox]):not([type=date]), textarea')];
  steps.forEach((field, i) => {
    if (field.tagName === 'TEXTAREA') return;
    field.enterKeyHint = steps[i + 1] ? 'next' : 'done';
    field.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || !phone.matches) return;
      e.preventDefault();
      if (steps[i + 1]) steps[i + 1].focus(); else field.blur();
    });
  });
});

/* ---------- Service form ---------- */

let editing = null, draftPhotos = [];
const COMMON = ['Oil change', 'Tire rotation', 'New tires', 'Wheel alignment', 'Brake pads', 'Brake fluid', 'Battery', 'Engine air filter', 'Cabin air filter', 'Wiper blades', 'Coolant flush', 'Transmission fluid', 'Spark plugs', 'Inspection'];
const options = names => { const seen = new Map(); names.filter(Boolean).forEach(n => { if (!seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n); }); return [...seen.values()].map(n => `<option value="${esc(n)}">`).join(''); };

function editService(s) {
  editing = s || null;
  draftPhotos = (s?.photos || []).map(p => ({ ...p }));
  $('serviceNames').innerHTML = options([...state.services.filter(x => !x.fuelId).map(x => x.service), ...COMMON]);
  $('placeNames').innerHTML = options(state.services.map(x => x.place));
  fill($('serviceForm'), { service: s?.service, date: s?.date, odo: s?.odo, place: s?.place, cost: s?.cost != null ? s.cost.toFixed(2) : '', notes: s?.notes });
  renderDraftPhotos($('serviceForm'));
  openForm('serviceDialog', s ? 'Edit service' : 'Add service', !!s);
}
function renderDraftPhotos(form) {
  form.querySelector('.photos').innerHTML = draftPhotos.map((p, i) => `<div class="photo"><button type="button" class="thumb" data-draft="${i}" aria-label="View photo ${i + 1}"><img src="${esc(p.thumb)}" alt=""></button>
    <button type="button" class="remove" data-remove="${i}" aria-label="Remove photo ${i + 1}">Remove</button></div>`).join('');
}
document.querySelectorAll('.photos').forEach(box => box.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b?.dataset.remove) { draftPhotos.splice(+b.dataset.remove, 1); renderDraftPhotos(box.closest('form')); }
  else if (b?.dataset.draft) openViewer(draftPhotos, +b.dataset.draft);
}));
$('dateToday').onclick = () => { $('serviceDate').value = today(); };
$('dateClear').onclick = () => { $('serviceDate').value = ''; };

$('serviceForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, f = form.elements;
  if (form.dataset.busy) return;
  clearErrors(form);
  const name = f.service.value.trim(), cost = readNumber(f.cost.value), odo = readNumber(f.odo.value);
  let bad = null;
  if (f.date.validity.badInput) bad = showError(form, 'odo', 'Finish the date, or choose No date.') && f.date;
  if (Number.isNaN(cost)) bad = showError(form, 'cost', 'Enter the cost as a number, like 64.99.') && f.cost;
  if (Number.isNaN(odo)) bad = showError(form, 'odo', 'Enter the odometer as a number, like 84210.') && f.odo;
  if (!name) bad = showError(form, 'service', 'Enter what was done.') && f.service;
  if (bad) return bad.focus();
  const old = editing;
  const record = { ...old, id: old?.id || newId(), vehicleId: old?.vehicleId || state.vehicleId, createdAt: old?.createdAt || Date.now(), updatedAt: Date.now(),
    service: name, date: f.date.value, odo, place: f.place.value.trim(), cost, notes: f.notes.value.trim(), photos: draftPhotos.map(({ id, thumb }) => ({ id, thumb })) };
  form.dataset.busy = 1;
  const ok = await commit(store => {
    draftPhotos.filter(p => p.data).forEach(p => store('photos').put({ id: p.id, type: 'image/jpeg', data: p.data }));
    (old?.photos || []).filter(p => !draftPhotos.some(d => d.id === p.id)).forEach(p => store('photos').delete(p.id));
    store('services').put(record);
  });
  delete form.dataset.busy;
  if (ok) { $('serviceDialog').close(); old ? toast('Service saved') : toast(isOilChange(record) && odo == null ? 'Saved. Add the odometer to set your next oil change' : 'Service saved', () => openProject(record.id), 'Open'); }
});
$('serviceForm').querySelector('[data-delete]').onclick = async () => {
  const s = editing, photos = (await Promise.all(allPhotos(s).map(p => read('photos', 'get', p.id)))).filter(Boolean);
  $('serviceDialog').close();
  if (state.openId) { state.openId = null; history.back(); }
  commit(store => { store('services').delete(s.id); photos.forEach(p => store('photos').delete(p.id)); }, 'Service deleted',
    () => commit(store => { photos.forEach(p => store('photos').put(p)); store('services').put(s); }, 'Service restored'));
};

/* ---------- Photos ---------- */

/* Shrinks a photo so small print stays readable without filling the phone. */
async function preparePhoto(source) {
  let img = source, url;
  if (source instanceof Blob) {
    url = URL.createObjectURL(source);
    img = new Image();
    img.src = url;
    try { await img.decode(); } catch { URL.revokeObjectURL(url); throw new Error('unreadable'); }
  }
  const w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
  const draw = max => {
    const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  };
  const blob = await new Promise(r => draw(2000).toBlob(r, 'image/jpeg', .82));
  const thumb = draw(320).toDataURL('image/jpeg', .7);
  if (url) URL.revokeObjectURL(url);
  if (!blob) throw new Error('unreadable');
  return { id: newId(), thumb, data: await blob.arrayBuffer() };
}
/* Photos can go into an open form, or straight onto an open service. */
const photoRoot = el => el.closest('form') || el.closest('#projectPhotos');
async function keepPhotos(root, prepared) {
  if (!prepared.length) return;
  if (root.tagName === 'FORM') { draftPhotos.push(...prepared); return renderDraftPhotos(root); }
  const s = state.services.find(x => x.id === root.dataset.id);
  if (!s) return;
  (s.photos ||= []).push(...prepared.map(({ id, thumb }) => ({ id, thumb })));
  if (await saveService(s, store => prepared.forEach(p => store('photos').put({ id: p.id, type: 'image/jpeg', data: p.data }))) && openService() === s) {
    root.querySelector('.shots')?.remove();
    root.querySelector('h2').insertAdjacentHTML('afterend', thumbs(s, s.photos));
  }
}
async function addPhotos(root, files) {
  showError(root, 'photos', '');
  let failed = 0;
  for (const file of files) {
    try { await keepPhotos(root, [await preparePhoto(file)]); } catch { failed++; }
  }
  if (failed) showError(root, 'photos', `${failed === 1 ? 'One photo' : failed + ' photos'} couldn't be opened here. Save it as a JPG and choose it again.`);
}
document.addEventListener('change', e => {
  if (!e.target.matches('[data-camera], [data-library]')) return;
  const files = [...e.target.files];
  e.target.value = '';
  addPhotos(photoRoot(e.target), files);
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-take], [data-choose]');
  if (!b) return;
  const root = photoRoot(b);
  if ('take' in b.dataset) takePhoto(root); else root.querySelector('[data-library]').click();
});

let stream, webcamRoot, webcamShots = 0;
async function takePhoto(root) {
  // Phones and tablets open their own camera. Computers use the webcam.
  if (matchMedia('(pointer: coarse)').matches || !navigator.mediaDevices?.getUserMedia) return root.querySelector('[data-camera]').click();
  showError(root, 'photos', '');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } });
  } catch {
    showError(root, 'photos', "The camera couldn't be opened. Allow it for this site in your browser, or choose a photo instead.");
    return;
  }
  webcamRoot = root; webcamShots = 0;
  $('webcamCount').textContent = '';
  $('webcamVideo').srcObject = stream;
  $('webcam').showModal();
}
$('webcam').addEventListener('close', () => { stream?.getTracks().forEach(t => t.stop()); stream = null; $('webcamVideo').srcObject = null; });
$('webcamDone').onclick = () => $('webcam').close();
$('webcamSnap').onclick = async () => {
  const video = $('webcamVideo');
  if (!video.videoWidth) return;
  await keepPhotos(webcamRoot, [await preparePhoto(video)]);
  webcamShots++;
  $('webcamCount').textContent = `${webcamShots} ${webcamShots === 1 ? 'photo' : 'photos'} added`;
};

/* ---------- Disassembly steps ---------- */

let editingStep = null;
function openStep(step) {
  editing = editingStep = step || null;
  draftPhotos = (step?.photos || []).map(p => ({ ...p }));
  const s = openService(), number = step ? s.steps.indexOf(step) + 1 : (s.steps?.length || 0) + 1;
  fill($('stepForm'), { note: step?.note });
  $('stepDialog').querySelector('form').dataset.service = s.id;
  renderDraftPhotos($('stepForm'));
  openForm('stepDialog', `Step ${number}`, !!step);
  if (!step) { $('stepTitle').focus(); takePhoto($('stepForm')); } // straight to the camera
}
$('stepForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, note = form.elements.note.value.trim();
  if (form.dataset.busy) return;
  clearErrors(form);
  if (!draftPhotos.length && !note) return showError(form, 'photos', 'Add a photo or write a note first.');
  const s = state.services.find(x => x.id === form.dataset.service), old = editingStep, drafts = draftPhotos;
  const step = { id: old?.id || newId(), createdAt: old?.createdAt || Date.now(), note, photos: drafts.map(({ id, thumb }) => ({ id, thumb })) };
  const gone = (old?.photos || []).filter(p => !drafts.some(d => d.id === p.id));
  form.dataset.busy = 1;
  s.steps = old ? s.steps.map(t => t.id === old.id ? step : t) : [...(s.steps || []), step];
  const ok = await saveService(s, store => {
    drafts.filter(p => p.data).forEach(p => store('photos').put({ id: p.id, type: 'image/jpeg', data: p.data }));
    gone.forEach(p => store('photos').delete(p.id));
  });
  delete form.dataset.busy;
  if (!ok) return;
  $('stepDialog').close();
  render();
  if (!old) main.querySelector('[data-act="add-step"]').scrollIntoView({ block: 'center' });
  toast('Step saved');
});
$('stepForm').querySelector('[data-delete]').onclick = async () => {
  const id = $('stepForm').dataset.service, s = state.services.find(x => x.id === id), step = editingStep, at = s.steps.indexOf(step);
  const photos = (await Promise.all(step.photos.map(p => read('photos', 'get', p.id)))).filter(Boolean);
  $('stepDialog').close();
  s.steps.splice(at, 1);
  if (!await saveService(s, store => photos.forEach(p => store('photos').delete(p.id)))) return;
  render();
  toast('Step deleted', async () => {
    const now = state.services.find(x => x.id === id);
    if (!now) return;
    (now.steps ||= []).splice(at, 0, step);
    if (await saveService(now, store => photos.forEach(p => store('photos').put(p)))) { render(); toast('Step restored'); }
  });
};

let viewing = { list: [], at: 0, url: null };
function openViewer(list, at) { viewing.list = list; $('viewer').showModal(); showPhoto(at); }
async function showPhoto(at) {
  viewing.at = at;
  const p = viewing.list[at], n = viewing.list.length;
  $('viewerPrev').hidden = $('viewerNext').hidden = $('viewerCount').hidden = n < 2;
  $('viewerPrev').disabled = at === 0; $('viewerNext').disabled = at === n - 1;
  $('viewerCount').textContent = `${at + 1} of ${n}`;
  const saved = p.data ? p : await read('photos', 'get', p.id);
  if (viewing.at !== at || viewing.list[at] !== p) return;
  if (viewing.url) URL.revokeObjectURL(viewing.url);
  viewing.url = saved ? URL.createObjectURL(new Blob([saved.data], { type: 'image/jpeg' })) : null;
  $('viewerImg').classList.remove('zoomed');
  $('viewerImg').src = viewing.url || p.thumb;
}
$('viewerPrev').onclick = () => showPhoto(viewing.at - 1);
$('viewerNext').onclick = () => showPhoto(viewing.at + 1);
$('viewerClose').onclick = () => $('viewer').close();
$('viewerImg').onclick = e => e.target.classList.toggle('zoomed');

/* ---------- Fuel form ---------- */

let priceSource = 'ppg';
function openFuel(f) {
  editing = f || null;
  $('additiveNames').innerHTML = options(state.fuel.flatMap(x => (x.additives || []).map(a => a.name)));
  $('additiveRows').innerHTML = '';
  (f?.additives || []).forEach(addAdditiveRow);
  labelAdditives();
  priceSource = f?.total != null ? 'total' : 'ppg';
  fill($('fuelForm'), { odo: f?.odo, gallons: f?.gallons, ppg: f?.ppg != null ? +f.ppg.toFixed(3) : '', total: f?.total != null ? f.total.toFixed(2) : '', date: f?.date || today(), full: f ? f.full : true, missed: f?.missed });
  openForm('fuelDialog', f ? 'Edit fill-up' : 'Add fill-up', !!f);
  previewFuel();
}
/* ---------- Additives ---------- */

function addAdditiveRow(a) {
  $('additiveRows').insertAdjacentHTML('beforeend', `<div class="additive"><input name="additive" list="additiveNames" data-id="${esc(a?.id || newId())}" value="${esc(a?.name)}" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" aria-label="Additive" placeholder="Name of additive">
    <button type="button" class="drop" aria-label="Remove additive"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`);
  return $('additiveRows').lastElementChild.querySelector('input');
}
const labelAdditives = () => { $('addAdditive').textContent = $('additiveRows').children.length ? '+ Add another' : '+ Additives'; };
$('addAdditive').onclick = () => { addAdditiveRow().focus(); labelAdditives(); };
$('additiveRows').addEventListener('click', e => {
  if (!e.target.closest('.drop')) return;
  e.target.closest('.additive').remove();
  labelAdditives();
  $('addAdditive').focus();
});
$('additiveRows').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.target.blur(); } });

/* Each additive has its own entry in the service list, kept in step with the fill-up.
   Anything you retyped on that entry yourself is left as you wrote it. */
const additiveTitle = (name, odo) => `${name} added at ${miles(odo)} miles`;
const additiveServices = fill => state.services.filter(s => s.fuelId === fill.id);
function syncAdditives(store, fill, old) {
  const had = new Map((old?.additives || []).map(a => [a.id, a])), linked = new Map(additiveServices(fill).map(s => [s.additiveId, s]));
  for (const a of fill.additives) {
    const before = had.get(a.id), s = linked.get(a.id), title = additiveTitle(a.name, fill.odo);
    if (!before) store('services').put({ id: newId(), vehicleId: fill.vehicleId, createdAt: Date.now(), updatedAt: Date.now(), fuelId: fill.id, additiveId: a.id,
      service: title, date: fill.date, odo: fill.odo, place: '', cost: null, notes: '', photos: [] });
    else if (s) store('services').put({ ...s, updatedAt: Date.now(),
      service: s.service === additiveTitle(before.name, old.odo) ? title : s.service, date: s.date === old.date ? fill.date : s.date, odo: s.odo === old.odo ? fill.odo : s.odo });
  }
  for (const [id, s] of linked) if (had.has(id) && !fill.additives.some(a => a.id === id)) {
    store('services').delete(s.id);
    allPhotos(s).forEach(p => store('photos').delete(p.id));
  }
}

$('fuelForm').addEventListener('input', e => {
  const f = e.currentTarget.elements;
  if (e.target === f.ppg || e.target === f.total) {
    priceSource = e.target.name;
    if (!e.target.value.trim()) f[priceSource === 'ppg' ? 'total' : 'ppg'].value = '';
  }
  const gallons = readNumber(f.gallons.value), price = readNumber(f[priceSource].value);
  if (gallons > 0 && price != null && !Number.isNaN(price)) {
    if (priceSource === 'ppg') f.total.value = (price * gallons).toFixed(2);
    else f.ppg.value = +(price / gallons).toFixed(3);
  }
  previewFuel();
});
/* Works out the result while you type, so a mistyped odometer is easy to spot. */
function previewFuel() {
  const f = $('fuelForm').elements, odo = readNumber(f.odo.value), gallons = readNumber(f.gallons.value), out = $('fuelPreview');
  const others = mine(state.fuel).filter(x => x.id !== editing?.id);
  out.textContent = '';
  if (!(odo > 0)) return;
  const before = others.filter(x => x.date <= (f.date.value || today())).reduce((m, x) => Math.max(m, x.odo), 0);
  if (odo < before) { out.textContent = `That's lower than your last reading of ${miles(before)}. Check the odometer.`; return; }
  if (!(gallons > 0)) return;
  const me = withMpg([...others, { id: 'draft', odo, gallons, total: null, full: f.full.checked, missed: f.missed.checked, createdAt: editing?.createdAt || Date.now() }]).find(x => x.id === 'draft');
  if (me.mpg) out.textContent = `${miles(me.miles)} miles since the last full tank, ${me.mpg.toFixed(1)} mpg.${me.mpg > 120 || me.mpg < 4 ? ' That looks off, so check the odometer and gallons.' : ''}`;
  else if (!f.full.checked) out.textContent = 'These gallons count toward your next full tank.';
  else out.textContent = 'This is the starting point. Mileage shows up after your next full tank.';
}
$('fuelForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, f = form.elements;
  if (form.dataset.busy) return;
  clearErrors(form);
  const n = Object.fromEntries(['odo', 'gallons', 'ppg', 'total'].map(k => [k, readNumber(f[k].value)]));
  let bad = null;
  if (!f.date.value) bad = showError(form, 'date', 'Enter the date of the fill-up.') && f.date;
  if (Number.isNaN(n.ppg) || Number.isNaN(n.total)) bad = showError(form, 'price', 'Enter the price as a number, like 3.459.') && f[priceSource];
  if (!(n.gallons > 0)) bad = showError(form, 'gallons', 'Enter the gallons shown on the pump.') && f.gallons;
  if (!(n.odo > 0)) bad = showError(form, 'odo', 'Enter the odometer reading.') && f.odo;
  if (bad) return bad.focus();
  const old = editing;
  form.dataset.busy = 1;
  const additives = [...$('additiveRows').querySelectorAll('input')].map(x => ({ id: x.dataset.id, name: x.value.trim() })).filter(a => a.name);
  const record = { id: old?.id || newId(), vehicleId: old?.vehicleId || state.vehicleId, createdAt: old?.createdAt || Date.now(), updatedAt: Date.now(),
    ...n, date: f.date.value, full: f.full.checked, missed: f.missed.checked, additives };
  const added = additives.filter(a => !old?.additives?.some(b => b.id === a.id)).length;
  const ok = await commit(store => { store('fuel').put(record); syncAdditives(store, record, old); });
  delete form.dataset.busy;
  if (ok) { $('fuelDialog').close(); toast(added ? `Fill-up saved, ${added === 1 ? 'additive' : 'additives'} added to Service` : 'Fill-up saved'); }
});
$('fuelForm').querySelector('[data-delete]').onclick = async () => {
  const f = editing, linked = additiveServices(f);
  const photos = (await Promise.all(linked.flatMap(allPhotos).map(p => read('photos', 'get', p.id)))).filter(Boolean);
  $('fuelDialog').close();
  commit(store => {
    store('fuel').delete(f.id);
    linked.forEach(s => store('services').delete(s.id));
    photos.forEach(p => store('photos').delete(p.id));
  }, linked.length ? 'Fill-up and its additives deleted' : 'Fill-up deleted', () => commit(store => {
    photos.forEach(p => store('photos').put(p));
    linked.forEach(s => store('services').put(s));
    store('fuel').put(f);
  }, 'Fill-up restored'));
};

/* ---------- Vehicle form ---------- */

const cleanVin = v => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
/* The 9th character of a North American VIN is a check on the other 16. */
function vinAdvice(vin) {
  if (!vin) return '';
  if (/[IOQ]/.test(vin)) return 'VINs never use the letters I, O or Q. Check for a 1 or 0.';
  if (vin.length !== 17) return `${vin.length} of 17 characters. Cars from before 1981 can have fewer.`;
  if (/^[1-5]/.test(vin)) {
    const value = c => /\d/.test(c) ? +c : { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 }[c];
    const weights = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = [...vin].reduce((t, c, i) => t + value(c) * weights[i], 0) % 11;
    if (vin[8] !== (r === 10 ? 'X' : String(r))) return 'One character looks mistyped. Compare it with your registration.';
  }
  return 'All 17 characters look right.';
}
function openVehicle(v) {
  editing = v || null;
  fill($('vehicleForm'), { name: v?.name, year: v?.year, make: v?.make, model: v?.model, vin: v?.vin, plate: v?.plate, policy: v?.policy });
  $('vinHint').textContent = vinAdvice(v?.vin || '');
  openForm('vehicleDialog', v ? 'Edit vehicle' : 'Add vehicle', !!v);
}
$('vehicleForm').elements.vin.addEventListener('input', e => { $('vinHint').textContent = vinAdvice(cleanVin(e.target.value)); });
$('vehicleForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, f = form.elements;
  if (form.dataset.busy) return;
  clearErrors(form);
  const [year, make, model] = ['year', 'make', 'model'].map(k => f[k].value.trim());
  const name = f.name.value.trim() || [make, model].filter(Boolean).join(' ');
  if (!name) { showError(form, 'name', 'Enter a name, or a make and model.'); return f.name.focus(); }
  const old = editing, record = { ...old, id: old?.id || newId(), createdAt: old?.createdAt || Date.now(), updatedAt: Date.now(), name, year, make, model, vin: cleanVin(f.vin.value),
    plate: f.plate.value.trim().toUpperCase(), policy: f.policy.value.trim() };
  const before = state.vehicleId;
  if (!old) state.vehicleId = record.id;
  form.dataset.busy = 1;
  const ok = await commit(store => store('vehicles').put(record));
  delete form.dataset.busy;
  if (!ok) { state.vehicleId = before; return; }
  pref.set('vehicle', state.vehicleId);
  $('vehicleDialog').close();
  toast('Vehicle saved');
  navigator.storage?.persist?.().catch(() => {}); // asks the browser not to clear the records
});
$('vehicleForm').querySelector('[data-delete]').onclick = async () => {
  const v = editing, services = state.services.filter(s => s.vehicleId === v.id), fuel = state.fuel.filter(f => f.vehicleId === v.id);
  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (!confirm(`Delete ${v.name}, with ${count(services.length, 'service')} and ${count(fuel.length, 'fill-up')}? This can't be undone.`)) return;
  $('vehicleDialog').close();
  await commit(store => {
    store('vehicles').delete(v.id);
    fuel.forEach(f => store('fuel').delete(f.id));
    services.forEach(s => { store('services').delete(s.id); allPhotos(s).forEach(p => store('photos').delete(p.id)); });
  }, 'Vehicle deleted');
  pref.set('vehicle', state.vehicleId || '');
};

/* ---------- Driver's license ---------- */

/* Kept apart from the vehicle records, so backups leave it out unless asked. */
function openLicense() {
  const saved = pref.get('license') || '';
  fill($('licenseForm'), { license: saved });
  openForm('licenseDialog', "Driver's license", !!saved);
}
function saveLicense(value, message) {
  pref.set('license', value);
  if ((pref.get('license') || '') !== value) return showError($('licenseForm'), 'license', 'Not saved. The browser blocked storage.');
  $('licenseDialog').close();
  render();
  toast(message);
}
$('licenseForm').addEventListener('submit', e => {
  e.preventDefault();
  clearErrors(e.target);
  const value = e.target.elements.license.value.trim();
  if (!value) { showError(e.target, 'license', 'Enter your license number.'); return e.target.elements.license.focus(); }
  saveLicense(value, 'Number saved');
});
$('licenseForm').querySelector('[data-delete]').onclick = () => { if (confirm("Delete your driver's license number from this device?")) saveLicense('', 'Number deleted'); };

/* ---------- Quick copy ---------- */

async function copyNumber(button) {
  const key = button.dataset.copy, text = key === 'license' ? pref.get('license') : vehicle()[key];
  let ok = true;
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement('textarea');
    t.value = text; t.style.cssText = 'position:fixed;opacity:0';
    document.body.append(t); t.select(); ok = document.execCommand('copy'); t.remove();
  }
  if (!ok) return toast("Couldn't copy. The browser blocked the clipboard.");
  button.textContent = 'Copied';
  clearTimeout(button.timer);
  button.timer = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
}

/* ---------- Backup ---------- */

const toBase64 = data => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => reject(r.error); r.readAsDataURL(new Blob([data])); });
const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer;

async function exportBackup() {
  const license = $('backupLicense')?.checked ? pref.get('license') : '';
  const parts = [`{"app":"glovebox","version":1,${license ? `"license":${JSON.stringify(license)},` : ''}"vehicles":${JSON.stringify(state.vehicles)},"services":${JSON.stringify(state.services)},"fuel":${JSON.stringify(state.fuel)},"photos":[`];
  const ids = await read('photos', 'getAllKeys');
  for (let i = 0; i < ids.length; i++) {
    const p = await read('photos', 'get', ids[i]);
    parts.push((i ? ',' : '') + JSON.stringify({ id: p.id, data: await toBase64(p.data) }));
  }
  parts.push(']}');
  const file = new File(parts, `glovebox-backup-${today()}.json`, { type: 'application/json' });
  const done = () => { pref.set('backup', Date.now()); if (state.tab === 'settings') renderSettings(); toast('Backup saved'); };
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return done(); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  done();
}

async function importBackup(file) {
  let b;
  try { b = JSON.parse(await file.text()); } catch { /* handled below */ }
  const lists = ['vehicles', 'services', 'fuel', 'photos'];
  if (b?.app !== 'glovebox' || !lists.every(k => Array.isArray(b[k]) && b[k].every(x => x && typeof x.id === 'string'))) return toast("That file isn't a Glovebox backup.");
  const newer = (incoming, current) => { const have = new Map(current.map(x => [x.id, x.updatedAt])); return incoming.filter(x => !have.has(x.id) || x.updatedAt > have.get(x.id)); };
  let photos;
  try { photos = b.photos.map(p => ({ id: p.id, type: 'image/jpeg', data: fromBase64(p.data) })); } catch { return toast('That backup is damaged, so nothing was changed.'); }
  const add = { vehicles: newer(b.vehicles, state.vehicles), services: newer(b.services, state.services), fuel: newer(b.fuel, state.fuel) };
  const wanted = new Set(add.services.flatMap(s => allPhotos(s).map(p => p.id)));
  const n = add.vehicles.length + add.services.length + add.fuel.length;
  if (typeof b.license === 'string' && b.license && !pref.get('license')) pref.set('license', b.license); // never replaces one already here
  if (await commit(store => {
    for (const k of ['vehicles', 'services', 'fuel']) add[k].forEach(x => store(k).put(x));
    photos.filter(p => wanted.has(p.id)).forEach(p => store('photos').put(p));
  }, n ? `Restored ${n} ${n === 1 ? 'record' : 'records'}` : 'Everything in that backup is already here')) pref.set('vehicle', state.vehicleId || '');
}

/* ---------- Taps and typing ---------- */

const actions = {
  'add-vehicle': () => openVehicle(),
  'edit-vehicle': () => openVehicle(vehicle()),
  license: openLicense,
  numbers() { state.showNumbers = !state.showNumbers; renderSettings(); main.querySelector('[data-act=numbers]').focus({ preventScroll: true }); },
  'add-service': () => editService(),
  'edit-service': () => editService(openService()),
  'add-step': () => openStep(),
  back: () => history.back(),
  'add-fuel': () => openFuel(),
  order() { state.order = state.order === 'newest' ? 'oldest' : 'newest'; pref.set('order', state.order); renderServiceList(); },
  export: () => exportBackup().catch(() => toast("The backup couldn't be made. Try again.")),
  import: () => $('importInput').click()
};
main.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.act) actions[d.act]();
  else if (d.copy) copyNumber(b);
  else if (d.open) openProject(d.open);
  else if (d.photo) { const s = state.services.find(x => x.id === d.of); openViewer(d.step ? s.steps.find(t => t.id === d.step).photos : s.photos, +d.photo); }
  else if (d.editStep) openStep(openService().steps.find(t => t.id === d.editStep));
  else if (d.drop) dropCheck(d.drop);
  else if (d.fuel) openFuel(state.fuel.find(f => f.id === d.fuel));
  else if (d.vehicle) openVehicle(state.vehicles.find(v => v.id === d.vehicle));
  else if (b.id === 'searchToggle') toggleSearch();
});
function toggleSearch() {
  state.searchOpen = !state.searchOpen;
  if (!state.searchOpen) state.query = '';
  const input = $('searchInput');
  input.value = state.query;
  $('searchToggle').setAttribute('aria-expanded', state.searchOpen);
  $('searchBox').classList.toggle('open', state.searchOpen);
  if (state.searchOpen) input.focus();
  else $('searchToggle').focus();
  renderServiceList();
}
main.addEventListener('input', e => { if (e.target.id === 'searchInput') { state.query = e.target.value; renderServiceList(); } });
main.addEventListener('keydown', e => { if (e.target.dataset.interval && e.key === 'Enter') e.target.blur(); if (e.target.id === 'searchInput') { if (e.key === 'Escape') toggleSearch(); if (e.key === 'Enter') e.target.blur(); } });
main.addEventListener('change', e => {
  if (e.target.dataset.interval) saveInterval(e.target);
  if (e.target.dataset.check) { const s = openService(); s.checklist.find(c => c.id === e.target.dataset.check).done = e.target.checked; countChecks(s); saveService(s); }
  if (e.target.name === 'vehicle') { state.vehicleId = e.target.value; pref.set('vehicle', state.vehicleId); state.query = ''; state.searchOpen = false; render(); main.querySelector('[name=vehicle]:checked').focus({ preventScroll: true }); }
  if (e.target.name === 'theme') { pref.set('theme', e.target.value); applyTheme(); }
  if (e.target.id === 'importInput') { const file = e.target.files[0]; e.target.value = ''; if (file) importBackup(file); }
});
function go(tab) { state.openId = null; state.showNumbers = false; // the numbers start hidden every time
  state.tab = tab; pref.set('tab', tab); render(); scrollTo(0, 0); }
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.tab); });
$('carButton').onclick = () => state.vehicles.length ? go('settings') : openVehicle();

function applyTheme() {
  const t = pref.get('theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
}
let resizeTimer, lastWidth = innerWidth;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (innerWidth !== lastWidth) { lastWidth = innerWidth; if ($('chart')) renderFuel(); } }, 150); });

/* ---------- Start ---------- */

(async () => {
  try { db = await openDb(); await load(); }
  catch { main.innerHTML = `<div class="empty"><h2>Storage is turned off</h2><p>Glovebox keeps your records in this browser, and the browser is blocking it. Leave private browsing or allow site data, then reload.</p></div>`; return; }
  render();
})();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
