// Pebble Maps - settings page layout (Clay)
//
// Order: how Pebble Maps reaches Google (your own key or Watch Hub), the key setup
// (hidden while Watch Hub is picked), favorites, then everyday settings in small cards.

function config() {
  return [
    { type: 'pmtheme' },
    { type: 'pmhero' },
    {
      type: 'section',
      items: [
        { type: 'pmsource', messageKey: 'apiSource', defaultValue: 'auto' }
      ]
    },
    {
      // Hidden while Watch Hub is picked (see pmsource)
      type: 'section',
      items: [
        { type: 'heading', defaultValue: 'Your Google Maps key', size: 4 },
        { type: 'pmstatus' },
        { type: 'pmguide' },
        {
          type: 'input',
          messageKey: 'apiKey',
          id: 'apiKey',
          defaultValue: '',
          label: 'Google Maps key',
          description: 'Stored only on your phone and sent only to Google.',
          attributes: {
            placeholder: 'Paste here — starts with AIza',
            type: 'text',
            autocapitalize: 'off',
            autocorrect: 'off',
            autocomplete: 'off',
            spellcheck: 'false'
          }
        },
        { type: 'pmkeytest' }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', defaultValue: '★ Favorites', size: 4 },
        {
          type: 'text',
          defaultValue: '<div class="pm-sub">Places you go often, each with its own way of getting there. ' +
            'On the watch, open Places on the map, then Favorites.</div>'
        },
        { type: 'pmfavorites', messageKey: 'favorites', defaultValue: '[]' }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', defaultValue: 'Getting around', size: 4 },
        {
          type: 'select',
          messageKey: 'defaultMode',
          label: 'Default travel mode',
          defaultValue: '0',
          description: 'Used for new places. You can still pick a different way each time.',
          options: [
            { label: 'Drive', value: '0' },
            { label: 'Walk', value: '1' },
            { label: 'Bike', value: '2' },
            { label: 'Transit', value: '3' }
          ]
        },
        {
          type: 'toggle',
          messageKey: 'allModeTimes',
          label: 'Show times for every travel mode',
          description: 'When you pick a place, see how long it takes to drive, walk, bike or take transit.',
          defaultValue: true
        },
        {
          type: 'toggle',
          messageKey: 'avoidTolls',
          label: 'Avoid tolls',
          defaultValue: false
        },
        {
          type: 'toggle',
          messageKey: 'avoidHighways',
          label: 'Avoid highways',
          defaultValue: false
        },
        {
          type: 'toggle',
          messageKey: 'avoidFerries',
          label: 'Avoid ferries',
          description: 'The three "avoid" settings are for driving.',
          defaultValue: false
        },
        {
          type: 'toggle',
          messageKey: 'vibrate',
          label: 'Buzz before turns',
          defaultValue: true
        }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', defaultValue: 'Language and units', size: 4 },
        {
          type: 'select',
          messageKey: 'language',
          label: 'Language',
          description: 'For place names, addresses, turn instructions and spoken directions. To speak searches in another language, change the dictation language in the Pebble app.',
          defaultValue: 'auto',
          options: [
            { label: 'Phone language', value: 'auto' },
            { label: 'English', value: 'en' }, { label: 'Español', value: 'es' }, { label: 'Français', value: 'fr' },
            { label: 'Deutsch', value: 'de' }, { label: 'Italiano', value: 'it' }, { label: 'Português', value: 'pt' },
            { label: 'Nederlands', value: 'nl' }, { label: 'Svenska', value: 'sv' }, { label: 'Dansk', value: 'da' },
            { label: 'Norsk', value: 'nb' }, { label: 'Suomi', value: 'fi' }, { label: 'Polski', value: 'pl' },
            { label: 'Čeština', value: 'cs' }, { label: 'Türkçe', value: 'tr' }
          ]
        },
        {
          type: 'select',
          messageKey: 'units',
          label: 'Distances',
          defaultValue: 'auto',
          options: [
            { label: 'Automatic', value: 'auto' },
            { label: 'Miles and feet', value: 'imperial' },
            { label: 'Kilometers and meters', value: 'metric' }
          ]
        }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', defaultValue: 'Map', size: 4 },
        {
          type: 'toggle',
          messageKey: 'liveLocation',
          label: 'Live location',
          description: 'Your blue dot follows you on the map and turns into an arrow while you move. ' +
            'Turn it off to save battery; the map then shows where you were when you opened it.',
          defaultValue: true
        },
        {
          type: 'select',
          messageKey: 'mapStyle',
          id: 'mapStyle',
          label: 'Map colors',
          defaultValue: 'light',
          options: [
            { label: 'Light', value: 'light' },
            { label: 'Dark', value: 'dark' }
          ]
        },
        {
          // Stays visible with Watch Hub (only the key card hides). "Automatic" follows Google services:
          // OpenStreetMap with Watch Hub, Google with your own key (its label says which; see customFn).
          type: 'select',
          messageKey: 'poiSource',
          id: 'poiSource',
          label: 'Places on the map from',
          defaultValue: 'default',
          description: 'OpenStreetMap is free, but has no opening hours, so "Open now" can\'t hide its closed places. ' +
            'Google knows the hours, but each map view costs Google lookups. ' +
            'Searches, Places lists, place details and directions always use Google.',
          options: [
            { label: 'Automatic', value: 'default' },
            { label: 'OpenStreetMap (free)', value: 'osm' },
            { label: 'Google', value: 'google' }
          ]
        },
        {
          type: 'select',
          messageKey: 'textSize',
          label: 'Text size',
          defaultValue: 'auto',
          description: 'Automatic is Large on Pebble Time 2 and Round 2, Standard elsewhere.',
          options: [
            { label: 'Automatic', value: 'auto' },
            { label: 'Standard', value: '0' },
            { label: 'Large', value: '1' },
            { label: 'Extra large', value: '2' }
          ]
        },
        {
          type: 'toggle',
          messageKey: 'autoHide',
          id: 'autoHide',
          label: 'Hide the side buttons',
          description: 'On the map, the side buttons slide away when you aren\'t using them, leaving a small tab. Press any button or tap the tab to bring them back.',
          defaultValue: true
        },
        {
          type: 'select',
          messageKey: 'hideAfter',
          id: 'hideAfter',
          label: 'Hide them after',
          defaultValue: '10',
          options: [
            { label: '5 seconds', value: '5' },
            { label: '10 seconds', value: '10' },
            { label: '20 seconds', value: '20' },
            { label: '30 seconds', value: '30' }
          ]
        },
        {
          type: 'toggle',
          messageKey: 'economical',
          label: 'Economical mode',
          description: 'Fewer Google requests: no map prefetching, no automatic Google places on the map (OpenStreetMap places still show), and no times for every travel mode. Searches and directions still work.',
          defaultValue: false
        }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', id: 'touchHeading', defaultValue: 'Touch screen', size: 4 },
        {
          type: 'toggle',
          messageKey: 'disableTouch',
          id: 'disableTouch',
          label: 'Turn off touch',
          description: 'Use the buttons only. This also switches on the button layout below.',
          defaultValue: false
        },
        {
          type: 'toggle',
          messageKey: 'nonTouchUI',
          id: 'nonTouchUI',
          label: 'Button layout',
          description: 'The layout made for watches without touch: no search bar, and the gear holds the options. ' +
            'Touch still works, and every feature is in both layouts.',
          defaultValue: false
        }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', defaultValue: 'Mirror with Google Maps', size: 4 },
        {
          type: 'text',
          defaultValue: '<div class="pm-sub">Google Maps on your phone and Pebble Maps on your watch navigate the same trip together. ' +
            'Needs Billy Companion on an Android phone.</div>'
        },
        {
          type: 'checkboxgroup',
          messageKey: 'mirror',
          id: 'mirror',
          label: 'Mirror trips',
          description: '<strong>From phone:</strong> start Google Maps on the phone and Pebble Maps opens with it. ' +
            '<strong>From watch:</strong> start here and Google Maps starts on the phone. ' +
            '<strong>From Billy:</strong> ask Billy for directions and both start.',
          options: ['Always', 'From phone', 'From watch', 'From Billy', 'Never'],
          defaultValue: [false, false, false, false, true]
        }
      ]
    },
    {
      type: 'section',
      items: [
        { type: 'heading', defaultValue: 'How to use Pebble Maps', size: 4 },
        { type: 'pmhelp' }
      ]
    },
    {
      type: 'text',
      defaultValue: '<div class="pm-footer">Map data and directions by Google. Map places © OpenStreetMap contributors (openstreetmap.org/copyright), tiles by OpenFreeMap, ' +
        'when OpenStreetMap is picked. ' +
        'Pebble Maps is not made by or affiliated with Google.</div>'
    },
    { type: 'submit', defaultValue: 'Save settings' }
  ];
}

