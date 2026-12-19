// Pengaturan dan cache jadwal, disimpan di localStorage (dipakai bersama oleh kedua jendela).
import { monthsNeeded } from "./schedule.js";

const API = "https://api.myquran.com/v3/sholat";
const SETTINGS_KEY = "island.settings.v1";

export const DEFAULTS = {
  kabkotaId: "82aa4b0af34c2313a562076992e50aa3",
  kabkotaName: "KOTA TANGERANG SELATAN",
  locationMode: "auto",       // "auto" | "manual"
  followMove: true,           // cek lokasi tiap aplikasi mulai
  lastDetect: null,           // { at, source, id, lokasi }
  pendingLocation: null,      // { id, lokasi } bila terdeteksi kota lain, menunggu konfirmasi
  leadMinutes: 10,
  notify: true,
  azan: true,
  azanFor: { subuh: false, dzuhur: true, ashar: true, maghrib: true, isya: true },
  volume: 60,
  position: "center",
  alwaysOnTop: true,
  animation: true,            // lama; diganti "motion"
  motion: "system",           // "system" (ikuti Windows) | "on" | "off"
  autostart: true,
};

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    // Pengaturan lama "animation: false" berarti animasi dimatikan.
    const motion = raw.motion || (raw.animation === false ? "off" : DEFAULTS.motion);
    return { ...DEFAULTS, ...raw, motion, azanFor: { ...DEFAULTS.azanFor, ...(raw.azanFor || {}) } };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch (e) {
    console.warn("Pengaturan gagal disimpan", e);
  }
}

/** fetch milik plugin HTTP Tauri (tanpa batasan CORS), dengan cadangan fetch biasa. */
function httpFetch(url) {
  const f = window.__TAURI__?.http?.fetch || window.fetch.bind(window);
  return f(url, { method: "GET" });
}

async function getJson(url) {
  const res = await httpFetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (!body.status) throw new Error(body.message || "Respons API tidak valid");
  return body.data;
}

// ---------- Deteksi lokasi ----------

/** fetch biasa dulu (header browser lengkap), lalu fetch plugin HTTP bila diblokir CORS. */
async function anyFetchJson(url) {
  try {
    const r = await window.fetch(url);
    if (r.ok) return await r.json();
  } catch { /* lanjut ke plugin */ }
  const f = window.__TAURI__?.http?.fetch;
  if (!f) throw new Error("fetch gagal");
  const r = await f(url, { method: "GET" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function fromWindows(timeout = 8000) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("tidak tersedia"));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, source: "Lokasi Windows" }),
      (e) => reject(e),
      { timeout, maximumAge: 10 * 60 * 1000, enableHighAccuracy: false }
    );
  });
}

async function fromIp() {
  const j = await anyFetchJson("https://ipwho.is/");
  if (!j.success || typeof j.latitude !== "number") throw new Error("lokasi IP gagal");
  return { lat: j.latitude, lon: j.longitude, source: "Perkiraan dari jaringan internet" };
}

const clean = (s) => String(s || "")
  .replace(/^(kabupaten|kab\.?|kota|regency of|city of)\s+/i, "")
  .replace(/\s+(regency|city)$/i, "")
  .trim();
const norm = (s) => clean(s).toLowerCase().replace(/[^a-z]/g, "");

/**
 * Ubah alamat OpenStreetMap menjadi tebakan {nama, jenis}.
 * Contoh nyata: city "Tangerang Selatan" → KOTA; county "Kabupaten Tangerang" → KAB.;
 * Jakarta: city "Daerah Khusus Ibukota Jakarta" + city_district "Jakarta Selatan" → KOTA JAKARTA SELATAN.
 */
export function guessFromAddress(a) {
  if (!a) return [];
  const out = [];
  if (/jakarta/i.test(a.city || "") && a.city_district) out.push({ name: clean(a.city_district), type: "KOTA" });
  if (a.city && !/daerah khusus/i.test(a.city)) out.push({ name: clean(a.city), type: "KOTA" });
  if (a.county) out.push({ name: clean(a.county), type: "KAB." });
  if (a.state_district) out.push({ name: clean(a.state_district), type: /kota/i.test(a.state_district) ? "KOTA" : "KAB." });
  return out.filter((g) => g.name);
}

/** Pilih hasil myQuran yang paling cocok dengan tebakan. */
export function pickKabkota(rows, guess) {
  const target = norm(guess.name);
  let best = null;
  let bestScore = 0;
  for (const r of rows || []) {
    const isKota = /^KOTA\b/i.test(r.lokasi);
    const typeOk = (guess.type === "KOTA") === isKota;
    const n = norm(r.lokasi);
    const score = (n === target ? 4 : n.includes(target) || target.includes(n) ? 2 : 0) + (typeOk ? 1 : 0);
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return bestScore >= 2 ? best : null;
}

/**
 * Deteksi kab/kota: lokasi Windows bila diizinkan, selain itu perkiraan dari IP.
 * Koordinat dikirim ke OpenStreetMap (Nominatim) untuk diubah menjadi nama wilayah.
 */
export async function detectLocation() {
  let pos;
  try { pos = await fromWindows(); } catch { pos = await fromIp(); }
  const geo = await anyFetchJson(
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=id&lat=${pos.lat.toFixed(4)}&lon=${pos.lon.toFixed(4)}`
  );
  for (const g of guessFromAddress(geo.address)) {
    const rows = await searchKabkota(g.name);
    const hit = pickKabkota(rows, g);
    if (hit) return { id: hit.id, lokasi: hit.lokasi, source: pos.source, at: Date.now() };
  }
  throw new Error("Wilayah tidak ditemukan di daftar Kemenag");
}

export async function searchKabkota(keyword) {
  const q = encodeURIComponent(keyword.trim());
  if (!q) return [];
  return getJson(`${API}/kabkota/cari/${q}`);
}

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Jakarta";
const cacheKey = (id, month) => `island.jadwal.${id}.${month}`;

export function cachedMonth(id, month) {
  try {
    return JSON.parse(localStorage.getItem(cacheKey(id, month)) || "null");
  } catch {
    return null;
  }
}

export async function fetchMonth(id, month) {
  const data = await getJson(`${API}/jadwal/${id}/${month}?tz=${encodeURIComponent(tz())}`);
  const entry = { savedAt: Date.now(), kabko: data.kabko, jadwal: data.jadwal };
  try {
    localStorage.setItem(cacheKey(id, month), JSON.stringify(entry));
  } catch (e) {
    console.warn("Cache jadwal gagal disimpan", e);
  }
  return entry;
}

/**
 * Jadwal untuk kemarin sampai besok. Memakai cache bila ada; mengambil dari API bila belum
 * atau bila `force`. Bila offline, cache lama tetap dipakai.
 */
export async function loadDays(id, now = new Date(), { force = false } = {}) {
  const days = {};
  const errors = [];
  for (const month of monthsNeeded(now)) {
    let entry = force ? null : cachedMonth(id, month);
    if (!entry) {
      try {
        entry = await fetchMonth(id, month);
      } catch (e) {
        errors.push(e);
        entry = cachedMonth(id, month);
      }
    }
    if (entry) Object.assign(days, entry.jadwal);
  }
  return { days, errors };
}
