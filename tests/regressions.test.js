const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../src/pkjs');
const P = require(root + '/protocol');
const geo = require(root + '/geo');
const nav = require(root + '/nav');

function timers() {
  let id = 0;
  const pending = new Map();
  return {
    pending,
    setTimeout(fn, ms) { pending.set(++id, { fn, ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    setInterval() { return ++id; },
    clearInterval() {},
    run(ms) { const entries = [...pending.entries()].filter(([, t]) => t.ms === ms); for (const [id, t] of entries) { pending.delete(id); t.fn(); } }
  };
}

function phone() {
  const clock = timers(), messages = [], routes = [], autocomplete = [], details = [], fixes = [], watches = [], stopped = [], pois = [];
  const dev = { simLocation: [0, 0] };
  const S = { apiKey: 'dummy', defaultMode: 0, allModeTimes: true, liveLocation: false };
  function Clay() { this.registerComponent = () => {}; }
  const google = {
    hasKey: () => true,
    computeRoute: (...args) => routes.push({ mode: args[2], cb: args.at(-1) }),
    autocomplete: (...args) => autocomplete.push(args.at(-1)),
    placeDetails: (id, token, cb) => details.push({ id, token, cb }),
    searchPois: (loc, radius, cat, cb) => pois.push({ loc, radius, cat, cb }),
    searchOpen: (loc, radius, cat, cb) => cb(null, [])
  };
  const mocks = {
    './image': {}, './google': google, './settings': { get: () => S, findFavorite: () => -1, favorites: () => [] },
    './vendor/clay': Clay, './clay-components': [], './clay-config': { config: () => [] }, './dev': dev,
    'jpeg-js/lib/decoder': () => {}, './msg': { send: d => messages.push(d), drop() {}, pending: () => 0 },
    './tiles': { get() {}, styleKey: () => '', setIdleCheck() {}, cancelPrefetch() {} }, './voice': { onProblem() {}, cancel() {} }
  };
  const context = {
    module: { exports: {} }, require: n => mocks[n] || require(path.resolve(root, n)),
    Pebble: { addEventListener() {} }, console, Date, Math, Uint8Array,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    navigator: { geolocation: {
      getCurrentPosition: (ok, err, opts) => fixes.push({ ok, err, opts }),
      watchPosition: (ok, err) => { watches.push({ ok, err }); return watches.length; },
      clearWatch: id => stopped.push(id)
    } }
  };
  vm.runInNewContext(fs.readFileSync(root + '/index.js', 'utf8'), context);
  context.dest = { lat: 0, lng: 0.01, name: 'Destination' };
  return { context, pois, clock, messages, routes, autocomplete, details, fixes, watches, stopped, dev, S,
    send: p => context.module.exports._test.onMessage({ payload: p }) };
}

function apiRoute() {
  return { distanceMeters: 1112, duration: '100s', legs: [{ steps: [{
    polyline: { encodedPolyline: geo.encodePolyline([[0, 0], [0, 0.01]]) },
    distanceMeters: 1112, staticDuration: '100s'
  }] }] };
}
function start(p, mode = 0) { p.send({ cmd: P.CMD.NAV_START, seq: 2 + mode, mode, width: 144, height: 168 }); }

test('late route success after stop cannot start GPS or navigation', () => {
  const p = phone(); start(p); p.send({ cmd: P.CMD.NAV_STOP }); p.dev.simLocation = null;
  p.routes[0].cb(null, apiRoute());
  assert.equal(p.context.navigator_, null); assert.equal(p.context.navState, null); assert.equal(p.watches.length, 0);
});

test('late route error after stop does not show an error on the home screen', () => {
  const p = phone(); start(p); p.send({ cmd: P.CMD.NAV_STOP }); p.routes[0].cb({ text: 'Network failed' });
  assert.equal(p.messages.filter(m => m.cmd === P.CMD.ERROR).length, 0);
});

test('restarting navigation keeps only the new session and its GPS watch', () => {
  const p = phone(); start(p, 0); start(p, 1); p.dev.simLocation = null;
  p.routes[1].cb(null, apiRoute()); const current = p.context.navigator_;
  p.routes[0].cb(null, apiRoute());
  assert.equal(p.context.navigator_, current); assert.equal(current.route.mode, 1); assert.equal(p.watches.length, 1);
});

test('old arrival timer cannot stop a new navigation session', () => {
  const p = phone(); start(p); p.dev.simLocation = null; p.routes[0].cb(null, apiRoute());
  p.context.navigator_.onArrive(); start(p, 1); p.routes[1].cb(null, apiRoute());
  const current = p.context.navigator_; p.clock.run(1000); assert.equal(p.context.navigator_, current);
});

test('late reroute after stop cannot replace the cached route', () => {
  const p = phone(); start(p); p.dev.simLocation = null; p.routes[0].cb(null, apiRoute());
  const previous = p.context.route; p.context.navigator_.reroute([0.001, 0], () => { throw Error('stale callback'); });
  p.send({ cmd: P.CMD.NAV_STOP }); p.routes[1].cb(null, apiRoute()); assert.equal(p.context.route, previous);
});

test('out-of-order autocomplete response cannot change the selected visible place', () => {
  const p = phone(); p.send({ cmd: P.CMD.AUTOCOMPLETE, text: 'co', idx: 10 }); p.send({ cmd: P.CMD.AUTOCOMPLETE, text: 'coffee', idx: 11 });
  p.autocomplete[1](null, [{ name: 'Coffee', placeId: 'new' }]); p.autocomplete[0](null, [{ name: 'Old', placeId: 'old' }]);
  p.send({ cmd: P.CMD.SELECT, mode: P.SRC.SUGGEST, idx: 0, num: 11 }); assert.equal(p.details[0].id, 'new');
  assert.deepEqual(p.messages.filter(m => m.num === P.LIST.SUGGEST).map(m => m.idx), [11]);
});

test('selection identifies the displayed suggestion snapshot while the next list is in transit', () => {
  const p = phone(); p.send({ cmd: P.CMD.AUTOCOMPLETE, text: 'co', idx: 10 }); p.autocomplete[0](null, [{ name: 'Old', placeId: 'old' }]);
  p.send({ cmd: P.CMD.AUTOCOMPLETE, text: 'coffee', idx: 11 }); p.autocomplete[1](null, [{ name: 'Coffee', placeId: 'new' }]);
  p.send({ cmd: P.CMD.SELECT, mode: P.SRC.SUGGEST, idx: 0, num: 10 }); assert.equal(p.details[0].id, 'old');
});

test('a recent cached fix preserves its timestamp, rather than becoming new', () => {
  const p = phone(); p.dev.simLocation = null; const time = Date.now() - 10000; let location;
  p.context.getLocation(15000, (err, loc) => { assert.equal(err, null); location = loc; });
  p.fixes[0].ok({ timestamp: time, coords: { latitude: 1, longitude: 2, accuracy: 10 } });
  assert.equal(p.context.meTime, time); assert.equal(location[0], 1);
});

test('a fifteen-minute-old fix and stale fallback cannot start route planning', () => {
  const p = phone(); p.dev.simLocation = null; p.context.me = [1, 2]; p.context.meTime = Date.now() - 900000;
  let error; p.context.getLocation(15000, err => { error = err; });
  p.fixes[0].ok({ timestamp: Date.now() - 900000, coords: { latitude: 1, longitude: 2, accuracy: 10 } });
  assert.equal(error, undefined); p.clock.run(50000); assert.equal(error.code, P.ERR.NO_LOCATION);
});

test('completed location requests ignore late fixes from another retry', () => {
  const p = phone(); p.dev.simLocation = null;
  p.context.getLocation(15000, () => {}); p.clock.run(4000);
  p.fixes[1].ok({ timestamp: Date.now(), coords: { latitude: 1, longitude: 2, accuracy: 10 } });
  p.fixes[0].ok({ timestamp: Date.now(), coords: { latitude: 3, longitude: 4, accuracy: 10 } });
  assert.equal(p.context.me[0], 1);
});

test('poor or stale GPS cannot advance navigation, reroute or declare arrival', () => {
  let arrived = false, reroutes = 0; const messages = [];
  const navigator = new nav.Navigator({ route: nav.buildRoute(apiRoute(), 0, { lat: 0, lng: 0.01 }), settings: {},
    send: d => messages.push(d), reroute: () => reroutes++, onArrive: () => { arrived = true; } });
  navigator.update([0, 0.0099], 500); navigator.update([0, 0.0099], 5, Date.now() - 60000);
  for (let i = 0; i < 5; i++) navigator.update([1, 1], 500);
  assert.equal(arrived, false); assert.equal(navigator.lastIdx, 0); assert.equal(reroutes, 0);
  assert.ok(messages.every(m => m.flags === P.NAV_FLAG.NO_GPS));
  navigator.update([0, 0.0099], 5, Date.now()); assert.equal(arrived, true);
});

test('economical mode skips automatic POIs and four travel-mode requests', () => {
  const p = phone(); p.S.economical = true; assert.equal(p.context.placesShown(), 0);
  p.send({ cmd: P.CMD.MODE_TIMES }); assert.equal(p.routes.length, 0);
  assert.ok(p.messages.some(m => m.cmd === P.CMD.LIST && m.num === P.LIST.MODES));
});

test('the 21st favorite fails explicitly and existing favorites remain intact', () => {
  const store = { 'clay-settings': JSON.stringify({ favorites: JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ name: 'Place ' + i, placeId: 'p' + i }))) }) };
  const c = { module: { exports: {} }, require: () => P, localStorage: { getItem: k => store[k], setItem: (k, v) => { store[k] = v; } } };
  vm.runInNewContext(fs.readFileSync(root + '/settings.js', 'utf8'), c); const settings = c.module.exports;
  assert.equal(settings.addFavorite({ name: 'extra', placeId: 'extra' }), false); assert.equal(settings.favorites().length, 20);
  settings.removeFavorite(0); assert.equal(settings.addFavorite({ name: 'extra', placeId: 'extra' }), true);
  assert.equal(settings.favorites().at(-1).placeId, 'extra');
});

