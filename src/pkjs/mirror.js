// Pebble Maps - Mirror mode: Google Maps on the phone and Pebble Maps on the watch navigate together.
//
// Billy's companion app (Android) is the bridge. It can start Google Maps navigation, sees Google Maps'
// navigation notification, and hears what the watch sends (not this JS). So:
//  - phone -> watch: CMD_GO with GO flags (a place to navigate to, or "follow Google Maps" when the phone
//    is navigating somewhere it can't name), then CMD_MIRROR with Google Maps' current guidance or "ended".
//  - watch -> phone: CMD_RELAY to the watch, which sends it back out as CMD_RELAY_OUT for the companion:
//    this app's mirror settings, and "navigate there on the phone too" when navigation starts here.
var P = require('./protocol');
var geo = require('./geo');
var fmt = require('./format');

var SEP = '\x1f';

// Mirror settings as bits (the companion keeps a copy): 1 from phone, 2 from watch, 4 from Billy
function prefBits(m) {
  m = m || {};
  return (m.phone ? 1 : 0) | (m.watch ? 2 : 0) | (m.billy ? 4 : 0);
}

// Clay checkbox group [Always, From phone, From watch, From Billy, Never] -> { phone, watch, billy }
function fromChecks(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
  if (!Array.isArray(v)) return { phone: false, watch: false, billy: false };
  if (v[4]) return { phone: false, watch: false, billy: false };
  if (v[0]) return { phone: true, watch: true, billy: true };
  return { phone: !!v[1], watch: !!v[2], billy: !!v[3] };
}

// { phone, watch, billy } -> the checkbox group as the settings page leaves it ("Always" when all three, "Never" when none)
function toChecks(m) {
  m = m || {};
  var p = !!m.phone, w = !!m.watch, b = !!m.billy;
  return [p && w && b, p, w, b, !(p || w || b)];
}

// Should navigation that started here also start on the phone? source: 'watch' or 'billy'
function mirrorToPhone(dest, prefs) {
  if (!dest || dest.follow) return false;
  var flags = dest.goFlags || 0;
  if (flags & P.GO_FLAG.PHONE_NAV) return false;          // the phone is already navigating there
  if (flags & P.GO_FLAG.NO_MIRROR) return false;          // Billy was told: watch only
  if (flags & P.GO_FLAG.BILLY) return !!(prefs && prefs.billy);
  if (dest.external) return false;                        // another app sent it and said nothing
  return !!(prefs && prefs.watch);
}

// --- Google Maps guidance (text from its navigation notification, read by the companion) ----------
// "500 ft", "0.3 mi", "1,2 km", "300 m" -> meters
function meters(text) {
  var m = /(\d+(?:[.,]\d+)?)\s*(mi|miles?|ft|feet|km|m|meters?|metres?|yd|yards?)\b/i.exec(String(text || ''));
  if (!m) return NaN;
  var n = parseFloat(m[1].replace(',', '.'));
  var u = m[2].toLowerCase();
  if (/^mi/.test(u)) return n * 1609.344;
  if (/^(ft|feet)/.test(u)) return n * 0.3048;
  if (/^yd|^yard/.test(u)) return n * 0.9144;
  if (u === 'km') return n * 1000;
  return n;
}

// The turn arrow for an instruction, from its words
function maneuver(text) {
  var t = String(text || '').toLowerCase();
  var left = /\bleft\b/.test(t), right = /\bright\b/.test(t);
  if (/arriv|destination|on the (left|right)\s*$/.test(t) && !/\bturn\b/.test(t)) return P.MAN.ARRIVE;
  if (/u-?turn|make a u/.test(t)) return right ? P.MAN.UTURN_RIGHT : P.MAN.UTURN_LEFT;
  if (/roundabout|traffic circle|rotary/.test(t)) return left ? P.MAN.ROUNDABOUT_LEFT : P.MAN.ROUNDABOUT_RIGHT;
  if (/\bferry\b/.test(t)) return P.MAN.FERRY;
  if (/\bmerge\b/.test(t)) return P.MAN.MERGE;
  if (/\b(exit|ramp)\b/.test(t)) return left ? P.MAN.RAMP_LEFT : P.MAN.RAMP_RIGHT;
  if (/\bfork\b|\bkeep\b|\bstay\b/.test(t)) {
    if (left) return P.MAN.FORK_LEFT;
    if (right) return P.MAN.FORK_RIGHT;
    return P.MAN.STRAIGHT;
  }
  if (/\bsharp\b/.test(t)) return left ? P.MAN.SHARP_LEFT : (right ? P.MAN.SHARP_RIGHT : P.MAN.STRAIGHT);
  if (/\bslight\b|\bbear\b/.test(t)) return left ? P.MAN.SLIGHT_LEFT : (right ? P.MAN.SLIGHT_RIGHT : P.MAN.STRAIGHT);
  if (/^\s*head\b|\bdepart/.test(t)) return P.MAN.DEPART;
  if (left) return P.MAN.LEFT;
  if (right) return P.MAN.RIGHT;
  return P.MAN.STRAIGHT;
}

