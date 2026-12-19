// Pebble Maps - places on the map from OpenStreetMap (free), read from OpenFreeMap's vector tiles
//
// The map's dots can come from Google Places (two paid lookups per kind of place, every time the map
// opens somewhere new) or from OpenStreetMap. The OpenStreetMap places come from the "poi" layer of
// OpenFreeMap's map tiles (tiles.openfreemap.org: free, no key, no limits, cached by a CDN), so the
// phone needs nothing but plain downloads: a zoom-14 tile (about 1.5 km across) at a time, read
// here, the places kept on the phone for days. (The public Overpass servers refuse apps that can't
// name themselves, which a phone's web view can't, and its mirrors were down.) The data is
// © OpenStreetMap contributors (ODbL), credited on the settings page.
//
// Tiles carry no opening hours, so "Open now" can't hide closed OpenStreetMap places.
// Searches you type, the Places lists, place details and directions stay on Google.

var geo = require('./geo');
var mvt = require('./mvt');

var TILEJSON = 'https://tiles.openfreemap.org/planet';   // names the current tiles (they move weekly)
var TILES_TTL = 24 * 3600 * 1000;
var Z = 14;                             // the tiles' most detailed zoom: every place
var STORE_KEY = 'pm-osm-places';
var PLACE_TTL = 3 * 24 * 3600 * 1000;   // places and looked-up areas are kept 3 days
var MAX_PLACES = 1500;                  // stored places (oldest seen go first)
var MAX_AREAS = 60;
var PER_KIND = 100;                     // at most this many places of one kind per area
var MAX_RADIUS = 1500;                  // metres; up to 3x3 tiles
var MAX_TILES = 9;
var BACKOFF_FIRST = 120000;             // server busy (429/5xx): wait 2 minutes, doubling
var BACKOFF_MAX = 32 * 60000;
var FAIL_PAUSE = 60000;                 // any other failure: wait a minute

// --- Which places are which kind ---------------------------------------------------------------
// Same order as the map's kinds in index.js (MAP_CATS: the Places menu's categories, then Bars and
// Other places). Each kind is a list of [OSM key, values]. noName: places of this kind are often
// tagged without a name (ATMs, chargers, fuel), so the brand or operator names them instead.
var KINDS = [
  { name: 'Restaurants', tags: [['amenity', ['restaurant', 'fast_food', 'food_court']]] },
  { name: 'Coffee', tags: [['amenity', ['cafe']]] },
  { name: 'Gas', tags: [['amenity', ['fuel']]], noName: true },
  { name: 'Groceries', tags: [['shop', ['supermarket', 'convenience', 'greengrocer']]] },
  { name: 'Parks', tags: [['leisure', ['park']]] },
  { name: 'Hotels', tags: [['tourism', ['hotel', 'motel', 'hostel', 'guest_house']]] },
  { name: 'ATMs', tags: [['amenity', ['atm', 'bank']]], noName: true },
  { name: 'Pharmacies', tags: [['amenity', ['pharmacy']], ['shop', ['chemist']]] },
  { name: 'Transit', tags: [['railway', ['station', 'halt', 'tram_stop']], ['amenity', ['bus_station', 'ferry_terminal']]] },
  { name: 'EV charging', tags: [['amenity', ['charging_station']]], noName: true },
  { name: 'Parking', tags: [['amenity', ['parking']]] },
  { name: 'Libraries', tags: [['amenity', ['library']]] },
  { name: 'Bars', tags: [['amenity', ['bar', 'pub', 'biergarten']]] },
  { name: 'Other places', tags: [['tourism', ['attraction', 'museum', 'gallery']],
    ['shop', ['mall', 'clothes', 'books', 'bakery', 'ice_cream']], ['amenity', ['cinema', 'theatre', 'ice_cream']]] }
];

