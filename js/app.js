import { makeGlobe, fitGlobe } from './globe.js?v=7';
import { loadRegions, regionByLabel, searchPlaces, placeFromHit, placeFromRegion } from './places.js';
import { processPhoto } from './photos.js';
import { makeStore } from './store.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = makeStore(window.VT_CONFIG || {});

// Edit mode: the public site is view-only. Visiting /add turns this tab into edit mode
// until it's closed or you press Leave edit mode. Saving to the cloud still needs the passcode.
const EDIT_KEY = 'vt-edit';
let editMode = false;
try { editMode = sessionStorage.getItem(EDIT_KEY) === '1'; } catch (e) {}
const canEdit = () => editMode && store.canEdit();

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
  if (albumId) renderAlbum();
}

function fillDatesFromPhotos(t) {
  if (t.from) return;
  const ds = t.photos.map(p => p.takenAt).filter(Boolean).sort();
  if (ds.length) { t.from = ds[0].slice(0, 10); t.to = ds[ds.length - 1].slice(0, 10); }
}

// Shrinks and saves photos three at a time, committing them to the trip in batches
// so a dropped connection halfway through keeps what already made it.
async function uploadPhotos(tripId, files, report) {
  const queue = [...files], total = files.length;
  let done = 0, failed = 0, pending = [], chain = Promise.resolve();
  const flush = () => {
    const batch = pending; pending = [];
    if (batch.length) chain = chain.then(() => mutate(list => {
      const t = list.find(x => x.id === tripId);
      if (!t) return;
      t.photos.push(...batch);
      t.photos.sort((a, b) => (a.takenAt || '~').localeCompare(b.takenAt || '~'));
      if (!t.cover) t.cover = t.photos[0].id;
      fillDatesFromPhotos(t);
    }));
    return chain;
  };
  const work = async () => {
    while (queue.length) {
      const file = queue.shift();
      try {
        const { meta, display, thumb } = await processPhoto(file);
        const id = newId(), ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
        const rec = { id, name: file.name, display: `display/${tripId}/${id}.${display.ext}`, thumb: `thumbs/${tripId}/${id}.${thumb.ext}`, original: store.keepsOriginals ? `originals/${tripId}/${id}.${ext}` : '', w: display.w, h: display.h, takenAt: meta.takenAt || '', lat: meta.lat ?? null, lng: meta.lng ?? null };
        await store.putPhoto(rec.display, display.blob);
        await store.putPhoto(rec.thumb, thumb.blob);
        if (rec.original) await store.putPhoto(rec.original, file);
        pending.push(rec);
        if (pending.length >= 8) flush();
      } catch (e) { failed++; console.warn(file.name, e); }
      done++;
      report(`Saving photos: ${done} of ${total}` + (failed ? ` · ${failed} couldn't be read` : ''));
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, total) }, work));
  await flush();
  return { added: total - failed, failed };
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
    // One dot per place we stayed. globe.gl hangs 3D objects on the items it draws,
    // so hand it fresh objects, never the trips themselves.
    const placed = trips.flatMap(t => spotsOf(t).map(sp => ({ id: t.id, title: sp.name, lat: sp.lat, lng: sp.lng, side: sp.side || 'right' })));
    globe.ringsData(placed).labelsData(placed);
  }
}

// Camera that frames a trip's whole state or country so it fills most of the view.
// globe.gl's camera has a 50° vertical field of view; altitude is in globe radii above the surface.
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

function fly(t) {
  if (!globe || !Number.isFinite(t.lat)) return;
  globe.controls().autoRotate = false;
  globe.pointOfView(viewFor(t), motion ? 1500 : 0);
}

// ---------- side panel
function render() { renderGlobe(); renderSide(); }

