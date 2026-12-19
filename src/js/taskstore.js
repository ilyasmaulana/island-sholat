// Penyimpanan task di localStorage (dipakai bersama oleh island dan jendela Task).
import { prune } from "./tasks.js";
import { changedIds } from "./syncmerge.js";

const KEY = "island.tasks.v1";
const DIRTY_KEY = "island.sync.dirtyTasks";

export function loadTasks() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((t) => t && typeof t.id === "string") : [];
  } catch {
    return [];
  }
}

/** Id task yang berubah di laptop dan belum terkirim ke server. */
export function loadDirty() {
  try {
    const raw = JSON.parse(localStorage.getItem(DIRTY_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveDirty(ids) {
  try { localStorage.setItem(DIRTY_KEY, JSON.stringify([...new Set(ids)])); } catch { /* penuh */ }
}

/**
 * Simpan lalu kabari jendela lain lewat event, supaya tampilannya ikut berubah.
 * `fromSync`: data datang dari server, jadi tidak perlu dikirim balik.
 */
export function saveTasks(tasks, { fromSync = false } = {}) {
  const kept = prune(tasks);
  if (!fromSync) {
    const ids = changedIds(loadTasks(), kept);
    if (ids.length) saveDirty([...loadDirty(), ...ids]);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch (e) {
    console.warn("Task gagal disimpan", e);
  }
  window.__TAURI__?.event?.emit("tasks:changed", { fromSync });
  return kept;
}
