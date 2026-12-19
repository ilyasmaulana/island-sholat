// Penyimpanan notes di localStorage laptop. Bentuknya sama dengan notes di web app HP:
// {id, title, body, folder, pinned, deleted, createdAt, updatedAt}.
import { changedIds } from "./syncmerge.js";

const KEY = "island.notes.v1";
const DIRTY_KEY = "island.sync.dirtyNotes";
const KEEP_MS = 30 * 864e5;

const readArr = (key) => {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};

export const loadNotes = () => readArr(KEY).filter((n) => n && typeof n.id === "string");
export const loadNotesDirty = () => readArr(DIRTY_KEY);

export function saveNotesDirty(ids) {
  try { localStorage.setItem(DIRTY_KEY, JSON.stringify([...new Set(ids)])); } catch { /* penuh */ }
}

/** Tanda hapus disimpan 30 hari supaya HP sempat tahu note itu dihapus. */
export function pruneNotes(notes, now = Date.now()) {
  return notes.filter((n) => !(n.deleted && now - (n.updatedAt || 0) > KEEP_MS));
}

export function saveNotes(notes, { fromSync = false } = {}) {
  const kept = pruneNotes(notes);
  if (!fromSync) {
    const ids = changedIds(loadNotes(), kept);
    if (ids.length) saveNotesDirty([...loadNotesDirty(), ...ids]);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch (e) {
    console.warn("Notes gagal disimpan", e);
  }
  window.__TAURI__?.event?.emit("notes:changed", { fromSync });
  return kept;
}

/** Notes yang tampil: tersemat dulu, lalu yang terakhir diubah. */
export function liveNotes(notes) {
  return notes.filter((n) => !n.deleted).sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
}

export function folderList(notes) {
  return [...new Set(liveNotes(notes).map((n) => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, "id"));
}

/** Cari di judul, isi, dan folder (tanpa beda huruf besar/kecil). */
export function searchNotes(notes, q) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return notes;
  return notes.filter((n) => `${n.title}\n${n.body}\n${n.folder}`.toLowerCase().includes(s));
}
