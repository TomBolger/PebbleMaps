// Pebble Maps - places on the map from OpenStreetMap (free), through the public Overpass API
//
// The map's dots can come from Google Places (two paid lookups per kind of place, every time the map
// opens somewhere new) or from OpenStreetMap: ONE free Overpass query for every kind at once, kept on
// the phone for days (OpenStreetMap data has no caching limits; it is © OpenStreetMap contributors,
// ODbL, credited on the settings page). "Open now" is worked out here from each place's
// opening_hours tag, so it needs no lookups at all.
//
// Searches you type, the Places lists, place details and directions stay on Google.

var geo = require('./geo');

var ENDPOINT = 'https://overpass-api.de/api/interpreter';
// Public mirrors, tried in turn after a server fails (the main one first)
var ENDPOINTS = [ENDPOINT, 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
var STORE_KEY = 'pm-osm-places';
var PLACE_TTL = 3 * 24 * 3600 * 1000;   // places and looked-up areas are kept 3 days
var MAX_PLACES = 600;                   // stored places (oldest seen go first)
var MAX_AREAS = 60;
var PER_KIND = 100;                     // at most this many places of one kind per query
var MAX_RADIUS = 5000;                  // metres; the map asks for about 1.5x what you see
var BACKOFF_FIRST = 120000;             // Overpass busy (429/504): wait 2 minutes, doubling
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

// --- The Overpass query -------------------------------------------------------------------------
function quote(s) { return '"' + String(s).replace(/["\\]/g, '\\$&') + '"'; }

// ONE query for every kind in kinds (indexes into KINDS) around center, radius in metres:
// a statement and an output (capped) per kind, so a busy kind can't crowd out the rest.
function buildQuery(center, radius, kinds) {
  var r = Math.round(Math.max(50, Math.min(MAX_RADIUS, radius)));
  var around = '(around:' + r + ',' + (+center[0]).toFixed(6) + ',' + (+center[1]).toFixed(6) + ')';
  var parts = ['[out:json][timeout:15];'];
  kinds.forEach(function (k) {
    var kind = KINDS[k];
    if (!kind) return;
    var sts = kind.tags.map(function (t) {
      return 'nwr[' + quote(t[0]) + '~' + quote('^(' + t[1].join('|') + ')$') + ']' + (kind.noName ? '' : '["name"]') + around + ';';
    });
    parts.push((sts.length > 1 ? '(' + sts.join('') + ')' : sts[0].slice(0, -1)) + ';out center tags ' + PER_KIND + ';');
  });
  return parts.join('');
}

// --- Overpass answer -> places ---------------------------------------------------------------------
// Better-known places first: ones with a Wikipedia/Wikidata entry, a website, hours, a phone...
// (OpenStreetMap has no popularity), then the longest-mapped.
function score(tags) {
  return (tags.wikidata || tags.wikipedia ? 4 : 0) + (tags.website || tags['contact:website'] ? 2 : 0) +
    (tags.opening_hours ? 1 : 0) + (tags.phone || tags['contact:phone'] ? 1 : 0) +
    (tags.cuisine ? 1 : 0) + (tags['addr:street'] ? 1 : 0);
}

function words(s) { s = String(s || '').split(';')[0].replace(/_/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); }

function addressOf(tags, lng) {
  var st = tags['addr:street'] || tags['addr:place'] || '', no = tags['addr:housenumber'] || '';
  if (!st) return { short: '', full: '' };
  // number first in the Americas ("123 Main St"), after the street elsewhere ("Hauptstraße 5")
  var short = no ? (lng < -30 ? no + ' ' + st : st + ' ' + no) : st;
  var city = [tags['addr:postcode'], tags['addr:city']].filter(Boolean).join(' ');
  return { short: short, full: city ? short + ', ' + city : short };
}

// Elements from Overpass -> places like the Google path's (placeId, name, lat, lng, address,
// primaryType, type) plus cat, rank, hours (the opening_hours text), phone, website. Unnamed ones are skipped.
function placesFrom(elements, mask) {
  var out = [], seen = {};
  (elements || []).forEach(function (el, order) {
    var tags = el && el.tags;
    if (!tags) return;
    var lat = el.lat !== undefined ? el.lat : el.center && el.center.lat;
    var lng = el.lon !== undefined ? el.lon : el.center && el.center.lon;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    var id = 'osm:' + String(el.type || 'n').charAt(0) + el.id;
    if (seen[id]) return;
    var c = classify(tags, mask);
    if (!c) return;
    var name = tags.name || tags.brand || (KINDS[c.cat].noName ? tags.operator || tags.network || '' : '');
    if (!String(name).trim()) return;
    seen[id] = true;
    var label = c.label;
    if (c.primaryType === 'restaurant' && tags.cuisine) label = words(tags.cuisine) + ' restaurant';
    var a = addressOf(tags, lng);
    var pl = { placeId: id, name: String(name).trim(), lat: lat, lng: lng, address: a.short, fullAddress: a.full,
      primaryType: c.primaryType, type: label, cat: c.cat, _s: score(tags), _o: order };
    if (tags.opening_hours) pl.hours = String(tags.opening_hours).slice(0, 200);
    var ph = tags.phone || tags['contact:phone'], web = tags.website || tags['contact:website'];
    if (ph) pl.phone = String(ph).split(';')[0].slice(0, 30);
    if (web) pl.website = String(web).split(';')[0].slice(0, 100);
    out.push(pl);
  });
  // rank within each kind: best-known first
  var byCat = {};
  out.forEach(function (pl) { (byCat[pl.cat] = byCat[pl.cat] || []).push(pl); });
  Object.keys(byCat).forEach(function (c) {
    byCat[c].sort(function (a, b) { return b._s - a._s || a._o - b._o; });
    byCat[c].forEach(function (pl, i) { pl.rank = i; });
  });
  out.forEach(function (pl) { delete pl._s; delete pl._o; });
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
var deps = { storage: null, transport: null, now: function () { return Date.now(); } };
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

// --- Asking Overpass, politely --------------------------------------------------------------------
// One request at a time; after "too busy" (429) or "timed out" (504), wait 2 minutes, then 4, 8...
// Never retried on its own: the next map view after the wait asks again.
var net = { busy: false, until: 0, backoff: 0, ep: 0 };

function xhrTransport(body, cb) {
  var xhr = new XMLHttpRequest();
  var done = false;
  var timer = setTimeout(function () {
    if (done) return;
    done = true;
    try { xhr.abort(); } catch (e) { /* ignore */ }
    cb({ status: 0, body: 'timeout' });
  }, 25000);
  xhr.open('POST', ENDPOINTS[net.ep % ENDPOINTS.length], true);
  xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
  // Overpass asks apps to say who they are; phone web views may refuse this header, which is fine
  try { xhr.setRequestHeader('User-Agent', 'PebbleMaps (Pebble smartwatch app; map places)'); } catch (e) { /* not allowed here */ }
  xhr.onload = function () {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cb(xhr.status >= 200 && xhr.status < 300 ? null : { status: xhr.status, body: xhr.responseText }, xhr.responseText);
  };
  xhr.onerror = function () {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cb({ status: 0, body: 'network error' });
  };
  xhr.send(body);
}

function retryAt() { return net.until; }
function busy() { return net.busy; }

// Places of the kinds in kinds around center (radius metres). cb(err, list); err.busy when a
// request is already out or Overpass asked us to wait.
function fetchPlaces(center, radius, kinds, cb) {
  var now = deps.now();
  if (net.busy) return cb({ busy: true, text: 'OpenStreetMap: a lookup is already running' });
  if (now < net.until) return cb({ busy: true, text: 'OpenStreetMap: waiting before asking again' });
  kinds = kinds.filter(function (k) { return !!KINDS[k]; });
  if (!kinds.length) return cb(null, []);
  var mask = 0;
  kinds.forEach(function (k) { mask |= 1 << k; });
  var r = Math.max(50, Math.min(MAX_RADIUS, radius));
  net.busy = true;
  (deps.transport || xhrTransport)('data=' + encodeURIComponent(buildQuery(center, r, kinds)), function (err, text) {
    net.busy = false;
    var j = null;
    if (!err) {
      try { j = JSON.parse(text); } catch (e) { err = { status: 502, body: 'bad answer' }; }
    }
    // Overpass answers 200 with a "remark" when the query ran out of time or memory
    if (!err && j && j.remark && /timed out|out of memory|runtime error/i.test(j.remark)) err = { status: 504, body: j.remark };
    if (err) {
      if (err.status === 429 || err.status === 504) {
        net.backoff = net.backoff ? Math.min(BACKOFF_MAX, net.backoff * 2) : BACKOFF_FIRST;
        net.until = deps.now() + net.backoff;
      } else {
        net.until = deps.now() + FAIL_PAUSE;
        net.ep = (net.ep + 1) % ENDPOINTS.length;   // that server is broken or out of reach: try a mirror next
      }
      return cb({ status: err.status, text: 'OpenStreetMap: ' + (err.status ? 'error ' + err.status : String(err.body || 'no answer')) });
    }
    net.backoff = 0;
    net.until = 0;
    var list = placesFrom(j && j.elements, mask);
    cb(null, list, { lat: center[0], lng: center[1], r: r, mask: mask });
  });
}

// Tests: swap storage, the network and the clock
function _setDeps(o) {
  Object.keys(o || {}).forEach(function (k) { deps[k] = o[k]; });
  if ('storage' in (o || {})) db = null;
}
function _reset() { db = null; net = { busy: false, until: 0, backoff: 0, ep: 0 }; parsedCache = {}; parsedCount = 0; }

module.exports = {
  KINDS: KINDS, TYPES: TYPES, PLACE_TTL: PLACE_TTL, MAX_PLACES: MAX_PLACES, MAX_RADIUS: MAX_RADIUS, PER_KIND: PER_KIND,
  BACKOFF_FIRST: BACKOFF_FIRST, ENDPOINT: ENDPOINT, ENDPOINTS: ENDPOINTS, endpoint: function () { return ENDPOINTS[net.ep % ENDPOINTS.length]; },
  classify: classify, resolveSource: resolveSource, buildQuery: buildQuery, placesFrom: placesFrom,
  parseHours: parseHours, openAt: openAt, openNow: openNow, hoursLines: hoursLines,
  places: places, covered: covered, add: add, setGoogleId: setGoogleId, clear: clear,
  fetch: fetchPlaces, retryAt: retryAt, busy: busy,
  _setDeps: _setDeps, _reset: _reset
};
