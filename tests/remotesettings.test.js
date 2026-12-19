// Settings in Billy Companion (remotesettings.js): schema, values, checking changes, and the parted transport
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../src/pkjs');

const store = {};
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; }
};
const remote = require(root + '/remotesettings');
const mirror = require(root + '/mirror');
const P = require(root + '/protocol');

const sentParts = [];
const timers = [];
let applied = 0;
let linked = false;
remote.init({
  relay: (part) => sentParts.push(part),
  apply: () => { applied++; },
  hubLinked: () => linked,
  setTimeout: (fn) => { timers.push(fn); }
});
function flush() { while (timers.length) timers.shift()(); }
function clay() { return JSON.parse(store['clay-settings'] || '{}'); }
function reset(obj) { flush(); store['clay-settings'] = JSON.stringify(obj || {}); sentParts.length = 0; applied = 0; }
function keys() {
  const out = [];
  remote.SCHEMA.sections.forEach((s) => s.items.forEach((it) => { if (it.key) out.push(it.key); }));
  return out;
}
// Put Billy's side of a message back together from the parts this app sent
function decode(parts) {
  const groups = new Map();
  parts.forEach((p) => {
    const id = Math.floor(p.flags / 256), count = p.flags % 256;
    if (!groups.has(id)) groups.set(id, { count, parts: [] });
    groups.get(id).parts[p.mode] = p.text;
  });
  return [...groups.values()].map((g) => { assert.equal(g.parts.filter((x) => x !== undefined).length, g.count); return JSON.parse(g.parts.join('')); });
}

test('the protocol has a SETTINGS kind both ways', () => {
  assert.equal(P.MIRROR.SETTINGS, 4);
  assert.equal(P.RELAY.SETTINGS, 4);
});

test('values hold exactly the schema keys, in the stored types, and no secrets', () => {
  reset({ apiKey: 'AIzaSECRET', favorites: '[{"name":"Home"}]', defaultMode: '2', hideAfter: '20', vibrate: false });
  const v = remote.values();
  assert.deepEqual(Object.keys(v).sort(), keys().sort());
  assert.equal(v.defaultMode, '2');
  assert.equal(v.hideAfter, '20');
  assert.equal(v.vibrate, false);
  assert.equal(v.allModeTimes, true);           // the page's default
  assert.equal(v.textSize, 'auto');
  const all = JSON.stringify(remote.SCHEMA) + JSON.stringify(v);
  assert.doesNotMatch(all, /AIza|SECRET|apiKey|favorites|hubLink|token/i);
  keys().forEach((k) => {
    const it = remote.SCHEMA.sections.flatMap((s) => s.items).find((i) => i.key === k);
    if (it.type === 'toggle') assert.equal(typeof v[k], 'boolean', k);
    if (it.type === 'choice') assert.ok(it.options.some((o) => o[0] === v[k]), k + ' ' + v[k]);
  });
});

test('choices and defaults follow the settings page', () => {
  const page = {};
  (function walk(items) { items.forEach((it) => { if (it.type === 'section') walk(it.items); else if (it.messageKey) page[it.messageKey] = it; }); })(require(root + '/clay-config').config());
  const items = remote.SCHEMA.sections.flatMap((s) => s.items).filter((i) => i.key);
  items.forEach((it) => {
    if (it.key.startsWith('mirror.') || it.key === 'apiSource') return;
    assert.ok(page[it.key], it.key + ' is on the page');
    if (it.type === 'choice') assert.deepEqual(it.options.map((o) => o[0]), page[it.key].options.map((o) => String(o.value)));
  });
  reset({});
  const v = remote.values();
  items.forEach((it) => {
    if (page[it.key] && it.key !== 'apiSource') assert.equal(String(v[it.key]), String(page[it.key].defaultValue), it.key);
  });
});

test('Google services: the page\'s two cards; an unset or "auto" value shows as the page would pick it', () => {
  const it = remote.SCHEMA.sections[0].items[0];
  assert.equal(it.key, 'apiSource');
  assert.deepEqual(it.options.map((o) => o[0]), ['own', 'hub']);
  linked = false; reset({ apiSource: 'auto' }); assert.equal(remote.values().apiSource, 'own');
  linked = true; reset({ apiSource: 'auto' }); assert.equal(remote.values().apiSource, 'hub');
  linked = true; reset({ apiSource: 'auto', apiKey: 'AIzaX' }); assert.equal(remote.values().apiSource, 'own');
  linked = true; reset({ apiSource: 'own' }); assert.equal(remote.values().apiSource, 'own');
  linked = false; reset({ apiSource: 'hub' }); assert.equal(remote.values().apiSource, 'hub');
  reset({});
  const r = remote.handle({ t: 'set', values: { apiSource: 'hub' } });
  assert.deepEqual(r.ok, ['apiSource']);
  assert.equal(clay().apiSource, 'hub');
  assert.equal(remote.handle({ t: 'set', values: { apiSource: 'auto' } }).bad[0], 'apiSource');
});