// CMD_MIRROR text: instruction, distance to it, "12 min · 3.4 mi", arrival (epoch seconds) -> object
function parseGuide(text) {
  var f = String(text || '').split(SEP);
  var instruction = (f[0] || '').trim();
  var dist = (f[1] || '').trim();
  return {
    instruction: instruction,
    dist: dist,
    meters: meters(dist),
    remaining: (f[2] || '').trim(),
    arrive: parseInt(f[3], 10) || 0,
    man: maneuver(instruction)
  };
}

// --- Following Google Maps: navigation on the watch when only the phone knows the route ----------------
var THRESH = { 0: { soon: 450, now: 80 }, 1: { soon: 60, now: 15 }, 2: { soon: 150, now: 30 }, 3: { soon: 60, now: 15 } };

function Follower(opts) {
  this.route = { mode: opts.mode || 0, dest: null, points: [], cum: [0], steps: [], total: 0, follow: true };
  this.settings = opts.settings || {};
  this.send = opts.send;
  this.speak = opts.speak || function () {};
  this.pos = null;
  this.heading = null;
  this.arrived = false;
  this.lastFix = 0;
  this.lastDict = null;
  this.lastSay = '';
  this.guide = null;
  this.alerted = {};
  this.lastSent = 0;
}

Follower.prototype.update = function (pos, accuracy, timestamp) {
  if (this.arrived || !pos) return;
  var t = timestamp || Date.now();
  if (this.pos && geo.haversine(this.pos, pos) > 6) {
    var b = geo.bearing(this.pos, pos);
    if (this.heading === null) this.heading = b;
    else this.heading = (this.heading + ((((b - this.heading + 540) % 360) - 180) * 0.6) + 360) % 360;
  }
  this.pos = pos;
  this.lastFix = t;
  if (!this.lastDict) this.lastDict = this.dict(0);
  if (Date.now() - this.lastSent > 1200) { this.lastSent = Date.now(); this.send(JSON.parse(JSON.stringify(this.lastDict))); }
};

Follower.prototype.dict = function (flags) {
  var g = this.guide;
  if (!g) {
    return { cmd: P.CMD.NAV, text: 'Following Google Maps', text2: '', text3: '', text4: 'Waiting for directions from your phone',
      num: P.MAN.DEPART, idx: P.MAN.NONE, num2: 0, flags: flags || 0 };
  }
  return {
    cmd: P.CMD.NAV,
    text: fmt.clip(g.instruction || 'Continue', 80),
    text2: g.dist,
    text3: fmt.clip(g.remaining, 40),
    text4: 'Google Maps',
    num: g.man,
    idx: P.MAN.NONE,
    num2: g.arrive,
    flags: flags || 0
  };
};

// New guidance from Google Maps (via the companion)
Follower.prototype.setGuide = function (g) {
  if (this.arrived) return;
  var key = g.instruction;
  var changed = !this.guide || this.guide.instruction !== key;
  this.guide = g;
  var th = THRESH[this.route.mode] || THRESH[0];
  var flags = 0;
  var al = this.alerted[key] = this.alerted[key] || {};
  if (g.man === P.MAN.ARRIVE && g.meters < 30) {
    this.arrived = true;
    this.lastDict = { cmd: P.CMD.NAV, text: 'You have arrived', text2: '', text3: '', text4: '', num: P.MAN.ARRIVE,
      idx: P.MAN.NONE, num2: Math.round(Date.now() / 1000), flags: P.NAV_FLAG.ARRIVED };
    this.send(this.lastDict);
    this.speak('You have arrived');
    return;
  }
  if (isFinite(g.meters)) {
    if (g.meters <= th.now && !al.now) { al.now = al.soon = true; flags |= P.NAV_FLAG.ALERT_NOW; this.speak(g.instruction); }
    else if (g.meters <= th.soon && !al.soon) { al.soon = true; flags |= P.NAV_FLAG.ALERT_SOON; this.speak(g.instruction); }
    if (g.meters <= th.soon * 1.15) flags |= P.NAV_FLAG.NEAR;
  } else if (changed) {
    this.speak(g.instruction);
  }
  this.lastSay = g.instruction;
  this.lastDict = this.dict(flags);
  this.lastSent = Date.now();
  this.send(JSON.parse(JSON.stringify(this.lastDict)));
};

Follower.prototype.noGps = function () {};
Follower.prototype.currentPhrase = function () { return this.lastSay || 'Following Google Maps'; };

module.exports = {
  SEP: SEP, prefBits: prefBits, fromChecks: fromChecks, toChecks: toChecks, mirrorToPhone: mirrorToPhone,
  meters: meters, maneuver: maneuver, parseGuide: parseGuide, Follower: Follower
};
