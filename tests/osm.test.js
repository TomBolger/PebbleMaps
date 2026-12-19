// Places on the map from OpenStreetMap (osm.js): tag -> kind mapping, the Overpass query, opening
// hours, the stored places (3 days), politeness towards Overpass, and how index.js uses them.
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
test('one Overpass query for every kind, around the spot, with a timeout and a cap per kind', () => {
  const q = osm.buildQuery([47.606209, -122.332071], 1234.4, [0, 1, 12, 13]);
  assert.ok(q.startsWith('[out:json][timeout:15];'));
  const around = '(around:1234,47.606209,-122.332071)';
  assert.equal(q.split(around).length - 1, 1 + 1 + 1 + 3);   // restaurants, coffee, bars, 3 statements for other places
  assert.equal((q.match(/out center tags 100;/g) || []).length, 4);
  assert.match(q, /nwr\["amenity"~"\^\(restaurant\|fast_food\|food_court\)\$"\]\["name"\]/);
  assert.match(q, /nwr\["amenity"~"\^\(cafe\)\$"\]/);
  assert.match(q, /nwr\["amenity"~"\^\(bar\|pub\|biergarten\)\$"\]/);
  assert.match(q, /\(nwr\["tourism"~"\^\(attraction\|museum\|gallery\)\$"\]\["name"\][^;]*;nwr\["shop"[^;]*;nwr\["amenity"[^;]*;\);out center tags 100;/);
  assert.doesNotMatch(q, /fuel|parking/);
  // all 14 kinds still make one query
  const all = osm.buildQuery([0, 0], 500, osm.KINDS.map((k, i) => i));
  assert.equal((all.match(/out center tags/g) || []).length, 14);
  // kinds often without a name don't require one
  assert.match(all, /nwr\["amenity"~"\^\(atm\|bank\)\$"\]\(around/);
  // the radius is kept between 50 m and the maximum
  assert.match(osm.buildQuery([0, 0], 99999, [0]), new RegExp('around:' + osm.MAX_RADIUS + ','));
  assert.match(osm.buildQuery([0, 0], 3, [0]), /around:50,/);
});

test('Overpass elements -> places like Google\'s, unnamed ones skipped, best-known first', () => {
  const els = [
    { type: 'node', id: 1, lat: 47.6, lon: -122.3, tags: { amenity: 'restaurant', name: 'Plain' } },
    { type: 'way', id: 2, center: { lat: 47.61, lon: -122.31 }, tags: { amenity: 'restaurant', name: 'Famous', cuisine: 'italian;pizza',
      wikidata: 'Q1', website: 'https://famous.example', opening_hours: 'Mo-Su 11:00-22:00', phone: '+1 555 0100',
      'addr:housenumber': '12', 'addr:street': 'Pike St', 'addr:city': 'Seattle', 'addr:postcode': '98101' } },
    { type: 'node', id: 3, lat: 47.6, lon: -122.3, tags: { amenity: 'restaurant' } },                       // no name: skipped
    { type: 'node', id: 4, lat: 47.6, lon: -122.3, tags: { amenity: 'atm', operator: 'Big Bank' } },        // ATM: operator names it
    { type: 'node', id: 5, lat: 47.6, lon: -122.3, tags: { amenity: 'cafe', brand: 'Starbucks' } },          // brand names it
    { type: 'relation', id: 6, center: { lat: 47.62, lon: -122.32 }, tags: { tourism: 'museum', name: 'Museum' } },
    { type: 'node', id: 7, lat: 52.5, lon: 13.4, tags: { amenity: 'pub', name: 'Kneipe', 'addr:street': 'Hauptstraße', 'addr:housenumber': '5' } },
    { type: 'node', id: 1, lat: 47.6, lon: -122.3, tags: { amenity: 'restaurant', name: 'Plain' } },        // repeated: once
    { type: 'way', id: 8, tags: { amenity: 'restaurant', name: 'No centre' } },                              // no position: skipped
    { type: 'node', id: 9, lat: 1, lon: 1, tags: { amenity: 'bench', name: 'Bench' } }                       // not a kind we show
  ];
  const list = osm.placesFrom(els);
  const by = Object.fromEntries(list.map((p) => [p.placeId, p]));
  assert.deepEqual(Object.keys(by).sort(), ['osm:n1', 'osm:n4', 'osm:n5', 'osm:n7', 'osm:r6', 'osm:w2']);
  const f = by['osm:w2'];
  assert.equal(f.name, 'Famous');
  assert.equal(f.lat, 47.61); assert.equal(f.lng, -122.31);
  assert.equal(f.cat, 0); assert.equal(f.primaryType, 'restaurant'); assert.equal(f.type, 'Italian restaurant');
  assert.equal(f.address, '12 Pike St'); assert.equal(f.fullAddress, '12 Pike St, 98101 Seattle');
  assert.equal(f.hours, 'Mo-Su 11:00-22:00'); assert.equal(f.phone, '+1 555 0100'); assert.equal(f.website, 'https://famous.example');
  assert.equal(f.rank, 0); assert.equal(by['osm:n1'].rank, 1);   // the better-known one ranks first
  assert.equal(by['osm:n1'].address, '');
  assert.equal(by['osm:n4'].name, 'Big Bank'); assert.equal(by['osm:n4'].cat, 6);
  assert.equal(by['osm:n5'].name, 'Starbucks');
  assert.equal(by['osm:n7'].address, 'Hauptstraße 5');
  assert.equal(by['osm:r6'].cat, 13);
  list.forEach((p) => { assert.equal(p._s, undefined); assert.equal(typeof p.rank, 'number'); });
  // only the kinds asked for
  assert.deepEqual(osm.placesFrom(els, 1 << 13).map((p) => p.placeId), ['osm:r6']);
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
  osm._setDeps({ storage: st, now: () => now, transport: null });
  return { st, tick: (ms) => { now += ms; }, now: () => now };
}

function pl(id, cat, lat, lng, extra) { return Object.assign({ placeId: 'osm:n' + id, name: 'P' + id, lat, lng, cat, rank: 0, primaryType: 'restaurant' }, extra || {}); }

test('stored places: kept across app starts for 3 days, then looked up again', () => {
  const s = freshStore();
  const c = [47.6, -122.3];
  assert.equal(osm.covered(c, 500, 0), false);
  osm.add([pl(1, 0, 47.6, -122.3), pl(2, 1, 47.601, -122.301)], { lat: 47.6, lng: -122.3, r: 1500, mask: 3 });
  assert.equal(osm.covered(c, 500, 0), true);
  assert.equal(osm.covered(c, 500, 1), true);
  assert.equal(osm.covered(c, 500, 12), false);      // bars weren't asked for
  assert.equal(osm.covered(c, 1600, 0), false);      // the view reaches past the area
  assert.equal(osm.covered([47.61, -122.3], 500, 0), false);   // moved on
  assert.equal(osm.covered(c, 200, 0), true);        // zoomed in a little: still fine
  assert.equal(osm.covered(c, 150, 0), false);       // zoomed far in: too coarse, look again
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

// --- asking Overpass ----------------------------------------------------------------------------------
test('Overpass: one request at a time, a POST of the query, and back off on 429/504 (2 min, doubling)', () => {
  const s = freshStore();
  const calls = [];
  osm._setDeps({ transport: (body, cb) => calls.push({ body, cb }) });
  const got = [];
  osm.fetch([47.6, -122.3], 1000, [0, 1], (e, l, a) => got.push({ e, l, a }));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].body.startsWith('data='));
  assert.equal(decodeURIComponent(calls[0].body.slice(5)), osm.buildQuery([47.6, -122.3], 1000, [0, 1]));
  osm.fetch([47.6, -122.3], 1000, [0, 1], (e) => got.push({ e }));
  assert.equal(calls.length, 1);                     // still one in flight
  assert.ok(got[0].e.busy);
  calls[0].cb({ status: 429, body: 'Too many requests' });
  assert.equal(osm.retryAt(), s.now() + 120000);
  osm.fetch([47.6, -122.3], 1000, [0], () => {});
  assert.equal(calls.length, 1);                     // waiting: no request
  s.tick(120001);
  osm.fetch([47.6, -122.3], 1000, [0], () => {});
  assert.equal(calls.length, 2);
  calls[1].cb({ status: 504, body: 'Gateway timeout' });
  assert.equal(osm.retryAt(), s.now() + 240000);     // doubled
  s.tick(240001);
  osm.fetch([47.6, -122.3], 1000, [0], () => {});
  calls[2].cb(null, JSON.stringify({ remark: 'runtime error: Query timed out in "query" at line 1 after 16 seconds.' }));
  assert.equal(osm.retryAt(), s.now() + 480000);     // a timed-out answer counts as busy too
  s.tick(480001);
  const done = [];
  osm.fetch([47.6, -122.3], 1000, [0], (e, l, a) => done.push({ e, l, a }));
  calls[3].cb(null, JSON.stringify({ elements: [{ type: 'node', id: 9, lat: 47.6, lon: -122.3, tags: { amenity: 'restaurant', name: 'Ok' } }] }));
  assert.equal(done[0].e, null);
  assert.equal(done[0].l[0].placeId, 'osm:n9');
  assert.deepEqual(done[0].a, { lat: 47.6, lng: -122.3, r: 1000, mask: 1 });
  assert.equal(osm.retryAt(), 0);                    // success resets the wait
  osm.fetch([47.6, -122.3], 1000, [0], () => {});
  calls[4].cb({ status: 0, body: 'network error' });
  assert.equal(osm.retryAt(), s.now() + 60000);      // other failures: a minute
  assert.equal(calls.length, 5);                     // never retried on its own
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

test('index.js: OpenStreetMap dots come from one free lookup, never Google; open now is worked out locally', () => {
  freshStore();
  const calls = [];
  osm._setDeps({ transport: (body, cb) => calls.push({ body, cb }) });
  const p = phone({ apiSource: 'hub', poiSource: 'default' }), c = p.context;
  c.poiMode = 1; c.poiOpen = true;   // default kinds: restaurants, coffee, bars, other places
  const v = { center: [47.6, -122.3], zoom: 16, heading: 0, w: 144, h: 168 };
  c.maybeFetchPois(v);
  assert.equal(p.pois.length, 0, 'no Google lookups');
  assert.equal(calls.length, 1, 'one Overpass query');
  const q = decodeURIComponent(calls[0].body.slice(5));
  assert.equal((q.match(/out center tags/g) || []).length, 4);
  const now = new Date(), hh = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const later = new Date(now.getTime() + 3600000), earlier = new Date(now.getTime() - 3600000);
  // open now only if the hour around now doesn't wrap the day (keeps the test stable at any time)
  const spanOpen = now.getHours() >= 1 && now.getHours() <= 22 ? hh(earlier) + '-' + hh(later) : '24/7';
  const els = [
    { type: 'node', id: 1, lat: 47.6001, lon: -122.3, tags: { amenity: 'restaurant', name: 'Open one', opening_hours: spanOpen } },
    { type: 'node', id: 2, lat: 47.6, lon: -122.3015, tags: { amenity: 'restaurant', name: 'Closed one', opening_hours: 'off' } },
    { type: 'node', id: 3, lat: 47.5995, lon: -122.299, tags: { amenity: 'restaurant', name: 'No hours' } },
    { type: 'node', id: 4, lat: 47.6005, lon: -122.3012, tags: { tourism: 'attraction', name: 'Statue' } }
  ];
  calls[0].cb(null, JSON.stringify({ elements: els }));
  const names = () => Array.from(c.pois).map((x) => x.name).sort();
  c.poiMarkers(v);
  assert.deepEqual(names(), ['Open one', 'Statue']);   // closed: hidden; no hours: hidden for kinds that post hours
  c.poiOpen = false;
  c.poiMarkers(v);
  assert.deepEqual(names(), ['Closed one', 'No hours', 'Open one', 'Statue']);
  // covered now: no second query
  c.maybeFetchPois(v);
  assert.equal(calls.length, 1);
  // a new kind: one query for just that kind
  c.poiMask |= 1 << 2;
  c.maybeFetchPois(v);
  assert.equal(calls.length, 2);
  assert.match(decodeURIComponent(calls[1].body.slice(5)), /fuel/);
  assert.doesNotMatch(decodeURIComponent(calls[1].body.slice(5)), /restaurant/);
  calls[1].cb({ status: 429 });
  c.maybeFetchPois(v);
  assert.equal(calls.length, 2, 'backing off');
});

test('index.js: opening an OpenStreetMap dot looks it up on Google by name and place, once; OSM details if no match', () => {
  freshStore();
  const calls = [];
  osm._setDeps({ transport: (body, cb) => calls.push({ body, cb }) });
  const p = phone({ apiSource: 'hub', poiSource: 'osm' }), c = p.context;
  c.poiMode = 1; c.poiOpen = false;
  const v = { center: [47.6, -122.3], zoom: 16, heading: 0, w: 144, h: 168 };
  c.maybeFetchPois(v);
  calls[0].cb(null, JSON.stringify({ elements: [
    { type: 'node', id: 11, lat: 47.6, lon: -122.3, tags: { amenity: 'cafe', name: 'Bean There', opening_hours: '24/7', phone: '+1 555' } }] }));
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
  assert.deepEqual(Array.from(p.searches[0].loc), [47.6, -122.3]);
  p.searches[0].cb(null, [{ placeId: 'ChIJfar', lat: 47.7, lng: -122.3 }, { placeId: 'ChIJnear', lat: 47.6001, lng: -122.3 }]);
  assert.equal(p.infos.length, 1);
  assert.equal(p.infos[0].id, 'ChIJnear');
  assert.ok(p.infos.every((i) => !/^osm:/.test(i.id)));
  // again: no second search
  p.send({ cmd: P.CMD.INFO, mode: P.SRC.POI, idx: 0 });
  assert.equal(p.searches.length, 1);
  // no Google match nearby: what OpenStreetMap knows
  freshStore();
  const calls2 = [];
  osm._setDeps({ transport: (body, cb) => calls2.push({ body, cb }) });
  const q = phone({ apiSource: 'hub', poiSource: 'osm' }), d = q.context;
  d.poiMode = 1; d.poiOpen = false;
  d.maybeFetchPois(v);
  calls2[0].cb(null, JSON.stringify({ elements: [
    { type: 'node', id: 12, lat: 47.6, lon: -122.3, tags: { amenity: 'cafe', name: 'Tiny Cafe', opening_hours: '24/7' } }] }));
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
  const calls = [];
  osm._setDeps({ transport: (body, cb) => calls.push({ body, cb }) });
  const p = phone({ apiSource: 'own', apiKey: 'AIza', poiSource: 'default' }), c = p.context;
  c.poiMode = 1; c.poiOpen = false; c.poiMask = 1;
  c.maybeFetchPois({ center: [47.6, -122.3], zoom: 16, heading: 0, w: 144, h: 168 });
  assert.equal(calls.length, 0);
  assert.equal(p.pois.length, 1);
});

test('osm.fetch: a broken server (HTML page with status 200) pauses and moves to a mirror', () => {
  osm._reset();
  let now = 1e12;
  const calls = [];
  osm._setDeps({ storage: memStorage(), now: () => now, transport: (body, cb) => calls.push(cb) });
  assert.equal(osm.endpoint(), osm.ENDPOINT);
  let got = null;
  osm.fetch([47.6, -122.3], 800, [0], (err) => { got = err; });
  calls[0](null, '<html><body>runtime error: open64: No such file</body></html>');
  assert.ok(got && got.status === 502);
  assert.equal(osm.endpoint(), osm.ENDPOINTS[1]);
  // still waiting a minute before the next try
  osm.fetch([47.6, -122.3], 800, [0], (err) => { got = err; });
  assert.ok(got.busy);
  now += 61000;
  osm.fetch([47.6, -122.3], 800, [0], (err, list) => { got = { err, list }; });
  calls[1](null, JSON.stringify({ elements: [] }));
  assert.equal(got.err, null);
  assert.equal(osm.endpoint(), osm.ENDPOINTS[1]);   // a working mirror is kept
  osm._reset(); osm._setDeps({ transport: null });
});