test('a fix without a usable timestamp or with poor accuracy still shows where you are', () => {
  const p = phone(); p.dev.simLocation = null;
  let loc; p.context.getLocation(20000, (err, l) => { loc = l; });
  p.fixes[0].ok({ coords: { latitude: 47.6, longitude: -122.3, accuracy: 1500 } });
  assert.deepEqual(Array.from(loc), [47.6, -122.3]);
  const q = phone(); q.dev.simLocation = null;
  let loc2; q.context.getLocation(20000, (err, l) => { loc2 = l; });
  q.fixes[0].ok({ timestamp: Math.floor(Date.now() / 1000), coords: { latitude: 1, longitude: 2, accuracy: 20 } });
  assert.deepEqual(Array.from(loc2), [1, 2]);
});

test('map pieces are PackBits-packed rows that unpack exactly, within the message size', () => {
  const p = phone();
  function unpack(data, stride, rows) {
    const out = []; let s = 0;
    while (s < data.length) {
      const n = data[s++]; const run = n > 128; let cnt = run ? 257 - n : n + 1;
      if (run) { const v = data[s++]; while (cnt--) out.push(v); } else { while (cnt--) out.push(data[s++]); }
    }
    return out;
  }
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (const flat of [0.0, 0.5, 0.95]) {
    const w = 200, h = 60, stride = 100, data = [];
    let v = 0;
    for (let i = 0; i < stride * h; i++) { if (rnd() > flat) v = Math.floor(rnd() * 256); data.push(v); }
    const img = { format: 1, stride, width: w, height: h, data };
    const chunks = p.context.chunksFor(img, [{ x0: 20, x1: 180, y0: 3, y1: 57 }]);
    const room = Math.max(64, p.context.watch.inbox - 160);
    for (const ch of chunks) {
      assert.ok(ch.data.length <= room);
      const rows = unpack(ch.data);
      assert.equal(rows.length % ch.stride, 0);
      for (let i = 0; i < rows.length; i++) {
        const y = ch.y + Math.floor(i / ch.stride), x = ch.xb + (i % ch.stride);
        assert.equal(rows[i], data[y * stride + x]);
      }
    }
    const total = chunks.reduce((a, c) => a + c.data.length / c.stride, 0);
    assert.ok(total > 0);
  }
});

