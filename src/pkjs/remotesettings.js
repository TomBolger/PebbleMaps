// Pebble Maps - settings in Billy Companion (watch settings channel v1, see Billy's SETTINGS-SYNC.md)
//
// Billy Companion (Android) shows these settings in its own tab. This app stays their owner: it
// describes them (SCHEMA), keeps them where the settings page does (Clay's localStorage['clay-settings'],
// in the same types), checks every change and applies it the way saving the settings page does.
// Never in the schema or values: the API key, favorites, the Watch Hub link, or anything else secret.
//
// Transport: through the watch. Billy -> app: CMD_MIRROR num SETTINGS; app -> Billy: CMD_RELAY num
// SETTINGS (the watch sends it on as CMD_RELAY_OUT). JSON in parts of at most 110 UTF-8 bytes,
// mode = part index, flags (idx on the way in) = id * 256 + part count.
var settings = require('./settings');
var mirror = require('./mirror');
var clayConfig = require('./clay-config');

var PART_BYTES = 110;
var PART_GAP_MS = 200;
var FORGET_MS = 60000;

// --- Schema ---------------------------------------------------------------------------------------
// Choices and defaults come from the settings page itself (clay-config.js), so the two can't drift.
var page = {};
(function walk(items) {
  (items || []).forEach(function (it) {
    if (it.type === 'section') walk(it.items);
    else if (it.messageKey) page[it.messageKey] = it;
  });
})(clayConfig.config());

function opts(key) {
  return ((page[key] && page[key].options) || []).map(function (o) { return [String(o.value), o.label]; });
}

// Mirror trips: the page's checkbox group [Always, From phone, From watch, From Billy, Never] is shown
// as three toggles; "Always" is all three on, "Never" all three off.
var MIRROR_KEYS = { 'mirror.phone': 'phone', 'mirror.watch': 'watch', 'mirror.billy': 'billy' };

var SCHEMA = {
  title: 'Pebble Maps',
  sections: [
    { title: 'Google Maps services', help: 'Maps, places and directions come from Google.', items: [
      { key: 'apiSource', type: 'choice', label: 'Connect with', options: [
        ['own', 'Bring Your Own APIs'], ['hub', 'Watch Hub with Billy Companion']] },
      { type: 'note', text: 'Your own Google Maps key is entered on Pebble Maps\' settings page.' }
    ] },
    { title: 'Getting around', items: [
      { key: 'defaultMode', type: 'choice', label: 'Default travel mode', options: opts('defaultMode'),
        help: 'Used for new places.' },
      { key: 'allModeTimes', type: 'toggle', label: 'Show times for every travel mode' },
      { key: 'avoidTolls', type: 'toggle', label: 'Avoid tolls' },
      { key: 'avoidHighways', type: 'toggle', label: 'Avoid highways' },
      { key: 'avoidFerries', type: 'toggle', label: 'Avoid ferries', help: 'The three "avoid" settings are for driving.' },
      { key: 'vibrate', type: 'toggle', label: 'Buzz before turns' }
    ] },
    { title: 'Language and units', items: [
      { key: 'language', type: 'choice', label: 'Language', options: opts('language'),
        help: 'For place names, addresses and directions.' },
      { key: 'units', type: 'choice', label: 'Distances', options: opts('units') }
    ] },
    { title: 'Map', items: [
      { key: 'liveLocation', type: 'toggle', label: 'Live location', help: 'Off saves battery.' },
      { key: 'mapStyle', type: 'choice', label: 'Map colors', options: opts('mapStyle'), help: 'Color watches only.' },
      { key: 'poiSource', type: 'choice', label: 'Places on the map from', options: opts('poiSource'),
        help: 'Automatic: OpenStreetMap (free) with Watch Hub, Google with your own key. OpenStreetMap has no opening hours; Google does, but each map view costs Google lookups.' },
      { key: 'textSize', type: 'choice', label: 'Text size', options: opts('textSize') },
      { key: 'autoHide', type: 'toggle', label: 'Hide the side buttons' },
      { key: 'hideAfter', type: 'choice', label: 'Hide them after', options: opts('hideAfter'),
        'if': { key: 'autoHide', eq: true } },
      { key: 'economical', type: 'toggle', label: 'Economical mode', help: 'Fewer Google requests.' }
    ] },
    { title: 'Touch screen', help: 'Only for watches with a touch screen.', items: [
      { key: 'disableTouch', type: 'toggle', label: 'Turn off touch', help: 'Buttons only.' },
      { key: 'nonTouchUI', type: 'toggle', label: 'Button layout', 'if': { key: 'disableTouch', eq: false } }
    ] },
    { title: 'Mirror with Google Maps', help: 'Google Maps on the phone and Pebble Maps navigate together.', items: [
      { key: 'mirror.phone', type: 'toggle', label: 'From phone' },
      { key: 'mirror.watch', type: 'toggle', label: 'From watch' },
      { key: 'mirror.billy', type: 'toggle', label: 'From Billy' }
    ] }
  ]
};

var ITEMS = {};   // key -> schema item
SCHEMA.sections.forEach(function (s) {
  s.items.forEach(function (it) { if (it.key) ITEMS[it.key] = it; });
});

