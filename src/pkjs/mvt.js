// Pebble Maps - read the places (the "poi" layer) out of an OpenMapTiles vector tile
//
// A vector tile is a protocol buffer: layers, each with features, keys and values. Only the
// named layer is decoded; the rest (roads, buildings, water...) is skipped by length, so a
// 150 KB city tile costs a few milliseconds. Feature geometry: the first point (places are points).

function Reader(buf, pos, end) {
  this.b = buf;
  this.p = pos || 0;
  this.e = end === undefined ? buf.length : end;
}
Reader.prototype.varint = function () {
  var b = this.b, v = 0, mul = 1, x;
  do {
    if (this.p >= this.e) throw new Error('truncated tile');
    x = b[this.p++];
    v += (x & 0x7f) * mul;
    mul *= 128;
  } while (x & 0x80);
  return v;
};
Reader.prototype.skip = function (wire) {
  if (wire === 0) this.varint();
  else if (wire === 1) this.p += 8;
  else if (wire === 2) this.p += this.varint();
  else if (wire === 5) this.p += 4;
  else throw new Error('bad wire type ' + wire);
};
Reader.prototype.sub = function () {
  var len = this.varint(), r = new Reader(this.b, this.p, this.p + len);
  this.p += len;
  return r;
};
Reader.prototype.string = function () {
  var r = this.sub(), s = '';
  for (var i = r.p; i < r.e; i++) s += String.fromCharCode(r.b[i]);
  try { return decodeURIComponent(escape(s)); } catch (e) { return s; }   // UTF-8 bytes -> text
};
Reader.prototype.packed = function () {
  var r = this.sub(), out = [];
  while (r.p < r.e) out.push(r.varint());
  return out;
};

function float32(b, p) {
  var bits = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24);
  var sign = bits >>> 31 ? -1 : 1, exp = (bits >>> 23) & 0xff, frac = bits & 0x7fffff;
  if (exp === 0) return sign * frac * Math.pow(2, -149);
  if (exp === 255) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 8388608) * Math.pow(2, exp - 127);
}
function float64(b, p) {
  var lo = (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
  var hi = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0;
  var sign = hi >>> 31 ? -1 : 1, exp = (hi >>> 20) & 0x7ff, frac = (hi & 0xfffff) * 4294967296 + lo;
  if (exp === 0) return sign * frac * Math.pow(2, -1074);
  if (exp === 2047) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 4503599627370496) * Math.pow(2, exp - 1023);
}

function value(r) {
  var v = null;
  while (r.p < r.e) {
    var t = r.varint(), f = t >> 3, w = t & 7;
    if (f === 1 && w === 2) v = r.string();
    else if (f === 2 && w === 5) { v = float32(r.b, r.p); r.p += 4; }
    else if (f === 3 && w === 1) { v = float64(r.b, r.p); r.p += 8; }
    else if ((f === 4 || f === 5) && w === 0) v = r.varint();
    else if (f === 6 && w === 0) { var z = r.varint(); v = z % 2 ? -(z + 1) / 2 : z / 2; }
    else if (f === 7 && w === 0) v = !!r.varint();
    else r.skip(w);
  }
  return v;
}

function feature(r) {
  var f = { id: 0, tags: [], type: 0, geom: [] };
  while (r.p < r.e) {
    var t = r.varint(), n = t >> 3, w = t & 7;
    if (n === 1 && w === 0) f.id = r.varint();
    else if (n === 2 && w === 2) f.tags = r.packed();
    else if (n === 3 && w === 0) f.type = r.varint();
    else if (n === 4 && w === 2) f.geom = r.packed();
    else r.skip(w);
  }
  return f;
}

// First point of a geometry (MoveTo, zig-zag deltas from 0,0), in tile units
function firstPoint(g) {
  if (g.length < 3 || (g[0] & 7) !== 1) return null;
  var zz = function (v) { return v % 2 ? -(v + 1) / 2 : v / 2; };
  return [zz(g[1]), zz(g[2])];
}

// -> [{ id, x, y, props }] for the layer called name (x, y as fractions 0..1 of the tile)
function layer(bytes, name) {
  var buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  var r = new Reader(buf), out = [];
  while (r.p < r.e) {
    var t = r.varint();
    if ((t >> 3) !== 3 || (t & 7) !== 2) { r.skip(t & 7); continue; }
    var L = r.sub(), lname = null, keys = [], vals = [], feats = [], extent = 4096;
    while (L.p < L.e) {
      var lt = L.varint(), n = lt >> 3, w = lt & 7;
      if (n === 1 && w === 2) { lname = L.string(); if (lname !== name) break; }
      else if (n === 2 && w === 2) feats.push(L.sub());
      else if (n === 3 && w === 2) keys.push(L.string());
      else if (n === 4 && w === 2) vals.push(value(L.sub()));
      else if (n === 5 && w === 0) extent = L.varint();
      else L.skip(w);
    }
    if (lname !== name) continue;
    feats.forEach(function (fr) {
      var f = feature(fr), pt = firstPoint(f.geom);
      if (!pt) return;
      var props = {};
      for (var i = 0; i + 1 < f.tags.length; i += 2) props[keys[f.tags[i]]] = vals[f.tags[i + 1]];
      out.push({ id: f.id, x: pt[0] / extent, y: pt[1] / extent, props: props });
    });
  }
  return out;
}

module.exports = { layer: layer };