// Runs inside the settings page
function customFn() {
  var clayConfig = this;
  clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function () {
    var ud = (clayConfig.meta && clayConfig.meta.userData) || {};
    // Mirror: "Always" ticks the three sources, "Never" clears them, and both follow what's ticked
    var mi = clayConfig.getItemById('mirror');
    if (mi) {
      var last = (mi.get() || []).slice(), busy = false;
      var fix = function (v, changed) {
        if (changed === 0) return v[0] ? [true, true, true, true, false] : [false, false, false, false, true];
        if (changed === 4) return v[4] || !(v[1] || v[2] || v[3]) ? [false, false, false, false, true] : [false, v[1], v[2], v[3], false];
        var any = v[1] || v[2] || v[3], all = v[1] && v[2] && v[3];
        return [all, v[1], v[2], v[3], !any];
      };
      mi.on('change', function () {
        if (busy) return;
        var v = (mi.get() || []).slice();
        while (v.length < 5) v.push(false);
        var changed = -1;
        for (var i = 0; i < 5; i++) if (!!v[i] !== !!last[i]) { changed = i; break; }
        var next = fix(v, changed);
        last = next;
        if (next.join() !== v.join()) { busy = true; mi.set(next); busy = false; }
      });
      var start = (mi.get() || []).slice();
      while (start.length < 5) start.push(false);
      last = fix(start, -1);
      busy = true; mi.set(last); busy = false;
    }
    // Places on the map: "Automatic" says what it means for the Google services picked above
    var poi = clayConfig.getItemById('poiSource');
    var src = clayConfig.getItemByMessageKey('apiSource');
    if (poi && src) {
      var autoLabel = function () {
        var opt = poi.$element[0].querySelector('option[value="default"]');
        if (!opt) return;
        opt.textContent = src.get() === 'hub' ? 'Automatic: OpenStreetMap (free)' : 'Automatic: Google';
        poi.trigger('change');   // the shown choice redraws with the new words
      };
      src.on('change', autoLabel);
      autoLabel();
    }
    var style = clayConfig.getItemById('mapStyle');
    if (style && ud.color === false) style.hide();
    var ah = clayConfig.getItemById('autoHide'), ha = clayConfig.getItemById('hideAfter');
    if (ah && ha) {
      var ahSync = function () { if (ah.get()) ha.show(); else ha.hide(); };
      ah.on('change', ahSync);
      ahSync();
    }
    // Touch settings: only for watches with a touch screen
    var info = clayConfig.meta && clayConfig.meta.activeWatchInfo;
    var plat = info && info.platform;
    var off = clayConfig.getItemById('disableTouch'), ui = clayConfig.getItemById('nonTouchUI');
    var head = clayConfig.getItemById('touchHeading');
    if (plat && plat !== 'emery' && plat !== 'gabbro') {
      var sec = head && head.$element[0] && head.$element[0].parentNode;
      if (sec && sec.style) sec.style.display = 'none';
    } else if (off && ui) {
      // no touch means the button layout
      var sync = function () {
        if (off.get()) { ui.set(true); ui.disable(); } else ui.enable();
      };
      off.on('change', sync);
      sync();
    }
  });
}

module.exports = { config: config, customFn: customFn };