test('places on the map: Automatic / OpenStreetMap / Google, stored as picked, in the Map section', () => {
  const map = remote.SCHEMA.sections.find((s) => s.title === 'Map');
  const it = map.items.find((i) => i.key === 'poiSource');
  assert.ok(it);
  assert.equal(it.type, 'choice');
  assert.deepEqual(it.options.map((o) => o[0]), ['default', 'osm', 'google']);
  assert.match(it.help, /OpenStreetMap \(free\) with Watch Hub, Google with your own key/);
  reset({}); assert.equal(remote.values().poiSource, 'default');
  reset({ poiSource: 'bogus' }); assert.equal(remote.values().poiSource, 'default');
  reset({ poiSource: 'google' }); assert.equal(remote.values().poiSource, 'google');
  reset({});
  const r = remote.handle({ t: 'set', values: { poiSource: 'osm' } });
  assert.deepEqual(r.ok, ['poiSource']);
  assert.equal(clay().poiSource, 'osm');
  assert.equal(applied, 1);
  assert.equal(r.values.poiSource, 'osm');
  assert.deepEqual(remote.handle({ t: 'set', values: { poiSource: 'mapbox' } }).bad, ['poiSource']);
  assert.equal(clay().poiSource, 'osm');
  reset({});
});

test('vh is 8 hex digits and changes with a value', () => {
  reset({});
  const a = remote.vh();
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(remote.vh(), a);
  remote.handle({ t: 'set', values: { avoidTolls: true } });
  assert.notEqual(remote.vh(), a);
  remote.handle({ t: 'set', values: { avoidTolls: false } });
  assert.equal(remote.vh(), a);
  assert.match(remote.sv, /^pm1-[0-9a-f]{8}$/);
});

test('get sends the schema only when Billy\'s copy is out of date', () => {
  reset({});
  const full = remote.handle({ t: 'get', have: '' });
  assert.equal(full.t, 'settings');
  assert.deepEqual(full.schema, remote.SCHEMA);
  assert.equal(full.sv, remote.sv);
  assert.equal(full.vh, remote.vh());
  const short = remote.handle({ t: 'get', have: remote.sv });
  assert.equal(short.schema, undefined);
  assert.deepEqual(short.values, remote.values());
  assert.equal(short.ok, undefined);
  assert.equal(remote.handle({ t: 'nope' }), null);
});

test('set: each key is checked against the schema; good ones are stored as Clay stores them and applied', () => {
  reset({ apiKey: 'AIzaKEEP', favorites: '[]' });
  const r = remote.handle({ t: 'set', values: {
    avoidTolls: true,            // ok
    defaultMode: '3',            // ok
    hideAfter: 20,               // ok: a number for the stored string '20'
    vibrate: 'yes',              // wrong type
    mapStyle: 'neon',            // unknown choice
    language: 'xx',              // unknown choice
    bogus: true,                 // not in the schema
    apiKey: 'AIzaEVIL',          // secret: not in the schema
    hubLink: '{"url":"x"}',      // secret
    favorites: '[]',             // needs the page
    'mirror.phone': 1            // wrong type
  } });
  assert.deepEqual(r.ok.sort(), ['avoidTolls', 'defaultMode', 'hideAfter'].sort());
  assert.deepEqual(r.bad.sort(), ['apiKey', 'bogus', 'favorites', 'hubLink', 'language', 'mapStyle', 'mirror.phone', 'vibrate'].sort());
  const c = clay();
  assert.equal(c.avoidTolls, true);
  assert.equal(c.defaultMode, '3');
  assert.equal(c.hideAfter, '20');
  assert.equal(c.apiKey, 'AIzaKEEP');
  assert.equal(c.favorites, '[]');
  assert.equal(c.vibrate, undefined);
  assert.equal(applied, 1);
  assert.equal(r.vh, remote.vh());
  assert.equal(r.values.defaultMode, '3');
  // nothing valid, or nothing new: nothing applied
  remote.handle({ t: 'set', values: { apiKey: 'x', avoidTolls: true } });
  assert.equal(applied, 1);
  const none = remote.handle({ t: 'set', values: 'nonsense' });
  assert.deepEqual(none.ok, []); assert.deepEqual(none.bad, []);
  // a note is not a setting
  assert.equal(remote.check({ type: 'note', text: 'x' }, 'x'), undefined);
});

