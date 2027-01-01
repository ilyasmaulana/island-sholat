// "Tanya Claude": menyusun daftar task menjadi prompt, lalu membukanya di claude.ai.
// Tidak ada API key dan tidak ada biaya: prompt disalin ke clipboard dan dikirim lewat link.
// Logika murni (tanpa API Tauri atau DOM), dipakai bersama oleh laptop dan HP.

import { PRAYERS, ymd, addDays, computeState } from "./schedule.js";
import { BLOCKS, blockName, prayerName, priorityName, currentBlock, tasksIn, overdue, cleanPriority } from "./tasks.js";

const HHMM = /^\d{2}:\d{2}$/;
/** Batas panjang link. Prompt yang lebih panjang tetap disalin, tapi tidak ikut di link. */
export const MAX_URL = 7000;

const longDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const clock = (now) => `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

function line(t, withDate = false) {
  const p = cleanPriority(t.priority);
  const tags = [p ? `prioritas ${priorityName(p).toLowerCase()}` : null, withDate ? `dari ${t.date}, ${blockName(t.block).toLowerCase()}` : null].filter(Boolean);
  return `- [${t.done ? "x" : " "}] ${t.text.replace(/\s+/g, " ").trim()}${tags.length ? ` (${tags.join("; ")})` : ""}`;
}

function times(row) {
  if (!row) return null;
  const parts = PRAYERS.filter((p) => HHMM.test(row[p] || "")).map((p) => `${prayerName(p)} ${row[p]}`);
  return parts.length ? parts.join(", ") : null;
}

function dayBlock(tasks, date, { skipEmpty = true } = {}) {
  const out = [];
  for (const b of BLOCKS) {
    const list = tasksIn(tasks, date, b);
    if (!list.length && skipEmpty) continue;
    out.push(`${blockName(b)}:`, ...(list.length ? list.map((t) => line(t)) : ["- (kosong)"]));
  }
  return out;
}

/**
 * Prompt untuk claude.ai: waktu sekarang, jadwal sholat, task hari ini, yang tertinggal, dan besok.
 * @param {{tasks: object[], days?: object, now?: Date, place?: string}} input
 */
export function buildPrompt({ tasks, days = {}, now = new Date(), place = "" }) {
  const today = ymd(now);
  const tomorrow = ymd(addDays(now, 1));
  const cur = currentBlock(computeState(days, now));
  const late = overdue(tasks, today);
  const todayLines = dayBlock(tasks, today);
  const tomorrowLines = dayBlock(tasks, tomorrow);

  const L = [
    "Saya memakai aplikasi to-do yang mengelompokkan task per waktu sholat (misalnya \"Setelah Dzuhur\" = sejak Dzuhur sampai Ashar). Bantu saya memutuskan apa yang dikerjakan dulu.",
    "",
    `Sekarang: ${longDate(today)}, pukul ${clock(now)}${cur ? `, sedang di blok ${blockName(cur.block).toLowerCase()}` : ""}.`,
  ];
  const t = times(days[today]);
  if (t) L.push(`Jadwal sholat hari ini${place ? ` (${place})` : ""}: ${t}.`);
  L.push("", "Tanda [x] berarti sudah selesai.", "", "## Hari ini", ...(todayLines.length ? todayLines : ["(belum ada task)"]));
  if (late.length) L.push("", "## Belum selesai dari hari sebelumnya", ...late.map((x) => line(x, true)));
  if (tomorrowLines.length) L.push("", "## Besok", ...tomorrowLines);
  L.push(
    "",
    "Tolong:",
    "1. Sarankan urutan pengerjaan yang realistis untuk sisa hari ini, dengan memperhatikan prioritas dan waktu sholat.",
    "2. Tandai task yang sebaiknya dipindah ke besok atau dipecah jadi lebih kecil.",
    "3. Jawab singkat dalam bahasa Indonesia. Setelah itu saya mungkin bertanya lebih lanjut.",
  );
  return L.join("\n");
}

/** Link claude.ai dengan prompt terisi. Bila terlalu panjang, link tanpa prompt (prompt tetap di clipboard). */
export function claudeUrl(prompt) {
  const full = `https://claude.ai/new?q=${encodeURIComponent(prompt)}`;
  return full.length <= MAX_URL ? { url: full, prefilled: true } : { url: "https://claude.ai/new", prefilled: false };
}
