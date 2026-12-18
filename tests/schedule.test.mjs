import test from "node:test";
import assert from "node:assert/strict";
import { computeState, formatLeft, monthsNeeded, eventsAround } from "../src/js/schedule.js";

const days = {
  "2026-12-17": { subuh: "04:07", dzuhur: "11:49", ashar: "15:13", maghrib: "18:05", isya: "19:20" },
  "2026-12-18": { subuh: "04:08", dzuhur: "11:50", ashar: "15:17", maghrib: "18:06", isya: "19:22" },
  "2026-12-19": { subuh: "04:08", dzuhur: "11:50", ashar: "15:14", maghrib: "18:06", isya: "19:21" },
};
const d = (h, m, s = 0, day = 18) => new Date(2026, 11, day, h, m, s);

test("idle jauh sebelum waktu", () => {
  const st = computeState(days, d(13, 0));
  assert.equal(st.stage, "idle");
  assert.equal(st.next.prayer, "ashar");
  assert.equal(st.current.prayer, "dzuhur");
});

test("near 10 menit sebelum", () => {
  const st = computeState(days, d(15, 9, 0));
  assert.equal(st.stage, "near");
  assert.equal(formatLeft(st.msLeft), "08:00");
});

test("batas near mengikuti leadMinutes", () => {
  assert.equal(computeState(days, d(15, 0), { leadMinutes: 10 }).stage, "idle");
  assert.equal(computeState(days, d(15, 0), { leadMinutes: 30 }).stage, "near");
});

test("masuk waktu lalu kembali idle setelah 3 menit", () => {
  assert.equal(computeState(days, d(15, 17, 0)).stage, "time");
  assert.equal(computeState(days, d(15, 19, 59)).stage, "time");
  assert.equal(computeState(days, d(15, 20, 1)).stage, "idle");
});

test("Oke menutup keadaan masuk waktu", () => {
  const st = computeState(days, d(15, 18));
  assert.equal(computeState(days, d(15, 18), { dismissedKey: st.eventKey }).stage, "idle");
});

test("setelah Isya, berikutnya Subuh besok", () => {
  const st = computeState(days, d(23, 0));
  assert.equal(st.next.prayer, "subuh");
  assert.equal(st.next.date, "2026-12-19");
});

test("lewat tengah malam, waktu saat ini masih Isya kemarin", () => {
  const st = computeState(days, d(1, 0, 0, 19));
  assert.equal(st.current.prayer, "isya");
  assert.equal(st.current.date, "2026-12-18");
});

test("tanpa data", () => {
  assert.equal(computeState({}, d(12, 0)).stage, "nodata");
});

test("pergantian bulan dan tahun", () => {
  assert.deepEqual(monthsNeeded(new Date(2026, 11, 31, 12)), ["2026-12", "2027-01"]);
  assert.deepEqual(monthsNeeded(new Date(2027, 0, 1, 12)), ["2026-12", "2027-01"]);
});

test("format sisa waktu", () => {
  assert.equal(formatLeft(65 * 60 * 1000), "1 j 5 m");
  assert.equal(formatLeft(59_500), "01:00");
  assert.equal(formatLeft(-5), "00:00");
});

test("urutan kejadian", () => {
  const ev = eventsAround(days, d(12, 0));
  assert.equal(ev.length, 15);
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i].at > ev[i - 1].at);
});