test('number and text checks: range, step, trimming', () => {
  const n = { key: 'n', type: 'number', min: 2, max: 30, step: 2 };
  assert.equal(remote.check(n, 7), 8);
  assert.equal(remote.check(n, 30), 30);
  assert.equal(remote.check(n, 31), undefined);
  assert.equal(remote.check(n, 1), undefined);
  assert.equal(remote.check(n, NaN), undefined);
  assert.equal(remote.check(n, Infinity), undefined);
  assert.equal(remote.check(n, '8'), undefined);
  const t = { key: 't', type: 'text', max: 5 };
  assert.equal(remote.check(t, '  abcdefg '), 'abcde');
  assert.equal(remote.check(t, 5), undefined);
});

test('touch: turning touch off also turns on the button layout, as on the page', () => {
  reset({});
  remote.handle({ t: 'set', values: { disableTouch: true, nonTouchUI: false } });
  assert.equal(clay().disableTouch, true);
  assert.equal(clay().nonTouchUI, true);
});

test('mirror: three toggles map to and from the page\'s checkbox group', () => {
  for (let i = 0; i < 8; i++) {
    const m = { phone: !!(i & 1), watch: !!(i & 2), billy: !!(i & 4) };
    const checks = mirror.toChecks(m);
    assert.equal(checks.length, 5);
    assert.deepEqual(mirror.fromChecks(checks), m);
    assert.equal(checks[0], i === 7);   // Always
    assert.equal(checks[4], i === 0);   // Never
    reset({ mirror: checks });
    const v = remote.values();
    assert.deepEqual([v['mirror.phone'], v['mirror.watch'], v['mirror.billy']], [m.phone, m.watch, m.billy]);
  }
  reset({ mirror: [true, false, false, false, false] });   // "Always" alone
  assert.equal(remote.values()['mirror.watch'], true);
  reset({ mirror: [false, true, true, true, true] });      // "Never" wins
  assert.equal(remote.values()['mirror.phone'], false);
  reset({});                                               // the page's default is Never
  remote.handle({ t: 'set', values: { 'mirror.watch': true } });
  assert.deepEqual(clay().mirror, [false, false, true, false, false]);
  remote.handle({ t: 'set', values: { 'mirror.phone': true, 'mirror.billy': true } });
  assert.deepEqual(clay().mirror, [true, true, true, true, false]);
  remote.handle({ t: 'set', values: { 'mirror.phone': false, 'mirror.watch': false, 'mirror.billy': false } });
  assert.deepEqual(clay().mirror, [false, false, false, false, true]);
});

test('parts: at most 110 UTF-8 bytes, never inside a character, and they join back exactly', () => {
  const text = JSON.stringify({ t: 'x', s: 'Čeština Türkçe 日本語の地図 🗺️🚗 ' + 'é'.repeat(150) + '𝄞'.repeat(40) + 'a'.repeat(7) });
  for (const max of [110, 7, 4]) {
    const parts = remote.cut(text, max);
    assert.equal(parts.join(''), text);
    parts.forEach((p) => {
      assert.ok(Buffer.byteLength(p, 'utf8') <= max, p);
      assert.equal(Buffer.from(Buffer.from(p, 'utf8').toString('utf8'), 'utf8').toString(), p);
      assert.doesNotMatch(p, /^[\udc00-\udfff]|[\ud800-\udbff]$/);
    });
  }
  assert.equal(remote.cut('', 110).length, 0);
  assert.equal(remote.cut('abc', 110).length, 1);
});

test('send: parts go out about 200 ms apart with id * 256 + count, and Billy can put them back together', () => {
  reset({});
  const big = { t: 'settings', note: 'Ünïcödé 🚲 '.repeat(40) };
  const n = remote.send(big);
  assert.ok(n > 3);
  assert.equal(sentParts.length, 1);                  // the rest wait their turn
  flush();
  assert.equal(sentParts.length, n);
  sentParts.forEach((p, i) => {
    assert.equal(p.mode, i);
    assert.equal(p.flags % 256, n);
    const id = Math.floor(p.flags / 256);
    assert.ok(id >= 1 && id <= 8000000);
    assert.ok(Buffer.byteLength(p.text, 'utf8') <= 110);
  });
  assert.deepEqual(decode(sentParts), [big]);
  // hi is one small message
  sentParts.length = 0;
  remote.hi(); flush();
  assert.equal(sentParts.length, 1);
  assert.deepEqual(decode(sentParts)[0], { t: 'hi', sv: remote.sv, vh: remote.vh() });
});

