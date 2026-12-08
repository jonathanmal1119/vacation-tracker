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

async function resize(img, max, q) {
  const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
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
