import { makeGlobe, fitGlobe } from './globe.js?v=32';
import { loadRegions, regionByLabel, searchPlaces, placeFromHit, placeFromRegion } from './places.js';
import { processPhoto, processVideo, isVideo } from './photos.js?v=32';
import { makeStore } from './store.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = makeStore(window.VT_CONFIG || {});

// Edit mode: the public site is view-only. Visiting /add turns this tab into edit mode
// until it's closed or you press Leave edit mode. Saving to the cloud still needs the passcode.
// Signed in on this device = can add and edit. Nothing else turns editing on.
const canEdit = () => store.canEdit();

let regions = [], trips = [], selId = null, globe = null, pinKey = '';

// ---------- helpers
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 16);
const day = s => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = (s, year = true) => day(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
const fmtRange = (a, b) => !a ? '' : (!b || b === a) ? fmtDay(a) : fmtDay(a, a.slice(0, 4) !== b.slice(0, 4)) + ' – ' + fmtDay(b);
const byDate = () => trips.map((t, i) => ({ t, i })).sort((x, y) => (y.t.from || '').localeCompare(x.t.from || '') || x.i - y.i).map(o => o.t);
const tripById = id => trips.find(t => t.id === id);
const regionNote = t => t.region && !t.region.startsWith(t.title) ? t.region : '';
// The towns and cities we stayed in on a trip. A city trip is its own spot.
const spotsOf = t => Array.isArray(t.spots) && t.spots.length ? t.spots.filter(sp => Number.isFinite(sp.lat) && Number.isFinite(sp.lng))
  : t.pin && Number.isFinite(t.lat) && Number.isFinite(t.lng) ? [{ name: t.title, lat: t.lat, lng: t.lng }] : [];
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const nights = t => t.from && t.to ? Math.round((day(t.to) - day(t.from)) / 864e5) : 0;
// Each trip holds up to 10 photos and 2 videos; both live in t.photos, videos marked type: 'video'.
const LIMITS = { photo: 10, video: 2 };
const isVid = p => p.type === 'video';
const countOf = t => ({ photo: t.photos.filter(p => !isVid(p)).length, video: t.photos.filter(isVid).length });
const mediaLabel = t => { const c = countOf(t); return [c.photo ? plural(c.photo, 'photo') : '', c.video ? plural(c.video, 'video') : ''].filter(Boolean).join(' · '); };
const stillOf = p => isVid(p) ? p.poster : p.display;
const keysOf = p => [p.thumb, p.display, p.original, p.poster].filter(Boolean);
// Hotels, restaurants and things we did, kept on t.places as { kind, name, where, link, note }.
const KINDS = {
  stay: { group: 'Where we stayed', one: 'Stay', icon: '<path d="M3 20V8m0 6h18v6M3 14V11a2 2 0 0 1 2-2h5v5m11 0v-3a3 3 0 0 0-3-3h-8"/><circle cx="6.5" cy="11.5" r="1.5"/>' },
  eat: { group: 'Where we ate', one: 'Food', icon: '<path d="M6 3v8a2 2 0 0 0 2 2v8M10 3v8a2 2 0 0 1-2 2M8 3v6m9-6c-1.7 0-3 2-3 5s1.3 4 3 4v9"/>' },
  do: { group: 'What we did', one: 'Activity', icon: '<path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6-5.3-3-5.3 3 1.2-6L3.4 9.3l6-.7z"/>' },
  other: { group: 'Good to know', one: 'Other', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>' },
};
const placesOf = t => Array.isArray(t.places) ? t.places.filter(p => p && p.name) : [];
const BED = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${KINDS.stay.icon}</svg>`;

// ---------- ratings: ½–5 stars in half steps. A trip has one from Jon and one from Tiff; overall is their average.
const okStar = v => { v = Math.round(Number(v) * 2) / 2; return v >= 0.5 && v <= 5 ? v : 0; };
// A rating is { jon, tiff }; the score is the average of whoever rated. (An early hotel rating was a single number.)
const pairOf = r => typeof r === 'number' ? { jon: okStar(r), tiff: okStar(r) } : { jon: okStar(r?.jon), tiff: okStar(r?.tiff) };
const pairScore = r => { const p = pairOf(r), v = [p.jon, p.tiff].filter(Boolean); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
const tripScore = t => pairScore(t.rating);
// Small "Jon ★★★★ · Tiff ★★★★½" line under a rating.
const whoHtml = r => { const p = pairOf(r); return [['Jon', p.jon], ['Tiff', p.tiff]].filter(x => x[1]).map(([n, v]) => `${n} ${starsHtml(v, n)}`).join('<i aria-hidden="true">·</i>'); };
const fmtScore = v => (Math.round(v * 10) / 10).toString();
// Read-only stars that can show halves (an average of 4 and 5 is 4.5).
const starsHtml = (v, label = '') => v ? `<span class="stars" role="img" aria-label="${esc((label ? label + ': ' : '') + fmtScore(v))} out of 5"><span class="s-bg" aria-hidden="true">★★★★★</span><span class="s-fg" aria-hidden="true" style="width:${v / 5 * 100}%">★★★★★</span></span>` : '';
// Editable stars in the editor. Each star has two halves: the left half sets x.5, the right half the whole star.
// Tap the same value again to clear it.
// Hovering previews the value under the pointer, with the number beside the stars.
function paintPick(el, v, preview = false) {
  el.querySelectorAll('.sp-star').forEach((s, n) => { s.style.setProperty('--fill', (v >= n + 1 ? 100 : v >= n + 0.5 ? 50 : 0) + '%'); });
  const out = el.querySelector('.sp-val');
  out.textContent = v ? fmtScore(v) : 'Not rated';
  out.classList.toggle('none', !v); el.classList.toggle('previewing', preview);
}
function setPick(el, v) {
  v = okStar(v); el.dataset.value = v;
  if (!el.children.length) el.innerHTML = [1, 2, 3, 4, 5].map(i => `<span class="sp-star"><span class="sp-fill" aria-hidden="true">★</span>`
    + `<button type="button" class="sp-h" data-v="${i - 0.5}" aria-label="${i - 0.5} stars"></button>`
    + `<button type="button" class="sp-f" data-v="${i}" aria-label="${i} star${i > 1 ? 's' : ''}"></button></span>`).join('')
    + '<span class="sp-val" aria-hidden="true"></span>';
  el.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === v));
  paintPick(el, v);
}
document.addEventListener('pointerover', e => { const b = e.target.closest?.('.stars-pick button'); if (b) paintPick(b.closest('.stars-pick'), +b.dataset.v, true); });
document.addEventListener('pointerout', e => {
  const el = e.target.closest?.('.stars-pick'); if (!el || el.contains(e.relatedTarget)) return;
  paintPick(el, getPick(el));
});
document.addEventListener('focusin', e => { const b = e.target.closest?.('.stars-pick button'); if (b) paintPick(b.closest('.stars-pick'), +b.dataset.v, true); });
document.addEventListener('focusout', e => { const el = e.target.closest?.('.stars-pick'); if (el && !el.contains(e.relatedTarget)) paintPick(el, getPick(el)); });
const getPick = el => okStar(el?.dataset.value);
document.addEventListener('click', e => {
  const b = e.target.closest('.stars-pick button'); if (!b) return;
  const el = b.closest('.stars-pick'); setPick(el, getPick(el) === +b.dataset.v ? 0 : +b.dataset.v);
});
// Links open in a new tab; only http(s) addresses are kept, and a bare domain gets https:// added.
const safeUrl = u => {
  u = String(u || '').trim();
  if (!u) return '';
  try { const x = new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : 'https://' + u); return /^https?:$/.test(x.protocol) && x.hostname.includes('.') ? x.href : ''; }
  catch (e) { return ''; }
};
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const photoOrder = t => { const c = t.photos.find(p => p.id === t.cover); return c ? [c, ...t.photos.filter(p => p !== c)] : t.photos; };
const regionOf = t => regions.find(f => f.properties.label === t.region);
const PIN = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';

// A little map of a trip's state or country: its neighbours in the dark, the place itself
// lit green, and a dot for each town we stayed in. Used where a trip has no photos yet.
const artCache = new Map();
function tripArt(t, w = 480, h = 300, labels = true) {
  const f = regionOf(t);
  if (!f || !window.d3) return '';
  const key = [t.id, t.region, w, h, labels, JSON.stringify(spotsOf(t))].join('|');
  if (artCache.has(key)) return artCache.get(key);
  const [lng, lat] = d3.geoCentroid(f), pad = Math.min(w, h) * 0.14;
  const proj = d3.geoAzimuthalEqualArea().rotate([-lng, -lat]).clipAngle(60)
    .fitExtent([[pad, pad], [w - pad, h - pad]], f);
  const [[x0, y0], [x1, y1]] = d3.geoPath(proj).bounds(f);
  proj.clipExtent([[x0 - w, y0 - h], [x1 + w, y1 + h]]);
  const path = d3.geoPath(proj);
  const near = regions.filter(r => r !== f).map(r => path(r)).filter(Boolean)
    .map(d => `<path d="${d}" class="ta-land"/>`).join('');
  const dots = spotsOf(t).map(sp => {
    const pt = proj([sp.lng, sp.lat]);
    if (!pt) return '';
    const [x, y] = pt.map(v => v.toFixed(1)), up = sp.side === 'top', down = sp.side === 'bottom';
    const lx = up || down ? x : (+x + 9).toFixed(1), ly = up ? (+y - 10).toFixed(1) : down ? (+y + 20).toFixed(1) : (+y + 5).toFixed(1);
    return `<circle cx="${x}" cy="${y}" r="5" class="ta-dot"/>` + (labels ? `<text x="${lx}" y="${ly}" class="ta-txt" text-anchor="${up || down ? 'middle' : 'start'}">${esc(sp.name)}</text>` : '');
  }).join('');
  const svg = `<svg class="ta" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Map of ${esc(t.region)}">${near}<path d="${path(f)}" class="ta-lit"/>${dots}</svg>`;
  artCache.set(key, svg);
  return svg;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 4200);
}

