// Turns one picked photo into the copies we store:
//   display: up to 2048px on the long side (WebP, JPEG where WebP can't be encoded)
//   thumb:   up to 480px, for grids
//   original: the untouched file (keeps EXIF), stored only in the cloud
// plus the date and GPS position the photo was taken at, read from EXIF.

const EXIFR = 'https://cdn.jsdelivr.net/npm/exifr@7.1.3/dist/full.umd.js';
const HEIC2ANY = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';

const loaded = {};
const loadScript = src => loaded[src] ||= new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = res;
  s.onerror = () => { delete loaded[src]; rej(new Error('Could not load ' + src)); };
  document.head.appendChild(s);
});

const pad = n => String(n).padStart(2, '0');
const localStamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

async function readExif(file) {
  try {
    await loadScript(EXIFR);
    const x = await exifr.parse(file, { gps: true, pick: ['DateTimeOriginal', 'CreateDate', 'latitude', 'longitude'] });
    if (!x) return {};
    const when = x.DateTimeOriginal || x.CreateDate;
    return {
      takenAt: when instanceof Date && !isNaN(when) ? localStamp(when) : '',
      lat: Number.isFinite(x.latitude) ? +x.latitude.toFixed(5) : null,
      lng: Number.isFinite(x.longitude) ? +x.longitude.toFixed(5) : null,
    };
  } catch (e) { return {}; }
}

const loadImage = blob => new Promise((res, rej) => {
  const img = new Image(), u = URL.createObjectURL(blob);
  img.onload = () => { URL.revokeObjectURL(u); res(img); };
  img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('unreadable')); };
  img.src = u;
});

const isHeic = f => /\.(heic|heif)$/i.test(f.name) || /hei[cf]/i.test(f.type);

// Safari draws HEIC itself; other browsers need it converted first.
async function decode(file) {
  try { return await loadImage(file); }
  catch (e) {
    if (!isHeic(file)) throw new Error(`${file.name} isn't an image this browser can read`);
    await loadScript(HEIC2ANY);
    const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
    return loadImage(Array.isArray(out) ? out[0] : out);
  }
}

const encode = (canvas, type, q) => new Promise(res => canvas.toBlob(res, type, q));

async function resize(img, max, q, sw = img.naturalWidth, sh = img.naturalHeight) {
  const s = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * s); c.height = Math.round(sh * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let blob = await encode(c, 'image/webp', q);
  if (!blob || blob.type !== 'image/webp') blob = await encode(c, 'image/jpeg', q + 0.05);
  if (!blob) throw new Error('Could not shrink the photo');
  return { blob, w: c.width, h: c.height, ext: blob.type === 'image/webp' ? 'webp' : 'jpg' };
}

export async function processPhoto(file) {
  const [meta, img] = await Promise.all([readExif(file), decode(file)]);
  const display = await resize(img, 2048, 0.82);
  const thumb = await resize(img, 480, 0.72);
  return { meta, display, thumb };
}

// ---------- videos
// Kept exactly as recorded, plus a still frame for the grid and the player's poster.
// The limits keep each trip small: 1 minute, 1080p, and under 100 MB (the most the
// upload server takes in one go).
export const VIDEO_LIMITS = { seconds: 60, side: 1080, bytes: 100 * 1024 * 1024 };
export const isVideo = f => /^video\//.test(f.type) || /\.(mov|mp4|m4v|webm)$/i.test(f.name);

const mins = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const once = (el, ok, ms, msg) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error(msg)), ms);
  el.addEventListener(ok, () => { clearTimeout(t); res(); }, { once: true });
  el.addEventListener('error', () => { clearTimeout(t); rej(new Error(msg)); }, { once: true });
});

export async function processVideo(file) {
  if (file.size > VIDEO_LIMITS.bytes) {
    throw new Error(`${file.name} is ${Math.round(file.size / 1048576)} MB. Videos need to be under 100 MB: trim it, or record at 1080p.`);
  }
  const url = URL.createObjectURL(file), v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  const unreadable = `This browser can't open ${file.name}. Try Safari, or add it from your phone.`;
  try {
    await once(v, 'loadedmetadata', 20000, unreadable);
    // Some recordings (often from Android or the web) don't state their length until you seek to the end.
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e7; await once(v, 'seeked', 15000, unreadable); }
    const { duration, videoWidth: w, videoHeight: h } = v;
    if (!w || !h) throw new Error(unreadable);
    if (duration > VIDEO_LIMITS.seconds + 0.9) {
      throw new Error(`${file.name} is ${mins(duration)} long. Keep videos to 1 minute: trim it on your phone first.`);
    }
    if (Math.min(w, h) > VIDEO_LIMITS.side) {
      throw new Error(`${file.name} is ${Math.max(w, h) >= 3800 ? '4K' : `${w}×${h}`}. Videos need to be 1080p (on iPhone: Settings → Camera → Record Video → 1080p).`);
    }
    v.currentTime = Math.min(0.5, duration / 2);
    await once(v, 'seeked', 15000, unreadable);
    const poster = await resize(v, 1280, 0.8, w, h);
    const thumb = await resize(v, 480, 0.72, w, h);
    const ext = (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'mp4';
    return { meta: { duration: Math.round(duration * 10) / 10, w, h, takenAt: '' }, poster, thumb, ext };
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}
