import test from "node:test";
import assert from "node:assert/strict";
import { computeState } from "../src/js/schedule.js";
import {
  blockName, currentBlock, nextBlock, tasksIn, progress, overdue, addTask, setDone, setPriority, nextUp, lateShown,
  moveTasks, removeTask, prune, leftovers, cleanText,
} from "../src/js/tasks.js";

const days = {
  "2026-12-18": { subuh: "04:08", dzuhur: "11:50", ashar: "15:17", maghrib: "18:06", isya: "19:22" },
  "2026-12-19": { subuh: "04:08", dzuhur: "11:50", ashar: "15:14", maghrib: "18:06", isya: "19:21" },
  "2026-12-20": { subuh: "04:09", dzuhur: "11:51", ashar: "15:15", maghrib: "18:07", isya: "19:22" },
};
const d = (h, m, day = 19) => new Date(2026, 11, day, h, m, 0);

function sample() {
  let t = [];
  t = addTask(t, { text: "Lanjutin Project KP", date: "2026-12-19", block: "dzuhur" }, 1, "a");
  t = addTask(t, { text: "update web Garuda Junior", date: "2026-12-19", block: "dzuhur" }, 2, "b");
  t = addTask(t, { text: "SERVICE MOTOR", date: "2026-12-19", block: "ashar" }, 3, "c");
  t = addTask(t, { text: "update CV", date: "2026-12-18", block: "isya" }, 4, "d");
  return t;
}

test("nama blok", () => {
  assert.equal(blockName("dzuhur"), "Setelah Dzuhur");
  assert.equal(blockName("any"), "Kapan saja");
});

test("blok berjalan setelah Dzuhur", () => {
  const st = computeState(days, d(13, 2));
  assert.deepEqual({ ...currentBlock(st), end: currentBlock(st).end.prayer }, { date: "2026-12-19", block: "dzuhur", end: "ashar" });
  assert.deepEqual(nextBlock(st), { date: "2026-12-19", block: "ashar" });
});

test("lewat tengah malam masih blok Isya kemarin", () => {
  const st = computeState(days, d(1, 30, 20));
  assert.equal(currentBlock(st).block, "isya");
  assert.equal(currentBlock(st).date, "2026-12-19");
  assert.deepEqual(nextBlock(st), { date: "2026-12-20", block: "subuh" });
});

test("task per blok dan progres", () => {
  let t = sample();
  t = setDone(t, "b", true, 10);
  const list = tasksIn(t, "2026-12-19", "dzuhur");
  assert.deepEqual(list.map((x) => x.id), ["a", "b"]);
  assert.deepEqual(progress(list), { done: 1, total: 2 });
});

test("teks kosong atau blok salah tidak ditambahkan", () => {
  assert.equal(addTask([], { text: "   ", date: "2026-12-19", block: "dzuhur" }).length, 0);
  assert.equal(addTask([], { text: "x", date: "2026-12-19", block: "dhuha" }).length, 0);
  assert.equal(cleanText("  a \n  b "), "a b");
});

test("pengingat hanya saat near dan hanya yang belum selesai", () => {
  let t = setDone(sample(), "b", true, 10);
  assert.deepEqual(leftovers(t, computeState(days, d(13, 2))), []);
  const near = computeState(days, d(15, 8));
  assert.equal(near.stage, "near");
  assert.deepEqual(leftovers(t, near).map((x) => x.id), ["a"]);
});

test("pindah ke blok berikutnya", () => {
  const near = computeState(days, d(15, 8));
  let t = moveTasks(sample(), ["a"], nextBlock(near), 20);
  assert.deepEqual(tasksIn(t, "2026-12-19", "ashar").map((x) => x.id), ["a", "c"]);
  assert.equal(t.find((x) => x.id === "a").updatedAt, 20);
});

test("hapus dan task tertunda", () => {
  let t = removeTask(sample(), "c", 30);
  assert.equal(tasksIn(t, "2026-12-19", "ashar").length, 0);
  assert.deepEqual(overdue(t, "2026-12-19").map((x) => x.id), ["d"]);
  t = setDone(t, "d", true, 31);
  assert.deepEqual(overdue(t, "2026-12-19"), []);
});

test("prune membuang yang terhapus dan selesai lama", () => {
  let t = addTask([], { text: "lama", date: "2026-10-01", block: "any" }, 1, "old");
  t = setDone(t, "old", true, 2);
  t = addTask(t, { text: "lama belum", date: "2026-10-01", block: "any" }, 3, "keep");
  t = removeTask(addTask(t, { text: "hapus", date: "2026-12-19", block: "any" }, 4, "del"), "del", 5);
  assert.deepEqual(prune(t, d(12, 0)).map((x) => x.id), ["keep"]);
});

test("urutan kerja: belum selesai, lalu prioritas tertinggi, lalu yang lebih dulu dibuat", () => {
  let list = [];
  list = addTask(list, { text: "a", date: "2026-12-24", block: "dzuhur" }, 1, "a");
  list = addTask(list, { text: "b", date: "2026-12-24", block: "dzuhur", priority: 3 }, 2, "b");
  list = addTask(list, { text: "c", date: "2026-12-24", block: "dzuhur", priority: 1 }, 3, "c");
  list = addTask(list, { text: "d", date: "2026-12-24", block: "dzuhur", priority: 3 }, 4, "d");
  list = setDone(list, "b", true, 5);
  assert.deepEqual(tasksIn(list, "2026-12-24", "dzuhur").map((t) => t.id), ["d", "c", "a", "b"]);
  list = setPriority(list, "a", 2, 6);
  assert.deepEqual(tasksIn(list, "2026-12-24", "dzuhur").map((t) => t.id), ["d", "a", "c", "b"]);
  assert.equal(setPriority(list, "a", 7, 7).find((t) => t.id === "a").priority, 0);
});

test("kerjakan dulu: prioritas tertinggi; blok sekarang menang bila sama", () => {
  const state = { current: { prayer: "dzuhur", date: "2026-12-24" }, next: { prayer: "ashar", date: "2026-12-24" } };
  let list = [];
  list = addTask(list, { text: "any", date: "2026-12-24", block: "any", priority: 2 }, 1, "any");
  list = addTask(list, { text: "now", date: "2026-12-24", block: "dzuhur", priority: 2 }, 2, "now");
  list = addTask(list, { text: "plain", date: "2026-12-24", block: "dzuhur" }, 3, "plain");
  assert.equal(nextUp(list, state, "2026-12-24").id, "now");
  list = addTask(list, { text: "late", date: "2026-12-23", block: "isya", priority: 3 }, 4, "late");
  assert.equal(nextUp(list, state, "2026-12-24").id, "late");
  assert.equal(nextUp([], state, "2026-12-24"), null);
  assert.equal(nextUp(addTask([], { text: "x", date: "2026-12-24", block: "dzuhur" }, 1), state, "2026-12-24"), null);
});

test("task tertinggal yang baru dicentang tetap tampil sampai dilepas", () => {
  let list = addTask([], { text: "a", date: "2026-12-23", block: "isya" }, 1, "a");
  list = addTask(list, { text: "b", date: "2026-12-22", block: "any" }, 2, "b");
  list = setDone(list, "a", true, 3);
  assert.deepEqual(lateShown(list, "2026-12-24").map((t) => t.id), ["b"]);
  assert.deepEqual(lateShown(list, "2026-12-24", new Set(["a"])).map((t) => t.id), ["b", "a"]);
});