test('spoken extras follow the chosen language; English keeps "In ..., ..."', () => {
  const mk = lang => new nav.Navigator({ route: nav.buildRoute(apiRoute(), 0, { lat: 0, lng: 0.01, name: 'Cafe' }), settings: { language: lang, imperial: false }, send() {} });
  const de = mk('de-DE'), en = mk('en-US');
  assert.equal(de.inDistance(300, 'Links abbiegen'), 'Links abbiegen');
  assert.ok(/^In .*, turn left$/.test(en.inDistance(300, 'Turn left')));
  assert.equal(de.words().w.reroute, 'Route wird neu berechnet');
  assert.equal(mk('ja').words().w.reroute, 'Rerouting');
  assert.equal(mk('pl-PL').words().w.reroute, 'Wyznaczanie nowej trasy');
});

test('zooming out keeps the most popular places, thinned so they do not crowd', () => {
  const p = phone(), c = p.context;
  c.poiOpen = false; c.poiMask = 1; c.poiMode = 2;
  const lat0 = 47.66, lng0 = -117.42;
  const view = z => ({ center: [lat0, lng0], zoom: z, heading: 0, w: 144, h: 168 });
  c.maybeFetchPois(view(16));
  assert.equal(p.pois.length, 1);
  const first = p.pois[0];
  // 20 places in popularity order, spread over the fetched circle
  const list = [];
  for (let i = 0; i < 20; i++) {
    const a = i * 2.4, r = first.radius * 0.1 * (1 + i % 5) * 0.9;
    list.push({ placeId: 'p' + i, name: 'Place ' + i, lat: lat0 + r * Math.cos(a) / 111320,
      lng: lng0 + r * Math.sin(a) / (111320 * Math.cos(lat0 * Math.PI / 180)), primaryType: 'restaurant' });
  }
  first.cb(null, list);
  const at16 = c.poiMarkers(view(16));
  assert.ok(at16.length > 0);
  // zoom out: no new data, still pins, best-ranked first, none crowding
  for (const z of [15, 14, 13]) {
    const ms = c.poiMarkers(view(z));
    assert.ok(ms.length > 0, 'pins at zoom ' + z);
    for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
      assert.ok(Math.abs(ms[i].x - ms[j].x) >= 70 || Math.abs(ms[i].y - ms[j].y) >= 16, 'no overlap at zoom ' + z);
    }
    assert.ok(ms.length <= 16);
    const ranks = Array.from(c.pois).map(pl => pl.rank);
    assert.equal(ranks[0], 0, 'top-ranked place is kept');
    assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b));
  }
  assert.equal(c.poiMarkers(view(12)).length, 0);
  // a wider view is not covered by the small lookup: one new request, with a bigger radius; zoomed back in is covered
  c.maybeFetchPois(view(14));
  assert.equal(p.pois.length, 2); assert.ok(p.pois[1].radius > first.radius);
  p.pois[1].cb(null, []);
  c.maybeFetchPois(view(16)); c.maybeFetchPois(view(14));
  assert.equal(p.pois.length, 2);
});

