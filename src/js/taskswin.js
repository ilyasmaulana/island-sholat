// Kolom Task di jendela Task & Notes: semua blok waktu sholat untuk hari ini atau besok.
// Task bisa ditarik (seluruh barisnya) ke blok lain atau ke Hari ini/Besok, atau dipindah lewat menu "⋯".
import { loadSettings, loadDays } from "./store.js";
import { computeState, ymd, addDays, PRAYERS } from "./schedule.js";
import {
  BLOCKS, PRIORITIES, blockName, priorityName, currentBlock, nextBlock, tasksIn, lateShown, progress, nextUp,
  addTask, setDone, setPriority, removeTask, moveTasks,
} from "./tasks.js";
import { loadTasks, saveTasks } from "./taskstore.js";
import { announce, toast, esc } from "./wsui.js";
import { buildPrompt, claudeUrl } from "./askclaude.js";

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const HHMM = /^\d{2}:\d{2}$/;

let tasks = loadTasks();
let days = {};
let offset = 0; // 0 = hari ini, 1 = besok
const keepLate = new Set(); // task tertinggal yang baru dicentang: tetap tampil sampai jendela ditutup

const ICON = {
  grip: '<svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor" aria-hidden="true"><circle cx="3" cy="4" r="1.5"></circle><circle cx="9" cy="4" r="1.5"></circle><circle cx="3" cy="9" r="1.5"></circle><circle cx="9" cy="9" r="1.5"></circle><circle cx="3" cy="14" r="1.5"></circle><circle cx="9" cy="14" r="1.5"></circle></svg>',
  x: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>',
  dots: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg>',
  plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
  flag: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 3h2v18H5zM8 4h11l-2.5 4L19 12H8z"></path></svg>',
};
const P_SHORT = { 3: "Tinggi", 2: "Sedang", 1: "Rendah" };

const viewDate = () => ymd(addDays(new Date(), offset));
const shortDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" });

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

function row(t, { late = false } = {}) {
  const p = t.priority || 0;
  const sub = late ? `<span class="date">${esc(blockName(t.block))} · ${esc(shortDate(t.date))}</span>` : "";
  return `<li class="task p${p}${t.done ? " done" : ""}" data-id="${esc(t.id)}">
    <span class="grip" aria-hidden="true">${ICON.grip}</span>
    <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}"${t.done ? " checked" : ""}>
      <span class="text">${esc(t.text)}${sub}</span></label>
    ${p ? `<button class="pill p${p}" type="button" data-act="prio" data-id="${esc(t.id)}" aria-label="Prioritas ${esc(P_SHORT[p])}, ubah">${ICON.flag}${esc(P_SHORT[p])}</button>` : ""}
    ${late && !t.done ? `<button class="mini" type="button" id="m-${esc(t.id)}" data-act="today" data-id="${esc(t.id)}">Ke hari ini</button>` : ""}
    <button class="icon" type="button" id="o-${esc(t.id)}" data-act="menu" data-id="${esc(t.id)}" aria-haspopup="menu" aria-label="Pilihan untuk ${esc(t.text)}" title="Prioritas, pindah, hapus">${ICON.dots}</button>
  </li>`;
}

function fillBlockSelect(date, cur, nb) {
  const sel = $("q-block");
  const keep = sel.dataset.user === "1" ? sel.value : null;
  sel.innerHTML = BLOCKS.map((b) => {
    const tag = cur && cur.block === b && cur.date === date ? " · sekarang" : nb && nb.block === b && nb.date === date && offset === 0 ? " · berikutnya" : "";
    return `<option value="${b}">${esc(blockName(b))}${tag}</option>`;
  }).join("");
  // Bawaan: blok yang sedang berjalan (hari ini) atau Subuh (besok); tanpa jadwal: Kapan saja.
  const fallback = !Object.keys(days).length ? "any" : offset ? "subuh" : cur && cur.date === date ? cur.block : "any";
  sel.value = keep && BLOCKS.includes(keep) ? keep : fallback;
}

