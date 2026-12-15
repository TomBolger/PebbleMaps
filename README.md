# Pebble Maps

Google Maps on your Pebble: voice search, nearby places, favorites, and turn-by-turn
directions for driving, walking, biking and transit. It uses **your own Google Maps
API key**. Google offers free monthly allowances; usage beyond those allowances can incur charges.

Works on Pebble Time / Time Steel, Time Round, Pebble 2, Pebble 2 Duo, Pebble Time 2
and Pebble Round 2.

## Install

1. Download `pebblemaps.pbw` (from the Actions tab → latest "Build PBW" run → artifact).
2. Open it with the Pebble app on your phone.
3. In the Pebble app, open Pebble Maps → **Settings** and follow the step-by-step guide
   to get your Google Maps key (about 10 minutes, once).

## Using it

| Screen | Up | Select | Down |
|---|---|---|---|
| Map (home) | Map controls (touch watches: gear) | Search by voice | Gear options (touch watches: Places) |
| Results | Previous pin | Open place (hold: list) | Next pin |
| Place | Save ☆ | Pick travel mode | Info (photos, hours, reviews) |
| Info | Scroll | Next photo (hold: directions) | Scroll |
| Route | Steps | Start | Switch mode |
| Navigating | Steps | Menu | Alerts |

Your location is live on the map (an arrow while you move); turn off Live location in
Settings to save battery. The gear button opens options: heading up (the map turns with you), north up or a plain
map; and which places show on the map (and their names). Transit rides in the directions
list show the next departures (press Select on the blue i). Hold Up/Down on the home map to zoom. Press Back twice to stop
navigating. On Pebble Time 2 and Round 2 you can also tap pins, places on the map and buttons.
Pebble Time and Time Round show place info as text (no photos) and places as dots only, to save memory.

### Navigating from another app

Another app on your phone can send Pebble Maps a place and open navigation to it. Billy's
Android companion does this when it starts Google Maps navigation for you, so the watch and the
phone go to the same place. Send an AppMessage to Pebble Maps' UUID
(`cce60bc9-e29f-4988-a83b-b4652291650d`; start the app first) with `cmd` (key 10000) = 31,
`mode` (10003) = 0 drive, 1 walk, 2 bike or 3 transit, and `text` (10004) = name, latitude,
longitude, Google place id and address, separated by the character 0x1F (at most 150 bytes; see
`src/pkjs/go.js`). Coordinates may be empty: the address is then looked up.
`flags` (10019) holds `GO_FLAG` bits from `src/pkjs/protocol.js`.

### Mirror with Google Maps

With Billy Companion on an Android phone, Google Maps and Pebble Maps can navigate together. Choose
when in Settings, **Mirror navigation**: from the phone (start Google Maps and Pebble Maps opens with
it), from the watch (start here and Google Maps starts on the phone), from Billy, always or never.
When the phone doesn't say where it's going, the watch shows Google Maps' own directions. Details:
`src/pkjs/mirror.js` (`cmd` 32 guidance or "ended" from the companion; `cmd` 33 is sent back out by the
watch as 34 for the companion, which hears the watch, not this app's phone code).

## Google services used

Maps Static API (map pictures), Places API (New) (search, places on the map, info and photos),
Routes API (directions), Geocoding API (addresses), Cloud Text-to-Speech (spoken directions). Your key is stored only on your phone and sent only to Google.

## Development

`npm test` runs the phone regression tests and native C queue/speaker tests (Node 22+, Python 3 and GCC).
CI uses Pebble SDK 4.33.1 with pebble-tool 5.0.40. `pebble build` builds the PBW. `tools/mock_google.py` is a fake Google server for testing
in the emulator without a key (see `src/pkjs/dev.js`).

Economical mode in Settings disables map prefetching, automatic map places and
travel-time requests for all modes. It reduces requests; it is not a billing cap.

Pebble Maps is not made by or affiliated with Google.
