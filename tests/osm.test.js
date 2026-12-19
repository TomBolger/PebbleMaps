// Places on the map from OpenStreetMap (osm.js, mvt.js): tag -> kind mapping, reading vector tiles,
// opening hours, the stored places (3 days), politeness towards the tile server, and how index.js uses them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../src/pkjs');
const P = require(root + '/protocol');
const osm = require(root + '/osm');

function memStorage() {
  const s = {};
  return { data: s, getItem: (k) => (k in s ? s[k] : null), setItem: (k, v) => { s[k] = String(v); }, removeItem: (k) => { delete s[k]; } };
}

// --- a tiny vector-tile writer and a fake OpenFreeMap ---------------------------------------------
function varint(n, out) { while (n >= 128) { out.push((n % 128) | 128); n = Math.floor(n / 128); } out.push(n); return out; }
function field(n, w, out) { return varint(n * 8 + w, out); }
function bytesField(n, bytes, out) { field(n, 2, out); varint(bytes.length, out); for (const b of bytes) out.push(b); return out; }
const utf8 = (s) => Array.from(Buffer.from(String(s), 'utf8'));
const zz = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
function encodeValue(v) {
  const o = [];
  if (typeof v === 'string') bytesField(1, utf8(v), o);
  else if (Number.isInteger(v) && v >= 0) { field(4, 0, o); varint(v, o); }
  else { field(3, 1, o); const b = Buffer.alloc(8); b.writeDoubleLE(v); for (const x of b) o.push(x); }
  return o;
}
// layers: [{ name, features: [{ id, x, y, props }] }] with x, y in tile units (extent 4096)
function encodeTile(layers) {
  const tile = [];
  layers.forEach((L) => {
    const keys = [], vals = [], lay = [];
    field(15, 0, lay); varint(2, lay);
    bytesField(1, utf8(L.name), lay);
    L.features.forEach((f) => {
      const tags = [];
      Object.keys(f.props).forEach((k) => {
        let ki = keys.indexOf(k); if (ki < 0) { keys.push(k); ki = keys.length - 1; }
        let vi = vals.indexOf(f.props[k]); if (vi < 0) { vals.push(f.props[k]); vi = vals.length - 1; }
        tags.push(ki, vi);
      });
      const fe = [];
      field(1, 0, fe); varint(f.id, fe);
      bytesField(2, tags.reduce((o, t) => varint(t, o), []), fe);
      field(3, 0, fe); varint(1, fe);
      bytesField(4, [9, zz(f.x), zz(f.y)].reduce((o, t) => varint(t, o), []), fe);
      bytesField(2, fe, lay);
    });
    keys.forEach((k) => bytesField(3, utf8(k), lay));
    vals.forEach((v) => bytesField(4, encodeValue(v), lay));
    field(5, 0, lay); varint(4096, lay);
    bytesField(3, lay, tile);
  });
  return new Uint8Array(tile);
}
const TPL = 'https://tiles.example/planet/v1/{z}/{x}/{y}.pbf';
// A fake tile server over a list of places { id, lat, lng, props }. auto: answer at once;
// otherwise calls wait for answer(i, err?).
function fakeTiles(world, auto) {
  const calls = [];
  function tileOf(lat, lng) {
    const n = 2 ** 14, r = lat * Math.PI / 180;
    const fx = (lng + 180) / 360 * n, fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
    return { x: Math.floor(fx), y: Math.floor(fy), fx: fx - Math.floor(fx), fy: fy - Math.floor(fy) };
  }
  function body(url) {
    if (url === osm.TILEJSON) return new Uint8Array(Buffer.from(JSON.stringify({ tiles: [TPL] })));
    const m = /\/14\/(\d+)\/(\d+)\.pbf$/.exec(url);
    const feats = world.filter((p) => { const t = tileOf(p.lat, p.lng); return t.x === +m[1] && t.y === +m[2]; })
      .map((p) => { const t = tileOf(p.lat, p.lng); return { id: p.id, x: Math.round(t.fx * 4096), y: Math.round(t.fy * 4096), props: p.props }; });
    return encodeTile([{ name: 'building', features: [{ id: 1, x: 1, y: 1, props: { render_height: 3 } }] }, { name: 'poi', features: feats }]);
  }
  const get = (url, cb) => {
    calls.push({ url, cb });
    if (auto) cb(null, body(url));
  };
  get.calls = calls;
  get.tiles = () => calls.filter((c) => c.url !== osm.TILEJSON);
  get.answer = (i, err) => (err ? calls[i].cb(err) : calls[i].cb(null, body(calls[i].url)));
  return get;
}