test('a place sent by another app (CMD_GO) becomes the destination the next navigation routes to', () => {
  const go = require(root + '/go');
  const text = go.pack({ name: 'Costco Wholesale', lat: 47.6731, lng: -117.2689, placeId: 'ChIJabc', address: '7619 N Division St, Spokane, WA 99208' });
  assert.ok(Buffer.byteLength(text) <= 150);
  const p = phone(); p.context.dev.simLocation = [47.65, -117.42];
  p.send({ cmd: P.CMD.GO, text, mode: 0 });
  assert.equal(p.context.dest.name, 'Costco Wholesale');
  assert.equal(p.context.dest.lat, 47.6731);
  start(p);
  assert.equal(p.routes.length, 1, 'routes straight away: the place has coordinates');
});

test('CMD_GO text: a long address is cut, never the coordinates; an address alone still works', () => {
  const go = require(root + '/go');
  const t = go.pack({ name: 'Café ' + 'x'.repeat(80), lat: -33.8568, lng: 151.2153, placeId: 'p', address: 'Bennelong Point, Sydney NSW 2000, Australia '.repeat(5) });
  assert.ok(Buffer.byteLength(t) <= 150);
  const d = go.parse(t);
  assert.equal(d.lat, -33.8568); assert.equal(d.lng, 151.2153); assert.equal(d.placeId, 'p');
  assert.deepEqual(go.parse('\x1f\x1f\x1f\x1f1600 Amphitheatre Pkwy'), { name: '1600 Amphitheatre Pkwy', address: '1600 Amphitheatre Pkwy', fullAddress: '1600 Amphitheatre Pkwy', lat: undefined, lng: undefined, placeId: undefined, external: true });
  assert.equal(go.parse(''), null);
  assert.equal(go.parse('Somewhere\x1f95\x1f10').lat, undefined, 'out-of-range coordinates are dropped, the name kept');
});

