// Logika sinkron yang murni (tanpa jaringan), dipakai laptop dan web app HP, diuji dengan `npm test`.
// Aturan: perubahan dengan updatedAt paling baru yang menang, sama seperti trigger di database.

const iso = (ms) => new Date(ms || 0).toISOString();
const ms = (s) => (s ? Date.parse(s) : 0);

export function taskToRow(t) {
  return {
    id: t.id, text: t.text, date: t.date, block: t.block, done: !!t.done, deleted: !!t.deleted,
    created_at: iso(t.createdAt), updated_at: iso(t.updatedAt),
  };
}

export function rowToTask(r) {
  return {
    id: r.id, text: r.text, date: r.date, block: r.block, done: !!r.done, deleted: !!r.deleted,
    createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
  };
}

export function noteToRow(n) {
  return {
    id: n.id, title: n.title || "", body: n.body || "", folder: n.folder || "", pinned: !!n.pinned, deleted: !!n.deleted,
    created_at: iso(n.createdAt), updated_at: iso(n.updatedAt),
  };
}

export function rowToNote(r) {
  return {
    id: r.id, title: r.title || "", body: r.body || "", folder: r.folder || "", pinned: !!r.pinned, deleted: !!r.deleted,
    createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
  };
}

/**
 * Gabungkan item dari server ke daftar lokal. Item server dipakai bila lebih baru;
 * bila sama atau lebih lama, versi lokal tetap (nanti dikirim ulang).
 * @returns {{items: object[], changed: boolean}}
 */
export function mergeItems(local, remote) {
  const byId = new Map(local.map((x) => [x.id, x]));
  let changed = false;
  for (const r of remote) {
    if (!r || typeof r.id !== "string") continue;
    const l = byId.get(r.id);
    if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) {
      byId.set(r.id, r);
      changed = true;
    }
  }
  return { items: changed ? [...byId.values()] : local, changed };
}

/** Id yang baru atau berubah dari `prev` ke `next` (untuk dikirim ke server). */
export function changedIds(prev, next) {
  const before = new Map(prev.map((x) => [x.id, x.updatedAt || 0]));
  return next.filter((x) => before.get(x.id) !== (x.updatedAt || 0)).map((x) => x.id);
}

/** Batas "ambil perubahan sejak", dimundurkan 2 menit supaya beda jam antar perangkat tidak membuat data terlewat. */
export function pullSince(lastPulledIso) {
  if (!lastPulledIso) return null;
  return new Date(Date.parse(lastPulledIso) - 2 * 60 * 1000).toISOString();
}
