// Jendela "Task hari ini": semua blok waktu sholat untuk hari ini atau besok.
import { loadSettings, loadDays } from "./store.js";
import { computeState, ymd, addDays, PRAYERS } from "./schedule.js";
import { BLOCKS, blockName, currentBlock, tasksIn, overdue, addTask, setDone, removeTask, moveTasks } from "./tasks.js";
import { loadTasks, saveTasks } from "./taskstore.js";

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HHMM = /^\d{2}:\d{2}$/;

let tasks = loadTasks();
let days = {};
let offset = 0; // 0 = hari ini, 1 = besok

const ICON_X = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';

function announce(text) {
  $("announce").textContent = "";
  setTimeout(() => { $("announce").textContent = text; }, 50);
}

function change(next, message) {
  tasks = saveTasks(next);
  render();
  if (message) announce(message);
}

/** "11:53 – 15:17" untuk blok setelah sebuah waktu sholat. */
function range(date, block) {
  if (block === "any") return "";
  const row = days[date];
  const start = row?.[block];
  if (!start || !HHMM.test(start)) return "";
  if (block === "isya") return `mulai ${start}`;
  const end = row[PRAYERS[PRAYERS.indexOf(block) + 1]];
  return HHMM.test(end || "") ? `${start} – ${end}` : `mulai ${start}`;
}

function row(t, extra = "") {
  return `<li class="${t.done ? "done" : ""}">
    <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}"${t.done ? " checked" : ""}>
      <span class="text">${esc(t.text)}${extra}</span></label>
    <button class="icon" type="button" id="x-${esc(t.id)}" data-act="del" data-id="${esc(t.id)}" aria-label="Hapus ${esc(t.text)}">${ICON_X}</button>
  </li>`;
}

function render() {
  const now = new Date();
  const date = ymd(addDays(now, offset));
  const today = ymd(now);
  const cur = offset === 0 ? currentBlock(computeState(days, now)) : null;
  $("tanggal").textContent = addDays(now, offset).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" });

  // Simpan fokus dan ketikan, karena isi jendela digambar ulang.
  const active = document.activeElement?.id || null;
  const drafts = {};
  document.querySelectorAll("form input").forEach((i) => { if (i.value) drafts[i.id] = i.value; });

  let html = "";
  const late = offset === 0 ? overdue(tasks, today) : [];
  if (late.length) {
    const lateRow = (t) => `<li>
      <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}">
        <span class="text">${esc(t.text)}<span class="date">${esc(blockName(t.block))} · ${esc(new Date(`${t.date}T12:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" }))}</span></span></label>
      <button class="btn" type="button" id="m-${esc(t.id)}" data-act="today" data-id="${esc(t.id)}">Ke hari ini</button>
      <button class="icon" type="button" id="x-${esc(t.id)}" data-act="del" data-id="${esc(t.id)}" aria-label="Hapus ${esc(t.text)}">${ICON_X}</button>
    </li>`;
    html += `<section class="block late" aria-labelledby="h-late">
      <div class="bhead"><h2 id="h-late">Belum selesai dari hari sebelumnya</h2></div>
      <ul>${late.map(lateRow).join("")}</ul>
    </section>`;
  }
  for (const b of BLOCKS) {
    const list = tasksIn(tasks, date, b);
    // Isya lewat tengah malam masih milik tanggal kemarin: tandai "Sekarang" hanya bila tanggalnya sama.
    const isNow = cur && cur.block === b && cur.date === date;
    const r = range(date, b);
    html += `<section class="block${isNow ? " now" : ""}" aria-labelledby="h-${b}">
      <div class="bhead"><h2 id="h-${b}">${esc(blockName(b))}</h2>${isNow ? '<span class="badge">Sekarang</span>' : ""}${r ? `<span class="range">${esc(r)}</span>` : ""}</div>
      ${list.length ? `<ul>${list.map((t) => row(t)).join("")}</ul>` : `<p class="empty">${b === "any" ? "Untuk task yang tidak terikat waktu sholat" : "Belum ada task"}</p>`}
      <form data-block="${b}">${ICON_PLUS}<input id="add-${b}" type="text" maxlength="200" autocomplete="off" aria-label="Tambah task ke ${esc(blockName(b))}" placeholder="Tambah task"></form>
    </section>`;
  }
  $("isi").innerHTML = html;
  for (const [id, v] of Object.entries(drafts)) { if ($(id)) $(id).value = v; }
  if (active && $(active)) $(active).focus();
}

$("isi").addEventListener("change", (e) => {
  const box = e.target.closest('input[data-act="done"]');
  if (box) change(setDone(tasks, box.dataset.id, box.checked));
});

$("isi").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const t = tasks.find((x) => x.id === btn.dataset.id);
  if (!t) return;
  if (btn.dataset.act === "del") {
    // Fokus pindah ke kolom tambah di blok yang sama, supaya tidak hilang.
    change(removeTask(tasks, t.id), `${t.text} dihapus`);
    $(`add-${t.block}`)?.focus();
  } else if (btn.dataset.act === "today") {
    change(moveTasks(tasks, [t.id], { date: ymd(new Date()), block: "any" }), `${t.text} dipindah ke hari ini, Kapan saja`);
    $("add-any")?.focus();
  }
});

$("isi").addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  const input = form.querySelector("input");
  if (!input.value.trim()) return;
  const date = ymd(addDays(new Date(), offset));
  const block = form.dataset.block;
  const text = input.value;
  input.value = "";
  change(addTask(tasks, { text, date, block }), `Ditambahkan ke ${blockName(block)}`);
});

document.querySelectorAll('input[name="hari"]').forEach((r) => r.addEventListener("change", () => {
  offset = Number(r.value) || 0;
  render();
}));

async function start() {
  const s = loadSettings();
  try {
    days = (await loadDays(s.kabkotaId, new Date())).days;
  } catch (e) {
    console.warn("Jadwal gagal dimuat", e);
  }
  render();
  T?.event?.listen("tasks:changed", () => { tasks = loadTasks(); render(); });
  T?.event?.listen("settings:changed", async () => {
    days = (await loadDays(loadSettings().kabkotaId, new Date())).days;
    render();
  });
  // Tanda "Sekarang" dan tanggal ikut berganti.
  setInterval(render, 60 * 1000);
  // Jendela disembunyikan, bukan ditutup: perbarui saat dibuka lagi.
  window.addEventListener("focus", () => { tasks = loadTasks(); render(); });
}

start();
