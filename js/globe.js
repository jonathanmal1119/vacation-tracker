// The globe: globe.gl in 3D when the browser allows WebGL, otherwise a flat
// canvas globe (FlatGlobe) that answers the same calls.
// 3D globe when the browser allows WebGL, otherwise a flat drawn globe with the same API.
const hasWebGL = () => {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); }
  catch (e) { return false; }
};
const loadScript = src => new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = res;
  s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
});
export const makeGlobe = async (el, opts) => {
  if (hasWebGL()) {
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
  'labelLat', 'labelLng', 'onLabelClick', 'labelText', 'labelSize', 'labelDotRadius', 'labelColor', 'labelAltitude', 'labelResolution', 'labelDotOrientation', 'onZoom',
  'arcStartLat', 'arcStartLng', 'arcEndLat', 'arcEndLng', 'arcColor', 'arcStroke', 'arcDashLength', 'arcDashGap', 'arcDashAnimateTime'];
const DATA = { polygonsData: 'polys', hexPolygonsData: 'hexes', ringsData: 'rings', labelsData: 'labels', arcsData: 'arcs' };
const swatch = v => ({ v, set(c) { this.v = c; } });

class FlatGlobe {
  constructor(el) {
    this.el = el; this.a = {}; this.W = el.clientWidth || 300; this.H = el.clientHeight || 300;
    this.polys = []; this.hexes = []; this.rings = []; this.labels = []; this.arcs = [];
    this.rot = [60, -25]; this.alt = 2.5; this.ctrl = { autoRotate: false, autoRotateSpeed: 0.5 };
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
    if (!p) return { lng: -this.rot[0], lat: -this.rot[1], altitude: this.alt };
    let dl = (-p.lng - this.rot[0]) % 360; if (dl > 180) dl -= 360; if (dl < -180) dl += 360;
    const alt = Number.isFinite(p.altitude) ? p.altitude : this.alt;
    this.anim = { from: [...this.rot, this.alt], to: [this.rot[0] + dl, -p.lat, alt], t0: performance.now(), ms: Math.max(ms, 1) };
    return this;
  }
  // Globe radius in pixels for a camera altitude, matching globe.gl's 50° perspective camera:
  // the same stretch of ground spans the view's height as it would in 3D.
  radius() {
    const half = this.H / 2, fov = 25 * Math.PI / 180, d = 1 + this.alt;
    if (d * Math.sin(fov) >= 1) return half * Math.tan(Math.asin(1 / d)) / Math.tan(fov);
    const seen = Math.asin(d * Math.sin(fov)) - fov;
    return half / Math.sin(seen);
  }
  setAlt(a) {
    a = Math.max(0.1, Math.min(4, a));
    if (a === this.alt) return;
    this.alt = a;
    if (this.a.onZoom) this.a.onZoom(this.pointOfView());
  }
  step() {
    if (this.anim) {
      const { from, to, t0, ms } = this.anim, k = Math.min(1, (performance.now() - t0) / ms), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      this.rot = [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e];
      this.setAlt(from[2] + (to[2] - from[2]) * e);
      if (k === 1) this.anim = null;
    } else if (this.ctrl.autoRotate && !this.drag) this.rot[0] += this.ctrl.autoRotateSpeed * 0.15;
  }
  draw() {
    const { ctx, W, H } = this, dpr = devicePixelRatio || 1;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const r = this.radius(), cx = W / 2, cy = H / 2;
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
    // Raised places get a lip in their side colour, nudged down, so they read as lifted like in 3D.
    const lift = Math.min(6, Math.max(1.5, r / 140));
    for (const f of this.polys) {
      if (this.v('polygonAltitude', f, 0) > 0.01) {
        ctx.save(); ctx.translate(0, lift); ctx.beginPath(); path(f);
        ctx.fillStyle = this.v('polygonSideColor', f, 'rgba(0,0,0,.3)'); ctx.fill(); ctx.restore();
      }
      ctx.beginPath(); path(f); ctx.fillStyle = this.v('polygonCapColor', f, '#ccc'); ctx.fill();
      ctx.strokeStyle = this.v('polygonStrokeColor', f, 'rgba(0,0,0,0)'); ctx.stroke();
    }
    this.drawDots(ctx, p, r);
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
      ctx.font = '500 13px system-ui, sans-serif';
      const side = d.side || 'right', txt = this.v('labelText', d, '');
      ctx.textAlign = side === 'right' ? 'left' : 'center';
      ctx.fillText(txt, side === 'right' ? x + 6 : x, side === 'top' ? y - 7 : side === 'bottom' ? y + 16 : y - 6);
      ctx.textAlign = 'left';
    }
  }
  // The 3D globe sprinkles dots over hexPolygonsData; here, a lat/lng grid of dots
  // inside each of those shapes, worked out once per data change.
  dots() {
    if (this.dotCache && this.dotCache.src === this.hexes) return this.dotCache.list;
    const step = 1.15, list = [], rad = Math.PI / 180;
    for (const f of this.hexes) {
      let [[w, s], [e, n]] = d3.geoBounds(f);
      if (e < w) e += 360;
      for (let lat = Math.ceil(s / step) * step; lat <= n; lat += step) {
        const dl = step / Math.max(0.2, Math.cos(lat * rad)), off = (Math.round(lat / step) % 2) * dl / 2;
        for (let lng = Math.ceil(w / dl) * dl + off; lng <= e; lng += dl) {
          const L = lng > 180 ? lng - 360 : lng;
          if (!d3.geoContains(f, [L, lat])) continue;
          const c = Math.cos(lat * rad);
          list.push({ ll: [L, lat], v: [c * Math.cos(L * rad), c * Math.sin(L * rad), Math.sin(lat * rad)], col: this.v('hexPolygonColor', f, '#ffcf6e') });
        }
      }
    }
    this.dotCache = { src: this.hexes, list };
    return list;
  }
  drawDots(ctx, p, r) {
    if (!this.hexes.length) return;
    const rad = Math.PI / 180, lng0 = -this.rot[0] * rad, lat0 = -this.rot[1] * rad, c0 = Math.cos(lat0);
    const cv = [c0 * Math.cos(lng0), c0 * Math.sin(lng0), Math.sin(lat0)];
    const size = Math.max(0.9, Math.min(6, r * 0.0042));
    for (const d of this.dots()) {
      const dot = d.v[0] * cv[0] + d.v[1] * cv[1] + d.v[2] * cv[2];
      if (dot < 0.05) continue;
      const [x, y] = p(d.ll);
      if (x < -10 || y < -10 || x > this.W + 10 || y > this.H + 10) continue;
      ctx.fillStyle = d.col; ctx.beginPath(); ctx.arc(x, y, size, 0, 7); ctx.fill();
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
    this.cv.addEventListener('wheel', e => { e.preventDefault(); this.anim = null; this.setAlt(this.alt * Math.exp(e.deltaY * 0.0015)); }, { passive: false });
    this.cv.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; if (hovered && this.a.onPolygonHover) this.a.onPolygonHover(null); hovered = null; });
    this.cv.addEventListener('pointermove', e => {
      const [x, y] = pos(e);
      if (this.drag && last) {
        const s = 57.3 / this.radius();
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
        this.cv.style.cursor = html ? 'pointer' : 'grab';
        if (f !== hovered && this.a.onPolygonHover) this.a.onPolygonHover(inPoly ? f : null);
        hovered = f;
      }, 60);
    });
  }
}
for (const k of KEYS) FlatGlobe.prototype[k] = function (v) { if (v === undefined) return this.a[k]; this.a[k] = v; return this; };
for (const [k, prop] of Object.entries(DATA)) FlatGlobe.prototype[k] = function (v) { if (v === undefined) return this[prop]; this[prop] = v || []; return this; };


// Keep a globe sized to its box.
export const fitGlobe = (globe, el) => {
  const ro = new ResizeObserver(() => globe.width(el.clientWidth).height(el.clientHeight));
  ro.observe(el);
  return ro;
};