// --- Mirror mode (Billy's companion links Google Maps on the phone) ---------------------------------
const mirror = require(root + '/mirror');
const go = require(root + '/go');

test('mirror: Google Maps guidance text becomes a turn arrow and meters', () => {
  assert.equal(mirror.maneuver('Turn left onto Main St'), P.MAN.LEFT);
  assert.equal(mirror.maneuver('Slight right toward I-90 E'), P.MAN.SLIGHT_RIGHT);
  assert.equal(mirror.maneuver('Take exit 281 toward Division St'), P.MAN.RAMP_RIGHT);
  assert.equal(mirror.maneuver('Keep left at the fork'), P.MAN.FORK_LEFT);
  assert.equal(mirror.maneuver('At the roundabout, take the 2nd exit'), P.MAN.ROUNDABOUT_RIGHT);
  assert.equal(mirror.maneuver('Make a U-turn'), P.MAN.UTURN_LEFT);
  assert.equal(mirror.maneuver('Head north on Monroe St'), P.MAN.DEPART);
  assert.equal(mirror.maneuver('Your destination is on the right'), P.MAN.ARRIVE);
  assert.equal(Math.round(mirror.meters('0.3 mi')), 483);
  assert.equal(Math.round(mirror.meters('500 ft')), 152);
  assert.equal(mirror.meters('1,2 km'), 1200);
  const g = mirror.parseGuide(['Turn right onto 2nd Ave', '400 ft', '12 min · 3.4 mi', '1790000000'].join('\x1f'));
  assert.equal(g.man, P.MAN.RIGHT); assert.equal(g.arrive, 1790000000); assert.equal(g.remaining, '12 min · 3.4 mi');
});

test('mirror: settings checkboxes and who starts the phone', () => {
  assert.deepEqual(mirror.fromChecks([true, false, false, false, false]), { phone: true, watch: true, billy: true });
  assert.deepEqual(mirror.fromChecks([false, false, false, false, true]), { phone: false, watch: false, billy: false });
  assert.deepEqual(mirror.fromChecks([false, true, false, true, false]), { phone: true, watch: false, billy: true });
  assert.equal(mirror.prefBits({ phone: true, billy: true }), 5);
  const watchOnly = { watch: true };
  assert.equal(mirror.mirrorToPhone({ name: 'x' }, watchOnly), true);                                   // picked on the watch
  assert.equal(mirror.mirrorToPhone({ name: 'x', external: true, goFlags: P.GO_FLAG.BILLY }, watchOnly), false);
  assert.equal(mirror.mirrorToPhone({ name: 'x', external: true, goFlags: P.GO_FLAG.BILLY }, { billy: true }), true);
  assert.equal(mirror.mirrorToPhone({ name: 'x', external: true, goFlags: P.GO_FLAG.BILLY | P.GO_FLAG.PHONE_NAV }, { billy: true }), false);
  assert.equal(mirror.mirrorToPhone({ name: 'x', external: true, goFlags: P.GO_FLAG.BILLY | P.GO_FLAG.NO_MIRROR }, { billy: true }), false);
});

