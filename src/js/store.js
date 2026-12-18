// Pengaturan dan cache jadwal, disimpan di localStorage (dipakai bersama oleh kedua jendela).
import { monthsNeeded } from "./schedule.js";

const API = "https://api.myquran.com/v3/sholat";
const SETTINGS_KEY = "island.settings.v1";

export const DEFAULTS = {
  kabkotaId: "82aa4b0af34c2313a562076992e50aa3",
  kabkotaName: "KOTA TANGERANG SELATAN",
  leadMinutes: 10,
  notify: true,
  azan: true,
  azanFor: { subuh: false, dzuhur: true, ashar: true, maghrib: true, isya: true },
  volume: 60,
  position: "center",
  alwaysOnTop: true,
  animation: true,
  autostart: true,
};

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return { ...DEFAULTS, ...raw, azanFor: { ...DEFAULTS.azanFor, ...(raw.azanFor || {}) } };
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
