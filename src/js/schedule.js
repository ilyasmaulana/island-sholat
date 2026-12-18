// Logika jadwal: murni (tanpa API Tauri), supaya bisa diuji dengan `npm test`.

export const PRAYERS = ["subuh", "dzuhur", "ashar", "maghrib", "isya"];

/** Berapa lama keadaan "masuk waktu" bertahan bila tidak ditutup. */
export const TIME_STATE_MS = 3 * 60 * 1000;

const pad = (n) => String(n).padStart(2, "0");

/** "2026-12-18" untuk tanggal lokal. */
export function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "2026-12" untuk tanggal lokal. */
export function ym(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** Gabungkan tanggal lokal dan "HH:MM" menjadi Date. */
export function at(dateStr, hhmm) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  return new Date(y, m - 1, d, h, min, 0, 0);
}

/** Tambah n hari ke tanggal lokal (aman untuk pergantian bulan). */
export function addDays(d, n) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  return x;
}

/**
 * Daftar kejadian sholat (kemarin, hari ini, besok) dari jadwal per tanggal.
 * `days` adalah objek { "YYYY-MM-DD": { subuh: "04:06", ... } } dari beberapa bulan sekaligus.
 */
export function eventsAround(days, now) {
  const out = [];
  for (const off of [-1, 0, 1]) {
    const key = ymd(addDays(now, off));
    const row = days[key];
    if (!row) continue;
    for (const p of PRAYERS) {
      if (row[p]) out.push({ prayer: p, time: row[p], date: key, at: at(key, row[p]) });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Hitung keadaan island saat ini.
 * Dihitung ulang dari jam setiap detik, bukan dengan mengurangi hitungan,
 * jadi tetap benar setelah laptop bangun dari sleep.
 *
 * @returns {{stage: "idle"|"near"|"time"|"nodata", current, next, msLeft}}
 */
export function computeState(days, now, { leadMinutes = 10, dismissedKey = null } = {}) {
  const events = eventsAround(days, now);
  const past = events.filter((e) => e.at <= now);
  const future = events.filter((e) => e.at > now);
  const current = past[past.length - 1] || null;
  const next = future[0] || null;

  if (!next && !current) return { stage: "nodata", current: null, next: null, msLeft: null };

  const key = (e) => (e ? `${e.date}:${e.prayer}` : null);

  if (current && now - current.at < TIME_STATE_MS && key(current) !== dismissedKey) {
    return { stage: "time", current, next, msLeft: next ? next.at - now : null, eventKey: key(current) };
  }
  if (next && next.at - now <= leadMinutes * 60 * 1000) {
    return { stage: "near", current, next, msLeft: next.at - now, eventKey: key(next) };
  }
  return { stage: "idle", current, next, msLeft: next ? next.at - now : null, eventKey: null };
}

/** "08:12" (menit:detik) untuk sisa waktu di bawah satu jam, "1 j 24 m" di atasnya. */
export function formatLeft(ms) {
  if (ms == null) return "--:--";
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} j ${m} m`;
  return `${pad(m)}:${pad(s)}`;
}

/** Berapa lama info "+m:ss" tampil di pil sesudah waktu masuk. */
export const AFTER_MS = 10 * 60 * 1000;

/** "3:20:59" bila 1 jam atau lebih, "8:12" bila kurang. */
export function formatClock(ms) {
  const total = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * Isi pil saat diam.
 * - "after": sampai 10 menit sesudah waktu masuk → nama waktu dan "+m:ss" (hijau)
 * - "soon":  dalam rentang pengingat → jam berikutnya dan "−m:ss" (emas)
 * - "normal": jam berikutnya dan "−h:mm:ss"
 */
export function pillInfo(state, now, leadMinutes = 10) {
  const cur = state.current;
  if (cur && now - cur.at < AFTER_MS) {
    return { mode: "after", prayer: cur.prayer, icon: cur.prayer, label: null, value: `+${formatClock(now - cur.at)}` };
  }
  const next = state.next;
  if (!next) return { mode: "none", icon: cur?.prayer || "isya", label: null, value: "" };
  const left = next.at - now;
  // Ikon: langit waktu yang sedang berjalan (waktu sebelum `next`).
  return {
    mode: left <= leadMinutes * 60 * 1000 ? "soon" : "normal",
    prayer: next.prayer,
    icon: cur?.prayer || null,
    label: next.time,
    value: `\u2212${formatClock(left)}`,
  };
}

/** Bulan-bulan yang dibutuhkan agar kemarin, hari ini, dan besok selalu tersedia. */
export function monthsNeeded(now) {
  return [...new Set([ym(addDays(now, -1)), ym(now), ym(addDays(now, 1))])];
}