// A local date on weekday wd (0 = Monday) at "HH:MM", in month (0-11) of 2026
function at(wd, hhmm, month) {
  const d = new Date(2026, month || 0, 1);
  while ((d.getDay() + 6) % 7 !== 0) d.setDate(d.getDate() + 1);   // first Monday
  d.setDate(d.getDate() + wd);
  const [h, m] = hhmm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d;
}
const MO = 0, TU = 1, WE = 2, TH = 3, FR = 4, SA = 5, SU = 6;
const open = (text, wd, hhmm, month) => osm.openNow(text, at(wd, hhmm, month));

// --- kinds ---------------------------------------------------------------------------------------
test('kinds line up with the map\'s kinds (the Places categories, then Bars and Other places)', () => {
  const names = P.CATEGORIES.map((c) => c.name).concat(['Bars', 'Other places']);
  assert.deepEqual(osm.KINDS.map((k) => k.name), names);
  // and with index.js's own list
  const src = fs.readFileSync(root + '/index.js', 'utf8');
  assert.match(src, /var MAP_CATS = P\.CATEGORIES\.concat\(\[\s*\{ name: 'Bars'[\s\S]*?\{ name: 'Other places'/);
  // every OSM value maps to a place type
  osm.KINDS.forEach((k) => k.tags.forEach(([key, vals]) => vals.forEach((v) => assert.ok(osm.TYPES[key + '=' + v], key + '=' + v))));
});

test('OSM tags -> kind and Google-style type', () => {
  const c = (tags) => { const r = osm.classify(tags); return r && [r.cat, r.primaryType]; };
  assert.deepEqual(c({ amenity: 'restaurant' }), [0, 'restaurant']);
  assert.deepEqual(c({ amenity: 'fast_food' }), [0, 'fast_food_restaurant']);
  assert.deepEqual(c({ amenity: 'food_court' }), [0, 'food_court']);
  assert.deepEqual(c({ amenity: 'cafe' }), [1, 'cafe']);
  assert.deepEqual(c({ amenity: 'fuel' }), [2, 'gas_station']);
  assert.deepEqual(c({ shop: 'supermarket' }), [3, 'supermarket']);
  assert.deepEqual(c({ shop: 'convenience' }), [3, 'convenience_store']);
  assert.deepEqual(c({ leisure: 'park' }), [4, 'park']);
  assert.deepEqual(c({ tourism: 'hotel' }), [5, 'hotel']);
  assert.deepEqual(c({ tourism: 'hostel' }), [5, 'hostel']);
  assert.deepEqual(c({ amenity: 'atm' }), [6, 'atm']);
  assert.deepEqual(c({ amenity: 'bank' }), [6, 'bank']);
  assert.deepEqual(c({ amenity: 'pharmacy' }), [7, 'pharmacy']);
  assert.deepEqual(c({ shop: 'chemist' }), [7, 'drugstore']);
  assert.deepEqual(c({ railway: 'station' }), [8, 'train_station']);
  assert.deepEqual(c({ railway: 'tram_stop' }), [8, 'light_rail_station']);
  assert.deepEqual(c({ amenity: 'bus_station' }), [8, 'bus_station']);
  assert.deepEqual(c({ amenity: 'charging_station' }), [9, 'electric_vehicle_charging_station']);
  assert.deepEqual(c({ amenity: 'parking' }), [10, 'parking']);
  assert.deepEqual(c({ amenity: 'library' }), [11, 'library']);
  assert.deepEqual(c({ amenity: 'bar' }), [12, 'bar']);
  assert.deepEqual(c({ amenity: 'pub' }), [12, 'pub']);
  assert.deepEqual(c({ amenity: 'biergarten' }), [12, 'bar']);
  assert.deepEqual(c({ tourism: 'museum' }), [13, 'museum']);
  assert.deepEqual(c({ tourism: 'attraction' }), [13, 'tourist_attraction']);
  assert.deepEqual(c({ tourism: 'gallery' }), [13, 'art_gallery']);
  assert.deepEqual(c({ shop: 'mall' }), [13, 'shopping_mall']);
  assert.deepEqual(c({ shop: 'clothes' }), [13, 'clothing_store']);
  assert.deepEqual(c({ shop: 'books' }), [13, 'book_store']);
  assert.deepEqual(c({ shop: 'bakery' }), [13, 'bakery']);
  assert.deepEqual(c({ amenity: 'ice_cream' }), [13, 'ice_cream_shop']);
  assert.deepEqual(c({ amenity: 'cinema' }), [13, 'movie_theater']);
  assert.deepEqual(c({ amenity: 'theatre' }), [13, 'performing_arts_theater']);
  assert.equal(c({ amenity: 'bench' }), null);
  assert.equal(c({ shop: 'hardware' }), null);
  // only among the kinds asked for
  assert.equal(osm.classify({ amenity: 'cafe' }, 1 << 0), null);
  assert.equal(osm.classify({ amenity: 'cafe' }, 1 << 1).cat, 1);
});

// --- which source -----------------------------------------------------------------------------------
test('default source: OpenStreetMap with Watch Hub, Google with your own key; an explicit choice is kept', () => {
  assert.equal(osm.resolveSource('default', true), 'osm');
  assert.equal(osm.resolveSource('default', false), 'google');
  assert.equal(osm.resolveSource(undefined, true), 'osm');
  assert.equal(osm.resolveSource(undefined, false), 'google');
  assert.equal(osm.resolveSource('osm', false), 'osm');
  assert.equal(osm.resolveSource('google', true), 'google');
});

test('settings: poiSource is stored as picked; anything else reads as the default', () => {
  const store = {};
  const ctx = { module: { exports: {} }, require: (n) => require(path.resolve(root, n)), navigator: { language: 'en-US' },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } } };
  vm.runInNewContext(fs.readFileSync(root + '/settings.js', 'utf8'), ctx);
  const settings = ctx.module.exports;
  const val = (c) => { store['clay-settings'] = JSON.stringify(c); return settings.get().poiSource; };
  assert.equal(val({}), 'default');
  assert.equal(val({ poiSource: 'default' }), 'default');
  assert.equal(val({ poiSource: 'osm' }), 'osm');
  assert.equal(val({ poiSource: 'google' }), 'google');
  assert.equal(val({ poiSource: 'bogus' }), 'default');
});

test('settings page: the choice sits in the Map section with its default, outside the key card', () => {
  const cfg = require(root + '/clay-config').config();
  const map = cfg.find((s) => s.type === 'section' && s.items.some((i) => i.defaultValue === 'Map'));
  const it = map.items.find((i) => i.messageKey === 'poiSource');
  assert.ok(it);
  assert.equal(it.label, 'Places on the map from');
  assert.equal(it.defaultValue, 'default');
  assert.deepEqual(it.options.map((o) => o.value), ['default', 'osm', 'google']);
  assert.match(it.description, /OpenStreetMap is free/);
  assert.ok(!map.items.some((i) => i.id === 'apiKey' || i.type === 'pmguide'));
  assert.match(JSON.stringify(cfg), /© OpenStreetMap contributors/);
});

// --- the query ---------------------------------------------------------------------------------------
test('tiles: the z14 tiles around a spot, nearest first, and tile positions back to places', () => {
  const t = osm.tilesFor([47.6145, -122.3205], 500);
  assert.ok(t.length >= 1 && t.length <= 4);
  assert.deepEqual([t[0].x, t[0].y], [2625, 5721]);
  assert.ok(osm.tilesFor([47.6145, -122.3205], osm.MAX_RADIUS).length <= 9);
  const ll = osm.tileLatLng(2625, 5721, 0.5, 0.5);
  assert.ok(Math.abs(ll[0] - 47.61) < 0.02 && Math.abs(ll[1] - -122.31) < 0.02);
});

test('vector tiles: only the poi layer is read; places like Google\'s, unnamed ones skipped, best-known first', () => {
  const mvt = require(root + '/mvt');
  const bytes = encodeTile([
    { name: 'transportation', features: [{ id: 5, x: 10, y: 10, props: { class: 'primary' } }] },
    { name: 'poi', features: [
      { id: 10, x: 2048, y: 2048, props: { name: 'Plain', class: 'restaurant', subclass: 'restaurant', rank: 7 } },
      { id: 20, x: 1000, y: 1000, props: { name: 'Famous Café', class: 'restaurant', subclass: 'fast_food', rank: 1 } },
      { id: 30, x: 100, y: 100, props: { class: 'restaurant', subclass: 'restaurant', rank: 1 } },            // no name: skipped
      { id: 40, x: 300, y: 300, props: { class: 'atm', subclass: 'atm', rank: 30 } },                         // ATM: named by its kind
      { id: 50, x: 3000, y: 3000, props: { name: 'Bench', class: 'bench', subclass: 'bench' } },             // not a kind we show
      { id: 60, x: -40, y: 200, props: { name: 'Next tile', class: 'cafe', subclass: 'cafe' } },             // the neighbour's
      { id: 70, x: 900, y: 900, props: { name: 'Charger', class: 'fuel', subclass: 'charging_station', rank: 2.5 } }
    ] }
  ]);
  const feats = mvt.layer(bytes, 'poi');
  assert.equal(feats.length, 7);
  assert.equal(feats[1].props.name, 'Famous Café');
  assert.equal(feats[6].props.rank, 2.5);
  assert.deepEqual(mvt.layer(bytes, 'nothing'), []);
  const list = osm.placesFromTile(feats, 2625, 5721);
  const by = Object.fromEntries(list.map((p) => [p.placeId, p]));
  assert.deepEqual(Object.keys(by).sort(), ['osm:10', 'osm:20', 'osm:40', 'osm:70']);
  assert.equal(by['osm:20'].type, 'Fast food'); assert.equal(by['osm:20'].primaryType, 'fast_food_restaurant'); assert.equal(by['osm:20'].cat, 0);
  assert.equal(by['osm:40'].name, 'ATM'); assert.equal(by['osm:40'].cat, 6);
  assert.equal(by['osm:70'].cat, 9);
  const ll = osm.tileLatLng(2625, 5721, 0.5, 0.5);
  assert.ok(Math.abs(by['osm:10'].lat - ll[0]) < 1e-9 && Math.abs(by['osm:10'].lng - ll[1]) < 1e-9);
  // only the kinds asked for
  assert.deepEqual(osm.placesFromTile(feats, 2625, 5721, 1 << 6).map((p) => p.placeId), ['osm:40']);
});

// --- opening hours ------------------------------------------------------------------------------------
test('opening hours: 24/7, weekday ranges and lists, several spans', () => {
  assert.equal(open('24/7', SU, '03:00'), true);
  const h = 'Mo-Fr 08:00-18:00; Sa 09:00-14:00';
  assert.equal(open(h, MO, '07:59'), false);
  assert.equal(open(h, MO, '08:00'), true);
  assert.equal(open(h, WE, '17:59'), true);
  assert.equal(open(h, FR, '18:00'), false);
  assert.equal(open(h, SA, '10:00'), true);
  assert.equal(open(h, SA, '14:30'), false);
  assert.equal(open(h, SU, '12:00'), false);                    // days no rule names are closed
  const l = 'Mo,We,Fr 10:00-12:00,14:00-16:00';
  assert.equal(open(l, MO, '11:00'), true);
  assert.equal(open(l, MO, '13:00'), false);
  assert.equal(open(l, WE, '15:00'), true);
  assert.equal(open(l, TU, '11:00'), false);
  assert.equal(open('Mo, Tu 10:00-12:00', TU, '11:00'), true);
  assert.equal(open('Mo-Su 11:00-14:00, 17:00-22:00', TH, '18:30'), true);   // ", " between spans
  assert.equal(open('Mo-Su 11:00-14:00, 17:00-22:00', TH, '15:00'), false);
  assert.equal(open('08:00-20:00', SU, '19:00'), true);           // no days: every day
  assert.equal(open('Mo-Fr', TU, '03:00'), true);                 // days alone: all day
  assert.equal(open('Sa-Mo 10:00-12:00', SU, '11:00'), true);     // a range that wraps the week
  assert.equal(open('Sa-Mo 10:00-12:00', TU, '11:00'), false);
  assert.equal(open('mo-fr 09:00-17:00', TU, '10:00'), true);     // any letter case
  assert.equal(open('Mo-Fr 9:00-17:00', TU, '09:30'), true);      // one-digit hours
  assert.equal(open('Mo–Fr 09:00–17:00', TU, '10:00'), true);     // en dashes
  assert.equal(open('Mo-Fr: 09:00-17:00', TU, '10:00'), true);    // a colon after the days
});

test('opening hours: past midnight, open end, off/closed, later rules win, "," rules add', () => {
  const late = 'Mo-Th 17:00-23:00; Fr,Sa 17:00-02:00';
  assert.equal(open(late, FR, '23:30'), true);
  assert.equal(open(late, SA, '01:30'), true);     // Friday night, after midnight
  assert.equal(open(late, SA, '02:00'), false);
  assert.equal(open(late, SU, '01:00'), true);     // Saturday night
  assert.equal(open(late, MO, '01:00'), false);
  assert.equal(open(late, TH, '23:30'), false);
  assert.equal(open('Mo-Su 18:00-24:00', MO, '23:59'), true);
  assert.equal(open('Mo-Su 18:00-24:00', TU, '00:01'), false);
  assert.equal(open('Mo-Su 20:00+', WE, '23:00'), true);
  assert.equal(open('Mo-Su 20:00+', WE, '19:00'), false);
  assert.equal(open('off', MO, '12:00'), false);
  assert.equal(open('closed', MO, '12:00'), false);
  assert.equal(open('Mo-Sa 09:00-18:00; We off', WE, '12:00'), false);
  assert.equal(open('Mo-Sa 09:00-18:00; We closed', TH, '12:00'), true);
  assert.equal(open('Mo-Fr 09:00-18:00; Fr 09:00-12:00', FR, '15:00'), false);  // a later rule replaces
  const add = 'Mo-Fr 08:00-12:00, Fr 14:00-18:00';
  assert.equal(open(add, FR, '10:00'), true);
  assert.equal(open(add, FR, '15:00'), true);
  assert.equal(open(add, TH, '15:00'), false);
  assert.equal(open('Mo-Fr 08:00-12:00, Sa 09:00-11:00', SA, '10:00'), true);
  assert.equal(open('Mo-Fr 08:00-17:00 Sa 09:00-12:00', SA, '10:00'), true);  // a missing ";"
  assert.equal(open('Mo-Fr 08:00-17:00 Sa 09:00-12:00', FR, '16:00'), true);
});

test('opening hours: months, holidays ignored, and unknown forms', () => {
  const season = 'Apr-Oct Mo-Su 10:00-18:00';
  assert.equal(open(season, TU, '12:00', 5), true);
  assert.equal(open(season, TU, '12:00', 0), false);
  assert.equal(open('Nov-Feb 10:00-16:00; Mar-Oct 09:00-19:00', SA, '18:00', 11), false);
  assert.equal(open('Nov-Feb 10:00-16:00; Mar-Oct 09:00-19:00', SA, '18:00', 6), true);
  assert.equal(open('Mo-Fr 08:00-18:00; PH off', MO, '09:00'), true);
  assert.equal(open('Mo-Fr 08:00-18:00; PH 10:00-12:00', MO, '17:00'), true);
  assert.equal(open('Mo-Fr,PH 08:00-18:00', TU, '09:00'), true);
  assert.equal(open('Mo-Fr 08:00-18:00; SH off', MO, '09:00'), true);
  assert.equal(open('Mo-Fr 08:00-18:00 || "by appointment"', MO, '09:00'), true);
  for (const bad of ['sunrise-sunset', 'Mo[1] 10:00-12:00', '"by appointment"', 'Dec 24 10:00-14:00', 'week 1-26 Mo 10:00-12:00',
    'Mo-Fr 08:00', 'Mo-Fr 25:00-26:00', 'Mo-Fr 08:00-18:00; garbage', '', 'easter off', 'Mo-Fr 10h-18h']) {
    assert.equal(osm.parseHours(bad), null, bad);
    assert.equal(osm.openNow(bad, at(MO, '12:00')), null, bad);
  }
  assert.equal(osm.openNow(undefined, at(MO, '12:00')), null);
  assert.deepEqual(osm.hoursLines('Mo-Fr 08:00-18:00; Sa 09:00-14:00'), ['Mo-Fr 08:00-18:00', 'Sa 09:00-14:00']);
});

// --- stored places ----------------------------------------------------------------------------------
function freshStore() {
  const st = memStorage();
  let now = 1_800_000_000_000;
  osm._reset();
  osm._setDeps({ storage: st, now: () => now, get: null });
  return { st, tick: (ms) => { now += ms; }, now: () => now };
}

function pl(id, cat, lat, lng, extra) { return Object.assign({ placeId: 'osm:n' + id, name: 'P' + id, lat, lng, cat, rank: 0, primaryType: 'restaurant' }, extra || {}); }

test('stored places: kept across app starts for 3 days, then looked up again', () => {
  const s = freshStore();
  const c = [47.6, -122.3];
  assert.equal(osm.covered(c, 500, 0), false);
  osm.add([pl(1, 0, 47.6, -122.3), pl(2, 1, 47.601, -122.301)], { lat: 47.6, lng: -122.3, r: 1200, mask: 3 });
  assert.equal(osm.covered(c, 500, 0), true);
  assert.equal(osm.covered(c, 500, 1), true);
  assert.equal(osm.covered(c, 500, 12), false);      // bars weren't asked for
  assert.equal(osm.covered(c, 1600, 0), false);      // the view reaches past the area
  assert.equal(osm.covered([47.61, -122.3], 500, 0), false);   // moved on
  assert.equal(osm.covered(c, 200, 0), true);        // zoomed in a little: still fine
  assert.equal(osm.covered(c, 140, 0), false);       // zoomed far in: too coarse, look again
  assert.ok(s.st.data['pm-osm-places']);
  // the app starts again: read back from the phone
  osm._reset(); osm._setDeps({ storage: s.st });
  assert.deepEqual(Object.keys(osm.places()).sort(), ['osm:n1', 'osm:n2']);
  assert.equal(osm.covered(c, 500, 0), true);
  s.tick(osm.PLACE_TTL - 60000);
  assert.equal(osm.covered(c, 500, 0), true);
  s.tick(120000);
  assert.equal(osm.covered(c, 500, 0), false);
  assert.deepEqual(Object.keys(osm.places()), []);
});

test('stored places: a new lookup replaces the old places of its kinds in its area; size is capped', () => {
  freshStore();
  osm.add([pl(1, 0, 47.6, -122.3), pl(2, 1, 47.6, -122.3), pl(3, 0, 48.6, -122.3)], { lat: 47.6, lng: -122.3, r: 1500, mask: 3 });
  osm.setGoogleId('osm:n1', 'ChIJmatched');
  osm.add([pl(1, 0, 47.6, -122.3)], { lat: 47.6, lng: -122.3, r: 1500, mask: 1 });
  osm.add([], { lat: 47.6, lng: -122.3, r: 1500, mask: 1 << 12 });
  const ids = Object.keys(osm.places()).sort();
  assert.deepEqual(ids, ['osm:n1', 'osm:n2', 'osm:n3']);   // coffee and the far place stay
  assert.equal(osm.places()['osm:n1'].gid, 'ChIJmatched');   // the Google match is remembered
  osm.add([pl(2, 1, 47.6, -122.3)].slice(0, 0), { lat: 47.6, lng: -122.3, r: 1500, mask: 2 });
  assert.deepEqual(Object.keys(osm.places()).sort(), ['osm:n1', 'osm:n3']);
  const many = [];
  for (let i = 0; i < osm.MAX_PLACES + 50; i++) many.push(pl(100 + i, 0, 10 + i * 0.1, 10));
  osm.add(many, { lat: 0, lng: 0, r: 100, mask: 1 });
  assert.equal(Object.keys(osm.places()).length, osm.MAX_PLACES);
});

// --- downloading tiles -----------------------------------------------------------------------------
const W = [
  { id: 1, lat: 47.6001, lng: -122.3, props: { name: 'Near', class: 'restaurant', subclass: 'restaurant', rank: 5 } },
  { id: 2, lat: 47.6002, lng: -122.3003, props: { name: 'Better', class: 'restaurant', subclass: 'restaurant', rank: 1 } },
  { id: 3, lat: 47.62, lng: -122.3, props: { name: 'Too far', class: 'restaurant', subclass: 'restaurant', rank: 1 } },
  { id: 4, lat: 47.6003, lng: -122.2995, props: { name: 'Beans', class: 'cafe', subclass: 'cafe', rank: 1 } }
];

test('tiles: the address comes from the TileJSON (kept a day), each tile read in turn, places ranked', () => {
  freshStore();
  const get = fakeTiles(W, true);
  osm._setDeps({ get });
  const done = [];
  osm.fetch([47.6, -122.3], 400, [0], (e, l, a) => done.push({ e, l, a }));
  assert.equal(get.calls[0].url, osm.TILEJSON);
  assert.ok(get.tiles().length >= 1 && get.tiles().every((c) => c.url.startsWith('https://tiles.example/planet/v1/14/')));
  assert.equal(done[0].e, null);
  assert.deepEqual(done[0].l.map((p) => [p.name, p.rank]), [['Better', 0], ['Near', 1]]);   // in reach, restaurants only
  assert.deepEqual(done[0].a, { lat: 47.6, lng: -122.3, r: 400, mask: 1 });
  osm.fetch([47.6, -122.3], 400, [1], () => {});
  assert.equal(get.calls.filter((c) => c.url === osm.TILEJSON).length, 1);   // the address is remembered
});

test('tiles: a moved tile set (404) looks up the address again, once', () => {
  freshStore();
  const world = fakeTiles(W, true);
  let first = true;
  const get = (url, cb) => {
    if (url !== osm.TILEJSON && first) { first = false; return cb({ status: 404 }); }
    world(url, cb);
  };
  osm._setDeps({ get });
  const done = [];
  osm.fetch([47.6, -122.3], 200, [0], (e, l) => done.push({ e, l }));
  assert.equal(done[0].e, null);
  assert.equal(world.calls.filter((c) => c.url === osm.TILEJSON).length, 2);
});

test('tiles: one area at a time, and back off on 429/5xx (2 min, doubling), a minute after other failures', () => {
  const s = freshStore();
  const get = fakeTiles(W, false);
  osm._setDeps({ get });
  const got = [];
  osm.fetch([47.6, -122.3], 300, [0, 1], (e, l, a) => got.push({ e, l, a }));
  assert.equal(get.calls.length, 1);
  osm.fetch([47.6, -122.3], 300, [0, 1], (e) => got.push({ e }));
  assert.equal(get.calls.length, 1);                 // still one in flight
  assert.ok(got[0].e.busy);
  get.answer(0, { status: 429 });
  assert.equal(osm.retryAt(), s.now() + 120000);
  osm.fetch([47.6, -122.3], 300, [0], () => {});
  assert.equal(get.calls.length, 1);                 // waiting: no request
  s.tick(120001);
  osm.fetch([47.6, -122.3], 300, [0], () => {});
  get.answer(1, { status: 503 });
  assert.equal(osm.retryAt(), s.now() + 240000);     // doubled
  s.tick(240001);
  const done = [];
  osm.fetch([47.6, -122.3], 300, [0], (e, l, a) => done.push({ e, l, a }));
  get.answer(2);                                     // the TileJSON
  for (let i = 3; i < get.calls.length; i++) get.answer(i);
  assert.equal(done.length, 1);
  assert.equal(done[0].e, null);
  assert.equal(osm.retryAt(), 0);                    // success resets the wait
  osm.fetch([47.6, -122.3], 300, [0], () => {});
  get.answer(get.calls.length - 1, { status: 0, body: 'network error' });
  assert.equal(osm.retryAt(), s.now() + 60000);      // other failures: a minute
  // an unreadable tile counts as a server failure
  s.tick(60001);
  const bad = (url, cb) => cb(null, new Uint8Array([0x1a, 0xff]));
  osm._reset(); osm._setDeps({ get: (u, cb) => (u === osm.TILEJSON ? get(u, () => {}) || cb(null, new Uint8Array(Buffer.from(JSON.stringify({ tiles: [TPL] })))) : bad(u, cb)) });
  const e2 = [];
  osm.fetch([47.6, -122.3], 300, [0], (e) => e2.push(e));
  assert.equal(e2[0].status, 502);
});

// --- index.js -----------------------------------------------------------------------------------------
function phone(S, store) {
  const messages = [], pois = [], searches = [], infos = [];
  function Clay() { this.registerComponent = () => {}; }
  const google = {
    hasKey: () => true, hosted: () => false,
    searchPois: (loc, radius, cat, cb) => pois.push({ loc, radius, cat, cb }),
    searchOpen: (loc, radius, cat, cb) => cb(null, []),
    searchText: (q, loc, cb) => searches.push({ q, loc, cb }),
    placeInfo: (id, cb) => infos.push({ id, cb })
  };
  const mocks = {
    './image': {}, './google': google, './settings': { get: () => S, findFavorite: () => -1, favorites: () => [] },
    './vendor/clay': Clay, './clay-components': [], './clay-config': { config: () => [] }, './dev': { simLocation: [47.6, -122.3] },
    'jpeg-js/lib/decoder': () => {}, './msg': { send: (d) => messages.push(d), drop() {}, pending: () => 0 },
    './tiles': { get() {}, styleKey: () => '', setIdleCheck() {}, cancelPrefetch() {} }, './voice': { onProblem() {}, cancel() {} }
  };
  const context = {
    module: { exports: {} }, require: (n) => mocks[n] || require(path.resolve(root, n)),
    Pebble: { addEventListener() {} }, console, Date, Math, Uint8Array, localStorage: store || memStorage(),
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    navigator: { geolocation: { getCurrentPosition() {}, watchPosition: () => 1, clearWatch() {} } }
  };
  vm.runInNewContext(fs.readFileSync(root + '/index.js', 'utf8'), context);
  return { context, messages, pois, searches, infos, send: (p) => context.module.exports._test.onMessage({ payload: p }) };
}

test('index.js: the default follows Google services; an explicit choice is kept', () => {
  const hubStore = memStorage(); hubStore.setItem('hubLink', JSON.stringify({ url: 'https://hub.example', token: 't' }));
  assert.equal(phone({ apiSource: 'hub', poiSource: 'default' }).context.poiSource(), 'osm');
  assert.equal(phone({ apiSource: 'own', apiKey: 'AIza', poiSource: 'default' }).context.poiSource(), 'google');
  assert.equal(phone({ apiSource: 'auto', apiKey: '', poiSource: 'default' }, hubStore).context.poiSource(), 'osm');
  assert.equal(phone({ apiSource: 'auto', apiKey: 'AIza', poiSource: 'default' }, hubStore).context.poiSource(), 'google');
  assert.equal(phone({ apiSource: 'auto', apiKey: '' }).context.poiSource(), 'google');   // no Billy, no Watch Hub: as before
  assert.equal(phone({ apiSource: 'hub', poiSource: 'google' }).context.poiSource(), 'google');
  assert.equal(phone({ apiSource: 'own', apiKey: 'AIza', poiSource: 'osm' }).context.poiSource(), 'osm');
  // Economical mode only stops the paid dots
  assert.equal(phone({ apiSource: 'own', economical: true }).context.placesShown(), 0);
  assert.equal(phone({ apiSource: 'own', economical: true, poiSource: 'osm' }).context.placesShown(), 1);
});

test('index.js: OpenStreetMap dots come from free map tiles, never Google; "Open now" keeps them (no hours)', () => {
  freshStore();
  const world = [
    { id: 1, lat: 47.6001, lng: -122.3, props: { name: 'Diner', class: 'restaurant', subclass: 'restaurant', rank: 1 } },
    { id: 4, lat: 47.6005, lng: -122.3012, props: { name: 'Statue', class: 'attraction', subclass: 'attraction', rank: 1 } },
    { id: 5, lat: 47.6003, lng: -122.2992, props: { name: 'Gas Co', class: 'fuel', subclass: 'fuel', rank: 1 } }
  ];
  const get = fakeTiles(world, true);
  osm._setDeps({ get });
  const p = phone({ apiSource: 'hub', poiSource: 'default' }), c = p.context;
  c.poiMode = 1; c.poiOpen = true;   // default kinds: restaurants, coffee, bars, other places
  const v = { center: [47.6, -122.3], zoom: 16, heading: 0, w: 144, h: 168 };
  c.maybeFetchPois(v);
  assert.equal(p.pois.length, 0, 'no Google lookups');
  const n1 = get.tiles().length;
  assert.ok(n1 >= 1);
  const names = () => Array.from(c.pois).map((x) => x.name).sort();
  c.poiMarkers(v);
  assert.deepEqual(names(), ['Diner', 'Statue']);
  c.poiOpen = false;
  c.poiMarkers(v);
  assert.deepEqual(names(), ['Diner', 'Statue']);
  // covered now: no more downloads
  c.maybeFetchPois(v);
  assert.equal(get.tiles().length, n1);
  // a new kind: read for just that kind
  c.poiMask |= 1 << 2;
  c.maybeFetchPois(v);
  assert.ok(get.tiles().length > n1);
  c.poiMarkers(v);
  assert.deepEqual(names(), ['Diner', 'Gas Co', 'Statue']);
});

test('index.js: opening an OpenStreetMap dot looks it up on Google by name and place, once; OSM details if no match', () => {
  freshStore();
  osm._setDeps({ get: fakeTiles([{ id: 11, lat: 47.6, lng: -122.3, props: { name: 'Bean There', class: 'cafe', subclass: 'cafe', rank: 1 } }], true) });
  const p = phone({ apiSource: 'hub', poiSource: 'osm' }), c = p.context;
  c.poiMode = 1; c.poiOpen = false;
  const v = { center: [47.6, -122.3], zoom: 16, heading: 0, w: 144, h: 168 };
  c.maybeFetchPois(v);
  c.poiMarkers(v);
  assert.equal(c.pois.length, 1);
  // pick it: the place screen needs no lookup at all
  p.send({ cmd: P.CMD.SELECT, mode: P.SRC.POI, idx: 0 });
  assert.equal(p.searches.length, 0);
  assert.ok(p.messages.some((m) => m.cmd === P.CMD.PLACE && m.text === 'Bean There'));
  // details: one Text Search near the place, then Google's details for the nearest match
  p.send({ cmd: P.CMD.INFO, mode: P.SRC.POI, idx: 0 });
  assert.equal(p.searches.length, 1);
  assert.equal(p.searches[0].q, 'Bean There');
  assert.ok(Math.abs(p.searches[0].loc[0] - 47.6) < 1e-4 && Math.abs(p.searches[0].loc[1] - -122.3) < 1e-4);
  p.searches[0].cb(null, [{ placeId: 'ChIJfar', lat: 47.7, lng: -122.3 }, { placeId: 'ChIJnear', lat: 47.6001, lng: -122.3 }]);
  assert.equal(p.infos.length, 1);
  assert.equal(p.infos[0].id, 'ChIJnear');
  assert.ok(p.infos.every((i) => !/^osm:/.test(i.id)));
  // again: no second search
  p.send({ cmd: P.CMD.INFO, mode: P.SRC.POI, idx: 0 });
  assert.equal(p.searches.length, 1);
  // no Google match nearby: what OpenStreetMap knows
  freshStore();
  osm._setDeps({ get: fakeTiles([{ id: 12, lat: 47.6, lng: -122.3, props: { name: 'Tiny Cafe', class: 'cafe', subclass: 'cafe', rank: 1 } }], true) });
  const q = phone({ apiSource: 'hub', poiSource: 'osm' }), d = q.context;
  d.poiMode = 1; d.poiOpen = false;
  d.maybeFetchPois(v);
  d.poiMarkers(v);
  q.send({ cmd: P.CMD.INFO, mode: P.SRC.POI, idx: 0 });
  q.searches[0].cb(null, []);
  assert.equal(q.infos.length, 0);
  const page = q.messages.find((m) => m.cmd === P.CMD.INFO_DATA);
  assert.ok(page);
  assert.equal(page.text, 'Tiny Cafe');
  assert.equal(page.mode, 1);
});

test('index.js: own key users keep Google dots as before', () => {
  freshStore();
  const get = fakeTiles([], true);
  osm._setDeps({ get });
  const p = phone({ apiSource: 'own', apiKey: 'AIza', poiSource: 'default' }), c = p.context;
  c.poiMode = 1; c.poiOpen = false; c.poiMask = 1;
  c.maybeFetchPois({ center: [47.6, -122.3], zoom: 16, heading: 0, w: 144, h: 168 });
  assert.equal(get.calls.length, 0);
  assert.equal(p.pois.length, 1);
});