// OSM key=value -> a Google-style place type (so the map's icons, "posts hours" and the info
// page treat both sources alike) and a label for the place screen
var TYPES = {
  'amenity=restaurant': ['restaurant', 'Restaurant'],
  'amenity=fast_food': ['fast_food_restaurant', 'Fast food'],
  'amenity=food_court': ['food_court', 'Food court'],
  'amenity=cafe': ['cafe', 'Cafe'],
  'amenity=fuel': ['gas_station', 'Gas station'],
  'shop=supermarket': ['supermarket', 'Supermarket'],
  'shop=convenience': ['convenience_store', 'Convenience store'],
  'shop=greengrocer': ['grocery_store', 'Grocery store'],
  'leisure=park': ['park', 'Park'],
  'tourism=hotel': ['hotel', 'Hotel'],
  'tourism=motel': ['motel', 'Motel'],
  'tourism=hostel': ['hostel', 'Hostel'],
  'tourism=guest_house': ['guest_house', 'Guest house'],
  'amenity=atm': ['atm', 'ATM'],
  'amenity=bank': ['bank', 'Bank'],
  'amenity=pharmacy': ['pharmacy', 'Pharmacy'],
  'shop=chemist': ['drugstore', 'Drugstore'],
  'railway=station': ['train_station', 'Station'],
  'railway=halt': ['train_station', 'Station'],
  'railway=tram_stop': ['light_rail_station', 'Tram stop'],
  'amenity=bus_station': ['bus_station', 'Bus station'],
  'amenity=ferry_terminal': ['ferry_terminal', 'Ferry terminal'],
  'amenity=charging_station': ['electric_vehicle_charging_station', 'EV charging'],
  'amenity=parking': ['parking', 'Parking'],
  'amenity=library': ['library', 'Library'],
  'amenity=bar': ['bar', 'Bar'],
  'amenity=pub': ['pub', 'Pub'],
  'amenity=biergarten': ['bar', 'Beer garden'],
  'tourism=attraction': ['tourist_attraction', 'Attraction'],
  'tourism=museum': ['museum', 'Museum'],
  'tourism=gallery': ['art_gallery', 'Art gallery'],
  'shop=mall': ['shopping_mall', 'Shopping mall'],
  'shop=clothes': ['clothing_store', 'Clothing store'],
  'shop=books': ['book_store', 'Book store'],
  'shop=bakery': ['bakery', 'Bakery'],
  'shop=ice_cream': ['ice_cream_shop', 'Ice cream'],
  'amenity=ice_cream': ['ice_cream_shop', 'Ice cream'],
  'amenity=cinema': ['movie_theater', 'Cinema'],
  'amenity=theatre': ['performing_arts_theater', 'Theater']
};

// The kind (index into KINDS) and type of a place from its tags, among the kinds in mask
// (all when mask is undefined). null when it is none of them.
function classify(tags, mask) {
  tags = tags || {};
  for (var k = 0; k < KINDS.length; k++) {
    if (mask !== undefined && !((mask >> k) & 1)) continue;
    var t = KINDS[k].tags;
    for (var i = 0; i < t.length; i++) {
      var v = tags[t[i][0]];
      if (v && t[i][1].indexOf(v) >= 0) {
        var ty = TYPES[t[i][0] + '=' + v] || ['point_of_interest', ''];
        return { cat: k, primaryType: ty[0], label: ty[1] };
      }
    }
  }
  return null;
}

// Which source the map's dots use. choice: the setting ('osm' | 'google' | 'default');
// hosted: Google answers through Watch Hub (paid per lookup) rather than your own key (inside
// Google's monthly free allowance for one person). Default: OpenStreetMap with Watch Hub, else Google.
function resolveSource(choice, hosted) {
  if (choice === 'osm' || choice === 'google') return choice;
  return hosted ? 'osm' : 'google';
}

// --- Tile places -> our places ------------------------------------------------------------------
// The tiles name a place's OSM value (subclass: "cafe", "supermarket", "charging_station") but not
// its key; the values we use are unique enough to find it.
var KEY_OF = {};
KINDS.forEach(function (kind) { kind.tags.forEach(function (t) { t[1].forEach(function (v) { if (!KEY_OF[v]) KEY_OF[v] = t[0]; }); }); });

