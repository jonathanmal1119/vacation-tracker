// Regions (countries, with the USA split into states) and place search.
// A trip lights up one region; a city or area trip also gets its own pin.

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

export async function loadRegions() {
  const get = u => fetch(u).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); });
  const [w, us] = await Promise.all([get('data/countries-110m.json'), get('data/states-10m.json')]);
  const countries = topojson.feature(w, w.objects.countries).features.filter(f => f.id !== '840');
  countries.forEach(f => { f.properties.kind = 'country'; f.properties.label = f.properties.name; });
  const states = topojson.feature(us, us.objects.states).features;
  states.forEach(f => { f.properties.kind = 'state'; f.properties.label = f.properties.name + ', USA'; });
  return countries.concat(states).map(clean).filter(Boolean);
}

export const regionByLabel = (regions, label) => regions.find(f => f.properties.label === label) || null;

export const centerOf = f => { const [lng, lat] = d3.geoCentroid(f); return { lat, lng }; };

const ALIASES = { 'united states': 'USA', 'czechia': 'Czechia', 'czech republic': 'Czechia', 'democratic republic of the congo': 'Dem. Rep. Congo', 'bosnia and herzegovina': 'Bosnia and Herz.', 'dominican republic': 'Dominican Rep.', 'south korea': 'South Korea', 'north korea': 'North Korea', 'côte d\'ivoire': 'Côte d\'Ivoire', 'eswatini': 'eSwatini' };

function regionFor(regions, lat, lng, address) {
  if (address.country_code === 'us' && address.state) {
    const s = regionByLabel(regions, address.state + ', USA');
    if (s) return s;
  }
  const pt = [lng, lat];
  const inside = regions.find(f => d3.geoContains(f, pt));
  if (inside) return inside;
  const name = (address.country || '').toLowerCase();
  const byName = regions.find(f => f.properties.kind === 'country' && (f.properties.name.toLowerCase() === name || f.properties.name === ALIASES[name]));
  if (byName) return byName;
  // Coastal spots can fall just outside the simplified outlines: take the nearest region.
  let best = null, bestD = Infinity;
  for (const f of regions) { const d = d3.geoDistance(pt, d3.geoCentroid(f)); if (d < bestD) { bestD = d; best = f; } }
  return best;
}

// OpenStreetMap's free geocoder. Fine for two people adding the odd trip.
export async function searchPlaces(q) {
  const u = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&accept-language=en&q=' + encodeURIComponent(q);
  const r = await fetch(u, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('search failed (' + r.status + ')');
  return r.json();
}

export function placeFromHit(regions, hit) {
  const lat = +hit.lat, lng = +hit.lon, a = hit.address || {};
  const region = regionFor(regions, lat, lng, a);
  const area = ['country', 'state'].includes(hit.addresstype);
  return {
    title: hit.name || hit.display_name.split(',')[0],
    where: hit.display_name,
    region: region ? region.properties.label : '',
    lat, lng, pin: !area,
  };
}

export function placeFromRegion(f) {
  return { title: f.properties.name, where: f.properties.label, region: f.properties.label, ...centerOf(f), pin: false };
}
