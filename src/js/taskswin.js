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
const ICON_GRIP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"></circle><circle cx="15" cy="6" r="1.6"></circle><circle cx="9" cy="12" r="1.6"></circle><circle cx="15" cy="12" r="1.6"></circle><circle cx="9" cy="18" r="1.6"></circle><circle cx="15" cy="18" r="1.6"></circle></svg>';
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

const grip = (t) => `<button class="grip" type="button" id="g-${esc(t.id)}" data-act="move" data-id="${esc(t.id)}" aria-haspopup="menu" aria-label="Pindahkan ${esc(t.text)}" title="Tarik ke waktu lain, atau klik untuk memilih">${ICON_GRIP}</button>`;

function row(t, extra = "") {
  return `<li class="${t.done ? "done" : ""}" data-id="${esc(t.id)}">${grip(t)}
    <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}"${t.done ? " checked" : ""}>
      <span class="text">${esc(t.text)}${extra}</span></label>
    <button class="icon" type="button" id="x-${esc(t.id)}" data-act="del" data-id="${esc(t.id)}" aria-label="Hapus ${esc(t.text)}">${ICON_X}</button>
  </li>`;
}

function render() {
  if (drag?.active) return; // digambar ulang setelah tarikan selesai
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
    const lateRow = (t) => `<li data-id="${esc(t.id)}">${grip(t)}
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
    html += `<section class="block${isNow ? " now" : ""}" data-block="${b}" data-date="${date}" aria-labelledby="h-${b}">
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
  if (btn.dataset.act === "move") {
    if (dragJustEnded) return;
    openMenu(btn, t);
  } else if (btn.dataset.act === "del") {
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

// ---------- Pindah task ke waktu lain: tarik, atau pilih dari menu ----------

/** Pindahkan task ke blok (dan tanggal) lain, lalu umumkan. */
function moveTo(t, date, block) {
  if (t.date === date && t.block === block) return;
  const today = ymd(new Date());
  const day = date === today ? "" : date === ymd(addDays(new Date(), 1)) ? " besok" : "";
  change(moveTasks(tasks, [t.id], { date, block }), `${t.text} dipindah ke ${blockName(block)}${day}`);
}

let menuEl = null;
function closeMenu(focusBack = true) {
  if (!menuEl) return;
  const back = menuEl.dataset.back;
  menuEl.remove();
  menuEl = null;
  if (focusBack && back) $(back)?.focus();
}

function openMenu(btn, t) {
  closeMenu(false);
  const date = ymd(addDays(new Date(), offset));
  const other = ymd(addDays(new Date(), offset ? 0 : 1));
  const items = BLOCKS.filter((b) => !(t.date === date && t.block === b))
    .map((b) => ({ label: blockName(b), date, block: b }));
  items.push({ label: offset ? "Hari ini (blok sama)" : "Besok (blok sama)", date: other, block: t.block });
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.setAttribute("role", "menu");
  menuEl.setAttribute("aria-label", `Pindahkan ${t.text} ke`);
  menuEl.dataset.back = btn.id;
  menuEl.innerHTML = `<p class="mhead" aria-hidden="true">Pindah ke</p>${items.map((it, i) =>
    `<button type="button" role="menuitem" data-i="${i}">${esc(it.label)}</button>`).join("")}`;
  document.body.append(menuEl);
  const r = btn.getBoundingClientRect();
  const mh = menuEl.offsetHeight;
  const top = r.bottom + 4 + mh > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4;
  menuEl.style.top = `${top}px`;
  menuEl.style.left = `${Math.min(r.left, window.innerWidth - menuEl.offsetWidth - 8)}px`;
  const buttons = [...menuEl.querySelectorAll("button")];
  buttons[0]?.focus();
  menuEl.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-i]");
    if (!b) return;
    const it = items[Number(b.dataset.i)];
    closeMenu(false);
    moveTo(t, it.date, it.block);
    $(`g-${t.id}`)?.focus();
  });
  menuEl.addEventListener("keydown", (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); buttons[(i + 1) % buttons.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length].focus(); }
    else if (e.key === "Tab") closeMenu(false);
  });
}
document.addEventListener("pointerdown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(false); });

// Tarik: mulai dari baris task (bukan dari kotak centang atau tombol hapus), setelah bergeser 5 px.
let drag = null;
let dragJustEnded = false;

$("isi").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const li = e.target.closest("li[data-id]");
  if (!li || e.target.closest('input, button:not(.grip), form')) return;
  const t = tasks.find((x) => x.id === li.dataset.id);
  if (!t) return;
  drag = { t, li, x: e.clientX, y: e.clientY, active: false, ghost: null, target: null, pointer: e.pointerId };
});

function dropTargetAt(x, y) {
  const hit = document.elementFromPoint(x, y);
  const seg = hit?.closest?.('.seg label');
  if (seg) {
    const v = Number(seg.querySelector("input").value);
    if (v === offset) return null;
    return { el: seg, date: ymd(addDays(new Date(), v)), block: drag.t.block };
  }
  const sec = hit?.closest?.("section[data-block]");
  if (!sec) return null;
  return { el: sec, date: sec.dataset.date, block: sec.dataset.block };
}

let scrollRaf = null;
function autoScroll(y) {
  cancelAnimationFrame(scrollRaf);
  const edge = 48;
  const speed = y < edge + 70 ? -(edge + 70 - y) / 3 : y > window.innerHeight - edge ? (y - window.innerHeight + edge) / 3 : 0;
  if (!speed || !drag?.active) return;
  scrollRaf = requestAnimationFrame(() => { window.scrollBy(0, speed); autoScroll(y); });
}

window.addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.active = true;
    closeMenu(false);
    drag.li.classList.add("dragging");
    document.body.classList.add("is-dragging");
    drag.ghost = document.createElement("div");
    drag.ghost.className = "ghost";
    drag.ghost.textContent = drag.t.text;
    document.body.append(drag.ghost);
  }
  e.preventDefault();
  drag.ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY - 18}px)`;
  const target = dropTargetAt(e.clientX, e.clientY);
  if (drag.target?.el !== target?.el) {
    drag.target?.el.classList.remove("drop");
    target?.el.classList.add("drop");
  }
  drag.target = target;
  autoScroll(e.clientY);
});

function endTaskDrag(commit) {
  if (!drag) return;
  const d = drag;
  drag = null;
  cancelAnimationFrame(scrollRaf);
  if (!d.active) return;
  d.ghost?.remove();
  d.li.classList.remove("dragging");
  d.target?.el.classList.remove("drop");
  document.body.classList.remove("is-dragging");
  // Klik yang menyusul tarikan tidak mencentang atau membuka menu.
  dragJustEnded = true;
  setTimeout(() => { dragJustEnded = false; }, 0);
  if (commit && d.target) moveTo(d.t, d.target.date, d.target.block);
  else render();
}

window.addEventListener("pointerup", () => endTaskDrag(true));
window.addEventListener("pointercancel", () => endTaskDrag(false));
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && drag?.active) endTaskDrag(false); });
window.addEventListener("blur", () => endTaskDrag(false));
$("isi").addEventListener("click", (e) => {
  if (dragJustEnded && e.target.closest("li")) { e.preventDefault(); e.stopPropagation(); }
}, true);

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
