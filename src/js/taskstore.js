// Penyimpanan task di localStorage (dipakai bersama oleh island dan jendela Task).
import { prune } from "./tasks.js";

const KEY = "island.tasks.v1";

export function loadTasks() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((t) => t && typeof t.id === "string") : [];
  } catch {
    return [];
  }
}

/** Simpan lalu kabari jendela lain lewat event, supaya tampilannya ikut berubah. */
export function saveTasks(tasks) {
  const kept = prune(tasks);
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch (e) {
    console.warn("Task gagal disimpan", e);
  }
  window.__TAURI__?.event?.emit("tasks:changed", null);
  return kept;
}