test('receive: Billy\'s parts in any order make one message; the answer goes back in parts', () => {
  reset({});
  const msg = JSON.stringify({ t: 'set', values: { units: 'metric', liveLocation: false, language: 'fr' }, pad: 'ß'.repeat(120) });
  const parts = remote.cut(msg, 110);
  const id = 4242, flags = id * 256 + parts.length;
  const order = parts.map((_, i) => i).reverse();
  let out = null;
  order.forEach((i, k) => {
    const r = remote.receive({ num: 4, idx: flags, mode: i, text: parts[i] });
    if (k < order.length - 1) assert.equal(r, null); else out = r;
  });
  remote.receive({ num: 4, idx: flags, mode: 0, text: parts[0] });   // a late repeat starts nothing
  assert.deepEqual(out.ok.sort(), ['language', 'liveLocation', 'units']);
  assert.equal(clay().units, 'metric');
  assert.equal(clay().liveLocation, false);
  flush();
  const replies = decode(sentParts);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].t, 'settings');
  assert.equal(replies[0].values.language, 'fr');
});

test('receive: unfinished messages are forgotten after 60 s', () => {
  reset({});
  const realNow = Date.now;
  let now = 1000000;
  Date.now = () => now;
  try {
    const parts = remote.cut(JSON.stringify({ t: 'get', have: 'x'.repeat(200) }), 110);
    const flags = 77 * 256 + parts.length;
    remote.receive({ idx: flags, mode: 0, text: parts[0] });
    now += 61000;
    for (let i = 1; i < parts.length; i++) assert.equal(remote.receive({ idx: flags, mode: i, text: parts[i] }), null);
    remote.receive({ idx: flags, mode: 0, text: parts[0] });   // sent again: now it's whole
  } finally { Date.now = realNow; }
  flush();
  assert.equal(decode(sentParts).length, 1);
});

test('index.js: hi on start, values after the page is saved, and CMD_MIRROR num SETTINGS reaches the settings channel', () => {
  reset({ avoidFerries: true });
  const sent = [], handlers = {};
  const S = { apiKey: '', defaultMode: 0, mirror: {} };
  function Clay() { this.registerComponent = () => {}; this.getSettings = () => ({}); }
  const google = { hasKey: () => false, setHub() {}, setKey() {}, setSource() {}, setLanguage() {} };
  const mocks = {
    './image': {}, './google': google, './settings': { get: () => S },
    './vendor/clay': Clay, './clay-components': [], './clay-config': { config: () => [] }, './dev': {},
    'jpeg-js/lib/decoder': () => {}, './msg': { send: (d) => sent.push(d), drop() {}, pending: () => 0 },
    './tiles': { get() {}, clear() {}, styleKey: () => '', setIdleCheck() {}, cancelPrefetch() {} }, './voice': { onProblem() {}, cancel() {} }
  };
  const ctx = {
    module: { exports: {} }, require: (n) => mocks[n] || require(path.resolve(root, n)),
    Pebble: { addEventListener(name, fn) { handlers[name] = fn; } }, console, Date, Math, Uint8Array, localStorage: global.localStorage,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    navigator: { geolocation: { getCurrentPosition() {}, watchPosition: () => 1, clearWatch() {} } }
  };
  vm.runInNewContext(fs.readFileSync(root + '/index.js', 'utf8'), ctx);
  const settingsOut = () => sent.filter((d) => d.cmd === P.CMD.RELAY && d.num === P.RELAY.SETTINGS);
  const whole = () => { flush(); return decode(settingsOut().map((d) => ({ mode: d.mode, flags: d.flags, text: d.text }))); };

  handlers.ready();
  const start = sent.map((d) => d.cmd === P.CMD.RELAY ? 'relay' + d.num : d.cmd);
  assert.deepEqual(start, [P.CMD.STATUS, 'relay' + P.RELAY.PREFS, 'relay' + P.RELAY.SETTINGS]);
  assert.deepEqual(whole(), [{ t: 'hi', sv: remote.sv, vh: remote.vh() }]);

  sent.length = 0;
  handlers.webviewclosed({ response: '{}' });
  assert.ok(sent.some((d) => d.cmd === P.CMD.STATUS));
  assert.ok(sent.some((d) => d.cmd === P.CMD.RELAY && d.num === P.RELAY.PREFS));
  const saved = whole();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].t, 'settings');
  assert.equal(saved[0].values.avoidFerries, true);
  assert.equal(saved[0].schema, undefined);

  sent.length = 0;
  const text = JSON.stringify({ t: 'set', values: { avoidFerries: false } });
  ctx.module.exports._test.onMessage({ payload: { cmd: P.CMD.MIRROR, num: P.MIRROR.SETTINGS, idx: 9 * 256 + 1, mode: 0, text } });
  assert.ok(sent.some((d) => d.cmd === P.CMD.STATUS));   // applied the way saving the page does
  const r = whole();
  assert.deepEqual(r[0].ok, ['avoidFerries']);
  assert.equal(clay().avoidFerries, false);
});
