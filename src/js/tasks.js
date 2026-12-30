// Task per waktu sholat: logika murni (tanpa API Tauri), supaya bisa diuji dengan `npm test`.
// Task tidak diberi jam, tapi ditempel ke blok di antara dua waktu sholat,
// misalnya "Setelah Dzuhur" = sejak Dzuhur sampai Ashar.

import { PRAYERS, ymd, addDays } from "./schedule.js";

/** Lima blok waktu sholat, ditambah "any" untuk task yang tidak terikat waktu. */
export const BLOCKS = [...PRAYERS, "any"];

const NAMES = { subuh: "Subuh", dzuhur: "Dzuhur", ashar: "Ashar", maghrib: "Maghrib", isya: "Isya" };

export const MAX_TEXT = 200;

/** Prioritas: 3 tinggi, 2 sedang, 1 rendah, 0 tanpa prioritas. */
export const PRIORITIES = [3, 2, 1, 0];
const PNAMES = { 3: "Tinggi", 2: "Sedang", 1: "Rendah", 0: "Tanpa prioritas" };
export const priorityName = (p) => PNAMES[cleanPriority(p)];
export function cleanPriority(p) {
  const n = Math.round(Number(p));
  return n >= 0 && n <= 3 ? n : 0;
}

export function blockName(block) {
  return block === "any" ? "Kapan saja" : `Setelah ${NAMES[block] ?? block}`;
}

export function prayerName(p) {
  return NAMES[p] ?? p;
}

/**
 * Blok yang sedang berjalan, dari keadaan jadwal (computeState).
 * Sesudah Isya lewat tengah malam, bloknya tetap "Setelah Isya" milik tanggal kemarin.
 * @returns {{date: string, block: string, end: object|null} | null}
 */
export function currentBlock(state) {
  if (!state?.current) return null;
  return { date: state.current.date, block: state.current.prayer, end: state.next || null };
}

/** Blok sesudah blok yang sedang berjalan (tempat pindahan task yang tertinggal). */
export function nextBlock(state) {
  if (!state?.next) return null;
  return { date: state.next.date, block: state.next.prayer };
}

const alive = (t) => t && !t.deleted;
const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);

/** Urutan kerja: yang belum selesai dulu, lalu prioritas tertinggi, lalu yang dibuat lebih dulu. */
export function byWork(a, b) {
  return (!!a.done - !!b.done) || (cleanPriority(b.priority) - cleanPriority(a.priority)) || byCreated(a, b);
}

/** Task di satu blok pada satu tanggal, dalam urutan kerja. */
export function tasksIn(tasks, date, block) {
  return tasks.filter((t) => alive(t) && t.date === date && t.block === block).sort(byWork);
}

/**
 * Task yang sebaiknya dikerjakan dulu: prioritas tertinggi yang belum selesai dari blok sekarang,
 * task tertinggal, dan "Kapan saja" hari ini. Bila sama, blok sekarang didahulukan.
 * Hanya task berprioritas yang diusulkan, supaya saran ini tidak asal pilih.
 */
export function nextUp(tasks, state, today) {
  const cur = currentBlock(state);
  const groups = [
    cur ? tasksIn(tasks, cur.date, cur.block) : [],
    overdue(tasks, today),
    tasksIn(tasks, today, "any"),
  ];
  let best = null;
  for (const list of groups) {
    for (const t of list) {
      if (t.done || !cleanPriority(t.priority)) continue;
      if (!best || cleanPriority(t.priority) > cleanPriority(best.priority)) best = t;
    }
  }
  return best;
}

export function progress(list) {
  return { done: list.filter((t) => t.done).length, total: list.length };
}

/** Task yang belum selesai dari tanggal sebelum `today` ("YYYY-MM-DD"). */
export function overdue(tasks, today) {
  return tasks.filter((t) => alive(t) && !t.done && t.date < today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byCreated(a, b)));
}

/**
 * Daftar "belum selesai dari hari sebelumnya" yang tampil. Task yang baru dicentang (`keep`)
 * tetap terlihat, sudah dicoret, supaya tidak hilang tiba-tiba dan masih bisa dibatalkan.
 */
export function lateShown(tasks, today, keep = new Set()) {
  return tasks.filter((t) => alive(t) && t.date < today && (!t.done || keep.has(t.id)))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byCreated(a, b)));
}

export function cleanText(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

export function newId(now = Date.now()) {
  return `t${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Tambah task. Teks kosong tidak ditambahkan. */
export function addTask(tasks, { text, date, block, priority = 0 }, now = Date.now(), id = newId(now)) {
  const clean = cleanText(text);
  if (!clean || !BLOCKS.includes(block) || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return tasks;
  return [...tasks, { id, text: clean, date, block, priority: cleanPriority(priority), done: false, createdAt: now, updatedAt: now }];
}

function update(tasks, ids, patch, now) {
  const set = new Set(Array.isArray(ids) ? ids : [ids]);
  return tasks.map((t) => (set.has(t.id) ? { ...t, ...patch, updatedAt: now } : t));
}

export function setDone(tasks, id, done, now = Date.now()) {
  return update(tasks, id, { done: !!done }, now);
}

export function setPriority(tasks, id, priority, now = Date.now()) {
  return update(tasks, id, { priority: cleanPriority(priority) }, now);
}

export function moveTasks(tasks, ids, { date, block }, now = Date.now()) {
  if (!BLOCKS.includes(block)) return tasks;
  return update(tasks, ids, { date, block }, now);
}

/** Dihapus dengan tanda, bukan dibuang, supaya nanti bisa ikut tersinkron ke HP. */
export function removeTask(tasks, id, now = Date.now()) {
  return update(tasks, id, { deleted: true }, now);
}

/** Buang task selesai dan tanda hapus yang lebih tua dari `keepDays` hari. */
export function prune(tasks, now = new Date(), keepDays = 30) {
  const limit = ymd(addDays(now, -keepDays));
  const limitMs = addDays(now, -keepDays).getTime();
  return tasks.filter((t) => (t.deleted ? (t.updatedAt || 0) >= limitMs : !(t.done && t.date < limit)));
}

/**
 * Pengingat menjelang waktu berikutnya: task blok yang hampir habis dan belum selesai.
 * Hanya saat island terbuka otomatis (stage "near").
 */
export function leftovers(tasks, state) {
  if (state?.stage !== "near") return [];
  const cur = currentBlock(state);
  if (!cur) return [];
  return tasksIn(tasks, cur.date, cur.block).filter((t) => !t.done);
}