// ---------- data
async function mutate(fn) {
  trips = await store.mutate(fn, trips);
  if (!tripById(selId)) selId = byDate()[0]?.id ?? null;
  render();
}

function fillDatesFromPhotos(t) {
  if (t.from) return;
  const ds = t.photos.map(p => p.takenAt).filter(Boolean).sort();
  if (ds.length) { t.from = ds[0].slice(0, 10); t.to = ds[ds.length - 1].slice(0, 10); }
}

// Saves picked photos and videos, two or three at a time, committing them to the trip in
// batches so a dropped connection halfway through keeps what already made it.
// Anything over the trip's 10 photos / 2 videos is skipped before any upload starts.
// SHA-256 of the file's bytes, so the same photo picked again is recognised.
async function fingerprint(f) {
  if (!crypto.subtle || f.size > 300 * 1024 * 1024) return '';
  try { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''); }
  catch (e) { return ''; }
}
async function uploadPhotos(tripId, files, report) {
  const t0 = tripById(tripId), have = t0 ? countOf(t0) : { photo: 0, video: 0 };
  const room = { photo: LIMITS.photo - have.photo, video: LIMITS.video - have.video };
  const queue = [], skipped = { photo: 0, video: 0, dup: 0 };
  // Skip exact copies of a file already in this trip, or picked twice in this batch.
  report('Checking for duplicates…');
  const seen = new Set((t0?.photos || []).map(p => p.hash).filter(Boolean)), hashes = new Map();
  const fresh = [];
  for (const f of files) {
    const h = await fingerprint(f);
    if (h && seen.has(h)) { skipped.dup++; continue; }
    if (h) { seen.add(h); hashes.set(f, h); }
    fresh.push(f);
  }
  files = fresh;
  // Photos take a slot up front. Videos take one only once they pass the length and size
  // checks, so a rejected clip doesn't use up a place a good one could have.
  for (const f of files) {
    if (isVideo(f)) { if (room.video > 0) queue.push(f); else skipped.video++; }
    else if (room.photo > 0) { room.photo--; queue.push(f); } else skipped.photo++;
  }
  const total = queue.length, problems = [];
  let added = 0; const addedBy = { photo: 0, video: 0 };
  let done = 0, failed = 0, pending = [], chain = Promise.resolve();
  const flush = () => {
    const batch = pending; pending = [];
    if (batch.length) chain = chain.then(() => mutate(list => {
      const t = list.find(x => x.id === tripId);
      if (!t) return;
      // Enforce the limits again here, in case the other person added some meanwhile.
      const c = countOf(t);
      for (const rec of batch) {
        const k = isVid(rec) ? 'video' : 'photo';
        if (rec.hash && t.photos.some(p => p.hash === rec.hash)) continue;
        if (c[k] < LIMITS[k]) { c[k]++; t.photos.push(rec); }
      }
      t.photos.sort((a, b) => (a.takenAt || '~').localeCompare(b.takenAt || '~'));
      if (!t.cover && t.photos[0]) t.cover = (t.photos.find(p => !isVid(p)) || t.photos[0]).id;
      fillDatesFromPhotos(t);
    }));
    return chain;
  };
  const work = async () => {
    while (queue.length) {
      const file = queue.shift(), id = newId();
      try {
        let rec;
        if (isVideo(file)) {
          const v = await processVideo(file);
          if (room.video <= 0) { skipped.video++; done++; continue; }
          room.video--;
          rec = { id, type: 'video', name: file.name, display: `display/${tripId}/${id}.${v.ext}`, poster: `display/${tripId}/${id}-p.${v.poster.ext}`, thumb: `thumbs/${tripId}/${id}.${v.thumb.ext}`, original: '', w: v.meta.w, h: v.meta.h, duration: v.meta.duration, takenAt: v.meta.takenAt };
          await store.putPhoto(rec.poster, v.poster.blob);
          await store.putPhoto(rec.thumb, v.thumb.blob);
          await store.putPhoto(rec.display, file);
        } else {
          const { meta, display, thumb } = await processPhoto(file);
          const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
          rec = { id, name: file.name, display: `display/${tripId}/${id}.${display.ext}`, thumb: `thumbs/${tripId}/${id}.${thumb.ext}`, original: store.keepsOriginals ? `originals/${tripId}/${id}.${ext}` : '', w: display.w, h: display.h, takenAt: meta.takenAt || '', lat: meta.lat ?? null, lng: meta.lng ?? null };
          await store.putPhoto(rec.display, display.blob);
          await store.putPhoto(rec.thumb, thumb.blob);
          if (rec.original) await store.putPhoto(rec.original, file);
        }
        if (hashes.has(file)) rec.hash = hashes.get(file);
        pending.push(rec); added++; addedBy[isVid(rec) ? 'video' : 'photo']++;
        if (pending.length >= 8) flush();
      } catch (e) { failed++; problems.push(e.message); console.warn(file.name, e); }
      done++;
      report(`Saving: ${done} of ${total}` + (failed ? ` · ${failed} couldn't be added` : ''));
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, total) }, work));
  await flush();
  return { added, addedBy, failed, problems, skipped };
}