function renderSide() {
  const editing = canEdit();
  $('#count').textContent = plural(trips.length, 'place');
  const regs = new Set(trips.map(t => t.region));
  const states = [...regs].filter(r => r.endsWith(', USA')).length;
  const countries = new Set([...regs].map(r => r.endsWith(', USA') ? 'USA' : r)).size;
  $('#dark').textContent = `${195 - countries} countries and ${50 - states} US states are still in the dark.`;
  $('#addBtn').hidden = !editing;
  $('#signin').hidden = !editMode || store.canEdit() || store.mode !== 'cloud';
  const leave = ' <button id="leaveEdit">Leave edit mode</button>';
  $('#mode').innerHTML = !editMode ? ''
    : store.mode === 'local' ? 'Edit mode. Saving to this browser only until photo storage is connected.' + leave
    : store.canEdit() ? 'Edit mode, signed in on this device. <button id="signout">Sign out</button>' + leave
    : 'Edit mode. Sign in to make changes.' + leave;
  $('#list').innerHTML = trips.length ? byDate().map(t => {
    const id = esc(t.id), when = fmtRange(t.from, t.to), name = esc(t.title);
    return `<li class="${t.id === selId ? 'on' : ''}">
      <button class="open" data-act="album" data-id="${id}" aria-label="Open the ${name} album"><span class="nm">${name}</span><span class="dt">${esc(when || 'Dates not set')}${t.photos.length ? ' · ' + plural(t.photos.length, 'photo') : ''}</span></button>
      ${editing ? `<button class="ico" data-act="edit" data-id="${id}" aria-label="Edit ${name}" title="Edit"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>` : ''}
      <button class="ico pin" data-act="fly" data-id="${id}" aria-label="Show ${name} on the globe" title="Show on globe"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg></button>
    </li>`;
  }).join('') : '<li class="empty">No trips yet.</li>';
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
  if (act === 'album') { select(id, false); openAlbum(id); }
  if (act === 'edit') openEditor(id);
});
$('#mode').addEventListener('click', e => {
  if (e.target.id === 'signout') { store.lock(); render(); toast('Signed out on this device.'); }
  if (e.target.id === 'leaveEdit') {
    editMode = false;
    try { sessionStorage.removeItem(EDIT_KEY); } catch (err) {}
    render(); if (albumId) renderAlbum();
    toast('Back to the view-only site.');
  }
});
$('#addBtn').addEventListener('click', () => openEditor());
$('#signin').addEventListener('click', () => openSignin());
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

function openEditor(id = null, place = null) {
  if (!editMode) return;
  if (!store.canEdit()) return openSignin();
  const t = id ? tripById(id) : null;
  draft = { id: t ? t.id : null, place: t ? { title: t.title, where: t.where || t.region, region: t.region, lat: t.lat, lng: t.lng, pin: t.pin } : place };
  $('#editForm').reset(); $('#results').innerHTML = ''; $('#editStatus').textContent = '';
  $('#editTitle').textContent = t ? 'Edit ' + t.title : 'Bring the sun up somewhere new';
  $('#saveBtn').textContent = t ? 'Save' : 'Light it up';
  $('#delTrip').hidden = !t; resetDelete();
  $('#fTitle').value = t ? t.title : place ? place.title : '';
  $('#fFrom').value = t?.from || ''; $('#fTo').value = t?.to || ''; $('#fNote').value = t?.note || '';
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
  const fields = { title: $('#fTitle').value.trim() || place.title, where: place.where || place.region, region: place.region, lat: place.lat, lng: place.lng, pin: !!place.pin, from, to, note: $('#fNote').value.trim() };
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
    setBusy(false); ed.close(); select(id);
    toast(isNew ? `The sun just came up over ${fields.title}.` : 'Saved.' + (res?.failed ? ` ${plural(res.failed, 'photo')} couldn't be read.` : ''));
  } catch (err) {
    setBusy(false); status.textContent = 'Could not save: ' + err.message;
  }
});

$('#delTrip').addEventListener('click', async () => {
  const t = tripById(draft.id);
  if (!t) return;
  if (!delArmed) { delArmed = true; $('#delTrip').textContent = `Tap again to delete ${t.title}` + (t.photos.length ? ` and its ${plural(t.photos.length, 'photo')}` : ''); return; }
  setBusy(true);
  try {
    await mutate(list => { const i = list.findIndex(x => x.id === t.id); if (i >= 0) list.splice(i, 1); });
    for (const p of t.photos) for (const k of [p.thumb, p.display, p.original]) store.delPhoto(k).catch(() => {});
    setBusy(false); ed.close(); toast(`${t.title} is back in the dark.`);
  } catch (err) { setBusy(false); $('#editStatus').textContent = 'Could not delete: ' + err.message; }
});

