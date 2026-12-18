// Watch Hub: with no key of your own and a hub link from Billy Companion, Google calls go to the hub
// with the device token in a header, and never carry a key. With your own key, nothing changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '../src/pkjs');

const sent = [];
global.XMLHttpRequest = function () {
  const r = { headers: {}, status: 200, responseText: '{"places":[],"routes":[],"results":[],"status":"OK","audioContent":"AA=="}' };
  r.open = (m, u) => { r.method = m; r.url = u; };
  r.setRequestHeader = (k, v) => { r.headers[k] = v; };
  r.overrideMimeType = () => {};
  r.send = (b) => { r.body = b; sent.push(r); r.readyState = 4; if (r.onreadystatechange) r.onreadystatechange(); if (r.onload) r.onload(); };
  return r;
};
const google = require(root + '/google');

function last() { return sent[sent.length - 1]; }

test('own key: requests go to Google with the key, as before', () => {
  google.setHub(null);
  google.setKey('my-own-key');
  google.searchText('coffee', [47.6, -122.3], () => {});
  assert.match(last().url, /^https:\/\/places\.googleapis\.com\//);
  assert.equal(last().headers['X-Goog-Api-Key'], 'my-own-key');
  assert.equal(last().headers.Authorization, undefined);
  assert.match(google.staticMapUrl({ center: [47.6, -122.3], zoom: 14, w: 200, h: 200 }), /key=my-own-key/);
});

test('own key wins over a hub link', () => {
  google.setKey('my-own-key');
  google.setHub({ url: 'https://hub.example.dev', token: 'tok123' });
  assert.equal(google.hosted(), false);
  google.searchText('coffee', [47.6, -122.3], () => {});
  assert.match(last().url, /^https:\/\/places\.googleapis\.com\//);
});

test('no key, hub link: every Google service goes through the hub with the token, never a key', () => {
  google.setKey('');
  google.setHub({ url: 'https://hub.example.dev/', token: 'tok123' });
  assert.equal(google.hasKey(), true);
  assert.equal(google.hosted(), true);
  sent.length = 0;
  google.searchText('coffee', [47.6, -122.3], () => {});
  google.geocode('1 Main St', () => {});
  google.tts('Turn left', () => {});
  google.staticMap({ center: [47.6, -122.3], zoom: 14, w: 200, h: 200 }, () => {});
  const urls = sent.map((r) => r.url);
  assert.ok(urls.some((u) => u.startsWith('https://hub.example.dev/p/places/v1/places:searchText')));
  assert.ok(urls.some((u) => u.startsWith('https://hub.example.dev/p/maps/maps/api/geocode/json')));
  assert.ok(urls.some((u) => u.startsWith('https://hub.example.dev/p/tts/v1/text:synthesize')));
  assert.ok(urls.some((u) => u.startsWith('https://hub.example.dev/p/maps/maps/api/staticmap')));
  sent.forEach((r) => {
    assert.equal(r.headers.Authorization, 'Bearer tok123');
    assert.equal(r.headers['X-Goog-Api-Key'], undefined);
    assert.doesNotMatch(r.url, /[?&]key=/);
  });
});

test('out of credit says so plainly', () => {
  const e = google.friendlyError(402, { error: { code: 402, status: 'CREDITS', message: 'Out of credit' } }, 'Places API');
  assert.match(e.text, /credits ran out/i);
});

test('Google services setting: Watch Hub first, or your own key only', () => {
  google.setKey('my-own-key');
  google.setHub({ url: 'https://hub.example.dev', token: 'tok123' });
  google.setSource('hub');
  assert.equal(google.hosted(), true);
  google.searchText('coffee', [47.6, -122.3], () => {});
  assert.match(last().url, /^https:\/\/hub\.example\.dev\/p\/places\//);
  assert.equal(last().headers.Authorization, 'Bearer tok123');
  assert.equal(last().headers['X-Goog-Api-Key'], undefined);
  assert.doesNotMatch(google.staticMapUrl({ center: [47.6, -122.3], zoom: 14, w: 200, h: 200 }), /my-own-key/);
  google.setHub(null);                       // not linked: your key keeps working
  assert.equal(google.hosted(), false);
  assert.equal(google.hasKey(), true);
  google.setSource('own');
  google.setKey('');
  google.setHub({ url: 'https://hub.example.dev', token: 'tok123' });
  assert.equal(google.hosted(), false);      // never the hub
  assert.equal(google.hasKey(), false);
  google.setSource('auto');
  assert.equal(google.hosted(), true);
  google.setSource('nonsense');
  google.setKey('my-own-key');
  assert.equal(google.hosted(), false);      // treated as auto
  google.setSource('auto');
});