// One line that sums up an upload: what went in, what was skipped and why.
function uploadSummary(res) {
  const out = [];
  const what = r => [r.addedBy.photo ? plural(r.addedBy.photo, 'photo') : '', r.addedBy.video ? plural(r.addedBy.video, 'video') : ''].filter(Boolean).join(' and ');
  if (res.added) out.push(`Added ${what(res)}.`);
  if (res.skipped.photo) out.push(`Skipped ${plural(res.skipped.photo, 'photo')}: a trip holds ${LIMITS.photo}.`);
  if (res.skipped.dup) out.push(`Skipped ${plural(res.skipped.dup, 'duplicate')}: already in this trip.`);
  if (res.skipped.video) out.push(`Skipped ${plural(res.skipped.video, 'video')}: a trip holds ${LIMITS.video}.`);
  out.push(...res.problems);
  return out.length ? out : ['Nothing to add.'];
}

// ---------- globe
function renderGlobe() {
  if (!globe) return;
  const lit = new Set(trips.map(t => t.region)), on = f => lit.has(f.properties.label);
  globe.polygonCapColor(f => on(f) ? '#8fd96b' : '#10182f')
       .polygonSideColor(f => on(f) ? 'rgba(255,207,110,.55)' : 'rgba(10,16,34,.8)')
       .polygonStrokeColor(f => on(f) ? '#fff4c8' : 'rgba(255,207,110,.14)')
       .polygonAltitude(f => on(f) ? 0.028 : 0.005);
  const pk = JSON.stringify(trips.map(t => [t.id, spotsOf(t)]));
  if (pk !== pinKey) {
    pinKey = pk;
    // One dot per place we stayed.
    const placed = trips.flatMap(t => spotsOf(t).map(sp => ({ id: t.id, title: sp.name, lat: sp.lat, lng: sp.lng, side: sp.side || 'right' })));
    globe.ringsData(placed).labelsData(placed);
  }
}

// Camera that frames a trip's whole state or country so it fills most of the view.
// Altitude is in globe radii above the surface, seen through a 50° field of view (see FlatGlobe.radius).
function viewFor(t) {
  const f = regions.find(r => r.properties.label === t.region);
  if (!f || !window.d3) return { lat: t.lat, lng: t.lng, altitude: 0.6 };
  const [[w, s], [e, n]] = d3.geoBounds(f);
  const span = Math.max(d3.geoDistance([w, s], [e, n]), d3.geoDistance([w, n], [e, s]), 0.02);
  const [lng, lat] = d3.geoInterpolate([w, s], [e < w ? e + 360 : e, n])(0.5);
  const el = $('#globe'), aspect = el.clientWidth / Math.max(1, el.clientHeight);
  const half = Math.atan(Math.tan(25 * Math.PI / 180) * Math.min(1, aspect)) * 0.7;
  const a = Math.min(span, 2.6) / 2;
  const altitude = Math.max(0.14, Math.cos(a) + Math.sin(a) / Math.tan(half) - 1);
  return { lat, lng, altitude };
}

// The trip the camera is zoomed in on. Tapping that same place again opens the trip.
let zoomedId = null;
const HOME_ALT = 0.7;
function fly(t) {
  if (!globe || !Number.isFinite(t.lat)) return;
  zoomedId = t.id;
  if (globe.pause) globe.pause(); else globe.controls().autoRotate = false;
  globe.pointOfView(viewFor(t), motion ? 1500 : 0);
}

// ---------- side panel
function render() { renderGlobe(); renderSide(); renderTrips(); renderTrip(); renderStats(); renderChrome(); }

function renderSide() {
  const editing = canEdit();
  $('#count').textContent = plural(trips.length, 'trip');
  const regs = new Set(trips.map(t => t.region));
  const states = [...regs].filter(r => r.endsWith(', USA')).length;
  const countries = new Set([...regs].map(r => r.endsWith(', USA') ? 'USA' : r)).size;
  $('#dark').textContent = `${195 - countries} countries and ${50 - states} US states are still in the dark.`;
  $('#list').innerHTML = trips.length ? byDate().map(t => {
    const id = esc(t.id), when = fmtRange(t.from, t.to), name = esc(t.title);
    return `<li class="${t.id === selId ? 'on' : ''}">
      <a class="open" href="#/trip/${id}"><span class="nm">${name}</span><span class="dt">${esc(when || 'Dates not set')}${mediaLabel(t) ? ' · ' + mediaLabel(t) : ''}</span></a>
      ${editing ? `<button class="ico" data-act="edit" data-id="${id}" aria-label="Edit ${name}" title="Edit"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>` : ''}
      <button class="ico pin" data-act="fly" data-id="${id}" aria-label="Show ${name} on the globe" title="Show on globe">${PIN}</button>
    </li>`;
  }).join('') : '<li class="empty">No trips yet.</li>';
}

// First tap on a lit place zooms in; a second tap on the same place opens its trip page.
function tapPlace(id) {
  const t = tripById(id); if (!t) return;
  if (zoomedId === id) { go('#/trip/' + id); return; }
  select(id);
  toast(`Tap ${t.title} again to open the trip.`);
}
function select(id, doFly = true) {
  selId = id; renderSide();
  const t = tripById(id);
  if (t && doFly) fly(t);
}

$('#list').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.dataset.id, act = b.dataset.act;
  if (act === 'fly') select(id);
  if (act === 'edit') openEditor(id);
});
$('#mode').addEventListener('click', e => {
  if (e.target.id === 'signout') { store.lock(); render(); toast('Signed out on this device.'); }
});
// The + in the top bar is the only way in: it asks for the passcode first if this device isn't signed in.
$('#addBtn').addEventListener('click', () => canEdit() ? openEditor() : openSignin());
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

// ---------- add / edit a trip
const ed = $('#editor');
let draft = null, lastHits = [], busy = false, delArmed = false;

function showChosen() {
  const p = draft.place;
  $('#chosen').innerHTML = p ? `Lights up <b>${esc(p.region)}</b>${p.pin ? ` with a pin at ${esc(p.title)}` : ''}` : '';
}
function resetDelete() { delArmed = false; $('#delTrip').textContent = 'Delete trip'; }
function setBusy(on) { busy = on; $('#saveBtn').disabled = on; }

