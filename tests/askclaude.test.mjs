import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, claudeUrl, MAX_URL } from "../src/js/askclaude.js";

const days = {
  "2027-01-01": { subuh: "04:20", dzuhur: "11:55", ashar: "15:20", maghrib: "18:10", isya: "19:25" },
  "2027-01-02": { subuh: "04:21", dzuhur: "11:56", ashar: "15:21", maghrib: "18:11", isya: "19:26" },
};
const now = new Date(2027, 0, 1, 13, 5);
const tasks = [
  { id: "a", text: "Kirim laporan", date: "2027-01-01", block: "dzuhur", priority: 3, done: false, createdAt: 1 },
  { id: "b", text: "Beli galon", date: "2027-01-01", block: "any", priority: 0, done: true, createdAt: 2 },
  { id: "c", text: "Revisi desain", date: "2026-12-30", block: "ashar", priority: 2, done: false, createdAt: 3 },
  { id: "d", text: "Rapat", date: "2027-01-02", block: "subuh", priority: 1, done: false, createdAt: 4 },
  { id: "e", text: "Terhapus", date: "2027-01-01", block: "dzuhur", done: false, deleted: true, createdAt: 5 },
];

test("prompt memuat waktu, jadwal, task per bagian, tanpa task terhapus", () => {
  const p = buildPrompt({ tasks, days, now });
  assert.match(p, /pukul 13:05, sedang di blok setelah dzuhur/);
  assert.match(p, /Dzuhur 11:55/);
  assert.match(p, /## Hari ini\nSetelah Dzuhur:\n- \[ \] Kirim laporan \(prioritas tinggi\)/);
  assert.match(p, /- \[x\] Beli galon/);
  assert.match(p, /## Belum selesai dari hari sebelumnya\n- \[ \] Revisi desain \(prioritas sedang; dari 2026-12-30, setelah ashar\)/);
  assert.match(p, /## Besok\nSetelah Subuh:\n- \[ \] Rapat \(prioritas rendah\)/);
  assert.doesNotMatch(p, /Terhapus/);
});

test("tanpa jadwal dan tanpa task tetap menghasilkan prompt", () => {
  const p = buildPrompt({ tasks: [], days: {}, now });
  assert.match(p, /\(belum ada task\)/);
  assert.doesNotMatch(p, /Jadwal sholat/);
  assert.doesNotMatch(p, /## Besok/);
});

test("link berisi prompt, atau tanpa prompt bila terlalu panjang", () => {
  const short = claudeUrl("halo & apa?");
  assert.equal(short.prefilled, true);
  assert.equal(short.url, "https://claude.ai/new?q=halo%20%26%20apa%3F");
  const long = claudeUrl("x".repeat(MAX_URL));
  assert.deepEqual(long, { url: "https://claude.ai/new", prefilled: false });
});