// ---------- sign in (cloud only)
function openSignin() { $('#signinForm').reset(); $('#signinStatus').textContent = ''; $('#signinDlg').showModal(); $('#pass').focus(); }
$('#signinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const st = $('#signinStatus');
  st.textContent = 'Checking…';
  try {
    if (await store.unlock($('#pass').value)) { $('#signinDlg').close(); render(); toast('Signed in. Add away.'); }
    else st.textContent = "That passcode didn't work.";
  } catch (err) { st.textContent = 'Could not reach the server: ' + err.message; }
});

// ---------- album
const al = $('#album');
let albumId = null, albumBusy = false;

function openAlbum(id, push = true) {
  if (!tripById(id)) return;
  albumId = id; renderAlbum();
  if (!al.open) al.showModal();
  if (push && location.hash !== '#trip-' + id) history.pushState(null, '', '#trip-' + id);
}
function renderAlbum() {
  const t = tripById(albumId);
  if (!t) { al.close(); return; }
  const editing = canEdit();
  $('#albumTitle').textContent = t.title;
  $('#albumSub').textContent = [regionNote(t), fmtRange(t.from, t.to), t.photos.length ? plural(t.photos.length, 'photo') : ''].filter(Boolean).join(' · ');
  $('#albumAdd').hidden = !editing;
  $('#thumbs').innerHTML = t.photos.length
    ? t.photos.map((p, i) => `<button class="th" data-i="${i}" aria-label="Open photo ${i + 1}"><img loading="lazy" decoding="async" src="${esc(store.url(p.thumb))}" alt="" width="240" height="240"></button>`).join('')
    : `<p class="hint">No photos here yet.${editing ? ' Press Add photos to bring some in.' : ''}</p>`;
}
al.addEventListener('cancel', e => { if (albumBusy) e.preventDefault(); });
al.addEventListener('close', () => {
  albumId = null;
  if (location.hash.startsWith('#trip-')) history.pushState(null, '', location.pathname + location.search);
});
$('#albumAdd').addEventListener('click', () => $('#albumFiles').click());
$('#albumFiles').addEventListener('change', async e => {
  const files = [...e.target.files], id = albumId, st = $('#albumStatus');
  e.target.value = '';
  if (!files.length || !id) return;
  albumBusy = true;
  try {
    const res = await uploadPhotos(id, files, m => { st.textContent = m; });
    st.textContent = '';
    toast(`Added ${plural(res.added, 'photo')}` + (res.failed ? `. ${plural(res.failed, 'photo')} couldn't be read.` : '.'));
  } catch (err) { st.textContent = 'Could not save photos: ' + err.message; }
  albumBusy = false;
});
$('#thumbs').addEventListener('click', e => { const b = e.target.closest('.th'); if (b) openLightbox(+b.dataset.i); });