// Editor rows: hotels & places (kind, name, town, notes, and a rating for hotels) and activities
// (name, town, notes). Older entries may carry a website link; it's kept as it was.
const ROW_KINDS = ['stay', 'eat', 'other'];
function addPlaceRow(p = {}, act = false) {
  const row = document.createElement('div');
  row.className = 'prow' + (act ? ' act' : '');
  const kind = act ? 'do' : ROW_KINDS.includes(p.kind) ? p.kind : 'stay';
  row.innerHTML = (act ? '' : `<select class="p-kind" aria-label="Kind">${ROW_KINDS.map(k => `<option value="${k}"${kind === k ? ' selected' : ''}>${KINDS[k].one}</option>`).join('')}</select>`)
    + `<input class="p-name" placeholder="${act ? 'e.g. Duck boat tour' : 'Name, e.g. AKA Back Bay'}" aria-label="${act ? 'Activity' : 'Name'}" value="${esc(p.name || '')}">`
    + `<button type="button" class="p-del" aria-label="Remove">×</button>`
    + `<input class="p-where" placeholder="Town or area" aria-label="Town or area" value="${esc(p.where || '')}">`
    + `<textarea class="p-note" rows="2" placeholder="${act ? 'Notes: tips, what it cost, would we go again…' : 'Notes: room, price, what to order…'}" aria-label="Notes">${esc(p.note || '')}</textarea>`
    + `<div class="p-rate"><div class="rate-row"><span>Jon</span><div class="stars-pick p-jon" role="group" aria-label="Jon's rating"></div></div>`
    + `<div class="rate-row"><span>Tiff</span><div class="stars-pick p-tiff" role="group" aria-label="Tiff's rating"></div></div></div>`;
  row._extra = { link: p.link || '' };
  const pr = pairOf(p.rating); setPick(row.querySelector('.p-jon'), pr.jon); setPick(row.querySelector('.p-tiff'), pr.tiff);
  $(act ? '#actRows' : '#placeRows').appendChild(row);
  return row;
}
function readPlaceRows() {
  return [...document.querySelectorAll('#placeRows .prow, #actRows .prow')].map(r => {
    const kind = r.querySelector('.p-kind')?.value || 'do';
    return { kind, name: r.querySelector('.p-name').value.trim(), ...r._extra,
      where: r.querySelector('.p-where').value.trim(), note: r.querySelector('.p-note').value.trim(),
      rating: { jon: getPick(r.querySelector('.p-jon')), tiff: getPick(r.querySelector('.p-tiff')) } };
  }).filter(p => p.name);
}
$('#addPlaceRow').addEventListener('click', () => addPlaceRow().querySelector('.p-name').focus());
$('#addActRow').addEventListener('click', () => addPlaceRow({}, true).querySelector('.p-name').focus());
for (const id of ['#placeRows', '#actRows']) $(id).addEventListener('click', e => { const b = e.target.closest('.p-del'); if (b) b.closest('.prow').remove(); });
// Enter in a name box adds the next row instead of submitting the whole form.
for (const [id, act] of [['#placeRows', false], ['#actRows', true]]) $(id).addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('.p-name')) { e.preventDefault(); addPlaceRow(act ? {} : { kind: e.target.closest('.prow').querySelector('.p-kind').value }, act).querySelector('.p-name').focus(); }
});

function openEditor(id = null, place = null) {
  if (!canEdit()) return;
  const t = id ? tripById(id) : null;
  draft = { id: t ? t.id : null, place: t ? { title: t.title, where: t.where || t.region, region: t.region, lat: t.lat, lng: t.lng, pin: t.pin } : place };
  $('#editForm').reset(); $('#results').innerHTML = ''; $('#editStatus').textContent = '';
  $('#editTitle').textContent = t ? 'Edit ' + t.title : 'Bring the sun up somewhere new';
  $('#saveBtn').textContent = t ? 'Save' : 'Light it up';
  $('#delTrip').hidden = !t; resetDelete();
  $('#fTitle').value = t ? t.title : place ? place.title : '';
  $('#fFrom').value = t?.from || ''; $('#fTo').value = t?.to || ''; $('#fNote').value = t?.note || '';
  $('#placeRows').innerHTML = ''; $('#actRows').innerHTML = '';
  for (const p of t ? placesOf(t) : []) addPlaceRow(p, p.kind === 'do');
  setPick($('#rJon'), t?.rating?.jon); setPick($('#rTiff'), t?.rating?.tiff);
  showChosen(); ed.showModal();
  (t ? $('#fTitle') : $('#q')).focus();
}

function choose(place) {
  const prev = draft.place;
  draft.place = place;
  const title = $('#fTitle');
  if (!title.value || (prev && title.value === prev.title)) title.value = place.title;
  showChosen();
}

async function find() {
  const q = $('#q').value.trim(), out = $('#results');
  if (!q) return;
  out.innerHTML = '<li class="hint">Searching…</li>';
  try {
    lastHits = await searchPlaces(q);
    out.innerHTML = lastHits.length
      ? lastHits.map((h, i) => `<li><button type="button" data-i="${i}">${esc(h.display_name)}</button></li>`).join('')
      : '<li class="hint">Nothing found. Try adding the state or country, or pick one below.</li>';
  } catch (e) {
    out.innerHTML = '<li class="hint">Search isn\'t available right now. Pick a state or country below instead.</li>';
  }
}
$('#findBtn').addEventListener('click', find);
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); find(); } });
$('#results').addEventListener('click', e => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  choose(placeFromHit(regions, lastHits[+b.dataset.i]));
  $('#results').innerHTML = '';
});
$('#regionPick').addEventListener('input', e => { const f = regionByLabel(regions, e.target.value); if (f) choose(placeFromRegion(f)); });
ed.addEventListener('cancel', e => { if (busy) e.preventDefault(); });

$('#editForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (busy) return;
  const status = $('#editStatus'), place = draft.place;
  if (!place || !place.region) { status.textContent = 'Search for the place, or pick a state or country, first.'; $('#q').focus(); return; }
  const from = $('#fFrom').value, to = $('#fTo').value;
  if (from && to && to < from) { status.textContent = 'The end date is before the start date.'; return; }
  const id = draft.id || newId(), isNew = !draft.id;
  const fields = { title: $('#fTitle').value.trim() || place.title, where: place.where || place.region, region: place.region, lat: place.lat, lng: place.lng, pin: !!place.pin, from, to, note: $('#fNote').value.trim(), places: readPlaceRows(), rating: { jon: getPick($('#rJon')), tiff: getPick($('#rTiff')) } };
  setBusy(true); status.textContent = 'Saving…';
  try {
    await mutate(list => {
      const t = list.find(x => x.id === id);
      if (t && (t.lat !== fields.lat || t.lng !== fields.lng)) delete t.spots; // moved to a new place
      if (t) Object.assign(t, fields); else list.push({ id, ...fields, cover: '', photos: [] });
    });
    selId = id;
    const files = [...$('#fPhotos').files];
    let res = null;
    if (files.length) res = await uploadPhotos(id, files, m => { status.textContent = m; });
    setBusy(false); ed.close(); if (view === 'map') select(id); else if (isNew) go('#/trip/' + id);
    toast((isNew ? `${fields.title} is on the map.` : 'Saved.') + (res && (res.failed || res.skipped.photo || res.skipped.video || res.skipped.dup) ? ' ' + uploadSummary(res).join(' ') : ''));
  } catch (err) {
    setBusy(false); status.textContent = 'Could not save: ' + err.message;
  }
});

$('#delTrip').addEventListener('click', async () => {
  const t = tripById(draft.id);
  if (!t) return;
  if (!delArmed) { delArmed = true; $('#delTrip').textContent = `Tap again to delete ${t.title}` + (t.photos.length ? ` and its ${mediaLabel(t).replace(' · ', ' and ')}` : ''); return; }
  setBusy(true);
  try {
    await mutate(list => { const i = list.findIndex(x => x.id === t.id); if (i >= 0) list.splice(i, 1); });
    for (const p of t.photos) for (const k of keysOf(p)) store.delPhoto(k).catch(() => {});
    setBusy(false); ed.close(); if (view === 'trip') go('#/trips', true); toast(`${t.title} is back in the dark.`);
  } catch (err) { setBusy(false); $('#editStatus').textContent = 'Could not delete: ' + err.message; }
});

