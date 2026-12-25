// GEVAS traffic lights for Monav — the forecasts of the TrafficPilot app (Düsseldorf and
// other cities with GEVAS signal controllers).
//
// Unofficial: it talks to TrafficPilot's backend the way the app does, with the app's key.
// For private use only; GEVAS has not agreed to this.
//
// Flow: the server-selection endpoint maps a position to the city server; `v18` turns the
// last three GPS points into the signal groups ahead; `v18/predForSg` refreshes the forecasts
// of groups already known.

// TrafficPilot's own key and how the app introduces itself: the settings' defaults, and what
// counts when they are empty (Monav before 1.0 build 16 knows no defaults).
const DEFAULT_KEY = "ac687a68ea";
const DEFAULT_USER_AGENT = "TrafficPilot/3.0.37 (de.gevas.noserv.trafficpilot; build:237; iOS 26.1.0) Alamofire/5.6.4";
const SELECTION = "https://gruenzeit.gevas.eu/ssp-apha/rest/serverselection/v11/query";
const FALLBACK = "https://prognose.gevas.eu/duesseldorf/ssp-apha/rest/position";
function setting(key, fallback) {
  return (Monav.setting(key) || "").trim() || fallback;
}

function headers() {
  return {
    "User-Agent": setting("userAgent", DEFAULT_USER_AGENT),
    "Accept-Language": "de-DE;q=1.0, en-US;q=0.9",
    "Accept": "*/*",
  };
}

const TURNS = {
  LEFT: "left", LEFTISH: "slightLeft", AHEAD: "straight",
  RIGHTISH: "slightRight", RIGHT: "right", U_TURN: "uTurn",
};

// The city server, kept for five minutes or 15 km.
let cachedServer = null;

function deviceId() {
  let id = Monav.storage.get("uuid");
  if (!id) {
    id = Monav.uuid();
    Monav.storage.set("uuid", id);
  }
  return id;
}

// Server clock minus ours, as the TrafficPilot app works it out: from the server's receive and
// send times against ours, averaged over the last 30 answers. Forecast start times are the
// server's; this puts them on the phone's clock.
const offsets = [];
let clockOffset = 0;

function measureClock(answer, sent, received) {
  const serverReceived = number(answer && answer.utcTimeReceived);
  const serverSent = number(answer && answer.utcTime);
  if (serverReceived == null || serverSent == null) return;
  // Half the network time each way: ((server in - us out) - (us in - server out)) / 2.
  offsets.push(((serverReceived - sent) - (received - serverSent)) / 2);
  while (offsets.length > 30) offsets.shift();
  clockOffset = offsets.reduce((sum, value) => sum + value, 0) / offsets.length;
}