// --- Hashes ---------------------------------------------------------------------------------------
// The code point at i of s (a lone surrogate counts as U+FFFD, as UTF-8 encoders write it)
function codeAt(s, i) {
  var c = s.charCodeAt(i);
  if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
    var lo = s.charCodeAt(i + 1);
    if (lo >= 0xdc00 && lo <= 0xdfff) return 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00);
  }
  return c >= 0xd800 && c <= 0xdfff ? 0xfffd : c;
}

function utf8Len(cp) { return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4; }

// FNV-1a over the UTF-8 bytes: 8 hex digits
function hash(s) {
  var h = 0x811c9dc5;
  function add(b) { h ^= b; h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0; }
  for (var i = 0; i < s.length; i++) {
    var cp = codeAt(s, i);
    if (cp > 0xffff) i++;
    if (cp < 0x80) add(cp);
    else if (cp < 0x800) { add(0xc0 | (cp >> 6)); add(0x80 | (cp & 63)); }
    else if (cp < 0x10000) { add(0xe0 | (cp >> 12)); add(0x80 | ((cp >> 6) & 63)); add(0x80 | (cp & 63)); }
    else { add(0xf0 | (cp >> 18)); add(0x80 | ((cp >> 12) & 63)); add(0x80 | ((cp >> 6) & 63)); add(0x80 | (cp & 63)); }
  }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}

function sortedJSON(o) { return JSON.stringify(o, Object.keys(o).sort()); }

// Changes whenever the schema changes
var sv = 'pm1-' + hash(JSON.stringify(SCHEMA));

// --- Values ---------------------------------------------------------------------------------------
var deps = { relay: null, apply: null, hubLinked: null, setTimeout: null };

function bool(v, def) {
  if (v === undefined || v === null || v === '') return def;
  return v === true || v === 1 || v === '1' || v === 'true';
}

function pageDefault(key) {
  var it = page[key];
  return it ? it.defaultValue : undefined;
}

function hasOption(item, v) {
  for (var i = 0; i < item.options.length; i++) if (item.options[i][0] === v) return true;
  return false;
}

// Exactly the schema's keys, in the types the settings page stores
function values() {
  var c = settings.readClay();
  var out = {};
  var m = mirror.fromChecks(c.mirror);
  Object.keys(ITEMS).forEach(function (key) {
    var it = ITEMS[key];
    if (MIRROR_KEYS[key]) { out[key] = !!m[MIRROR_KEYS[key]]; return; }
    if (it.type === 'toggle') { out[key] = bool(c[key], !!pageDefault(key)); return; }
    if (key === 'apiSource') {
      // The page offers only these two. An unset (or old "Automatic") value shows as the page shows it
      // when opened: Watch Hub when it's linked and there's no key of your own, else your own key.
      var v = c.apiSource;
      if (v !== 'own' && v !== 'hub') {
        var linked = deps.hubLinked ? !!deps.hubLinked() : false;
        v = linked && !String(c.apiKey || '').trim() ? 'hub' : 'own';
      }
      out[key] = v;
      return;
    }
    var s = c[key] === undefined || c[key] === null || c[key] === '' ? undefined : String(c[key]);
    out[key] = s !== undefined && hasOption(it, s) ? s : String(pageDefault(key));
  });
  return out;
}

function vh() { return hash(sortedJSON(values())); }

// --- Checking a change ----------------------------------------------------------------------------
// The value to store for item, or undefined when it isn't acceptable
function check(item, v) {
  if (!item || !item.key || item.type === 'note') return undefined;
  switch (item.type) {
    case 'toggle':
      return typeof v === 'boolean' ? v : undefined;
    case 'choice':
      for (var i = 0; i < item.options.length; i++) {
        var o = item.options[i][0];
        if (v === o || (typeof v === 'number' && typeof o === 'string' && String(v) === o)) return o;
      }
      return undefined;
    case 'number': {
      if (typeof v !== 'number' || !isFinite(v)) return undefined;
      if (item.min !== undefined && v < item.min) return undefined;
      if (item.max !== undefined && v > item.max) return undefined;
      if (item.step) {
        var base = item.min !== undefined ? item.min : 0;
        v = base + Math.round((v - base) / item.step) * item.step;
        v = parseFloat(v.toFixed(6));
        if (item.max !== undefined && v > item.max) v -= item.step;
      }
      return v;
    }
    case 'text':
      if (typeof v !== 'string') return undefined;
      v = v.trim();
      return item.max ? v.slice(0, item.max) : v;
    default:
      return undefined;
  }
}

