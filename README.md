# Our Vacation Map

A night-time globe where every place we've been is lit up in daylight, plus a page for every trip.

- **Map** (`#/`): the globe and a list of trips. The pin next to a trip turns the globe to it.
- **Trips** (`#/trips`): a card for each trip, with totals at the top.
- **Stats** (`#/stats`): totals, how much of the map we've covered, records, nights by year and country, which months we travel, a timeline and a table of every trip. All worked out from the trips themselves.
- **A trip** (`#/trip/<id>`): its dates, the places we stayed, notes and photos. Until a trip has photos, it shows a little map of the place.

## Adding and editing trips

The public site is view-only. To add a trip, go to **`/add`** (for example `https://jonathanmal1119.github.io/vacation-tracker/add`). The Add form opens, and that browser tab stays in edit mode: you get **Add vacation**, **Edit trip**, **Add photos**, cover and delete buttons, and clicking a dark place on the globe starts a trip there. Edit mode ends when you close the tab or press **Leave edit mode** at the bottom of the side panel. You never need to touch the code to add a trip.

`/add` only shows the editing buttons. Once photo storage is connected, saving still needs your passcode, so someone who finds the address can't change anything.

- **Cities and areas** (Poconos, Boston, Kyoto) light up their state or country and get a pin with their name.
- **States and countries** (Vermont, Japan) light up on their own.
- **Photos** are shrunk in the browser before upload: a 2048px copy to view, a 480px thumbnail for the trip's photo grid, and the untouched original (with its date and GPS) kept privately for download.
- **Dates** fill themselves in from the photos if you leave them blank.
- **Limits:** each trip holds up to **10 photos and 2 videos**. Videos must be **1 minute or shorter, 1080p, and under 100 MB** (the most the upload server takes at once). On iPhone: Settings → Camera → Record Video → 1080p. Videos are kept exactly as recorded, with a still frame for the grid.

## Try it on your computer

```sh
cd vacation-tracker
python3 -m http.server 8000
```

Open http://localhost:8000. Until photo storage is connected, everything you add is saved **in that browser only** (the page says so at the bottom of the side panel).

## 1. Connect photo storage (Cloudflare R2)

Photos and the trip list live in a Cloudflare R2 bucket, behind a small Cloudflare Worker (in `worker/`) that only lets someone with your shared passcode add or delete anything. Anyone with the site's link can look.

**Cost:** the Worker is free. R2 gives 10 GB free, then $0.015 per GB a month, and never charges for people viewing photos. About 100 GB of photos comes to roughly $1.35 a month.

1. Make a free Cloudflare account at https://dash.cloudflare.com, then open **R2** and turn it on (it asks for a card, but you're billed only past the free 10 GB).
2. In a terminal:
   ```sh
   cd worker
   npx wrangler login
   npx wrangler r2 bucket create vacation-map
   npx wrangler secret put EDIT_PASSCODE     # type the passcode you two will use
   ```
3. In `worker/wrangler.toml`, put your GitHub Pages address (and later your own domain) in `ALLOWED_ORIGINS`, for example
   `"http://localhost:8000,https://your-username.github.io,https://ourmap.com"`.
4. Deploy:
   ```sh
   npx wrangler deploy
   ```
   It prints an address like `https://vacation-map-api.your-name.workers.dev`.
5. Put that address in `config.js`:
   ```js
   window.VT_CONFIG = { apiBase: 'https://vacation-map-api.your-name.workers.dev' };
   ```
6. Go to `/add`, press **Sign in to add trips**, and enter the passcode. Each of you does this once per device.

Trips added in browser-only mode before this step don't move over by themselves; add them again once you're signed in.

## 2. Put the site online (GitHub Pages)

1. Create a repository on GitHub and push this folder to it.
2. In the repository: **Settings → Pages → Build and deployment → Deploy from a branch**, branch `main`, folder `/ (root)`.
3. The site appears at `https://your-username.github.io/<repo-name>/` within a minute or two.

## 3. Your own domain (Route 53, optional)

1. Buy the domain in Route 53 (about $13–15 a year for a `.com`, plus $0.50 a month for its DNS zone).
2. In GitHub: **Settings → Pages → Custom domain**, enter it, then tick **Enforce HTTPS** once it's offered.
3. In the Route 53 hosted zone, add:
   - an `A` record for the bare domain pointing to `185.199.108.153`, `185.199.109.153`, `185.199.110.153` and `185.199.111.153`
   - a `CNAME` record for `www` pointing to `your-username.github.io`
4. Add the new address to `ALLOWED_ORIGINS` in `worker/wrangler.toml` and run `npx wrangler deploy` again.

## What's where

| Path | What it is |
|---|---|
| `index.html`, `css/app.css` | The page and its look |
| `add/index.html` | The `/add` address: switches the tab into edit mode and opens the Add form |
| `js/app.js` | Everything on screen: the map, trips and trip pages, photo viewer, add/edit form |
| `js/globe.js` | The globe, drawn flat on a canvas with d3 |
| `js/places.js` | Countries and US states, and place search (OpenStreetMap) |
| `js/photos.js` | Shrinking photos and reading their date and GPS |
| `js/store.js` | Saving: browser-only, or the Cloudflare Worker |
| `config.js` | The Worker's address |
| `data/trips.json` | The starting list of trips, used until the first save to the cloud |
| `worker/` | The Cloudflare Worker that guards the R2 bucket |
| `prototypes/` | The three theme experiments we picked from |

In R2 the files are laid out as `trips.json`, `display/<trip>/<photo>.webp`, `thumbs/<trip>/<photo>.webp` and `originals/<trip>/<photo>.<ext>`.
