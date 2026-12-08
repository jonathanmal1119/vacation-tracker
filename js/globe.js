// The globe: a flat, canvas-drawn orthographic globe built on d3.
export const makeGlobe = async el => new FlatGlobe(el);

// Its settings use globe.gl-style chainable calls (polygonCapColor, labelsData, pointOfView…).
const ATTRS = new Set(['ringLat', 'ringLng', 'labelLat', 'labelLng']);
const KEYS = ['backgroundColor', 'atmosphereColor', 'atmosphereAltitude', 'showGraticules',
  'polygonCapColor', 'polygonSideColor', 'polygonStrokeColor', 'polygonAltitude', 'polygonLabel', 'onPolygonClick', 'onPolygonHover', 'polygonsTransitionDuration',
  'ringLat', 'ringLng', 'ringColor', 'ringMaxRadius', 'ringPropagationSpeed', 'ringRepeatPeriod',
  'labelLat', 'labelLng', 'onLabelClick', 'labelText', 'labelSize', 'labelDotRadius', 'labelColor', 'labelAltitude', 'labelResolution', 'labelDotOrientation', 'onZoom', 'onIdle',
  'arcStartLat', 'arcStartLng', 'arcEndLat', 'arcEndLng', 'arcColor', 'arcStroke', 'arcDashLength', 'arcDashGap', 'arcDashAnimateTime'];
const DATA = { polygonsData: 'polys', ringsData: 'rings', labelsData: 'labels', arcsData: 'arcs' };
const swatch = v => ({ v, set(c) { this.v = c; } });

class FlatGlobe {
  constructor(el) {
    this.el = el; this.a = {}; this.W = el.clientWidth || 300; this.H = el.clientHeight || 300;
    this.polys = []; this.rings = []; this.labels = []; this.arcs = [];
    this.rot = [60, -25]; this.alt = 2.5; this.ctrl = { autoRotate: false, autoRotateSpeed: 0.5 };
    this.mat = { color: swatch('#1b3a5c'), emissive: swatch('#000'), shininess: 0 };
    this.cv = document.createElement('canvas');
    this.cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab';
    this.tip = document.createElement('div');
    this.tip.style.cssText = 'position:absolute;pointer-events:none;display:none;z-index:3;transform:translate(12px,12px)';
    el.append(this.cv, this.tip);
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
  // Globe radius in pixels for a camera altitude, as if seen by a 50° perspective camera:
  // low altitudes zoom right in, high ones show the whole globe.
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
    } else if (this.ctrl.autoRotate && !this.paused && !this.drag) this.rot[0] += this.ctrl.autoRotateSpeed * 0.15;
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
    ctx.lineWidth = 0.6;
    // Raised places get a lip in their side colour, nudged down, so they read as lifted.
    const lift = Math.min(6, Math.max(1.5, r / 140));
    for (const f of this.polys) {
      if (this.v('polygonAltitude', f, 0) > 0.01) {
        ctx.save(); ctx.translate(0, lift); ctx.beginPath(); path(f);
        ctx.fillStyle = this.v('polygonSideColor', f, 'rgba(0,0,0,.3)'); ctx.fill(); ctx.restore();
      }
      ctx.beginPath(); path(f); ctx.fillStyle = this.v('polygonCapColor', f, '#ccc'); ctx.fill();
      ctx.strokeStyle = this.v('polygonStrokeColor', f, 'rgba(0,0,0,0)'); ctx.stroke();
    }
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
      // A dark ring and outline keep the dot and name readable on the green of places we've been.
      const col = this.v('labelColor', d, '#fff'), halo = 'rgba(6,10,26,.92)';
      ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fillStyle = col; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = halo; ctx.stroke();
      ctx.font = '600 14px Outfit, system-ui, sans-serif';
      const side = d.side || 'right', txt = this.v('labelText', d, '');
      const tx = side === 'right' ? x + 8 : x, ty = side === 'top' ? y - 9 : side === 'bottom' ? y + 19 : y - 7;
      ctx.textAlign = side === 'right' ? 'left' : 'center';
      ctx.lineJoin = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = halo; ctx.strokeText(txt, tx, ty);
      ctx.fillStyle = col; ctx.fillText(txt, tx, ty);
      ctx.textAlign = 'left'; ctx.lineWidth = 1;
    }
  }
  hit(x, y) {
    if (!this.proj) return null;
    const ll = this.proj.invert([x, y]);
    if (!ll || d3.geoDistance(ll, [-this.rot[0], -this.rot[1]]) > Math.PI / 2) return null;
    return this.polys.find(f => d3.geoContains(f, ll)) || null;
  }
  // Touching the globe stops the spin. After a minute of no touching, onIdle runs (the app zooms
  // back out) and the spin picks up again once that move finishes.
  pause(ms = 60000) {
    this.paused = true; clearTimeout(this.idle);
    this.idle = setTimeout(() => { this.paused = false; if (this.a.onIdle) this.a.onIdle(); }, ms);
  }
  bindPointer() {
    let last = null, moved = 0, hovered = null, pending = false, pinch = null;
    const pts = new Map(), gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; };
    const pos = e => { const b = this.cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    this.cv.addEventListener('pointerdown', e => {
      pts.set(e.pointerId, pos(e)); this.pause();
      if (pts.size === 2) pinch = { d: gap(), alt: this.alt };
      this.drag = true; last = pos(e); moved = pts.size > 1 ? 99 : 0; this.anim = null; this.cv.setPointerCapture(e.pointerId); this.cv.style.cursor = 'grabbing'; });
    const lift = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (pts.size === 1) last = [...pts.values()][0]; };
    this.cv.addEventListener('pointercancel', e => { lift(e); if (!pts.size) this.drag = false; });
    this.cv.addEventListener('pointerup', e => {
      lift(e);
      if (pts.size) return;
      this.drag = false; this.cv.style.cursor = 'grab'; this.pause();
      if (moved > 5) return;
      const f = this.hit(...pos(e));
      if (!f) return;
      if (this.a.onPolygonClick) this.a.onPolygonClick(f);
    });
    this.cv.addEventListener('wheel', e => { e.preventDefault(); this.anim = null; this.pause(); this.setAlt(this.alt * Math.exp(e.deltaY * 0.0015)); }, { passive: false });
    this.cv.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; if (hovered && this.a.onPolygonHover) this.a.onPolygonHover(null); hovered = null; });
    this.cv.addEventListener('pointermove', e => {
      const [x, y] = pos(e);
      if (pts.has(e.pointerId)) pts.set(e.pointerId, [x, y]);
      if (pinch) { this.setAlt(pinch.alt * pinch.d / gap()); return; }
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
        const f = this.hit(x, y);
        const html = f ? this.v('polygonLabel', f, '') : '';
        this.tip.innerHTML = html; this.tip.style.display = html ? 'block' : 'none';
        this.tip.style.left = x + 'px'; this.tip.style.top = y + 'px';
        this.cv.style.cursor = html ? 'pointer' : 'grab';
        if (f !== hovered && this.a.onPolygonHover) this.a.onPolygonHover(f);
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
