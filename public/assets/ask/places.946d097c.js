/* Pointer places: city, country, airport and zone-name lookup to IANA time zones.
   Every zone the browser knows is searchable by its city part (Europe/Oslo -> "oslo");
   the lists below add the cities, countries and short names people actually type.
   Loaded by the page as window.PointerPlaces and by the unit tests through require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PointerPlaces = factory();
})(this, function () {
  'use strict';

  // name|alias|alias=Zone. The first name is the one shown.
  var CITIES = [
    // Australia and New Zealand
    'Sydney|syd|nsw|new south wales|aest|aedt=Australia/Sydney',
    'Canberra|act|cbr=Australia/Sydney', 'Wollongong=Australia/Sydney', 'Newcastle NSW=Australia/Sydney',
    'Melbourne|mel|victoria|vic=Australia/Melbourne', 'Geelong=Australia/Melbourne',
    'Brisbane|bne|qld|queensland=Australia/Brisbane', 'Gold Coast|ool=Australia/Brisbane', 'Cairns|cns=Australia/Brisbane', 'Sunshine Coast=Australia/Brisbane', 'Townsville=Australia/Brisbane',
    'Adelaide|adl|south australia|acst|acdt=Australia/Adelaide', 'Darwin|drw|northern territory|nt=Australia/Darwin', 'Alice Springs=Australia/Darwin',
    'Perth|pth|western australia|wa|awst=Australia/Perth', 'Hobart|hba|tasmania|tas=Australia/Hobart', 'Launceston=Australia/Hobart',
    'Auckland|akl|new zealand|nz|nzst|nzdt=Pacific/Auckland', 'Wellington|wlg=Pacific/Auckland', 'Christchurch|chc=Pacific/Auckland', 'Queenstown|zqn=Pacific/Auckland',
    'Fiji|suva|nadi=Pacific/Fiji', 'Port Moresby|papua new guinea|png=Pacific/Port_Moresby', 'Noumea|new caledonia=Pacific/Noumea', 'Guam=Pacific/Guam',
    // Asia
    'Tokyo|hnd|nrt|japan|jst=Asia/Tokyo', 'Osaka|kix=Asia/Tokyo', 'Kyoto=Asia/Tokyo', 'Sapporo=Asia/Tokyo',
    'Seoul|icn|korea|south korea|kst=Asia/Seoul', 'Busan=Asia/Seoul',
    'Beijing|pek|pkx=Asia/Shanghai', 'Shanghai|pvg|china=Asia/Shanghai', 'Shenzhen=Asia/Shanghai', 'Guangzhou|can=Asia/Shanghai', 'Chengdu=Asia/Shanghai',
    'Hong Kong|hk|hkg|hkt=Asia/Hong_Kong', 'Macau|macao=Asia/Macau', 'Taipei|tpe|taiwan=Asia/Taipei',
    'Singapore|sin|sg|sgt=Asia/Singapore', 'Kuala Lumpur|kl|kul|malaysia=Asia/Kuala_Lumpur', 'Penang=Asia/Kuala_Lumpur',
    'Bangkok|bkk|thailand=Asia/Bangkok', 'Phuket|hkt phuket=Asia/Bangkok',
    'Ho Chi Minh City|ho chi minh|saigon|sgn|vietnam=Asia/Ho_Chi_Minh', 'Hanoi|han=Asia/Ho_Chi_Minh',
    'Jakarta|cgk|indonesia|wib=Asia/Jakarta', 'Bali|denpasar|dps=Asia/Makassar', 'Manila|mnl|philippines|pht=Asia/Manila',
    'Phnom Penh|cambodia=Asia/Phnom_Penh', 'Yangon|rangoon|myanmar=Asia/Yangon',
    'Mumbai|bom|bombay=Asia/Kolkata', 'Delhi|new delhi|del=Asia/Kolkata', 'Bengaluru|bangalore|blr=Asia/Kolkata', 'Chennai|maa=Asia/Kolkata',
    'Hyderabad=Asia/Kolkata', 'Kolkata|calcutta|ccu=Asia/Kolkata', 'Pune=Asia/Kolkata', 'India|ist=Asia/Kolkata',
    'Karachi|khi|pakistan|pkt=Asia/Karachi', 'Lahore=Asia/Karachi', 'Islamabad=Asia/Karachi',
    'Dhaka|bangladesh=Asia/Dhaka', 'Kathmandu|nepal=Asia/Kathmandu', 'Colombo|cmb|sri lanka=Asia/Colombo', 'Male|maldives=Indian/Maldives',
    'Dubai|dxb|uae|united arab emirates=Asia/Dubai', 'Abu Dhabi|auh=Asia/Dubai', 'Doha|doh|qatar=Asia/Qatar',
    'Riyadh|ruh|saudi arabia=Asia/Riyadh', 'Jeddah=Asia/Riyadh', 'Kuwait=Asia/Kuwait', 'Bahrain|manama=Asia/Bahrain', 'Muscat|oman=Asia/Muscat',
    'Tel Aviv|tlv|israel=Asia/Jerusalem', 'Jerusalem=Asia/Jerusalem', 'Tehran|iran=Asia/Tehran', 'Amman|jordan=Asia/Amman', 'Beirut|lebanon=Asia/Beirut',
    'Tashkent|uzbekistan=Asia/Tashkent', 'Almaty|kazakhstan=Asia/Almaty',
    // Europe
    'London|lhr|lgw|stn|ltn|uk|united kingdom|britain|england|bst=Europe/London', 'Manchester|man=Europe/London', 'Birmingham=Europe/London',
    'Edinburgh|edi|scotland=Europe/London', 'Glasgow=Europe/London', 'Cardiff|wales=Europe/London', 'Belfast=Europe/London',
    'Dublin|dub|ireland=Europe/Dublin', 'Reykjavik|kef|iceland=Atlantic/Reykjavik', 'Lisbon|lis|portugal=Europe/Lisbon', 'Porto=Europe/Lisbon',
    'Paris|cdg|ory|france|cet|cest=Europe/Paris', 'Lyon=Europe/Paris', 'Nice=Europe/Paris', 'Marseille=Europe/Paris',
    'Berlin|ber|germany=Europe/Berlin', 'Frankfurt|fra=Europe/Berlin', 'Munich|muc=Europe/Berlin', 'Hamburg=Europe/Berlin', 'Cologne=Europe/Berlin',
    'Amsterdam|ams|netherlands|holland=Europe/Amsterdam', 'Rotterdam=Europe/Amsterdam', 'Brussels|bru|belgium=Europe/Brussels',
    'Zurich|zrh|switzerland=Europe/Zurich', 'Geneva|gva=Europe/Zurich', 'Vienna|vie|austria=Europe/Vienna',
    'Rome|fco|italy=Europe/Rome', 'Milan|mxp=Europe/Rome', 'Venice=Europe/Rome', 'Florence=Europe/Rome', 'Naples=Europe/Rome',
    'Madrid|mad|spain=Europe/Madrid', 'Barcelona|bcn=Europe/Madrid', 'Seville=Europe/Madrid', 'Valencia=Europe/Madrid',
    'Copenhagen|cph|denmark=Europe/Copenhagen', 'Stockholm|arn|sweden=Europe/Stockholm', 'Oslo|osl|norway=Europe/Oslo', 'Helsinki|hel|finland=Europe/Helsinki',
    'Warsaw|waw|poland=Europe/Warsaw', 'Krakow=Europe/Warsaw', 'Prague|prg|czechia|czech republic=Europe/Prague', 'Budapest|bud|hungary=Europe/Budapest',
    'Athens|ath|greece|eet|eest=Europe/Athens', 'Istanbul|ist airport|turkey|turkiye=Europe/Istanbul', 'Ankara=Europe/Istanbul',
    'Kyiv|kiev|ukraine=Europe/Kyiv', 'Moscow|svo|russia|msk=Europe/Moscow', 'St Petersburg|saint petersburg=Europe/Moscow',
    'Bucharest|romania=Europe/Bucharest', 'Sofia|bulgaria=Europe/Sofia', 'Belgrade|serbia=Europe/Belgrade', 'Zagreb|croatia=Europe/Zagreb', 'Riga|latvia=Europe/Riga',
    'Tallinn|estonia=Europe/Tallinn', 'Vilnius|lithuania=Europe/Vilnius', 'Luxembourg=Europe/Luxembourg', 'Monaco=Europe/Monaco', 'Malta|valletta=Europe/Malta',
    // Africa
    'Cairo|cai|egypt=Africa/Cairo', 'Johannesburg|jnb|south africa|sast=Africa/Johannesburg', 'Cape Town|cpt=Africa/Johannesburg',
    'Nairobi|nbo|kenya=Africa/Nairobi', 'Lagos|los|nigeria=Africa/Lagos', 'Accra|ghana=Africa/Accra', 'Casablanca|morocco=Africa/Casablanca',
    'Addis Ababa|ethiopia=Africa/Addis_Ababa', 'Mauritius=Indian/Mauritius',
    // Americas
    'New York|nyc|ny|jfk|ewr|lga|manhattan|brooklyn|est|edt|eastern|et=America/New_York',
    'Boston|bos=America/New_York', 'Washington DC|washington|dc|iad|dca=America/New_York', 'Philadelphia|phl=America/New_York',
    'Miami|mia=America/New_York', 'Atlanta|atl=America/New_York', 'Orlando|mco=America/New_York', 'Charlotte=America/New_York', 'Pittsburgh=America/New_York',
    'Chicago|ord|cst|cdt|central|ct=America/Chicago', 'Dallas|dfw=America/Chicago', 'Houston|iah=America/Chicago', 'Austin|aus=America/Chicago',
    'Minneapolis=America/Chicago', 'New Orleans|msy=America/Chicago', 'Nashville=America/Chicago', 'St Louis=America/Chicago', 'Kansas City=America/Chicago',
    'Denver|den|mst|mdt|mountain|mt=America/Denver', 'Salt Lake City|slc=America/Denver', 'Phoenix|phx|arizona=America/Phoenix',
    'Los Angeles|la|lax|pst|pdt|pacific|pt|california=America/Los_Angeles', 'San Francisco|sf|sfo|bay area=America/Los_Angeles',
    'San Jose|silicon valley=America/Los_Angeles', 'San Diego=America/Los_Angeles', 'Seattle|sea=America/Los_Angeles',
    'Portland=America/Los_Angeles', 'Las Vegas|las|vegas=America/Los_Angeles',
    'Honolulu|hnl|hawaii|hst=Pacific/Honolulu', 'Anchorage|alaska|akst|akdt=America/Anchorage',
    'Toronto|yyz=America/Toronto', 'Ottawa=America/Toronto', 'Montreal|yul=America/Toronto', 'Quebec City=America/Toronto',
    'Vancouver|yvr=America/Vancouver', 'Calgary|yyc=America/Edmonton', 'Edmonton=America/Edmonton', 'Winnipeg=America/Winnipeg', 'Halifax=America/Halifax',
    'Mexico City|cdmx|mex|mexico=America/Mexico_City', 'Cancun=America/Cancun', 'Panama=America/Panama', 'Havana|cuba=America/Havana',
    'Sao Paulo|gru|brazil=America/Sao_Paulo', 'Rio de Janeiro|rio|gig=America/Sao_Paulo', 'Buenos Aires|eze|argentina=America/Argentina/Buenos_Aires',
    'Santiago|scl|chile=America/Santiago', 'Lima|peru=America/Lima', 'Bogota|colombia=America/Bogota', 'Caracas|venezuela=America/Caracas',
    // UTC
    'UTC|gmt|z|zulu|utc+0|gmt+0=UTC'
  ];

  // Old zone names some browsers still report, and the names people know.
  var RENAMED = {
    'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Rangoon': 'Asia/Yangon', 'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires'
  };

  function norm(s) {
    return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[._/,'’()-]+/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/^(saint|st) /, 'st ');
  }

  var index = Object.create(null);   // normalised name -> place
  var list = [];                     // places for search and the city picker
  function add(key, place) { key = norm(key); if (key && !index[key]) index[key] = place; }

  CITIES.forEach(function (line) {
    var parts = line.split('=');
    var names = parts[0].split('|');
    var place = { name: names[0], zone: parts[1] };
    list.push(place);
    names.forEach(function (n) { add(n, place); });
  });

  // Every zone the runtime knows, by its last part (Europe/Oslo -> Oslo).
  var zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) { zones = []; }
  zones.forEach(function (z) {
    var zone = RENAMED[z] || z;
    if (!/\//.test(zone) || /^Etc\//.test(zone)) return;
    var city = zone.split('/').pop().replace(/_/g, ' ');
    if (index[norm(city)]) return;
    var place = { name: city, zone: zone };
    list.push(place);
    add(city, place);
  });
  list.sort(function (a, b) { return a.name.localeCompare(b.name); });

  // A place for a typed name, or null. Accepts a full IANA name too.
  function lookup(text) {
    var key = norm(text).replace(/^the /, '').replace(/ time$/, '');
    if (!key) return null;
    if (index[key]) return index[key];
    if (/^[a-z]+(\/[a-z_]+)+$/i.test(String(text).trim())) {
      var z = String(text).trim();
      try { new Intl.DateTimeFormat('en', { timeZone: z }); return { name: z.split('/').pop().replace(/_/g, ' '), zone: z }; }
      catch (e) { return null; }
    }
    // UTC+5, GMT-3:30
    var m = /^(?:utc|gmt) ?([+-]) ?(\d{1,2})(?::?(\d{2}))?$/.exec(key.replace(/ (?=\d)/, ''));
    if (m) {
      var mins = (+m[2] * 60 + +(m[3] || 0)) * (m[1] === '-' ? -1 : 1);
      if (Math.abs(mins) <= 14 * 60) return { name: 'UTC' + m[1] + m[2] + (m[3] ? ':' + m[3] : ''), zone: 'UTC', fixed: mins };
    }
    return null;
  }

  // Places whose name starts with (then contains) the text, for the city picker.
  function search(text, max) {
    var key = norm(text);
    if (!key) return [];
    var seen = new Set(), starts = [], has = [];
    Object.keys(index).forEach(function (k) {
      var p = index[k];
      if (seen.has(p)) return;
      if (k.indexOf(key) === 0) { seen.add(p); starts.push(p); }
    });
    Object.keys(index).forEach(function (k) {
      var p = index[k];
      if (seen.has(p)) return;
      if (k.indexOf(' ' + key) > 0) { seen.add(p); has.push(p); }
    });
    var byLen = function (a, b) { return a.name.length - b.name.length || a.name.localeCompare(b.name); };
    return starts.sort(byLen).concat(has.sort(byLen)).slice(0, max || 8);
  }

  return { lookup: lookup, search: search, list: list, norm: norm };
});
