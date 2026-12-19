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

import { pillInfo, formatClock } from "../src/js/schedule.js";
import { guessFromAddress, pickKabkota } from "../src/js/store.js";

test("format jam pil", () => {
  assert.equal(formatClock((4 * 3600 + 20 * 60 + 59) * 1000), "4:20:59");
  assert.equal(formatClock((8 * 60 + 12) * 1000), "8:12");
  assert.equal(formatClock(62_000), "1:02");
});

test("pil: hitung mundur jauh dari waktu", () => {
  const now = d(12, 56, 1);
  const info = pillInfo(computeState(days, now), now, 10);
  assert.equal(info.mode, "normal");
  assert.equal(info.label, "15:17");
  assert.equal(info.value, "\u22122:20:59");
  assert.equal(info.icon, "ashar");
});

test("pil: emas saat dalam rentang pengingat", () => {
  const now = d(15, 9, 0);
  const info = pillInfo(computeState(days, now), now, 10);
  assert.equal(info.mode, "soon");
  assert.equal(info.value, "\u22128:00");
});

test("pil: hijau +m:ss sampai 10 menit, lalu kembali hitung mundur", () => {
  let now = d(15, 18, 2);
  let info = pillInfo(computeState(days, now), now, 10);
  assert.equal(info.mode, "after");
  assert.equal(info.prayer, "ashar");
  assert.equal(info.value, "+1:02");
  now = d(15, 27, 1);
  info = pillInfo(computeState(days, now), now, 10);
  assert.equal(info.mode, "normal");
  assert.equal(info.label, "18:06");
});

test("lokasi: alamat OpenStreetMap ke tebakan kab/kota", () => {
  assert.deepEqual(guessFromAddress({ city: "Tangerang Selatan", city_district: "Ciputat" })[0], { name: "Tangerang Selatan", type: "KOTA" });
  assert.deepEqual(guessFromAddress({ city: "Daerah Khusus Ibukota Jakarta", city_district: "Jakarta Selatan" })[0], { name: "Jakarta Selatan", type: "KOTA" });
  assert.deepEqual(guessFromAddress({ county: "Kabupaten Tangerang", municipality: "Tigaraksa" })[0], { name: "Tangerang", type: "KAB." });
  assert.deepEqual(guessFromAddress({ city: "Kota Bandung" })[0], { name: "Bandung", type: "KOTA" });
  assert.deepEqual(guessFromAddress({ county: "Bogor", town: "Cibinong" })[0], { name: "Bogor", type: "KAB." });
});

test("lokasi: memilih hasil myQuran yang cocok", () => {
  const bogor = [{ id: "a", lokasi: "KAB. BOGOR" }, { id: "b", lokasi: "KOTA BOGOR" }];
  assert.equal(pickKabkota(bogor, { name: "Bogor", type: "KOTA" }).id, "b");
  assert.equal(pickKabkota(bogor, { name: "Bogor", type: "KAB." }).id, "a");
  const tng = [{ id: "1", lokasi: "KAB. TANGERANG" }, { id: "2", lokasi: "KOTA TANGERANG" }, { id: "3", lokasi: "KOTA TANGERANG SELATAN" }];
  assert.equal(pickKabkota(tng, { name: "Tangerang Selatan", type: "KOTA" }).id, "3");
  assert.equal(pickKabkota(tng, { name: "Tangerang", type: "KOTA" }).id, "2");
  assert.equal(pickKabkota([{ id: "x", lokasi: "KOTA MEDAN" }], { name: "Bandung", type: "KOTA" }), null);
});

test("pil: ikon mengikuti waktu yang dihitung mundur (jam 11:45 → Dzuhur)", () => {
  const now = d(11, 45, 0);
  const info = pillInfo(computeState(days, now), now, 10);
  assert.equal(info.icon, "dzuhur");
  assert.equal(info.mode, "soon");
});