// The z14 tiles {x, y} covering a circle (center [lat, lng], radius metres), nearest first
function tilesFor(center, radius) {
  var n = Math.pow(2, Z), lat = center[0], lng = center[1];
  var dLat = radius / 111320, dLng = radius / (111320 * Math.max(0.1, Math.cos(lat * Math.PI / 180)));
  function tx(lo) { return Math.floor((lo + 180) / 360 * n); }
  function ty(la) { var r = la * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); }
  var x0 = tx(lng - dLng), x1 = tx(lng + dLng), y0 = ty(lat + dLat), y1 = ty(lat - dLat), cx = tx(lng), cy = ty(lat), out = [];
  for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) out.push({ x: ((x % n) + n) % n, y: y, d: Math.abs(x - cx) + Math.abs(y - cy) });
  out.sort(function (a, b) { return a.d - b.d; });
  return out;
}

function tileLatLng(x, y, fx, fy) {
  var n = Math.pow(2, Z), lng = (x + fx) / n * 360 - 180;
  var lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + fy) / n))) * 180 / Math.PI;
  return [lat, lng];
}

// Features of one tile's "poi" layer -> places of the kinds in mask, inside the circle
// (center, radius) and inside the tile itself (tiles overlap a little at their edges)
function placesFromTile(features, x, y, mask, center, radius) {
  var out = [];
  (features || []).forEach(function (f) {
    if (!(f.x >= 0 && f.x < 1 && f.y >= 0 && f.y < 1)) return;
    var pr = f.props || {}, sub = pr.subclass, key = KEY_OF[sub];
    if (!key) return;
    var tags = {}; tags[key] = sub;
    var c = classify(tags, mask);
    if (!c) return;
    var name = pr['name:latin'] && !pr.name ? pr['name:latin'] : pr.name;
    if (!name && KINDS[c.cat].noName) name = c.label;
    if (!name || !String(name).trim()) return;
    var ll = tileLatLng(x, y, f.x, f.y);
    if (center && geo.haversine(center, ll) > radius) return;
    out.push({ placeId: 'osm:' + f.id, name: String(name).trim().slice(0, 60), lat: ll[0], lng: ll[1], address: '', fullAddress: '',
      primaryType: c.primaryType, type: c.label, cat: c.cat, _r: typeof pr.rank === 'number' ? pr.rank : 99 });
  });
  return out;
}

// Best-known first within each kind (the tiles' rank: lower is more prominent), at most PER_KIND
function rankPlaces(list) {
  var byCat = {}, out = [];
  list.forEach(function (pl) { (byCat[pl.cat] = byCat[pl.cat] || []).push(pl); });
  Object.keys(byCat).forEach(function (c) {
    byCat[c].sort(function (a, b) { return a._r - b._r; });
    byCat[c].slice(0, PER_KIND).forEach(function (pl, i) { pl.rank = i; delete pl._r; out.push(pl); });
  });
  return out;
}

// --- opening_hours ------------------------------------------------------------------------------
// The common forms: "24/7", "Mo-Fr 08:00-18:00; Sa 09:00-14:00", day lists ("Mo,We,Fr"), several
// spans ("11:00-14:00,17:00-22:00"), spans past midnight ("Fr,Sa 18:00-02:00"), "off"/"closed",
// month ranges ("Apr-Oct ..."), open end ("22:00+"). Public/school holiday rules are ignored.
// Anything else (dates, sunrise, week numbers, comments...) makes the whole text unknown (null).
var DAYS = { mo: 0, tu: 1, we: 2, th: 3, fr: 4, sa: 5, su: 6 };
var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function rangeSet(n, a, b) {
  var s = [];
  for (var i = 0; i < n; i++) s.push(false);
  for (var j = a; ; j = (j + 1) % n) { s[j] = true; if (j === b) break; }
  return s;
}