test('mirror: a trip started on the watch asks Billy\'s companion to start Google Maps (From watch)', () => {
  const p = phone(); p.S.mirror = { watch: true }; p.dev.simLocation = null; p.context.me = [0, 0]; p.context.meTime = Date.now();
  p.context.dest = { lat: 0, lng: 0.01, name: 'Library' };
  start(p); p.routes[0].cb(null, apiRoute());
  const out = p.messages.filter(m => m.cmd === P.CMD.RELAY && m.num === P.RELAY.NAVIGATE);
  assert.equal(out.length, 1); assert.equal(go.parse(out[0].text).name, 'Library');
  assert.equal(p.context.navState.mirrored, true);
  p.send({ cmd: P.CMD.NAV_STOP });
  assert.equal(p.messages.filter(m => m.cmd === P.CMD.RELAY && m.num === P.RELAY.STOPPED).length, 1);
});

test('mirror: without the setting a watch trip stays on the watch', () => {
  const p = phone(); p.dev.simLocation = null; p.context.me = [0, 0]; p.context.meTime = Date.now();
  start(p); p.routes[0].cb(null, apiRoute());
  assert.equal(p.messages.filter(m => m.cmd === P.CMD.RELAY && m.num === P.RELAY.NAVIGATE).length, 0);
});

test('mirror: following Google Maps shows its directions without routing, and ends with the phone', () => {
  const p = phone(); p.dev.simLocation = null;
  p.send({ cmd: P.CMD.GO, text: 'Google Maps', mode: 0, num: P.GO_FLAG.FOLLOW | P.GO_FLAG.PHONE_NAV });
  start(p);
  assert.equal(p.routes.length, 0);                       // no route of our own
  assert.equal(p.context.navigator_.route.follow, true);
  assert.equal(p.watches.length, 1);                      // follows the phone's GPS
  p.send({ cmd: P.CMD.MIRROR, num: P.MIRROR.GUIDE, text: ['Turn left onto Main St', '300 ft', '5 min · 1.1 mi', '0'].join('\x1f') });
  const navs = p.messages.filter(m => m.cmd === P.CMD.NAV);
  const last = navs[navs.length - 1];
  assert.equal(last.text, 'Turn left onto Main St'); assert.equal(last.num, P.MAN.LEFT); assert.equal(last.text2, '300 ft');
  assert.ok(last.flags & P.NAV_FLAG.ALERT_SOON);
  p.send({ cmd: P.CMD.MIRROR, num: P.MIRROR.ENDED });
  assert.equal(p.context.navigator_, null);
  const end = p.messages.filter(m => m.cmd === P.CMD.NAV).pop();
  assert.ok(end.flags & P.NAV_FLAG.ARRIVED);
});

test('mirror: a trip Billy sent with the phone already navigating is not sent back to the phone', () => {
  const p = phone(); p.S.mirror = { billy: true, watch: true }; p.dev.simLocation = null; p.context.me = [0, 0]; p.context.meTime = Date.now();
  p.send({ cmd: P.CMD.GO, text: go.pack({ name: 'Library', lat: 0, lng: 0.01 }), mode: 0, num: P.GO_FLAG.BILLY | P.GO_FLAG.PHONE_NAV });
  start(p); p.routes[0].cb(null, apiRoute());
  assert.equal(p.messages.filter(m => m.cmd === P.CMD.RELAY && m.num === P.RELAY.NAVIGATE).length, 0);
  assert.equal(p.context.navState.mirrored, true);
});