async function post(url, body) {
  const sent = Date.now();
  const response = await fetch(url, { method: "POST", headers: headers(), json: body });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.text.slice(0, 160)}`);
  return { response, sent, received: Date.now() };
}

// The answer as JSON, with the clock measured on the way.
async function ask(url, body) {
  const { response, sent, received } = await post(url, body);
  const answer = response.json();
  measureClock(answer, sent, received);
  return answer;
}

function key() {
  return setting("apiKey", DEFAULT_KEY);
}

async function server(point) {
  if (cachedServer && cachedServer.expires > Date.now()
      && Monav.distance(cachedServer.center, point) <= 15000) {
    return cachedServer.url;
  }
  let url;
  try {
    const { response } = await post(SELECTION, {
      key: key(), distance: 0, heading: point.heading, utcTime: Date.now(),
      longitude: point.longitude, altitude: 40, speed: point.speed, latitude: point.latitude,
    });
    // e.g. "https://prognose.gevas.eu/duesseldorf/ssp-apha/rest/position;1"
    const base = response.text.trim().replace(/^"|"$/g, "").split(";")[0];
    url = base.startsWith("http") ? base : null;
  } catch (error) {
    // Selection down: the Düsseldorf server is what the Nav web project always used.
    console.warn("server selection failed:", String(error));
    url = FALLBACK;
  }
  cachedServer = { url, center: point, expires: Date.now() + 300000 };
  return url;
}

// As the TrafficPilot APK sends them: newest first, `distance` the gap to the next older point.
function records(track) {
  const newestFirst = track.slice(-3).reverse();
  return newestFirst.map((point, index) => {
    const older = newestFirst[index + 1];
    const gap = older ? Monav.distance(point, older) : 0;
    return {
      longitude: point.longitude, latitude: point.latitude, altitude: 40,
      speed: Math.round(point.speed * 1000) / 1000, heading: point.heading,
      utcTime: Math.round(point.time), distance: Math.round(gap * 1000) / 1000,
    };
  });
}

function number(value) {
  const n = typeof value === "string" ? parseFloat(value) : value;
  return typeof n === "number" && isFinite(n) ? n : null;
}

// "0:0;18:0.019;26:0.979" → [[0, 0], [18, 0.019], [26, 0.979]]
function forecast(text) {
  if (!text) return null;
  const pairs = text.split(";").map(pair => pair.split(":").map(Number))
    .filter(pair => pair.length === 2 && pair.every(isFinite));
  return pairs.length ? pairs : null;
}

function signal(group) {
  if (group.sgUid == null) return null;
  // Level is the stop line's place on the way ahead: 0 the next one, 1 the one after it as far
  // as the server can tell — straight on (tried against OpenStreetMap, 2026-11-26).
  // operatesOnRequest is a set of bits; the APK takes the lowest two, 1 and 3 meaning "green
  // only when requested".
  const request = (number(group.operatesOnRequest) || 0) & 3;
  const start = number(group.startTime);
  return {
    id: String(group.sgUid),
    name: group.sgName || "",
    intersection: group.tlName || "",
    distance: number(group.distance),
    level: number(group.level) || 0,
    onRequest: request === 1 || request === 3,
    turns: (group.turns || []).map(code => TURNS[code]).filter(Boolean),
    forecast: forecast(group.prediction),
    // The last sample holds until here: seconds after start, often minutes past it.
    duration: number(group.predictionDuration) || null,
    start: start ? start - clockOffset : Date.now(),
  };
}

Monav.register({
  id: "de.gevas.trafficpilot",
  name: "GEVAS Ampeln",
  version: "1.3",
  author: "Monav",
  description: "Ampelprognosen von GEVAS / TrafficPilot – Düsseldorf und weitere Städte. Inoffiziell, nur für den privaten Gebrauch.",
  provides: ["trafficLights"],
  hosts: ["gruenzeit.gevas.eu", "prognose.gevas.eu"],
  settings: [
    { key: "apiKey", label: "API-Schlüssel", default: DEFAULT_KEY },
    { key: "userAgent", label: "User-Agent", default: DEFAULT_USER_AGENT },
  ],

  async trafficLights({ track }) {
    if (track.length < 3) return null;
    const newest = track[track.length - 1];
    const base = await server(newest);
    if (!base) return null;
    const now = Date.now();
    const answer = await ask(`${base}/v18`, {
      utcTime: String(now), lsastate: 0, gpsRecords: records(track),
      uuid: deviceId(), key: key(), value: 0,
    });
    const limit = number(answer.speedlimit);
    return {
      speedLimitKmh: limit && limit > 0 ? Math.round(limit * 3.6) : null,
      signals: (answer.predictionSignalgroups || []).map(signal).filter(Boolean),
    };
  },

  async forecasts({ ids, position }) {
    const base = await server(position);
    if (!base || !ids.length) return [];
    const groups = [];
    // The server takes at most 50 ids per call.
    for (let start = 0; start < ids.length; start += 50) {
      const answer = await ask(`${base}/v18/predForSg`, {
        sgUids: ids.slice(start, start + 50), uuid: deviceId(), key: key(),
        utcTime: String(Date.now()), lsastate: 0, value: 0,
      });
      groups.push(...(answer.predictionSignalgroups || []));
    }
    return groups.map(signal).filter(Boolean);
  },
});