// One rule (the text between semicolons) -> [{ days, months, spans, add }], or null
function parseRule(s) {
  var out = [], pos = 0, add = false;
  function ws() { while (pos < s.length && s.charAt(pos) === ' ') pos++; }
  function peek(re) { re.lastIndex = pos; var m = re.exec(s); return m && m.index === pos ? m : null; }
  function take(re) { var m = peek(re); if (m) pos += m[0].length; return m; }
  var MONTH = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:-(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))?(?![a-z])/gi;
  var DAY = /(mo|tu|we|th|fr|sa|su|ph|sh)(?:-(mo|tu|we|th|fr|sa|su))?(?![a-z\[])/gi;
  var TIME = /(\d{1,2}):(\d{2})/g;
  while (true) {
    ws();
    var sub = { days: null, months: null, spans: [], add: add };
    var hasSel = false;
    // months
    if (peek(MONTH)) {
      sub.months = rangeSet(12, 0, 11).map(function () { return false; });
      while (true) {
        var mm = take(MONTH);
        var ma = MONTHS[mm[1].toLowerCase()], mb = mm[2] ? MONTHS[mm[2].toLowerCase()] : ma;
        rangeSet(12, ma, mb).forEach(function (on, i) { if (on) sub.months[i] = true; });
        if (!take(/ ?, ?/g)) break;
        if (!peek(MONTH)) return null;
      }
      hasSel = true;
      ws();
      take(/:/g);
      ws();
    }
    // weekdays
    if (peek(DAY)) {
      var days = [false, false, false, false, false, false, false], any = false, holiday = false;
      while (true) {
        var dm = take(DAY);
        var d1 = dm[1].toLowerCase();
        if (d1 === 'ph' || d1 === 'sh') holiday = true;
        else {
          any = true;
          rangeSet(7, DAYS[d1], dm[2] ? DAYS[dm[2].toLowerCase()] : DAYS[d1]).forEach(function (on, i) { if (on) days[i] = true; });
        }
        if (!take(/ ?, ?/g)) break;
        if (!peek(DAY)) return null;
      }
      if (holiday && !any) sub.skip = true;   // a holiday-only rule: ignored
      sub.days = days;
      hasSel = true;
      ws();
      take(/:/g);
      ws();
    }
    // what happens then
    if (take(/24\/7/g)) sub.spans = [[0, 1440]];
    else if (take(/(off|closed)(?![a-z])/gi)) sub.spans = [];
    else if (take(/open(?![a-z])/gi)) sub.spans = [[0, 1440]];
    else if (peek(TIME)) {
      while (true) {
        var t1 = take(TIME);
        if (!t1) return null;
        var a = +t1[1] * 60 + +t1[2], b;
        if (take(/\+/g)) b = 1440;                    // open end: until midnight
        else {
          if (!take(/ ?- ?/g)) return null;
          var t2 = take(TIME);
          if (!t2) return null;
          b = +t2[1] * 60 + +t2[2];
          take(/\+/g);
        }
        if (a > 1440 || b > 2880 || +t1[2] > 59) return null;
        if (b <= a) b += 1440;                        // past midnight
        sub.spans.push([a, b]);
        ws();
        if (s.charAt(pos) !== ',') break;
        var back = pos;
        pos++;
        ws();
        if (!peek(TIME)) { pos = back; break; }   // ", Sa ...": the next rule
      }
    } else if (!hasSel) return null;
    else sub.spans = [[0, 1440]];                     // "Mo-Fr" alone: open all day
    out.push(sub);
    ws();
    if (pos >= s.length) return out;
    // ", Sa 10:00-14:00" adds to the rule; "Sa 10:00-14:00" (a missing ";") starts a new one
    add = !!take(/,/g);
    ws();
    if (!peek(DAY) && !peek(MONTH)) return null;
  }
}

function parseHours(text) {
  if (typeof text !== 'string') return null;
  var s = text.split('||')[0].replace(/[\u2013\u2014\u2212]/g, '-').replace(/\s+/g, ' ').trim();
  if (!s || /"/.test(s)) return null;
  var rules = [];
  var parts = s.split(';');
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (!p) continue;
    var r = parseRule(p);
    if (!r) return null;
    r.forEach(function (sub) { if (!sub.skip) rules.push(sub); });
  }
  return rules.length ? rules : null;
}

