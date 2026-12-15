// Pebble Maps - a destination sent by another app on the phone (CMD_GO)
//
// Billy's companion starts Google Maps navigation to a place it resolved with Google, then opens
// Pebble Maps on the watch and sends the same place, so both navigate to the exact same spot.
// The watch forwards it here as text: name, lat, lng, place id, address, separated by 0x1F.
var SEP = '\x1f';

function num(s, lo, hi) {
  var n = parseFloat(s);
  return isFinite(n) && n >= lo && n <= hi ? n : undefined;
}

// Returns a destination like the ones picked on the watch, or null.
function parse(text) {
  var f = String(text || '').split(SEP);
  var name = (f[0] || '').trim(), lat = num(f[1], -90, 90), lng = num(f[2], -180, 180);
  var placeId = (f[3] || '').trim(), address = (f[4] || '').trim();
  if (lat === undefined || lng === undefined) lat = lng = undefined;
  if (!name && !address && lat === undefined) return null;
  return { name: name || address || 'Destination', address: address, fullAddress: address, lat: lat, lng: lng,
           placeId: placeId || undefined, external: true };
}

// The text a sender puts in the message's text key (kept under the watch's 160 bytes).
function pack(d) {
  function clean(s, n) { return String(s == null ? '' : s).replace(/[\x1e\x1f]/g, ' ').slice(0, n); }
  var head = [clean(d.name, 48), d.lat != null ? Number(d.lat).toFixed(6) : '', d.lng != null ? Number(d.lng).toFixed(6) : '',
              clean(d.placeId, 40)].join(SEP);
  var room = 150 - unescape(encodeURIComponent(head)).length - 1;
  var addr = clean(d.address, Math.max(0, room));
  while (addr && unescape(encodeURIComponent(addr)).length > room) addr = addr.slice(0, -1);
  return head + SEP + addr;
}

module.exports = { parse: parse, pack: pack };