function render() {
  if (drag?.active) return; // digambar ulang setelah tarikan selesai
  const now = new Date();
  const date = viewDate();
  const today = ymd(now);
  const state = computeState(days, now);
  const cur = offset === 0 ? currentBlock(state) : null;
  const nb = nextBlock(state);
  $("tanggal").textContent = addDays(now, offset).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" });
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-pressed", String(Number(b.dataset.day) === offset));
  fillBlockSelect(date, cur, nb);

  const active = document.activeElement?.id || null;
  const scroll = $("isi").scrollTop;
  let html = "";

  if (offset === 0) {
    const up = nextUp(tasks, state, today);
    if (up) {
      html += `<div class="focus p${up.priority}" aria-labelledby="h-focus">
        <span class="flabel" id="h-focus">Kerjakan dulu</span>
        <label><input type="checkbox" id="f-${esc(up.id)}" data-act="done" data-id="${esc(up.id)}">
          <span class="text">${esc(up.text)}</span></label>
        <span class="meta">${esc(priorityName(up.priority))} · ${esc(blockName(up.block))}${up.date < today ? ` · ${esc(shortDate(up.date))}` : ""}</span>
      </div>`;
    }
  }

  const late = offset === 0 ? lateShown(tasks, today, keepLate) : [];
  if (late.length) {
    html += `<section class="block late" aria-labelledby="h-late">
      <div class="bhead"><h2 id="h-late">Belum selesai dari hari sebelumnya</h2><span class="count">${late.length}</span></div>
      <ul>${late.map((t) => row(t, { late: true })).join("")}</ul>
    </section>`;
  }

  const curIdx = cur && cur.date === date ? BLOCKS.indexOf(cur.block) : -1;
  BLOCKS.forEach((b, i) => {
    const list = tasksIn(tasks, date, b);
    const isNow = i === curIdx;
    // Blok yang sudah lewat hari ini dibuat redup, supaya mata langsung ke blok sekarang.
    const past = offset === 0 && curIdx >= 0 && b !== "any" && i < curIdx;
    const r = range(date, b);
    const pr = progress(list);
    html += `<section class="block${isNow ? " now" : ""}${past ? " past" : ""}${list.length ? "" : " vacant"}" data-block="${b}" data-date="${date}" aria-labelledby="h-${b}">
      <div class="bhead">
        <h2 id="h-${b}">${esc(blockName(b))}</h2>
        ${isNow ? '<span class="badge">Sekarang</span>' : ""}
        ${r ? `<span class="range">${esc(r)}</span>` : ""}
        ${pr.total ? `<span class="count">${pr.done}/${pr.total}</span>` : ""}
        <button class="add" type="button" id="a-${b}" data-act="add" data-block="${b}" aria-label="Tambah task ke ${esc(blockName(b))}" title="Tambah ke blok ini">${ICON.plus}</button>
      </div>
      ${list.length ? `<ul>${list.map((t) => row(t)).join("")}</ul>` : `<p class="none">${b === "any" ? "Task yang tidak terikat waktu sholat" : "Belum ada task"}</p>`}
    </section>`;
  });

  $("isi").innerHTML = html;
  $("isi").scrollTop = scroll;
  if (active && $(active) && $("isi").contains($(active))) $(active).focus();
}

// ---------- Tambah ----------

$("q-block").addEventListener("change", () => { $("q-block").dataset.user = "1"; });

$("quick").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("q-text");
  if (!input.value.trim()) return input.focus();
  const block = $("q-block").value;
  const priority = Number($("q-prio").value) || 0;
  change(addTask(tasks, { text: input.value, date: viewDate(), block, priority }));
  input.value = "";
  $("q-prio").value = "0";
  toast(`Ditambahkan ke ${blockName(block)}${offset ? " besok" : ""}`);
  input.focus();
});

// ---------- Centang, menu, hapus ----------

$("isi").addEventListener("change", (e) => {
  const box = e.target.closest('input[data-act="done"]');
  if (!box) return;
  const t = tasks.find((x) => x.id === box.dataset.id);
  if (!t) return;
  const done = box.checked;
  if (done && t.date < ymd(new Date())) keepLate.add(t.id);
  change(setDone(tasks, t.id, done));
  // Selalu ada kabar dan jalan kembali, karena task bisa pindah posisi atau keluar dari kartu "Kerjakan dulu".
  toast(done ? `“${t.text}” selesai` : `“${t.text}” belum selesai`, () => change(setDone(tasks, t.id, !done)));
});