// The spans that apply on the day of date (later rules replace earlier ones for their days,
// "," rules add to them; days no rule names are closed)
function spansOn(rules, date) {
  var wd = (date.getDay() + 6) % 7, mo = date.getMonth(), spans = [];
  rules.forEach(function (r) {
    if (r.days && !r.days[wd]) return;
    if (r.months && !r.months[mo]) return;
    spans = r.add ? spans.concat(r.spans) : r.spans.slice();
  });
  return spans;
}

// Is a place with these rules open at date? true / false
function openAt(rules, date) {
  var m = date.getHours() * 60 + date.getMinutes();
  var today = spansOn(rules, date);
  for (var i = 0; i < today.length; i++) if (today[i][0] <= m && m < today[i][1]) return true;
  var y = new Date(date.getTime());
  y.setDate(y.getDate() - 1);
  var yest = spansOn(rules, y);
  for (var j = 0; j < yest.length; j++) if (yest[j][1] > 1440 && m < yest[j][1] - 1440) return true;
  return false;
}

// opening_hours text -> open now? true / false, or null when there are none or they can't be read
var parsedCache = {}, parsedCount = 0;
function openNow(text, date) {
  if (!text) return null;
  var rules = parsedCache[text];
  if (rules === undefined) {
    if (parsedCount > 500) { parsedCache = {}; parsedCount = 0; }
    rules = parsedCache[text] = parseHours(text);
    parsedCount++;
  }
  return rules ? openAt(rules, date || new Date()) : null;
}

// "Mo-Fr 08:00-18:00; Sa 09:00-14:00" -> lines for the info page
function hoursLines(text) {
  return String(text || '').split(';').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 8);
}

// --- Stored places (kept across app starts) ------------------------------------------------------
var deps = { storage: null, get: null, now: function () { return Date.now(); } };
var db = null;   // { places: { id: place }, areas: [{ lat, lng, r, t, mask }] }

function storage() {
  if (deps.storage) return deps.storage;
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; }
}

function prune() {
  var now = deps.now();
  Object.keys(db.places).forEach(function (id) {
    if (!(now - db.places[id].seen < PLACE_TTL)) delete db.places[id];
  });
  db.areas = db.areas.filter(function (a) { return now - a.t < PLACE_TTL; });
  var ids = Object.keys(db.places);
  if (ids.length > MAX_PLACES) {
    ids.sort(function (a, b) { return db.places[a].seen - db.places[b].seen; });
    ids.slice(0, ids.length - MAX_PLACES).forEach(function (id) { delete db.places[id]; });
  }
  while (db.areas.length > MAX_AREAS) db.areas.shift();
}

function load() {
  if (db) return db;
  db = { places: {}, areas: [] };
  var st = storage();
  if (st) {
    try {
      var j = JSON.parse(st.getItem(STORE_KEY) || 'null');
      if (j && j.v === 1 && j.places && Array.isArray(j.areas)) db = { places: j.places, areas: j.areas };
    } catch (e) { /* start afresh */ }
  }
  prune();
  return db;
}

function save() {
  var st = storage();
  if (!st || !db) return;
  try { st.setItem(STORE_KEY, JSON.stringify({ v: 1, places: db.places, areas: db.areas })); } catch (e) {
    // full: keep half and try once more
    var ids = Object.keys(db.places).sort(function (a, b) { return db.places[a].seen - db.places[b].seen; });
    ids.slice(0, Math.ceil(ids.length / 2)).forEach(function (id) { delete db.places[id]; });
    try { st.setItem(STORE_KEY, JSON.stringify({ v: 1, places: db.places, areas: db.areas })); } catch (e2) { /* give up */ }
  }
}

function places() { load(); prune(); return db.places; }