function route() {
  const m = location.hash.match(/^#trip-([A-Za-z0-9_-]+)$/);
  if (m && tripById(m[1])) { select(m[1]); openAlbum(m[1], false); }
  else if (al.open) al.close();
}
addEventListener('popstate', route);

// ---------- lightbox
const lb = $('#lightbox');
let lbI = 0, lbDelArmed = false;

function openLightbox(i) { lbI = i; showPhoto(); if (!lb.open) lb.showModal(); }
function showPhoto() {
  const t = tripById(albumId), p = t?.photos[lbI];
  if (!p) { lb.close(); return; }
  const img = $('#lbImg');
  img.src = store.url(p.display);
  img.alt = `Photo ${lbI + 1} of ${t.photos.length} from ${t.title}`;
  $('#lbCap').textContent = [`${lbI + 1} / ${t.photos.length}`, p.takenAt ? fmtDay(p.takenAt) + (p.takenAt.length > 10 ? ', ' + p.takenAt.slice(11, 16) : '') : ''].filter(Boolean).join(' · ');
  lb.querySelectorAll('[data-edit]').forEach(b => { b.hidden = !canEdit(); });
  $('#lbCover').disabled = t.cover === p.id;
  $('#lbCover').textContent = t.cover === p.id ? 'Cover photo' : 'Make cover';
  $('#lbDown').textContent = store.keepsOriginals && p.original ? 'Download original' : 'Download';
  lbDelArmed = false; $('#lbDel').textContent = 'Delete';
  const n = t.photos.length;
  $('#lbPrev').hidden = $('#lbNext').hidden = n < 2;
}
const stepPhoto = d => { const n = tripById(albumId)?.photos.length || 0; if (n > 1) { lbI = (lbI + d + n) % n; showPhoto(); } };
$('#lbPrev').addEventListener('click', () => stepPhoto(-1));
$('#lbNext').addEventListener('click', () => stepPhoto(1));
lb.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') stepPhoto(-1); if (e.key === 'ArrowRight') stepPhoto(1); });
let swipeX = null;
$('#lbFig').addEventListener('pointerdown', e => { swipeX = e.clientX; });
$('#lbFig').addEventListener('pointerup', e => { if (swipeX !== null && Math.abs(e.clientX - swipeX) > 50) stepPhoto(e.clientX < swipeX ? 1 : -1); swipeX = null; });

$('#lbDown').addEventListener('click', async () => {
  const p = tripById(albumId)?.photos[lbI];
  if (!p) return;
  const key = store.keepsOriginals && p.original ? p.original : p.display;
  try {
    const blob = await store.original(key);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = key === p.original ? (p.name || key.split('/').pop()) : key.split('/').pop();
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
      if (x.cover === p.id) x.cover = x.photos[0]?.id || '';
    });
    for (const k of [p.thumb, p.display, p.original]) store.delPhoto(k).catch(() => {});
    const n = tripById(albumId)?.photos.length || 0;
    if (!n) lb.close(); else { lbI = Math.min(lbI, n - 1); showPhoto(); }
  } catch (err) { toast('Could not delete: ' + err.message); }
});

// ---------- start
(async () => {
  try {
    const seed = await fetch('data/trips.json').then(r => r.json());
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
    renderSide();

    const el = $('#globe');
    globe = (await makeGlobe(el, { animateIn: motion }))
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
        if (hit) select(hit.id);
        else if (editMode) openEditor(null, placeFromRegion(f));
      })
      .ringLat('lat').ringLng('lng').ringColor(() => k => `rgba(255,207,110,${0.8 * (1 - k)})`)
      .ringMaxRadius(4).ringPropagationSpeed(1.5).ringRepeatPeriod(motion ? 2200 : 0)
      .labelLat('lat').labelLng('lng').labelText(d => d.title).labelSize(0.9).labelDotRadius(0.35)
      .labelColor(() => '#ffe7a8').labelDotOrientation(d => d.side === 'top' ? 'top' : 'bottom').labelAltitude(0.032).labelResolution(2)
      .onLabelClick(d => select(d.id));
    // No hand cursor over places we haven't been (unless editing, where clicking one adds it).
    const visited = o => o?.properties && trips.some(t => t.region === o.properties.label);
    if (globe.showPointerCursor) globe.showPointerCursor((type, o) => type === 'label' || (type === 'polygon' && (editMode || visited(o))));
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
    const m = globe.globeMaterial();
    m.color.set('#0a1538'); m.emissive.set('#050b22'); m.shininess = 12;
    globe.controls().autoRotate = motion; globe.controls().autoRotateSpeed = 0.4;
    fitGlobe(globe, el);
    $('#msg').remove();
    renderGlobe();
    if (location.hash === '#add') {
      history.replaceState(null, '', location.pathname + location.search);
      if (editMode) openEditor();
    }
    if (location.hash) route();
    else if (selId) { const t = tripById(selId); globe.pointOfView({ lat: t.lat, lng: t.lng, altitude: 0.7 }, 0); applyZoom(0.7); }
  } catch (err) {
    console.error(err);
    $('#msg').textContent = 'The map could not load: ' + err.message;
  }
})();
