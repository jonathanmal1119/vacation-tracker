// Shared pieces for the three theme prototypes: map data, sample trips,
// the "Add vacation" dialog, and in-browser photo compression.
(function () {
  const VT = {};

  VT.SAMPLE = [
    { place: 'Vermont', label: 'Vermont, USA', from: '2025-10-10', to: '2025-10-14', note: 'Leaf peeping, cider donuts and a cabin with a wood stove.', photos: [], sample: true },
    { place: 'Italy', label: 'Italy', from: '2024-06-02', to: '2024-06-12', note: 'Rome down to the Amalfi coast. Far too much gelato.', photos: [], sample: true },
    { place: 'Japan', label: 'Japan', from: '2023-04-01', to: '2023-04-10', note: 'Cherry blossoms in Kyoto and the best ramen of our lives.', photos: [], sample: true },
  ];

  VT.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  VT.size = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';

  const day = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  VT.fmt = (a, b) => {
    if (!a) return 'Dates not set';
    const o = { month: 'short', day: 'numeric' }, A = day(a);
    if (!b || b === a) return A.toLocaleDateString(undefined, { ...o, year: 'numeric' });
    return A.toLocaleDateString(undefined, o) + ' – ' + day(b).toLocaleDateString(undefined, { ...o, year: 'numeric' });
  };

  // Countries (USA swapped out for its 50 states) as one list of GeoJSON features.
  VT.loadPlaces = async () => {
    const get = u => fetch(u).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); });
    const [w, us] = await Promise.all([get('data/countries-110m.json'), get('data/states-10m.json')]);
    const countries = topojson.feature(w, w.objects.countries).features.filter(f => f.id !== '840');
    countries.forEach(f => { f.properties.kind = 'country'; f.properties.label = f.properties.name; });
    const states = topojson.feature(us, us.objects.states).features;
    states.forEach(f => { f.properties.kind = 'state'; f.properties.label = f.properties.name + ', USA'; });
    return countries.concat(states).map(clean).filter(Boolean);
  };

  // Drop zero-area slivers (110m North Korea has one); they crash hexagon rendering.
  const solid = poly => new Set(poly[0].map(p => p.join())).size >= 3;
  const clean = f => {
    const g = f.geometry;
    if (g.type === 'Polygon') return solid(g.coordinates) ? f : null;
    const parts = g.coordinates.filter(solid);
    if (!parts.length) return null;
    g.coordinates = parts;
    return f;
  };

  VT.find = (places, q) => {
    q = String(q).trim().toLowerCase();
    return places.find(f => f.properties.label.toLowerCase() === q) || places.find(f => f.properties.name.toLowerCase() === q);
  };

  // Rough centre of a feature's largest ring: good enough to aim the camera.
  VT.center = f => {
    const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    let best = polys[0];
    for (const p of polys) if (p[0].length > best[0].length) best = p;
    let x = 0, y = 0;
    for (const [lo, la] of best[0]) { x += lo; y += la; }
    return { lng: x / best[0].length, lat: y / best[0].length };
  };

  // Shrink a photo to at most `max` px on its long side as a JPEG.
  VT.compress = (file, max = 1600, q = 0.8) => new Promise((res, rej) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob(b => b ? res({ url: URL.createObjectURL(b), before: file.size, after: b.size }) : rej(new Error('encode')), 'image/jpeg', q);
    };
    img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Could not read ' + file.name)); };
    img.src = u;
  });

  // Builds the Add vacation dialog. Each page styles .dlg* classes its own way.
  VT.mountAdd = ({ places, title, submit, onAdd }) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg'; dlg.id = 'addDlg';
    dlg.innerHTML = `<form class="dlg-form" novalidate>
      <div class="dlg-head"><h2>${VT.esc(title)}</h2>
        <button type="button" class="dlg-x" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <label for="fPlace">Where did you go?</label>
      <input id="fPlace" name="place" list="placeList" placeholder="Start typing: Vermont, Italy…" autocomplete="off">
      <datalist id="placeList">${places.map(f => f.properties.label).sort().map(l => `<option value="${VT.esc(l)}"></option>`).join('')}</datalist>
      <div class="dlg-row">
        <div><label for="fFrom">From</label><input id="fFrom" type="date" name="from"></div>
        <div><label for="fTo">To</label><input id="fTo" type="date" name="to"></div>
      </div>
      <label for="fNote">A few words</label>
      <textarea id="fNote" name="note" rows="3" placeholder="Best moment, favourite meal…"></textarea>
      <label class="dlg-drop" for="fPhotos"><strong>Add photos</strong><span>They're shrunk to 1600px JPEGs right here in the browser</span>
        <input id="fPhotos" type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/heic" multiple></label>
      <p class="dlg-status" role="status"></p>
      <button class="dlg-go" type="submit">${VT.esc(submit)}</button>
    </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector('form'), status = dlg.querySelector('.dlg-status');
    document.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => { form.reset(); status.textContent = ''; dlg.showModal(); }));
    dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
    form.photos.addEventListener('change', () => { const n = form.photos.files.length; status.textContent = n ? n + ' photo' + (n > 1 ? 's' : '') + ' ready' : ''; });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const f = VT.find(places, form.place.value);
      if (!f) { status.textContent = 'Pick a place from the list, like “Vermont, USA” or “Italy”.'; form.place.focus(); return; }
      const files = [...form.photos.files], photos = [];
      let before = 0, after = 0;
      for (let i = 0; i < files.length; i++) {
        status.textContent = `Shrinking photo ${i + 1} of ${files.length}…`;
        try { const r = await VT.compress(files[i]); photos.push(r.url); before += r.before; after += r.after; }
        catch (err) { status.textContent = err.message; }
      }
      dlg.close();
      onAdd({ place: f.properties.name, label: f.properties.label, from: form.from.value, to: form.to.value, note: form.note.value.trim(), photos, before, after }, f);
    });
    return { open: (label = '') => { form.reset(); status.textContent = ''; form.place.value = label; dlg.showModal(); } };
  };

  VT.featureOf = (places, label) => places.find(f => f.properties.label === label);

  // Counts used by every theme's stats line.
  VT.stats = trips => {
    const labels = new Set(trips.map(t => t.label));
    const states = [...labels].filter(l => l.endsWith(', USA')).length;
    const countries = new Set([...labels].map(l => l.endsWith(', USA') ? 'USA' : l)).size;
    const photos = trips.reduce((n, t) => n + t.photos.length, 0);
    return { places: labels.size, states, countries, photos };
  };

  // Keep a globe sized to its box.
  VT.fit = (globe, el) => {
    const ro = new ResizeObserver(() => globe.width(el.clientWidth).height(el.clientHeight));
    ro.observe(el);
    return ro;
  };

  // 3D globe when the browser allows WebGL, otherwise a flat drawn globe with the same API.
  VT.hasWebGL = () => {
    try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); }
    catch (e) { return false; }
  };
  const loadScript = src => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
  });
  VT.makeGlobe = async (el, opts) => {
    if (VT.hasWebGL()) {
      try { return new Globe(el, opts); }
      catch (e) { console.warn('3D globe unavailable, using the flat one:', e); el.replaceChildren(); }
    }
    if (!window.d3) await loadScript('https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js');
    return new FlatGlobe(el);
  };

  // A canvas-drawn orthographic globe that answers the subset of globe.gl calls the themes use.
  const ATTRS = new Set(['ringLat', 'ringLng', 'labelLat', 'labelLng']);
  const KEYS = ['backgroundColor', 'atmosphereColor', 'atmosphereAltitude', 'showGraticules',
    'polygonCapColor', 'polygonSideColor', 'polygonStrokeColor', 'polygonAltitude', 'polygonLabel', 'onPolygonClick', 'onPolygonHover', 'polygonsTransitionDuration',
    'hexPolygonResolution', 'hexPolygonMargin', 'hexPolygonUseDots', 'hexPolygonColor', 'hexPolygonAltitude', 'hexPolygonLabel', 'onHexPolygonClick',
    'ringLat', 'ringLng', 'ringColor', 'ringMaxRadius', 'ringPropagationSpeed', 'ringRepeatPeriod',
    'labelLat', 'labelLng', 'labelText', 'labelSize', 'labelDotRadius', 'labelColor', 'labelAltitude', 'labelResolution',
    'arcStartLat', 'arcStartLng', 'arcEndLat', 'arcEndLng', 'arcColor', 'arcStroke', 'arcDashLength', 'arcDashGap', 'arcDashAnimateTime'];
  const DATA = { polygonsData: 'polys', hexPolygonsData: 'hexes', ringsData: 'rings', labelsData: 'labels', arcsData: 'arcs' };
  const swatch = v => ({ v, set(c) { this.v = c; } });

  class FlatGlobe {
    constructor(el) {
      this.el = el; this.a = {}; this.W = el.clientWidth || 300; this.H = el.clientHeight || 300;
      this.polys = []; this.hexes = []; this.rings = []; this.labels = []; this.arcs = [];
      this.rot = [60, -25]; this.ctrl = { autoRotate: false, autoRotateSpeed: 0.5 };
      this.mat = { color: swatch('#1b3a5c'), emissive: swatch('#000'), shininess: 0 };
      this.cv = document.createElement('canvas');
      this.cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab';
      this.tip = document.createElement('div');
      this.tip.style.cssText = 'position:absolute;pointer-events:none;display:none;z-index:3;transform:translate(12px,12px)';
      const note = document.createElement('p');
      note.textContent = '3D graphics are off in this browser, so this is the flat version. Drag to turn it.';
      note.style.cssText = 'position:absolute;top:10px;left:12px;right:12px;margin:0;text-align:center;font-size:13px;opacity:.8;pointer-events:none;z-index:2';
      el.append(this.cv, this.tip, note);
      this.ctx = this.cv.getContext('2d');
      this.bindPointer();
      const tick = t => { this.now = t; this.step(); this.draw(); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }
    v(k, d, def) {
      const a = this.a[k];
      if (a === undefined) return def;
      if (typeof a === 'function') return a(d);
      return ATTRS.has(k) && typeof a === 'string' ? d[a] : a;
    }
    width(w) { if (w === undefined) return this.W; this.W = w; return this; }
    height(h) { if (h === undefined) return this.H; this.H = h; return this; }
    globeMaterial() { return this.mat; }
    controls() { return this.ctrl; }
    pointOfView(p, ms = 0) {
      if (!p) return { lng: -this.rot[0], lat: -this.rot[1] };
      let dl = (-p.lng - this.rot[0]) % 360; if (dl > 180) dl -= 360; if (dl < -180) dl += 360;
      this.anim = { from: [...this.rot], to: [this.rot[0] + dl, -p.lat], t0: performance.now(), ms: Math.max(ms, 1) };
      return this;
    }
    step() {
      if (this.anim) {
        const { from, to, t0, ms } = this.anim, k = Math.min(1, (performance.now() - t0) / ms), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        this.rot = [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e];
        if (k === 1) this.anim = null;
      } else if (this.ctrl.autoRotate && !this.drag) this.rot[0] += this.ctrl.autoRotateSpeed * 0.15;
    }
    draw() {
      const { ctx, W, H } = this, dpr = devicePixelRatio || 1;
      if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      const r = Math.min(W, H) * 0.42, cx = W / 2, cy = H / 2;
      const p = this.proj = d3.geoOrthographic().scale(r).translate([cx, cy]).rotate(this.rot).clipAngle(90);
      const path = d3.geoPath(p, ctx);
      const glow = ctx.createRadialGradient(cx, cy, r * 0.96, cx, cy, r * 1.2);
      glow.addColorStop(0, this.v('atmosphereColor', null, '#ffffff')); glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.45; ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(cx, cy, r * 1.2, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
      ctx.beginPath(); path({ type: 'Sphere' }); ctx.fillStyle = this.mat.color.v; ctx.fill();
      if (this.v('showGraticules', null, false)) { ctx.beginPath(); path(d3.geoGraticule10()); ctx.strokeStyle = 'rgba(46,230,255,.18)'; ctx.lineWidth = 0.6; ctx.stroke(); }
      const inPoly = new Set(this.polys);
      ctx.lineWidth = 0.6;
      for (const f of this.hexes) if (!inPoly.has(f)) { ctx.beginPath(); path(f); ctx.fillStyle = this.v('hexPolygonColor', f, '#ccc'); ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,.12)'; ctx.stroke(); }
      for (const f of this.polys) { ctx.beginPath(); path(f); ctx.fillStyle = this.v('polygonCapColor', f, '#ccc'); ctx.fill(); ctx.strokeStyle = this.v('polygonStrokeColor', f, 'rgba(0,0,0,0)'); ctx.stroke(); }
      const t = this.now || 0, seen = (lng, lat) => d3.geoDistance([lng, lat], [-this.rot[0], -this.rot[1]]) < Math.PI / 2 - 0.02;
      for (const d of this.arcs) {
        const c = this.v('arcColor', d, '#fff');
        ctx.beginPath(); path({ type: 'LineString', coordinates: [[this.v('arcStartLng', d), this.v('arcStartLat', d)], [this.v('arcEndLng', d), this.v('arcEndLat', d)]] });
        ctx.strokeStyle = Array.isArray(c) ? c[c.length - 1] : c; ctx.lineWidth = 2; ctx.setLineDash([8, 5]); ctx.lineDashOffset = -t / 40; ctx.stroke(); ctx.setLineDash([]);
      }
      const period = this.v('ringRepeatPeriod', null, 0);
      for (const d of this.rings) {
        const lng = this.v('ringLng', d), lat = this.v('ringLat', d);
        if (!period || !seen(lng, lat)) continue;
        const [x, y] = p([lng, lat]), k = (t % period) / period, col = this.v('ringColor', d, () => '#fff');
        ctx.beginPath(); ctx.arc(x, y, 3 + k * this.v('ringMaxRadius', d, 4) * r / 40, 0, 7);
        ctx.strokeStyle = typeof col === 'function' ? col(k) : col; ctx.lineWidth = 1.5; ctx.stroke();
      }
      for (const d of this.labels) {
        const lng = this.v('labelLng', d), lat = this.v('labelLat', d);
        if (!seen(lng, lat)) continue;
        const [x, y] = p([lng, lat]);
        ctx.fillStyle = this.v('labelColor', d, '#fff'); ctx.beginPath(); ctx.arc(x, y, 2.5, 0, 7); ctx.fill();
        ctx.font = '500 13px system-ui, sans-serif'; ctx.fillText(this.v('labelText', d, ''), x + 6, y - 6);
      }
    }
    hit(x, y) {
      if (!this.proj) return null;
      const ll = this.proj.invert([x, y]);
      if (!ll || d3.geoDistance(ll, [-this.rot[0], -this.rot[1]]) > Math.PI / 2) return null;
      return this.polys.find(f => d3.geoContains(f, ll)) || this.hexes.find(f => d3.geoContains(f, ll)) || null;
    }
    bindPointer() {
      let last = null, moved = 0, hovered = null, pending = false;
      const pos = e => { const b = this.cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      this.cv.addEventListener('pointerdown', e => { this.drag = true; last = pos(e); moved = 0; this.anim = null; this.cv.setPointerCapture(e.pointerId); this.cv.style.cursor = 'grabbing'; });
      this.cv.addEventListener('pointerup', e => {
        this.drag = false; this.cv.style.cursor = 'grab';
        if (moved > 5) return;
        const f = this.hit(...pos(e));
        if (!f) return;
        if (this.polys.includes(f) && this.a.onPolygonClick) this.a.onPolygonClick(f);
        else if (this.a.onHexPolygonClick) this.a.onHexPolygonClick(f);
      });
      this.cv.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; if (hovered && this.a.onPolygonHover) this.a.onPolygonHover(null); hovered = null; });
      this.cv.addEventListener('pointermove', e => {
        const [x, y] = pos(e);
        if (this.drag && last) {
          const s = 70 / (Math.min(this.W, this.H) * 0.42);
          moved += Math.abs(x - last[0]) + Math.abs(y - last[1]);
          this.rot = [this.rot[0] + (x - last[0]) * s * 1.2, Math.max(-80, Math.min(80, this.rot[1] - (y - last[1]) * s * 1.2))];
          last = [x, y]; return;
        }
        if (pending) return;
        pending = true;
        setTimeout(() => {
          pending = false;
          const f = this.hit(x, y), inPoly = f && this.polys.includes(f);
          const html = f ? (inPoly ? this.v('polygonLabel', f, '') : this.v('hexPolygonLabel', f, '')) : '';
          this.tip.innerHTML = html; this.tip.style.display = html ? 'block' : 'none';
          this.tip.style.left = x + 'px'; this.tip.style.top = y + 'px';
          this.cv.style.cursor = f ? 'pointer' : 'grab';
          if (f !== hovered && this.a.onPolygonHover) this.a.onPolygonHover(inPoly ? f : null);
          hovered = f;
        }, 60);
      });
    }
  }
  for (const k of KEYS) FlatGlobe.prototype[k] = function (v) { if (v === undefined) return this.a[k]; this.a[k] = v; return this; };
  for (const [k, prop] of Object.entries(DATA)) FlatGlobe.prototype[k] = function (v) { if (v === undefined) return this[prop]; this[prop] = v || []; return this; };

  window.VT = VT;
})();
