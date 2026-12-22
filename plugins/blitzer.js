// blitzer.de for Monav — fixed and mobile speed cameras, police reports and the stretches
// on which mobile cameras were reported. With an app key the cameras come from the backend of the
// Blitzer.de PRO app (gRPC), without one, or when that fails, from the web map at www.blitzer.de/karte.
//
// Unofficial: it reads the same endpoints as the app and the web map. For private use only.
// The PRO backend needs `bodyBase64` in Monav's fetch: protobuf is binary, a text body breaks it.
// Until 1.2 this read cdn2.atudo.net/api/4.0 (pois.php, polylines.php); the map was rebuilt in
// December 2026 and that host no longer answers.

const BASE = "https://www.blitzer.de/karte/api";
// Cameras only: fixed installations, semi-stationary trailers, mobile controls — and the end of a
// tailback as a warning. 21–29 are roadworks and hazards (no cameras), left out.
const TYPES = "101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,117,ts,0,1,2,3,4,5,6,20";
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  "Referer": "https://www.blitzer.de/karte/",
  "Accept": "application/json",
};

// blitzer.de type codes as map.blitzer.de itself names and groups them (`type_arr` and the
// `txt_type_*` labels of its web map). 101–117 are fixed installations, `ts` semi-stationary
// trailers (the new map sends them as type 7 with `info.partly_fixed`), 0–6 mobile controls
// reported by drivers; 20 is the end of a tailback. Everything else
// (22/26 roadworks, 21/23/24/25/29 accidents, obstacles, ice, poor view, broken-down cars) is no
// camera — version 1.1 took 26 (permanent roadworks) for mobile cameras.
const KINDS = {
  "7": "fixedSpeed" /* semi-stationary trailer */, "101": "distanceCheck", "102": "other" /* dummy */, "103": "other" /* access */, "104": "other" /* lane */,
  "105": "other" /* entrance */, "106": "trafficLight" /* pedestrian crossing */, "107": "fixedSpeed",
  "108": "weightCheck", "109": "heightCheck", "110": "trafficLight" /* red light and speed */,
  "111": "trafficLight", "112": "sectionControl", "113": "sectionControl", "114": "fixedSpeed" /* tunnel */,
  "115": "overtakingBan", "117": "policeReport" /* stationary police check */, "ts": "fixedSpeed",
  "0": "other", "1": "mobileSpeed", "2": "trafficLight", "3": "weightCheck", "4": "policeReport",
  "5": "policeReport" /* alcohol */, "6": "distanceCheck",
  "20": "congestionWarning",
};
const ENFORCEMENT = ["fixedSpeed", "mobileSpeed", "trafficLight", "sectionControl", "distanceCheck", "other"];

function kind(type) {
  return KINDS[type] || null;
}

function trailer(poi) {
  return String(poi.type) === "ts" || String(poi.type) === "7" || object(poi.info).partly_fixed === 1;
}

// Roughly 7 × 7 km around the car: south, west, north, east.
function box(position) {
  const dLat = 0.032, dLon = 0.05;
  return [position.latitude - dLat, position.longitude - dLon, position.latitude + dLat, position.longitude + dLon]
    .map(value => value.toFixed(6)).join(",");
}

function number(value) {
  const n = typeof value === "string" ? parseFloat(value) : value;
  return typeof n === "number" && isFinite(n) ? n : null;
}

