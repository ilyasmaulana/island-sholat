import { test } from "node:test";
import assert from "node:assert/strict";
import { pruneNotes, liveNotes, folderList, searchNotes } from "../src/js/notestore.js";

const day = 864e5;
const n = (id, extra = {}) => ({ id, title: "", body: "", folder: "", pinned: false, deleted: false, createdAt: 0, updatedAt: 0, ...extra });

test("tanda hapus lebih dari 30 hari dibuang, yang lain tetap", () => {
  const now = 100 * day;
  const kept = pruneNotes([n("a", { deleted: true, updatedAt: now - 31 * day }), n("b", { deleted: true, updatedAt: now - 2 * day }), n("c", { updatedAt: 0 })], now);
  assert.deepEqual(kept.map((x) => x.id), ["b", "c"]);
});

test("tersemat di atas, lalu yang terbaru; yang dihapus tidak tampil", () => {
  const list = liveNotes([n("a", { updatedAt: 3 }), n("b", { updatedAt: 1, pinned: true }), n("c", { updatedAt: 5 }), n("d", { deleted: true, updatedAt: 9 })]);
  assert.deepEqual(list.map((x) => x.id), ["b", "c", "a"]);
});

test("folder unik dan urut, cari tanpa beda huruf besar", () => {
  const all = [n("a", { folder: "Rumah", body: "Beras" }), n("b", { folder: "Kerja", title: "Ide" }), n("c", { folder: "Rumah", deleted: true })];
  assert.deepEqual(folderList(all), ["Kerja", "Rumah"]);
  assert.deepEqual(searchNotes(all, "beRAS").map((x) => x.id), ["a"]);
  assert.deepEqual(searchNotes(all, "kerja").map((x) => x.id), ["b"]);
  assert.equal(searchNotes(all, "  ").length, 3);
});