// Has kind k been looked up here within the last 3 days, and not too coarsely for this view?
// center: the view's centre, vr: how far the view reaches from it (metres)
function covered(center, vr, k) {
  load();
  var now = deps.now();
  for (var i = 0; i < db.areas.length; i++) {
    var a = db.areas[i];
    if (!((a.mask >> k) & 1) || !(now - a.t < PLACE_TTL)) continue;
    var d = geo.haversine(center, [a.lat, a.lng]);
    if (d + vr <= a.r && (a.r <= vr * 8 || a.r >= MAX_RADIUS)) return true;
  }
  return false;
}

// Keep the places from one lookup (area: { lat, lng, r, mask }); returns the stored places
function add(list, area) {
  load();
  var now = deps.now(), before = db.places;
  // places of these kinds that this area no longer has are gone (closed, or retagged)
  db.places = {};
  Object.keys(before).forEach(function (id) {
    var p = before[id];
    if (!(((area.mask >> p.cat) & 1) && geo.haversine([area.lat, area.lng], [p.lat, p.lng]) < area.r * 0.98)) db.places[id] = p;
  });
  list.forEach(function (pl) {
    pl.seen = now;
    var old = before[pl.placeId];
    if (old && old.gid) pl.gid = old.gid;   // its Google match, found when you opened it
    db.places[pl.placeId] = pl;
  });
  db.areas.push({ lat: area.lat, lng: area.lng, r: area.r, mask: area.mask, t: now });
  prune();
  save();
  return db.places;
}

// Remember which Google place an OpenStreetMap place matched (opening its details once is enough)
function setGoogleId(osmId, gid) {
  load();
  if (db.places[osmId]) { db.places[osmId].gid = gid; save(); }
}