// The PHP backend sends `[]` where an object is empty.
function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function get(path, position) {
  const url = `${BASE}/${path}?type=${TYPES}&box=${box(position)}&z=15`;
  const response = await fetch(url, { headers: HEADERS });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// ---- Blitzer.de PRO: BlitzerdeBff/Update, protobuf in gRPC frames, written out by hand ----

const PRO = "https://blitzerde-bff.atudo.org/graphmasters.bff.blitzerde.v1.BlitzerdeBff/Update";
// FilterOptions.Features: fixed, red light + speed, red light, section control, distance,
// mobile, semi-stationary, mobile distance, mobile red light.
const FEATURES = [6, 7, 8, 9, 10, 17, 18, 19, 20];
// Field numbers of the `type` oneof in Warning. The backend sends more than was asked for
// (tunnel entries): what is not listed is dropped.
const PRO_KINDS = {
  6: "fixedSpeed", 7: "trafficLight" /* red light and speed */, 8: "trafficLight", 9: "sectionControl",
  10: "distanceCheck", 17: "mobileSpeed", 18: "fixedSpeed" /* semi-stationary trailer */,
  19: "distanceCheck", 20: "trafficLight", 30: "sectionControl" /* start */,
};
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = bytes[i] << 16 | (bytes[i + 1] || 0) << 8 | (bytes[i + 2] || 0);
    out += BASE64[n >> 18] + BASE64[n >> 12 & 63]
      + (i + 1 < bytes.length ? BASE64[n >> 6 & 63] : "=") + (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

function fromBase64(text) {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = new Uint8Array(clean.length * 3 >> 2);
  for (let i = 0, at = 0, bits = 0, held = 0; i < clean.length; i++) {
    bits = (bits << 6 | BASE64.indexOf(clean[i])) & 0xffffff;
    held += 6;
    if (held >= 8) { held -= 8; bytes[at++] = bits >> held & 255; }
  }
  return bytes;
}

// Writing: a message is an array of bytes.
function varint(n) {
  const out = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push(n % 128 | 128);
  return [...out, n];
}
const int = (field, n) => [...varint(field * 8), ...varint(n)];
const bytes = (field, data) => [...varint(field * 8 + 2), ...varint(data.length), ...data];
const string = (field, text) => bytes(field, Array.from(unescape(encodeURIComponent(text)), c => c.charCodeAt(0)));
const double = (field, n) => [...varint(field * 8 + 1), ...new Uint8Array(new Float64Array([n]).buffer)];
const frame = message => [0, message.length >>> 24, message.length >> 16 & 255, message.length >> 8 & 255, message.length & 255, ...message];

// Reading: field number → values. Nested messages stay bytes until they are read themselves.
function read(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const fields = {};
  let at = 0;
  const next = () => {
    let n = 0, factor = 1, byte;
    do {
      if (at >= data.length) throw new Error("PRO: truncated answer");
      byte = data[at++]; n += (byte & 127) * factor; factor *= 128;
    } while (byte > 127);
    return n;
  };
  while (at < data.length) {
    const tag = next(), wire = tag % 8;
    let value;
    if (wire === 0) value = next();
    else if (wire === 1) { value = view.getFloat64(at, true); at += 8; }
    else if (wire === 2) { const length = next(); value = data.subarray(at, at += length); }
    else if (wire === 5) at += 4;
    else throw new Error(`PRO: wire type ${wire}`);
    (fields[Math.floor(tag / 8)] ??= []).push(value);
  }
  return fields;
}
const sub = (fields, field) => fields[field] ? read(fields[field][0]) : {};
function text(fields, field) {
  let out = "";
  for (const byte of fields[field]?.[0] || []) out += String.fromCharCode(byte);
  return decodeURIComponent(escape(out));
}

function identity(name) {
  const id = Monav.storage.get(name) || Monav.uuid();
  Monav.storage.set(name, id);
  return id;
}

// The backend answers only while the request is still open, and fetch sends it in one go. So a
// second message of nothing but padding (an unknown field) follows: with more than the 64 KB of
// the HTTP/2 window, the end of the request has to wait until the first message is being answered.
function updateRequest(position, key) {
  const location = bytes(1, [...bytes(1, [...double(1, position.latitude), ...double(2, position.longitude)]), ...bytes(5, double(1, 5))]);
  const app = [
    ...string(1, identity("session")), ...string(2, identity("instance")), ...string(3, "4.6.101"),
    ...string(4, "de.blitzer.plus"), ...int(5, 724), ...int(6, 1) /* Android */, ...string(16, "de-DE"),
  ];
  const message = [
    ...location, ...bytes(5, bytes(1, FEATURES)), ...string(8, key), ...bytes(11, app),
    ...bytes(13, [...string(1, "16"), ...string(2, "Monav")]),
  ];
  return toBase64([...frame(message), ...frame(bytes(15, new Array(80000).fill(32)))]);
}

async function proWarnings(position, key) {
  const response = await fetch(PRO, {
    method: "POST", headers: { "Content-Type": "application/grpc" },
    bodyBase64: updateRequest(position, key), binary: true,
  });
  if (!response.ok) throw new Error(`PRO: HTTP ${response.status}`);
  const data = fromBase64(response.base64 || "");
  const warnings = new Map();
  for (let at = 0; at + 5 <= data.length;) {
    const length = (data[at + 1] << 24 | data[at + 2] << 16 | data[at + 3] << 8 | data[at + 4]) >>> 0;
    if (data[at] || at + 5 + length > data.length) throw new Error("PRO: broken answer");
    for (const raw of read(data.subarray(at + 5, at += 5 + length))[3] || []) {
      const warning = read(raw), id = text(warning, 1);
      if (warning[2]?.[0] === 2 /* removed */) warnings.delete(id); else warnings.set(id, warning);
    }
  }
  return warnings;
}

function proCamera([id, warning]) {
  const field = Object.keys(PRO_KINDS).find(field => warning[field]);
  if (!field) return null;
  const camera = sub(warning, field), place = sub(camera, 1), metadata = sub(warning, 32);
  const vmax = Math.round((sub(camera, 2)[1]?.[0] || 0) * 3.6);
  return {
    // Fixed cameras have the number they have on the web map: the id stays the same in both.
    id: id.replace(/^fixed\.blitzer\.de#/, ""),
    latitude: place[1]?.[0], longitude: place[2]?.[0],
    kind: PRO_KINDS[field],
    vmax: vmax > 0 ? vmax : null,
    street: text(metadata, 1), city: text(metadata, 2),
    note: field === "18" ? "Teilstationär" : "",
  };
}

async function proCameras(position, key) {
  // The descriptions, and with them the direction, are only on the web map.
  const described = get("markers", position)
    .then(pois => new Map((pois.pois || []).map(poi => [String(poi.id), object(poi.info).desc])))
    .catch(error => { console.warn("descriptions:", String(error)); return new Map(); });
  let warnings = await proWarnings(position, key);
  // Empty also when the request ended too early: once more, then the web map.
  if (!warnings.size) warnings = await proWarnings(position, key);
  if (!warnings.size) throw new Error("PRO: no data (does this Monav know bodyBase64?)");
  const notes = await described;
  // The answer reaches some 20 km: the same box as on the web map stays.
  const [south, west, north, east] = box(position).split(",").map(Number);
  return [...warnings].map(proCamera)
    .filter(c => c && c.latitude >= south && c.latitude <= north && c.longitude >= west && c.longitude <= east)
    .map(c => ({ ...c, note: notes.get(c.id) || c.note }));
}

Monav.register({
  id: "de.blitzer.map",
  name: "blitzer.de",
  version: "1.4",
  author: "Monav",
  description: "Blitzer, Polizeikontrollen und gemeldete Messstrecken von blitzer.de. Inoffiziell, nur für den privaten Gebrauch.",
  provides: ["speedCameras"],
  hosts: ["blitzerde-bff.atudo.org", "www.blitzer.de"],
  settings: [
    { key: "appKey", label: "Blitzer.de-PRO-Schlüssel", secret: true, placeholder: "leer = Daten der Webkarte" },
  ],

  async speedCameras({ position }) {
    const key = (Monav.setting("appKey") || "").trim();
    if (key) {
      try {
        const late = Monav.sleep(10000).then(() => { throw new Error("PRO: no answer in 10 s"); });
        return { cameras: await Promise.race([proCameras(position, key), late]) };
      } catch (error) {
        console.warn("web map instead:", String(error));
      }
    } else {
      console.log("Kein Blitzer.de-PRO-Schlüssel eingetragen: Daten der Webkarte");
    }

    const [pois, polys] = await Promise.all([
      get("markers", position),
      // The stretches are decoration: without them the cameras still come.
      get("lines", position).catch(error => { console.warn("stretches:", String(error)); return null; }),
    ]);

    const cameras = (pois.pois || [])
      // Only what is known: anything else the server adds (roadworks, hazards) is no camera.
      .filter(poi => kind(String(poi.type)) && number(poi.lat))
      .map(poi => {
        const address = object(poi.address);
        const vmax = number(poi.vmax);
        const semi = trailer(poi);
        return {
          id: String(poi.id ?? poi.backend ?? `${poi.lat},${poi.lng}`),
          latitude: number(poi.lat), longitude: number(poi.lng),
          kind: semi && kind(String(poi.type)) === "mobileSpeed" ? "fixedSpeed" : kind(String(poi.type)),
          vmax: vmax && vmax > 0 ? vmax : null,
          street: address.street || "", city: address.city || "",
          note: object(poi.info).desc || (semi ? "Teilstationär" : ""),
        };
      });

    // Also hundreds of road closures come back: only stretches of reported cameras stay.
    const zones = polys && (polys.polys || [])
      .filter(poly => poly.type !== "closure" && poly.polyline && ENFORCEMENT.includes(kind(String(poly.type))))
      .map(poly => ({
        id: String(poly.id ?? poly.polyline),
        kind: kind(String(poly.type)),
        polyline: poly.polyline,
        lengthKm: number(object(poly.info).length),
      }));

    return { cameras, zones };
  },
});