$("isi").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn || dragJustEnded) return;
  if (btn.dataset.act === "add") {
    $("q-block").value = btn.dataset.block;
    $("q-block").dataset.user = "1";
    $("q-text").focus();
    return;
  }
  const t = tasks.find((x) => x.id === btn.dataset.id);
  if (!t) return;
  if (btn.dataset.act === "menu") openMenu(btn, t);
  else if (btn.dataset.act === "prio") openMenu(btn, t, "prio");
  else if (btn.dataset.act === "today") {
    change(moveTasks(tasks, [t.id], { date: ymd(new Date()), block: "any" }), `${t.text} dipindah ke hari ini, Kapan saja`);
  }
});

function removeWithUndo(t) {
  change(removeTask(tasks, t.id));
  toast(`“${t.text}” dihapus`, () => change(tasks.map((x) => (x.id === t.id ? { ...x, deleted: false, updatedAt: Date.now() } : x)), "Task dikembalikan"));
}

/** Pindahkan task ke blok (dan tanggal) lain, lalu umumkan. */
function moveTo(t, date, block) {
  if (t.date === date && t.block === block) return;
  const day = date === ymd(new Date()) ? " hari ini" : date === ymd(addDays(new Date(), 1)) ? " besok" : "";
  change(moveTasks(tasks, [t.id], { date, block }));
  toast(`Dipindah ke ${blockName(block)}${day}`);
}

let menuEl = null;
function closeMenu(focusBack = true) {
  if (!menuEl) return;
  const back = menuEl.dataset.back;
  menuEl.remove();
  menuEl = null;
  if (focusBack && back) $(back)?.focus();
}

function openMenu(btn, t, only) {
  closeMenu(false);
  const date = viewDate();
  const other = ymd(addDays(new Date(), offset ? 0 : 1));
  const items = [];
  items.push({ head: "Prioritas" });
  for (const p of PRIORITIES) items.push({ label: priorityName(p), check: (t.priority || 0) === p, run: () => change(setPriority(tasks, t.id, p), `Prioritas ${priorityName(p)}`), cls: `p${p}` });
  if (only !== "prio") {
    items.push({ head: "Pindah ke" });
    for (const b of BLOCKS) {
      if (t.date === date && t.block === b) continue;
      items.push({ label: blockName(b), run: () => moveTo(t, date, b) });
    }
    items.push({ label: offset ? "Hari ini, blok sama" : "Besok, blok sama", run: () => moveTo(t, other, t.block) });
    items.push({ sep: true });
    items.push({ label: "Hapus", danger: true, run: () => removeWithUndo(t) });
  }
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.setAttribute("role", "menu");
  menuEl.setAttribute("aria-label", t.text);
  menuEl.dataset.back = btn.id || `o-${t.id}`;
  menuEl.innerHTML = items.map((it, i) => it.head ? `<p class="mhead" aria-hidden="true">${esc(it.head)}</p>`
    : it.sep ? '<hr aria-hidden="true">'
    : `<button type="button" role="menuitem${it.check !== undefined ? "radio" : ""}"${it.check !== undefined ? ` aria-checked="${it.check}"` : ""} class="${it.cls || ""}${it.danger ? " danger" : ""}" data-i="${i}">${esc(it.label)}</button>`).join("");
  document.body.append(menuEl);
  const r = btn.getBoundingClientRect();
  const mh = menuEl.offsetHeight;
  const top = r.bottom + 4 + mh > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4;
  menuEl.style.top = `${top}px`;
  menuEl.style.left = `${Math.max(8, Math.min(r.right - menuEl.offsetWidth, window.innerWidth - menuEl.offsetWidth - 8))}px`;
  const buttons = [...menuEl.querySelectorAll("button")];
  (menuEl.querySelector('[aria-checked="true"]') || buttons[0])?.focus();
  menuEl.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-i]");
    if (!b) return;
    const it = items[Number(b.dataset.i)];
    closeMenu(false);
    it.run();
    ($(`o-${t.id}`) || $("q-text"))?.focus();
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

// ---------- Tarik ----------
// Mulai dari mana saja di baris task (kecuali kotak centang dan tombol), setelah bergeser 6 px.
// Jatuhkan di mana saja di dalam kotak blok tujuan, atau di tombol Hari ini/Besok.

let drag = null;
let dragJustEnded = false;