// ---------- sign in (cloud only)
function openSignin() { $('#signinForm').reset(); $('#signinStatus').textContent = ''; $('#signinDlg').showModal(); $('#pass').focus(); }
$('#signinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const st = $('#signinStatus');
  st.textContent = 'Checking…';
  try {
    if (await store.unlock($('#pass').value)) { $('#signinDlg').close(); render(); openEditor(); }
    else st.textContent = "That passcode didn't work.";
  } catch (err) { st.textContent = 'Could not reach the server: ' + err.message; }
});

// ---------- pages: #/ (map), #/trips, #/trip/<id>
let view = 'map', albumId = null, albumBusy = false;

function renderChrome() {
  const editing = canEdit();
  document.querySelectorAll('[data-nav]').forEach(a => {
    const on = a.dataset.nav === (view === 'trip' ? 'trips' : view);
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  $('#mode').innerHTML = store.mode === 'local' ? 'Saving to this browser only until photo storage is connected.'
    : editing ? 'Signed in on this device. <button id="signout">Sign out</button>' : '';
}

function renderTrips() {
  if (view !== 'trips') return;
  const regs = new Set(trips.map(t => t.region));
  const states = [...regs].filter(r => r.endsWith(', USA')).length;
  const countries = new Set([...regs].map(r => r.endsWith(', USA') ? 'USA' : r)).size;
  const n = trips.reduce((sum, t) => sum + nights(t), 0);
  const stat = (v, l) => `<li><b>${v}</b><span>${l}</span></li>`;
  $('#stats').innerHTML = stat(trips.length, trips.length === 1 ? 'trip' : 'trips') + stat(countries, countries === 1 ? 'country' : 'countries')
    + stat(states, states === 1 ? 'US state' : 'US states') + (n ? stat(n, n === 1 ? 'night away' : 'nights away') : '');
  // Group by the year each trip started, newest first. Each year folds up; folded years are remembered.
  const groups = new Map();
  for (const t of byDate()) { const y = (t.from || '').slice(0, 4) || 'No date'; if (!groups.has(y)) groups.set(y, []); groups.get(y).push(t); }
  const shut = foldedYears();
  $('#cards').innerHTML = [...groups].map(([y, list]) => {
    const open = !shut.has(y), nn = list.reduce((sum, t) => sum + nights(t), 0);
    return `<section class="year${open ? '' : ' shut'}">
      <h2 class="year-h"><button class="year-btn" data-year="${esc(y)}" aria-expanded="${open}" aria-controls="yr-${esc(y)}">
        <svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
        <span class="yr">${esc(y)}</span><span class="yr-meta">${esc([plural(list.length, 'trip'), nn ? plural(nn, 'night') : ''].filter(Boolean).join(' · '))}</span>
      </button></h2>
      <div class="cards" id="yr-${esc(y)}"${open ? '' : ' hidden'}>${list.map(cardHtml).join('')}</div>
    </section>`;
  }).join('');
}
const FOLD_KEY = 'vt-folded-years';
function foldedYears() { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch (e) { return new Set(); } }
$('#cards').addEventListener('click', e => {
  const b = e.target.closest('.year-btn'); if (!b) return;
  const y = b.dataset.year, shut = foldedYears(), open = b.getAttribute('aria-expanded') !== 'true';
  if (open) shut.delete(y); else shut.add(y);
  try { localStorage.setItem(FOLD_KEY, JSON.stringify([...shut])); } catch (err) {}
  b.setAttribute('aria-expanded', open);
  b.closest('.year').classList.toggle('shut', !open);
  document.getElementById('yr-' + y).hidden = !open;
});
function cardHtml(t) {
  const when = fmtRange(t.from, t.to), sp = spotsOf(t).map(x => x.name).filter(x => x !== t.title);
  const meta = [when, nights(t) ? plural(nights(t), 'night') : '', mediaLabel(t)].filter(Boolean);
  const hotels = placesOf(t).filter(p => p.kind === 'stay').map(p => p.name);
  return `<a class="card" href="#/trip/${esc(t.id)}">
    <div class="card-art">${tripArt(t, 480, 300, false)}</div>
    <div class="card-body">
      <p class="eyebrow">${esc(regionNote(t) || (t.region.endsWith(', USA') ? 'USA' : t.region))}</p>
      <h2>${esc(t.title)}</h2>
      <p class="card-meta">${esc(meta.join(' · ') || 'Dates not set')}</p>
      ${tripScore(t) ? `<p class="card-rate">${starsHtml(tripScore(t), 'Overall')}<b>${fmtScore(tripScore(t))}</b></p>` : ''}
      ${hotels.length ? `<p class="card-hotel">${BED}<span><span class="sr">Hotel: </span>${esc(hotels.join(' · '))}</span></p>` : ''}
      ${sp.length ? `<p class="card-spots">${PIN}${esc(sp.join(' · '))}</p>` : ''}
    </div>
  </a>`;
}

function renderTrip() {
  if (view !== 'trip') return;
  const t = tripById(albumId);
  if (!t) { go('#/trips', true); return; }
  const editing = canEdit(), when = fmtRange(t.from, t.to), n = nights(t);
  document.title = `${t.title} · Jon & Tiff's Vacations`;
  $('#tripArt').innerHTML = tripArt(t, 640, 440, true);
  $('#tripRegion').textContent = regionNote(t) || (t.region.endsWith(', USA') ? 'USA' : t.region);
  $('#tripTitle').textContent = t.title;
  $('#tripWhen').textContent = when ? when + (n ? ` · ${plural(n, 'night')}` : '') : 'Dates not set';
  const sc = tripScore(t);
  $('#tripRating').hidden = !sc;
  $('#tripRating').innerHTML = sc ? `<span class="overall">${starsHtml(sc, 'Overall')}<b>${fmtScore(sc)}</b></span>`
    + `<span class="who">${whoHtml(t.rating)}</span>` : '';
  $('#tripSpots').innerHTML = spotsOf(t).map(sp => `<li>${PIN}${esc(sp.name)}</li>`).join('');
  renderDetails(t, editing);
  $('#tripMap').href = '#/map/' + t.id;
  $('#tripEdit').hidden = $('#albumAdd').hidden = !editing;
  const c = countOf(t), full = c.photo >= LIMITS.photo && c.video >= LIMITS.video;
  $('#photoCount').textContent = editing ? `${c.photo} of ${LIMITS.photo} photos · ${c.video} of ${LIMITS.video} videos` : mediaLabel(t);
  $('#albumAdd').disabled = full;
  $('#albumAdd').textContent = full ? 'Trip is full' : 'Add photos & videos';
  $('#thumbs').innerHTML = t.photos.length
    ? t.photos.map((p, i) => `<button class="th${isVid(p) ? ' vid' : ''}" data-i="${i}" aria-label="Open ${isVid(p) ? 'video' : 'photo'} ${i + 1}"><img loading="lazy" decoding="async" src="${esc(store.url(p.thumb))}" alt="" width="240" height="240">${isVid(p) ? `<span class="th-play" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>${p.duration ? mmss(p.duration) : ''}</span>` : ''}</button>`).join('')
    : `<div class="empty-photos"><p><b>No photos yet.</b>${editing ? ` Press Add photos & videos to bring some in: up to ${LIMITS.photo} photos and ${LIMITS.video} videos (1 minute each).` : ' They\'re on their way.'}</p></div>`;
}

// ---------- stats page
const countryOf = t => t.region.endsWith(', USA') ? 'United States' : t.region;
const stateOf = t => t.region.endsWith(', USA') ? t.region.slice(0, -5) : '';
const num = n => n.toLocaleString();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Columns grow from one baseline; the value sits on the cap; hover shows the detail.
function columns(data, { unit = '', showZero = false } = {}) {
  const max = Math.max(1, ...data.map(d => d.value));
  return `<div class="cols" style="--n:${data.length}">${data.map(d => `
    <div class="col" data-tip="${esc(d.tip)}" tabindex="0" aria-label="${esc(d.tip)}">
      <div class="col-plot">${d.value || showZero ? `<span class="col-val">${num(d.value)}${unit}</span>` : ''}<i style="height:${(d.value / max * 100).toFixed(1)}%"></i></div>
      <span class="col-lbl">${esc(d.label)}</span>
    </div>`).join('')}</div>`;
}
// Horizontal bars, longest first, value at the tip.
function bars(data) {
  if (!data.length) return '<p class="hint">None yet.</p>';
  const max = Math.max(1, ...data.map(d => d.value));
  return `<ul class="bars">${data.map(d => `
    <li data-tip="${esc(d.tip)}" tabindex="0" aria-label="${esc(d.tip)}">
      <span class="bar-lbl">${esc(d.label)}</span>
      <span class="bar-track"><i style="width:${Math.max(1.5, d.value / max * 100).toFixed(1)}%"></i><b>${num(d.value)}</b></span>
    </li>`).join('')}</ul>`;
}
const meter = (label, have, of) => `<div class="meter" data-tip="${esc(`${have} of ${of} ${label} (${(have / of * 100).toFixed(1)}%)`)}" tabindex="0">
  <div class="meter-top"><span>${esc(label[0].toUpperCase() + label.slice(1))}</span><span><b>${have}</b> of ${of}</span></div>
  <div class="meter-track"><i style="width:${Math.max(1, have / of * 100).toFixed(1)}%"></i></div></div>`;

function renderStats() {
  if (view !== 'stats') return;
  const all = byDate(), dated = all.filter(t => t.from);
  const totalNights = trips.reduce((a, t) => a + nights(t), 0);
  const countries = new Set(trips.map(countryOf)), states = new Set(trips.map(stateOf).filter(Boolean));
  const spotCount = trips.reduce((a, t) => a + spotsOf(t).length, 0), photoCount = trips.reduce((a, t) => a + countOf(t).photo, 0), videoCount = trips.reduce((a, t) => a + countOf(t).video, 0);
  const years = dated.map(t => +t.from.slice(0, 4));
  $('#statsSub').textContent = years.length ? `Everything from ${Math.min(...years)} to ${Math.max(...years)}, worked out from our trips.` : 'Worked out from our trips.';

  const tile = (v, l) => `<div class="tile"><b>${num(v)}</b><span>${l}</span></div>`;
  $('#tiles').innerHTML = tile(trips.length, trips.length === 1 ? 'Trip' : 'Trips') + tile(totalNights, 'Nights away')
    + tile(countries.size, countries.size === 1 ? 'Country' : 'Countries') + tile(states.size, states.size === 1 ? 'US state' : 'US states')
    + tile(spotCount, 'Places stayed') + tile(photoCount, photoCount === 1 ? 'Photo' : 'Photos') + tile(videoCount, videoCount === 1 ? 'Video' : 'Videos');

  $('#coverage').innerHTML = meter('countries', countries.size, 195) + meter('US states', states.size, 50);

  // Records
  const byLen = dated.filter(t => t.to).sort((a, b) => nights(b) - nights(a));
  const chrono = [...dated].sort((a, b) => a.from.localeCompare(b.from));
  const last = chrono[chrono.length - 1], today = new Date(); today.setHours(0, 0, 0, 0);
  const since = last ? Math.round((today - day(last.to || last.from)) / 864e5) : null;
  const rec = (k, t, extra) => t ? `<div><dt>${k}</dt><dd><a href="#/trip/${esc(t.id)}">${esc(t.title)}</a><span>${esc(extra)}</span></dd></div>` : '';
  $('#records').innerHTML = rec('Longest trip', byLen[0], plural(nights(byLen[0] || {}), 'night'))
    + (byLen.length > 1 ? rec('Shortest trip', byLen[byLen.length - 1], plural(nights(byLen[byLen.length - 1]), 'night')) : '')
    + rec('First trip', chrono[0], chrono[0] ? fmtRange(chrono[0].from, chrono[0].to) : '')
    + rec('Latest trip', last, last ? fmtRange(last.from, last.to) : '')
    + (byLen.length ? `<div><dt>Average trip</dt><dd><b>${(byLen.reduce((a, t) => a + nights(t), 0) / byLen.length).toFixed(1)}</b><span>nights</span></dd></div>` : '')
    + (since !== null && since >= 0 ? `<div><dt>Days since last trip</dt><dd><b>${num(since)}</b><span>${since === 1 ? 'day' : 'days'}</span></dd></div>` : '');

  // Nights by year (every year in the range, so gaps show)
  const yRange = years.length ? Array.from({ length: Math.max(...years) - Math.min(...years) + 1 }, (_, i) => Math.min(...years) + i) : [];
  $('#byYear').innerHTML = yRange.length ? columns(yRange.map(y => {
    const ts = dated.filter(t => +t.from.slice(0, 4) === y), n = ts.reduce((a, t) => a + nights(t), 0);
    return { label: String(y), value: n, tip: `${y}: ${plural(n, 'night')} away on ${plural(ts.length, 'trip')}` };
  }), { showZero: true }) : '<p class="hint">Add dates to see this.</p>';

  $('#byMonth').innerHTML = columns(MONTHS.map((m, i) => {
    const ts = dated.filter(t => +t.from.slice(5, 7) === i + 1);
    return { label: m, value: ts.length, tip: `${m}: ${ts.length ? ts.map(t => t.title).join(', ') : 'no trips'}` };
  }));

  const group = (keyOf) => {
    const m = new Map();
    for (const t of trips) { const k = keyOf(t); if (!k) continue; const g = m.get(k) || { n: 0, trips: [] }; g.n += nights(t); g.trips.push(t.title); m.set(k, g); }
    return [...m].map(([k, g]) => ({ label: k, value: g.n, tip: `${k}: ${plural(g.n, 'night')} · ${g.trips.join(', ')}` })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  };
  $('#byCountry').innerHTML = bars(group(countryOf));
  $('#byState').innerHTML = bars(group(stateOf));

  // Timeline: one row per trip on a shared time axis
  if (chrono.length) {
    const start = new Date(day(chrono[0].from).getFullYear(), 0, 1), end = new Date(Math.max(...chrono.map(t => +day(t.to || t.from))));
    const endY = new Date(end.getFullYear() + 1, 0, 1), span = endY - start, pct = d => ((d - start) / span * 100).toFixed(2);
    const ticks = []; for (let d = new Date(start); d <= endY; d = new Date(d.getFullYear(), d.getMonth() + 6, 1)) ticks.push(d);
    $('#timeline').innerHTML = `<div class="tl">${chrono.map(t => {
      const a = day(t.from), b = day(t.to || t.from), w = Math.max(0.8, (b - a) / span * 100);
      return `<div class="tl-row"><a class="tl-name" href="#/trip/${esc(t.id)}">${esc(t.title)}</a><div class="tl-track"><i style="left:${pct(a)}%;width:${w.toFixed(2)}%" data-tip="${esc(`${t.title}: ${fmtRange(t.from, t.to)} · ${plural(nights(t), 'night')}`)}" tabindex="0"></i></div></div>`;
    }).join('')}<div class="tl-row tl-axis"><div></div><div class="tl-track">${ticks.map(d => `<span style="left:${pct(d)}%">${d.getMonth() ? MONTHS[d.getMonth()] : d.getFullYear()}</span>`).join('')}</div></div></div>`;
  } else $('#timeline').innerHTML = '<p class="hint">Add dates to see this.</p>';

  $('#tripTable').innerHTML = `<thead><tr><th>Trip</th><th>Where</th><th>Dates</th><th class="r">Nights</th><th>Places stayed</th><th class="r">Photos</th><th class="r">Videos</th></tr></thead><tbody>${all.map(t => `
    <tr><td><a href="#/trip/${esc(t.id)}">${esc(t.title)}</a></td><td>${esc(t.region.replace(', USA', ', US'))}</td><td>${esc(fmtRange(t.from, t.to) || '—')}</td><td class="r">${nights(t) || '—'}</td><td>${esc(spotsOf(t).map(x => x.name).join(', ') || '—')}</td><td class="r">${countOf(t).photo}</td><td class="r">${countOf(t).video}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Total</td><td>${plural(countries.size, 'country').replace('countrys', 'countries')}</td><td></td><td class="r">${totalNights}</td><td>${spotCount}</td><td class="r">${photoCount}</td><td class="r">${videoCount}</td></tr></tfoot>`;
}

// One shared tooltip for every chart mark with a data-tip.
{
  const tip = $('#chartTip');
  const show = el => {
    tip.textContent = el.dataset.tip; tip.hidden = false;
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth;
    tip.style.left = Math.min(innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2)) + 'px';
    tip.style.top = (r.top - tip.offsetHeight - 8 < 8 ? r.bottom + 8 : r.top - tip.offsetHeight - 8) + 'px';
  };
  const host = $('#view-stats');
  host.addEventListener('pointerover', e => { const el = e.target.closest('[data-tip]'); if (el) show(el); });
  host.addEventListener('pointerout', e => { if (e.target.closest('[data-tip]') && !e.relatedTarget?.closest?.('[data-tip]')) tip.hidden = true; });
  host.addEventListener('focusin', e => { const el = e.target.closest('[data-tip]'); if (el) show(el); });
  host.addEventListener('focusout', () => { tip.hidden = true; });
  addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
}

function renderDetails(t, editing) {
  const places = placesOf(t), desc = (t.note || '').trim();
  $('#tripDetails').hidden = !desc && !places.length && !editing;
  $('#detailsEdit').hidden = !editing;
  $('#tripDesc').innerHTML = desc ? desc.split(/\n\s*\n/).map(para => `<p>${esc(para)}</p>`).join('')
    : editing ? '<p class="hint">No description yet. Press Edit details to write about the trip and list your hotels.</p>' : '';
  $('#tripPlaces').innerHTML = Object.entries(KINDS).map(([k, v]) => {
    const items = places.filter(p => (KINDS[p.kind] ? p.kind : 'other') === k);
    if (!items.length) return '';
    return `<div class="pgroup"><h3><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${v.icon}</svg>${v.group}</h3>
      <ul>${items.map(p => `<li class="pcard">
        <div class="pcard-top"><b>${esc(p.name)}</b>${p.where ? `<span>${esc(p.where)}</span>` : ''}</div>
        ${pairScore(p.rating) ? `<div class="pcard-rate"><span class="avg">${starsHtml(pairScore(p.rating), 'Our rating')}<b>${fmtScore(pairScore(p.rating))}</b></span><span class="who">${whoHtml(p.rating)}</span></div>` : ''}
        ${p.note ? `<p>${esc(p.note)}</p>` : ''}
        ${safeUrl(p.link) ? `<a href="${esc(safeUrl(p.link))}" target="_blank" rel="noopener noreferrer">${esc(hostOf(safeUrl(p.link)))} <span aria-hidden="true">↗</span></a>` : ''}
      </li>`).join('')}</ul></div>`;
  }).join('');
}
$('#detailsEdit').addEventListener('click', () => { openEditor(albumId); $('#fNote').focus(); });

// Hash routes keep this a single page that works on GitHub Pages. Old #trip-<id> links still work.
function parseRoute() {
  const h = location.hash;
  let m;
  if ((m = h.match(/^#\/trip\/([A-Za-z0-9_-]+)$/)) || (m = h.match(/^#trip-([A-Za-z0-9_-]+)$/))) return { view: 'trip', id: m[1] };
  if ((m = h.match(/^#\/map\/([A-Za-z0-9_-]+)$/))) return { view: 'map', id: m[1] };
  if (h === '#/trips') return { view: 'trips' };
  if (h === '#/stats') return { view: 'stats' };
  return { view: 'map' };
}
function go(hash, replace = false) {
  if (location.hash === hash) return route();
  if (replace) history.replaceState(null, '', hash); else history.pushState(null, '', hash);
  route();
}
function route() {
  const r = parseRoute(), prev = view;
  if (lb.open) lb.close();
  view = r.view;
  if (view !== 'map') zoomedId = null; // coming back to the map, the first tap zooms in again
  albumId = r.view === 'trip' ? r.id : null;
  for (const v of ['map', 'trips', 'trip', 'stats']) $('#view-' + v).hidden = v !== view;
  if (view !== 'trip') document.title = "Jon & Tiff's Vacations";
  render();
  if (view === 'map' && r.id && tripById(r.id)) select(r.id);
  if (prev !== view || view === 'trip') scrollTo({ top: 0, behavior: 'instant' });
  if (view === 'trip') { const t = tripById(albumId); if (t) selId = t.id; }
}
addEventListener('popstate', route);

$('#tripEdit').addEventListener('click', () => openEditor(albumId));
$('#albumAdd').addEventListener('click', () => $('#albumFiles').click());
$('#albumFiles').addEventListener('change', async e => {
  const files = [...e.target.files], id = albumId, st = $('#albumStatus');
  e.target.value = '';
  if (!files.length || !id) return;
  albumBusy = true;
  try {
    const res = await uploadPhotos(id, files, m => { st.textContent = m; });
    // Problems stay on the page, one per line, so there's time to read them; a clean upload just toasts.
    st.innerHTML = res.failed || res.skipped.photo || res.skipped.video || res.skipped.dup ? `<ul class="notes">${uploadSummary(res).map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : '';
    toast(res.added ? uploadSummary({ ...res, skipped: { photo: 0, video: 0, dup: 0 }, problems: [] }).join(' ') : 'Nothing was added.');
  } catch (err) { st.textContent = 'Could not save photos: ' + err.message; }
  albumBusy = false;
});
$('#thumbs').addEventListener('click', e => { const b = e.target.closest('.th'); if (b) openLightbox(+b.dataset.i); });

// ---------- lightbox
const lb = $('#lightbox');
let lbI = 0, lbDelArmed = false;

function openLightbox(i) { lbI = i; showPhoto(); if (!lb.open) lb.showModal(); }
function showPhoto() {
  const t = tripById(albumId), p = t?.photos[lbI];
  if (!p) { lb.close(); return; }
  const img = $('#lbImg'), vid = $('#lbVid');
  vid.pause();
  img.hidden = isVid(p); vid.hidden = !isVid(p);
  if (isVid(p)) { vid.poster = store.url(p.poster); vid.src = store.url(p.display); img.removeAttribute('src'); }
  else { img.src = store.url(p.display); vid.removeAttribute('src'); vid.load(); }
  img.alt = `Photo ${lbI + 1} of ${t.photos.length} from ${t.title}`;
  $('#lbCap').textContent = [`${lbI + 1} / ${t.photos.length}`, p.takenAt ? fmtDay(p.takenAt) + (p.takenAt.length > 10 ? ', ' + p.takenAt.slice(11, 16) : '') : ''].filter(Boolean).join(' · ');
  lb.querySelectorAll('[data-edit]').forEach(b => { b.hidden = !canEdit(); });
  $('#lbCover').disabled = t.cover === p.id;
  $('#lbCover').textContent = t.cover === p.id ? 'Cover photo' : 'Make cover';
  $('#lbDown').textContent = isVid(p) ? 'Download video' : store.keepsOriginals && p.original ? 'Download original' : 'Download';
  $('#lbCover').hidden = !canEdit() || isVid(p);
  lbDelArmed = false; $('#lbDel').textContent = 'Delete';
  const n = t.photos.length;
  $('#lbPrev').hidden = $('#lbNext').hidden = n < 2;
}
const stepPhoto = d => { const n = tripById(albumId)?.photos.length || 0; if (n > 1) { lbI = (lbI + d + n) % n; showPhoto(); } };
$('#lbPrev').addEventListener('click', () => stepPhoto(-1));
$('#lbNext').addEventListener('click', () => stepPhoto(1));
lb.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') stepPhoto(-1); if (e.key === 'ArrowRight') stepPhoto(1); });
let swipeX = null;
$('#lbFig').addEventListener('pointerdown', e => { swipeX = e.target.closest('video') ? null : e.clientX; });
lb.addEventListener('close', () => $('#lbVid').pause());
$('#lbFig').addEventListener('pointerup', e => { if (swipeX !== null && Math.abs(e.clientX - swipeX) > 50) stepPhoto(e.clientX < swipeX ? 1 : -1); swipeX = null; });

$('#lbDown').addEventListener('click', async () => {
  const p = tripById(albumId)?.photos[lbI];
  if (!p) return;
  const key = store.keepsOriginals && p.original ? p.original : p.display;
  try {
    const blob = await store.original(key);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = key === p.original || isVid(p) ? (p.name || key.split('/').pop()) : key.split('/').pop();
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (err) { toast('Could not download: ' + err.message); }
});
$('#lbCover').addEventListener('click', async () => {
  const t = tripById(albumId), p = t?.photos[lbI];
  if (!p) return;
  try { await mutate(list => { const x = list.find(y => y.id === t.id); if (x) x.cover = p.id; }); showPhoto(); toast('Cover photo updated.'); }
  catch (err) { toast('Could not save: ' + err.message); }
});
$('#lbDel').addEventListener('click', async () => {
  const t = tripById(albumId), p = t?.photos[lbI];
  if (!p) return;
  if (!lbDelArmed) { lbDelArmed = true; $('#lbDel').textContent = 'Tap again to delete'; return; }
  try {
    await mutate(list => {
      const x = list.find(y => y.id === t.id);
      if (!x) return;
      x.photos = x.photos.filter(y => y.id !== p.id);
      if (x.cover === p.id) x.cover = (x.photos.find(y => !isVid(y)) || x.photos[0])?.id || '';
    });
    for (const k of keysOf(p)) store.delPhoto(k).catch(() => {});
    const n = tripById(albumId)?.photos.length || 0;
    if (!n) lb.close(); else { lbI = Math.min(lbI, n - 1); showPhoto(); }
  } catch (err) { toast('Could not delete: ' + err.message); }
});

// ---------- start
(async () => {
  const addOnLoad = location.hash === '#add';
  try {
    const seed = await fetch('data/trips.json', { cache: 'no-cache' }).then(r => r.json());
    const [regs, saved] = await Promise.all([
      loadRegions(),
      store.load().catch(err => { console.warn(err); toast("Couldn't reach photo storage, so this is the starting list."); return null; }),
    ]);
    regions = regs;
    trips = saved ?? seed;
    // Trips saved before their dates were known pick them up from the starting list.
    if (saved) for (const t of trips) { const s = seed.find(x => x.id === t.id); if (s && !t.from && s.from) { t.from = s.from; t.to = s.to; } if (s && !t.spots && s.spots) t.spots = s.spots; }
    $('#regionList').innerHTML = regions.map(f => f.properties.label).sort().map(l => `<option value="${esc(l)}"></option>`).join('');
    selId = byDate()[0]?.id ?? null;
    if (location.hash === '#add') history.replaceState(null, '', location.pathname + location.search);
    route();

    const el = $('#globe');
    globe = (await makeGlobe(el))
      .backgroundColor('rgba(0,0,0,0)')
      .atmosphereColor('#5d8cff').atmosphereAltitude(0.18)
      .polygonsData(regions).polygonsTransitionDuration(motion ? 1600 : 0)
      // Only places we've been get a hover label.
      .polygonLabel(f => {
        const here = trips.filter(t => t.region === f.properties.label).map(t => t.title);
        return here.length ? `<div class="tip">${esc(f.properties.label)}<br><small>${esc(here.join(', '))}</small></div>` : '';
      })
      .onPolygonClick(f => {
        const hit = byDate().find(t => t.region === f.properties.label);
        if (hit) tapPlace(hit.id);
      })
      .ringLat('lat').ringLng('lng').ringColor(() => k => `rgba(255,207,110,${0.8 * (1 - k)})`)
      .ringMaxRadius(4).ringPropagationSpeed(1.5).ringRepeatPeriod(motion ? 2200 : 0)
      .labelLat('lat').labelLng('lng').labelText(d => d.title).labelSize(0.9).labelDotRadius(0.35)
      .labelColor(() => '#ffe7a8').labelDotOrientation(d => d.side === 'top' ? 'top' : 'bottom').labelAltitude(0.032).labelResolution(2)
      .onLabelClick(d => tapPlace(d.id))
      // After a minute untouched: zoom back out where we are, then the spin resumes.
      .onIdle(() => { zoomedId = null; const p = globe.pointOfView(); globe.pointOfView({ lat: p.lat, lng: p.lng, altitude: HOME_ALT }, motion ? 1800 : 0); });
    // Labels and rings are sized in degrees, so shrink them as the camera comes in close.
    let zk = 1;
    const sizeFor = alt => Math.max(0.12, Math.min(1, alt / 1.2));
    const applyZoom = alt => {
      const k = sizeFor(alt);
      if (Math.abs(k - zk) / zk < 0.08) return;
      zk = k;
      globe.labelSize(0.9 * k).labelDotRadius(0.35 * k).ringMaxRadius(4 * k);
    };
    if (globe.onZoom) globe.onZoom(pov => applyZoom(pov.altitude));
    globe.globeMaterial().color.set('#0a1538');
    globe.controls().autoRotate = motion; globe.controls().autoRotateSpeed = 0.4;
    fitGlobe(globe, el);
    $('#msg').remove();
    renderGlobe();
    // /add opens the form only when already signed in.
    if (addOnLoad && canEdit()) openEditor();
    const r = parseRoute();
    if (r.view === 'map' && r.id && tripById(r.id)) select(r.id);
    else if (selId) { const t = tripById(selId); globe.pointOfView({ lat: t.lat, lng: t.lng, altitude: HOME_ALT }, 0); applyZoom(HOME_ALT); }
  } catch (err) {
    console.error(err);
    $('#msg').textContent = 'The map could not load: ' + err.message;
  }
})();
