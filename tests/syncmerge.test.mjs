import test from "node:test";
import assert from "node:assert/strict";
import { missingColumn, withoutColumn, taskToRow, rowToTask, noteToRow, rowToNote, mergeItems, changedIds, pullSince } from "../src/js/syncmerge.js";

const t = (id, updatedAt, extra = {}) => ({ id, text: id, date: "2026-12-19", block: "dzuhur", done: false, createdAt: 1000, updatedAt, ...extra });

test("task bolak-balik ke baris database tetap sama", () => {
  const a = t("a", 1766123456789, { done: true, priority: 3 });
  const back = rowToTask(taskToRow(a));
  assert.deepEqual(back, { ...a, deleted: false });
  // Task lama tanpa prioritas: dianggap 0; nilai aneh dari server juga jadi 0.
  assert.equal(rowToTask(taskToRow(t("b", 1))).priority, 0);
  assert.equal(rowToTask({ ...taskToRow(a), priority: 9 }).priority, 0);
});

test("kolom yang belum ada di database dikenali", () => {
  assert.equal(missingColumn({ message: "Could not find the 'priority' column of 'tasks' in the schema cache" }), "priority");
  assert.equal(missingColumn({ message: "network" }), null);
  assert.deepEqual(withoutColumn([{ id: "a", priority: 2 }], "priority"), [{ id: "a" }]);
});

test("note bolak-balik ke baris database tetap sama", () => {
  const n = { id: "n1", title: "KP", body: "isi", folder: "Kerja", pinned: false, deleted: false, createdAt: 5, updatedAt: 9 };
  assert.deepEqual(rowToNote(noteToRow(n)), n);
});

test("server lebih baru menang, lebih lama diabaikan", () => {
  const local = [t("a", 100), t("b", 300)];
  const { items, changed } = mergeItems(local, [t("a", 200, { done: true }), t("b", 250, { done: true }), t("c", 50)]);
  assert.equal(changed, true);
  const by = Object.fromEntries(items.map((x) => [x.id, x]));
  assert.equal(by.a.done, true);
  assert.equal(by.b.done, false);
  assert.ok(by.c);
});

test("tidak ada yang berubah bila server sama persis", () => {
  const local = [t("a", 100)];
  const r = mergeItems(local, [t("a", 100, { done: true })]);
  assert.equal(r.changed, false);
  assert.equal(r.items, local);
});

test("id yang berubah untuk dikirim", () => {
  assert.deepEqual(changedIds([t("a", 1), t("b", 2)], [t("a", 1), t("b", 3), t("c", 1)]), ["b", "c"]);
});

test("ambil perubahan dimundurkan 2 menit", () => {
  assert.equal(pullSince(null), null);
  assert.equal(pullSince("2026-12-19T10:02:00.000Z"), "2026-12-19T10:00:00.000Z");
});