function clear() {
  db = { places: {}, areas: [] };
  var st = storage();
  if (st) try { st.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
}

// --- Downloading tiles, politely -------------------------------------------------------------------
// One area at a time, its tiles one after another. After "busy" (429) or a server error, wait
// 2 minutes, then 4, 8...; never retried on its own: the next map view after the wait asks again.
var net = { busy: false, until: 0, backoff: 0, tpl: null, tplAt: 0 };

function binaryGet(url, cb) {
  var xhr = new XMLHttpRequest(), done = false;
  var timer = setTimeout(function () {
    if (done) return;
    done = true;
    try { xhr.abort(); } catch (e) { /* ignore */ }
    cb({ status: 0, body: 'timeout' });
  }, 25000);
  xhr.open('GET', url, true);
  try { xhr.responseType = 'arraybuffer'; } catch (e) { xhr.overrideMimeType('text/plain; charset=x-user-defined'); }
  xhr.onload = function () {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (xhr.status < 200 || xhr.status >= 300) return cb({ status: xhr.status, body: '' });
    var r = xhr.response, out;
    if (r && typeof r !== 'string' && r.byteLength !== undefined) out = new Uint8Array(r);
    else {
      var t = xhr.responseText || '';
      out = new Uint8Array(t.length);
      for (var i = 0; i < t.length; i++) out[i] = t.charCodeAt(i) & 0xff;
    }
    cb(null, out);
  };
  xhr.onerror = function () {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cb({ status: 0, body: 'network error' });
  };
  xhr.send(null);
}

function text(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; }

// The current tile address ("https://.../{z}/{x}/{y}.pbf"), from the TileJSON (kept a day)
function template(cb, fresh) {
  var now = deps.now();
  if (!fresh && net.tpl && now - net.tplAt < TILES_TTL) return cb(null, net.tpl);
  var st = storage();
  if (!fresh && !net.tpl && st) {
    try {
      var k = JSON.parse(st.getItem(STORE_KEY + '-tiles') || 'null');
      if (k && k.tpl && now - k.at < TILES_TTL) { net.tpl = k.tpl; net.tplAt = k.at; return cb(null, net.tpl); }
    } catch (e) { /* ask again */ }
  }
  (deps.get || binaryGet)(TILEJSON, function (err, bytes) {
    if (err) return cb(err);
    var j = null;
    try { j = JSON.parse(text(bytes)); } catch (e) { j = null; }
    var t = j && j.tiles && j.tiles[0];
    if (typeof t !== 'string' || t.indexOf('{z}') < 0) return cb({ status: 502, body: 'no tiles' });
    net.tpl = t;
    net.tplAt = deps.now();
    if (st) try { st.setItem(STORE_KEY + '-tiles', JSON.stringify({ tpl: t, at: net.tplAt })); } catch (e) { /* fine */ }
    cb(null, t);
  });
}

function fail(err, cb) {
  var s = err && err.status;
  if (s === 429 || s >= 500) {
    net.backoff = net.backoff ? Math.min(BACKOFF_MAX, net.backoff * 2) : BACKOFF_FIRST;
    net.until = deps.now() + net.backoff;
  } else net.until = deps.now() + FAIL_PAUSE;
  cb({ status: s, text: 'OpenStreetMap: ' + (s ? 'error ' + s : String((err && err.body) || 'no answer')) });
}

// Places of the kinds in kinds (indexes into KINDS) within radius of center.
// cb(err) or cb(null, places, area) with area { lat, lng, r, mask } for add()
function fetchPlaces(center, radius, kinds, cb) {
  var now = deps.now();
  if (net.busy) return cb({ busy: true, text: 'OpenStreetMap: a lookup is already running' });
  if (now < net.until) return cb({ busy: true, text: 'OpenStreetMap: waiting before asking again' });
  kinds = kinds.filter(function (k) { return !!KINDS[k]; });
  if (!kinds.length) return cb(null, []);
  var mask = 0;
  kinds.forEach(function (k) { mask |= 1 << k; });
  var r = Math.max(50, Math.min(MAX_RADIUS, radius));
  var tiles = tilesFor(center, r).slice(0, MAX_TILES), found = [], retried = false;
  net.busy = true;
  function done(err) {
    net.busy = false;
    if (err) return fail(err, cb);
    net.backoff = 0;
    net.until = 0;
    cb(null, rankPlaces(found), { lat: center[0], lng: center[1], r: r, mask: mask });
  }
  function next(i, tpl) {
    if (i >= tiles.length) return done(null);
    var t = tiles[i], url = tpl.replace('{z}', Z).replace('{x}', t.x).replace('{y}', t.y);
    (deps.get || binaryGet)(url, function (err, bytes) {
      // the tiles moved on (a new weekly set): look up the new address once
      if (err && (err.status === 404 || err.status === 403) && !retried) {
        retried = true;
        return template(function (e2, tpl2) { if (e2) return done(e2); next(i, tpl2); }, true);
      }
      if (err) return done(err);
      var feats;
      try { feats = mvt.layer(bytes, 'poi'); } catch (e) { return done({ status: 502, body: 'unreadable tile' }); }
      found = found.concat(placesFromTile(feats, t.x, t.y, mask, center, r));
      next(i + 1, tpl);
    });
  }
  template(function (err, tpl) { if (err) return done(err); next(0, tpl); });
}

function retryAt() { return net.until; }
function busy() { return net.busy; }

// Tests: swap storage, the network and the clock
function _setDeps(o) {
  Object.keys(o || {}).forEach(function (k) { deps[k] = o[k]; });
  if ('storage' in (o || {})) db = null;
}
function _reset() { db = null; net = { busy: false, until: 0, backoff: 0, tpl: null, tplAt: 0 }; parsedCache = {}; parsedCount = 0; }

module.exports = {
  KINDS: KINDS, TYPES: TYPES, PLACE_TTL: PLACE_TTL, MAX_PLACES: MAX_PLACES, MAX_RADIUS: MAX_RADIUS, PER_KIND: PER_KIND,
  BACKOFF_FIRST: BACKOFF_FIRST, TILEJSON: TILEJSON, Z: Z,
  classify: classify, resolveSource: resolveSource, tilesFor: tilesFor, tileLatLng: tileLatLng, placesFromTile: placesFromTile,
  parseHours: parseHours, openAt: openAt, openNow: openNow, hoursLines: hoursLines,
  places: places, covered: covered, add: add, setGoogleId: setGoogleId, clear: clear,
  fetch: fetchPlaces, retryAt: retryAt, busy: busy,
  _setDeps: _setDeps, _reset: _reset
};