$("isi").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const li = e.target.closest("li.task");
  if (!li || e.target.closest("input, button")) return;
  const t = tasks.find((x) => x.id === li.dataset.id);
  if (t) drag = { t, li, x: e.clientX, y: e.clientY, active: false, ghost: null, target: null };
});

function dropTargetAt(x, y) {
  const hit = document.elementFromPoint(x, y);
  const day = hit?.closest?.(".seg button[data-day]");
  if (day) {
    const v = Number(day.dataset.day);
    return v === offset ? null : { el: day, date: ymd(addDays(new Date(), v)), block: drag.t.block };
  }
  const sec = hit?.closest?.("section[data-block]");
  return sec ? { el: sec, date: sec.dataset.date, block: sec.dataset.block } : null;
}

let scrollRaf = null;
function autoScroll(y) {
  cancelAnimationFrame(scrollRaf);
  const box = $("isi").getBoundingClientRect();
  const edge = 40;
  const speed = y < box.top + edge ? -(box.top + edge - y) / 4 : y > box.bottom - edge ? (y - box.bottom + edge) / 4 : 0;
  if (!speed || !drag?.active) return;
  scrollRaf = requestAnimationFrame(() => { $("isi").scrollBy(0, speed); autoScroll(y); });
}

window.addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.active = true;
    closeMenu(false);
    drag.li.classList.add("dragging");
    document.body.classList.add("is-dragging");
    drag.ghost = document.createElement("div");
    drag.ghost.className = `ghost p${drag.t.priority || 0}`;
    drag.ghost.textContent = drag.t.text;
    document.body.append(drag.ghost);
  }
  e.preventDefault();
  drag.ghost.style.transform = `translate(${e.clientX + 14}px, ${e.clientY - 20}px)`;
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

// ---------- Hari ini / Besok ----------

document.querySelectorAll(".seg button[data-day]").forEach((b) => b.addEventListener("click", () => {
  if (dragJustEnded) return;
  offset = Number(b.dataset.day) || 0;
  $("q-block").dataset.user = "";
  render();
}));

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "t") {
    e.preventDefault();
    document.body.dataset.pane = "task";
    document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.pane === "task")));
    $("q-text").focus();
  }
});

// "Tanya Claude": prompt disalin ke clipboard, lalu claude.ai dibuka di browser (tanpa API key, tanpa biaya).
async function askClaude() {
  const prompt = buildPrompt({ tasks, days, now: new Date(), place: loadSettings().kabkotaName || "" });
  const { url, prefilled } = claudeUrl(prompt);
  let copied = false;
  try { await navigator.clipboard.writeText(prompt); copied = true; } catch (e) { console.warn("Clipboard gagal", e); }
  try {
    await T.core.invoke("plugin:opener|open_url", { url });
  } catch (e) {
    console.warn("Gagal membuka browser", e);
    toast(copied ? "Browser tidak terbuka. Prompt sudah disalin: buka claude.ai lalu tempel (Ctrl+V)." : "Gagal membuka claude.ai.");
    return;
  }
  toast(prefilled
    ? "claude.ai dibuka dengan daftar task kamu. Kalau kotaknya kosong, tempel (Ctrl+V)."
    : copied ? "Daftar task disalin. Tempel (Ctrl+V) di claude.ai." : "claude.ai dibuka, tapi prompt gagal disalin.");
}
$("ask").addEventListener("click", askClaude);

async function start() {
  render();
  try {
    days = (await loadDays(loadSettings().kabkotaId, new Date())).days;
  } catch (e) {
    console.warn("Jadwal gagal dimuat", e);
  }
  render();
  T?.event?.listen("tasks:changed", () => { tasks = loadTasks(); render(); });
  T?.event?.listen("settings:changed", async () => {
    try { days = (await loadDays(loadSettings().kabkotaId, new Date())).days; } catch { /* tetap */ }
    render();
  });
  // Tanda "Sekarang" dan tanggal ikut berganti.
  setInterval(render, 60 * 1000);
  // Jendela disembunyikan, bukan ditutup: perbarui saat dibuka lagi.
  window.addEventListener("focus", () => { tasks = loadTasks(); render(); });
  // Disembunyikan: task tertinggal yang sudah dicentang tidak perlu ditampilkan lagi.
  document.addEventListener("visibilitychange", () => { if (document.hidden) keepLate.clear(); });
}

start();