// Store the valid ones where the settings page keeps them; returns { ok, bad, changed }
function store(incoming) {
  var ok = [], bad = [], accepted = {};
  if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
    Object.keys(incoming).forEach(function (key) {
      var item = Object.prototype.hasOwnProperty.call(ITEMS, key) ? ITEMS[key] : null;
      var v = check(item, incoming[key]);
      if (v === undefined) bad.push(key);
      else { ok.push(key); accepted[key] = v; }
    });
  }
  if (!ok.length) return { ok: ok, bad: bad, changed: false };
  var c = settings.readClay();
  var before = JSON.stringify(c);
  var m = null;
  ok.forEach(function (key) {
    if (MIRROR_KEYS[key]) {
      m = m || mirror.fromChecks(c.mirror);
      m[MIRROR_KEYS[key]] = accepted[key];
    } else {
      c[key] = accepted[key];
    }
  });
  if (m) c.mirror = mirror.toChecks(m);
  // as on the page: no touch means the button layout
  if (bool(c.disableTouch, false)) c.nonTouchUI = true;
  var changed = JSON.stringify(c) !== before;
  if (changed) settings.writeClay(c);
  return { ok: ok, bad: bad, changed: changed };
}

function reply(extra) {
  var r = { t: 'settings', sv: sv, vh: vh(), values: values() };
  Object.keys(extra || {}).forEach(function (k) { r[k] = extra[k]; });
  return r;
}

// A message from Billy: answers it (and sends the answer). Returns the answer, or null.
function handle(msg) {
  if (!msg || typeof msg !== 'object') return null;
  var r = null;
  if (msg.t === 'get') {
    r = msg.have === sv ? reply() : reply({ schema: SCHEMA });
  } else if (msg.t === 'set') {
    var res = store(msg.values);
    if (res.changed && deps.apply) {
      try { deps.apply(); } catch (e) { console.log('settings apply error ' + e); }
    }
    r = reply({ ok: res.ok, bad: res.bad });
  }
  if (r) send(r);
  return r;
}

// --- Parts ----------------------------------------------------------------------------------------
// Cut text into pieces of at most max UTF-8 bytes, never inside a character
function cut(text, max) {
  var parts = [], cur = '', curBytes = 0;
  for (var i = 0; i < text.length; i++) {
    var cp = codeAt(text, i);
    var ch = cp > 0xffff ? text.substr(i, 2) : text.charAt(i);
    if (cp > 0xffff) i++;
    var n = utf8Len(cp);
    if (curBytes + n > max && cur) { parts.push(cur); cur = ''; curBytes = 0; }
    cur += ch;
    curBytes += n;
  }
  if (cur) parts.push(cur);
  return parts;
}

var nextId = 1 + Math.floor(Math.random() * 7999999);
var sendQueue = [];
var sending = false;

function later(fn, ms) { return (deps.setTimeout || setTimeout)(fn, ms); }

function pumpParts() {
  if (!sendQueue.length) { sending = false; return; }
  sending = true;
  var part = sendQueue.shift();
  if (deps.relay) deps.relay(part);
  later(pumpParts, PART_GAP_MS);   // the next part, or the next message, waits its turn
}

// Send a message to Billy, in parts about 200 ms apart
function send(obj) {
  var parts = cut(JSON.stringify(obj), PART_BYTES);
  if (parts.length > 255) { console.log('settings message too long: ' + parts.length + ' parts'); return 0; }
  var id = nextId;
  nextId = nextId >= 8000000 ? 1 : nextId + 1;
  parts.forEach(function (text, i) {
    sendQueue.push({ mode: i, flags: id * 256 + parts.length, text: text });
  });
  if (!sending) pumpParts();
  return parts.length;
}

var incoming = {};   // id -> { parts, got, count, t }

// A part from Billy (CMD_MIRROR num SETTINGS): p.idx = id * 256 + count, p.mode = index, p.text
function receive(p) {
  if (!p) return null;
  var now = Date.now();
  Object.keys(incoming).forEach(function (k) { if (now - incoming[k].t > FORGET_MS) delete incoming[k]; });
  var idx = typeof p.idx === 'number' ? p.idx : parseInt(p.idx, 10);
  var id = 0, count = 1, index = 0;
  if (idx > 0) {
    id = Math.floor(idx / 256);
    count = idx % 256;
    index = typeof p.mode === 'number' ? p.mode : parseInt(p.mode, 10) || 0;
  }
  if (count < 1 || index < 0 || index >= count) return null;
  var e = incoming[id];
  if (!e || e.count !== count) e = incoming[id] = { parts: [], got: 0, count: count, t: now };
  if (e.parts[index] === undefined) { e.parts[index] = String(p.text || ''); e.got++; }
  if (e.got < e.count) return null;
  delete incoming[id];
  var obj;
  try { obj = JSON.parse(e.parts.join('')); } catch (ex) { console.log('settings: bad message from Billy'); return null; }
  return handle(obj);
}

// --- Wiring ---------------------------------------------------------------------------------------
// relay(part): send one part to the watch; apply(): take changed settings into use (as after the page
// is saved); hubLinked(): Watch Hub is linked on this phone
function init(o) {
  Object.keys(o || {}).forEach(function (k) { deps[k] = o[k]; });
}

function hi() { return send({ t: 'hi', sv: sv, vh: vh() }); }
function sendValues() { return send(reply()); }

module.exports = {
  SCHEMA: SCHEMA, sv: sv, PART_BYTES: PART_BYTES,
  init: init, values: values, vh: vh, handle: handle, check: check,
  send: send, receive: receive, cut: cut, hash: hash,
  hi: hi, sendValues: sendValues
};
