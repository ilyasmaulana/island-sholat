import { computeState, formatLeft, pillInfo, ymd, PRAYERS } from "./schedule.js";
import { loadSettings, saveSettings, loadDays, detectLocation } from "./store.js";
import { SCENES } from "./scenes.js";
import { blockName, prayerName, currentBlock, nextBlock, tasksIn, progress, leftovers, addTask, setDone, moveTasks } from "./tasks.js";
import { loadTasks, saveTasks } from "./taskstore.js";
import { startSync } from "./sync.js";

const T = window.__TAURI__;
const win = T?.window?.getCurrentWindow?.();
const el = document.getElementById("island");
const announceEl = document.getElementById("announce");

const PEEK_MS = 8000;
const HHMM = /^\d{2}:\d{2}$/;
// Tinggi island per keadaan; "near" dan "peektask" dihitung dari jumlah task (lihat heightFor).
const HEIGHT = { near: 150, peek: 150, peekfull: 306, time: 168 };
const DYNAMIC = new Set(["near", "peektask"]);
const FULL_MS = 2 * 60 * 1000;   // jadwal lengkap atau daftar task tetap terbuka 2 menit
const MORPH_MS = 650;

let settings = loadSettings();
let days = {};
let loadedFor = null;          // "id|YYYY-MM-DD" yang jadwalnya sudah dimuat
let dismissedKey = null;       // waktu sholat yang sudah ditutup dengan "Oke"
let collapsedKey = null;       // pengingat yang sudah dikecilkan
let peekUntil = 0;
let panel = null;              // panel yang terbuka saat diintip: "schedule" | "tasks" | null
let tasks = loadTasks();
let taskRev = 0;               // naik setiap task berubah, supaya island digambar ulang
let keptKey = null;            // pengingat task yang sudah dijawab "Biarkan"
let refocus = null;            // id elemen yang difokuskan lagi sesudah digambar ulang
let snoozeUntil = 0;
let shownStage = null;
let shownKey = null;
let pillText = "";
let notified = new Set();
let audio = null;

const label = (p) => SCENES[p]?.name ?? p;
const safeTime = (t) => (HHMM.test(t) ? t : "--:--");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** "KOTA TANGERANG SELATAN" → "Kota Tangerang Selatan" */
const titleCase = (n) => String(n || "").toLowerCase().replace(/(^|[\s.])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const place = (n) => esc(titleCase(n));
/** Digit selebar sama, tapi titik dua tetap rapat. */
const digits = (t) => esc(t).replace(/:/g, '<span class="colon">:</span>');
const prevPrayer = (p) => PRAYERS[(PRAYERS.indexOf(p) + PRAYERS.length - 1) % PRAYERS.length];

// ---------- Jendela ----------
// Jendela selalu seukuran island, jadi area layar di sekitarnya tetap bisa diklik.

let winSize = [520, 200];
let resizeTimer = null;

// Posisi island disimpan sebagai titik tengahnya: pecahan lebar layar (mx) dan jarak dari atas layar (y).
// Island digeser dengan menarik pilnya; island yang membesar tetap berpusat di titik yang sama.
const POS_KEY = "island.pos";
const SNAP = 20;
function loadPos() {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) || "null");
    if (p && Number.isFinite(p.mx) && Number.isFinite(p.y)) return p;
  } catch { /* rusak: pakai bawaan */ }
  return null;
}
let pos = loadPos();
let dragging = false;
let ownMoveUntil = 0; // jendela dipindah oleh island sendiri, bukan ditarik

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function monitorBox(mon) {
  const scale = mon.scaleFactor || 1;
  return { scale, left: mon.position.x / scale, top: mon.position.y / scale, width: mon.size.width / scale, height: mon.size.height / scale };
}

/** Posisi kiri-atas jendela berukuran w×h, dalam satuan logis. */
function spot(box, w, h) {
  const { left, top, width, height } = box;
  let cx;
  if (pos) cx = left + pos.mx * width;
  else cx = settings.position === "right" ? left + width - 12 - w / 2 : left + width / 2; // pengaturan lama
  const x = clamp(cx - w / 2, left, left + width - w);
  const y = clamp(top + (pos?.y || 0), top, top + height - h);
  return [Math.round(x), Math.round(y)];
}

async function placeWindow([w, h] = winSize) {
  if (!win || !T.window.currentMonitor) return;
  try {
    const mon = await T.window.currentMonitor();
    if (!mon) return;
    await win.setSize(new T.dpi.LogicalSize(w, h));
    winSize = [w, h];
    if (dragging) return; // sedang ditarik: posisi diatur Windows
    const [x, y] = spot(monitorBox(mon), w, h);
    ownMoveUntil = Date.now() + 400;
    await win.setPosition(new T.dpi.LogicalPosition(x, y));
  } catch (e) {
    console.warn("Ukuran atau posisi jendela gagal diatur", e);
  }
}

/** Selesai ditarik: simpan titik tengah island, menempel ke tengah atau ke atas layar bila dekat. */
async function savePosFromWindow() {
  try {
    const mon = await T.window.currentMonitor();
    if (!mon) return;
    const box = monitorBox(mon);
    const p = await win.outerPosition();
    const x = p.x / box.scale;
    const y = p.y / box.scale;
    let cx = x + winSize[0] / 2;
    if (Math.abs(cx - (box.left + box.width / 2)) < SNAP) cx = box.left + box.width / 2;
    let dy = y - box.top;
    if (dy < SNAP) dy = 0;
    pos = { mx: clamp((cx - box.left) / box.width, 0, 1), y: Math.max(0, Math.round(dy)) };
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch (e) {
    console.warn("Posisi island gagal disimpan", e);
  }
}

function resetPos() {
  pos = { mx: 0.5, y: 0 };
  localStorage.setItem(POS_KEY, JSON.stringify(pos));
  placeWindow();
}

// Tarik island (pil, atau bagian island yang bukan tombol/isian) untuk memindahkannya.
// Klik biasa tetap membuka island; tarikan baru dimulai setelah kursor bergeser beberapa piksel.
let press = null;
let suppressClick = false;
let moveTimer = null;
let dragGuard = null;
let pressedRecently = false; // sejak tarikan terakhir dimulai, sampai kursor bergerak lagi di island

el.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !win?.startDragging) return;
  if (e.target.closest("input, textarea, select, a, label, .tlist, button:not(#pill)")) return;
  press = { x: e.screenX, y: e.screenY };
});

window.addEventListener("pointermove", (e) => {
  if (!dragging && !e.buttons) pressedRecently = false;
  if (!press || dragging) return;
  if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < 5) return;
  press = null;
  dragging = true;
  suppressClick = true;
  el.classList.add("dragging");
  // Tarikan asli Windows: halus dan tidak tertinggal kursor.
  pressedRecently = true;
  win.startDragging().catch(() => endDrag());
  // Bila Windows tidak mengirim kabar pindah sama sekali, akhiri setelah beberapa detik.
  clearTimeout(dragGuard);
  dragGuard = setTimeout(endDrag, 4000);
});

window.addEventListener("pointerup", () => { press = null; });

// Klik di akhir tarikan bukan klik untuk membuka.
el.addEventListener("click", (e) => {
  if (!suppressClick) return;
  suppressClick = false;
  e.stopPropagation();
  e.preventDefault();
}, true);

async function endDrag() {
  if (!dragging) return;
  clearTimeout(moveTimer);
  clearTimeout(dragGuard);
  await savePosFromWindow();
  dragging = false;
  el.classList.remove("dragging");
  setTimeout(() => { suppressClick = false; }, 300);
  placeWindow();
}

// Selama ditarik, jendela terus berpindah; setelah diam sebentar, anggap selesai.
win?.onMoved?.(() => {
  if (!dragging) {
    // Masih ditarik setelah sempat diam sebentar: lanjutkan, jangan abaikan.
    if (!pressedRecently || Date.now() < ownMoveUntil) return;
    dragging = true;
    el.classList.add("dragging");
  }
  clearTimeout(dragGuard);
  clearTimeout(moveTimer);
  moveTimer = setTimeout(endDrag, 350);
});

/** Ukuran jendela untuk island setinggi h (ruang untuk bayangan di bawahnya). */
const bigSize = (h) => [520, h + 22];

/** Besarkan jendela dulu sebelum island membesar; kecilkan sesudah animasi selesai. */
async function fitWindow(stage, h) {
  clearTimeout(resizeTimer);
  let target;
  if (h) target = bigSize(h);
  // Lebar tujuan pil (bukan lebar saat ini): saat mengecil, island masih beranimasi dan masih lebar,
  // sehingga dulu jendela tetap selebar island besar dan menghalangi klik di sekitarnya.
  else target = [Math.max(80, Math.ceil(parseFloat(el.style.width) || el.getBoundingClientRect().width) + 16), 42];
  // Membesar: jendela dulu, baru island. Mengecil: island dulu, jendela menyusul.
  const shrinking = target[0] < winSize[0] || target[1] < winSize[1];
  if (shrinking) resizeTimer = setTimeout(() => placeWindow(target), MORPH_MS);
  else await placeWindow(target);
}

// ---------- Suara dan notifikasi ----------

function chime(volume) {
  // Bunyi cadangan bila src/audio/azan.mp3 belum ada.
  try {
    const ctx = new AudioContext();
    [0, 0.35, 0.7].forEach((delay, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = [659.25, 783.99, 987.77][i];
      g.gain.setValueAtTime(0, ctx.currentTime + delay);
      g.gain.linearRampToValueAtTime(0.25 * volume, ctx.currentTime + delay + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + 1.4);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + delay);
      o.stop(ctx.currentTime + delay + 1.5);
    });
  } catch (e) {
    console.warn("Bunyi gagal diputar", e);
  }
}

function playAzan(prayer) {
  if (!settings.azan || !settings.azanFor[prayer]) return;
  const volume = Math.min(1, Math.max(0, settings.volume / 100));
  stopAzan();
  audio = new Audio("audio/azan.mp3");
  audio.volume = volume;
  audio.play().catch(() => { audio = null; chime(volume); });
}

function stopAzan() {
  if (audio) { audio.pause(); audio = null; }
}

async function notify(title, body) {
  const n = T?.notification;
  if (!settings.notify || !n) return;
  try {
    let ok = await n.isPermissionGranted();
    if (!ok) ok = (await n.requestPermission()) === "granted";
    if (ok) n.sendNotification({ title, body });
  } catch (e) {
    console.warn("Notifikasi gagal", e);
  }
}

function announce(text) {
  announceEl.textContent = "";
  setTimeout(() => { announceEl.textContent = text; }, 50);
}

// ---------- Tampilan ----------

function pillHtml(info) {
  const icon = SCENES[info.icon || prevPrayer(info.prayer || "subuh")]?.icon || "";
  const left = info.mode === "after" ? esc(label(info.prayer)) : digits(safeTime(info.label || ""));
  return `<button class="pill pill-${info.mode} fade" id="pill" aria-label="Buka island">
    ${icon}<span class="a">${left}</span><span class="sep" aria-hidden="true"></span><span class="b" id="pill-b">${digits(info.value)}</span>
  </button>`;
}

function renderIdle(state, info) {
  el.innerHTML = pillHtml(info);
  pillText = info.value.length;
  el.style.width = "";
  // Lebar pil mengikuti isinya; diset dalam px supaya perubahan ukuran tetap beranimasi.
  const pill = document.getElementById("pill");
  el.style.width = `${Math.ceil(pill.scrollWidth)}px`;
  pill.addEventListener("click", () => {
    collapsedKey = null;
    peekUntil = Date.now() + PEEK_MS;
    tick();
  });
}

function renderNoData() {
  el.style.width = "";
  el.innerHTML = `<div class="pill pill-normal fade"><span class="a">Jadwal belum tersedia</span></div>`;
  el.style.width = `${Math.ceil(el.firstElementChild.scrollWidth)}px`;
}

const CHEV = (up) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"}"></path></svg>`;

function scheduleHtml(state, now) {
  const today = ymd(now);
  const row = days[today];
  if (!row) return "";
  const nextKey = state.next ? `${state.next.date}:${state.next.prayer}` : null;
  const chips = PRAYERS.map((p) => {
    const t = safeTime(row[p] || "");
    const at = new Date(`${today}T${t}:00`);
    const isNext = nextKey === `${today}:${p}`;
    const past = !isNext && at <= now;
    const cls = isNext ? "chip next" : past ? "chip past" : "chip";
    const badge = isNext ? "Berikutnya" : past ? "Lewat" : "";
    return `<li class="${cls}">${SCENES[p].icon}<span class="n">${label(p)}</span><span class="t">${digits(t)}</span><span class="badge">${badge}</span></li>`;
  }).join("");
  const date = now.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" });
  return `<div class="schedule">
    <div class="sched-head"><span>${esc(date)}</span><span>${place(settings.kabkotaName)}</span></div>
    <ul class="chips" aria-label="Jadwal sholat hari ini">${chips}</ul>
  </div>`;
}

// ---------- Task per waktu sholat ----------

const ROW_H = 34;
const listHeight = (n, max) => (n === 0 ? ROW_H : Math.min(n, max) * ROW_H + (Math.min(n, max) - 1) * 2);

/** Task blok yang sedang berjalan (untuk tombol "Task" dan panelnya). */
function blockTasks(state) {
  const cur = currentBlock(state);
  return cur ? { cur, list: tasksIn(tasks, cur.date, cur.block) } : null;
}

/** Task yang tertinggal di blok yang hampir habis, kecuali sudah dijawab "Biarkan". */
function shownLeftovers(state) {
  return state.eventKey && state.eventKey === keptKey ? [] : leftovers(tasks, state);
}

/** Tinggi island; untuk "near" dan "peektask" bergantung pada jumlah task. */
function heightFor(stage, state) {
  if (stage === "near") {
    const n = shownLeftovers(state).length;
    return n ? 150 + listHeight(n, 3) + 8 + 32 + 14 : 150;
  }
  if (stage === "peektask") {
    const n = blockTasks(state)?.list.length || 0;
    return 150 + 16 + 8 + listHeight(n, 5) + 8 + 34 + 14;
  }
  return HEIGHT[stage] || 0;
}

function changeTasks(next) {
  tasks = saveTasks(next);
  taskRev++;
}

const taskRow = (t) => `<li><label class="trow p${t.priority || 0}${t.done ? " done" : ""}">
    <input type="checkbox" id="tk-${esc(t.id)}" data-id="${esc(t.id)}"${t.done ? " checked" : ""}><span>${esc(t.text)}</span>
  </label></li>`;

function tasksPanelHtml(state) {
  const bt = blockTasks(state);
  if (!bt) return "";
  const { cur, list } = bt;
  const until = cur.end ? `sampai ${prayerName(cur.end.prayer)} ${safeTime(cur.end.time)}` : "";
  const rows = list.length
    ? `<ul class="tlist" style="max-height:${listHeight(5, 5)}px" aria-label="Task ${esc(blockName(cur.block))}">${list.map(taskRow).join("")}</ul>`
    : `<p class="tempty">Belum ada task di blok ini</p>`;
  return `<div class="tasks">
    <div class="thead"><span class="blk">${esc(blockName(cur.block))}<span class="until">${until ? ` · ${esc(until)}` : ""}</span></span>
      <button class="tlink" id="all-tasks" type="button">Semua task</button></div>
    ${rows}
    <form class="tadd" id="tadd">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
      <input id="tadd-input" type="text" maxlength="200" autocomplete="off" aria-label="Tambah task ke ${esc(blockName(cur.block))}" placeholder="Tambah ke ${esc(blockName(cur.block))}">
    </form>
  </div>`;
}

function leftoverPanelHtml(state, list) {
  const nb = nextBlock(state);
  return `<div class="tasks">
    <ul class="tlist" style="max-height:${listHeight(3, 3)}px" aria-label="Task yang belum selesai">${list.map(taskRow).join("")}</ul>
    <div class="tacts">
      <button class="more gold" id="t-move" type="button">Pindah ke ${esc(blockName(nb.block))}</button>
      <button class="more" id="t-keep" type="button">Biarkan</button>
    </div>
  </div>`;
}

function bindTasks(state) {
  el.querySelectorAll(".trow input[data-id]").forEach((box) => {
    box.addEventListener("change", () => {
      changeTasks(setDone(tasks, box.dataset.id, box.checked));
      refocus = box.id;
      if (panel) peekUntil = Math.max(peekUntil, Date.now() + FULL_MS);
      tick();
    });
  });
  document.getElementById("all-tasks")?.addEventListener("click", () => {
    T?.core?.invoke("show_tasks").catch((e) => console.warn("Jendela task gagal dibuka", e));
  });
  const input = document.getElementById("tadd-input");
  if (input) {
    // Jendela island tidak mengambil fokus saat muncul; minta fokus saat mau mengetik.
    input.addEventListener("pointerdown", () => win?.setFocus?.().catch(() => {}));
    input.addEventListener("input", () => { peekUntil = Math.max(peekUntil, Date.now() + FULL_MS); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { panel = null; peekUntil = Date.now() + PEEK_MS; tick(); }
    });
    document.getElementById("tadd").addEventListener("submit", (e) => {
      e.preventDefault();
      const cur = currentBlock(state);
      if (!cur || !input.value.trim()) return;
      changeTasks(addTask(tasks, { text: input.value, date: cur.date, block: cur.block }));
      input.value = "";
      refocus = "tadd-input";
      peekUntil = Date.now() + FULL_MS;
      tick();
    });
  }
  document.getElementById("t-move")?.addEventListener("click", () => {
    const nb = nextBlock(state);
    const ids = shownLeftovers(state).map((t) => t.id);
    if (nb && ids.length) changeTasks(moveTasks(tasks, ids, nb));
    announce(`Task dipindah ke ${blockName(nb.block)}`);
    tick();
  });
  document.getElementById("t-keep")?.addEventListener("click", () => {
    keptKey = state.eventKey;
    taskRev++;
    tick();
  });
}

function renderNear(state, stage, now = new Date()) {
  el.style.width = "";
  const isPeek = stage !== "near";
  const p = state.next.prayer;
  const left = isPeek ? [] : shownLeftovers(state);
  let extra;
  if (isPeek) {
    const bt = blockTasks(state);
    const pr = bt ? progress(bt.list) : null;
    const tLabel = pr && pr.total ? `Task ${pr.done}/${pr.total}` : "Task";
    const sOpen = panel === "schedule";
    const tOpen = panel === "tasks";
    extra = `<div class="btns">
      <button class="more${sOpen ? " on" : ""}" id="more" type="button" aria-expanded="${sOpen}">Jadwal${CHEV(sOpen)}</button>
      ${bt ? `<button class="more${tOpen ? " on" : ""}" id="tbtn" type="button" aria-expanded="${tOpen}">${tLabel}${CHEV(tOpen)}</button>` : ""}
      <button class="more sq" id="nbtn" type="button" aria-label="Notes" title="Notes"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="3"></rect><path d="M9 9h6M9 13h6M9 17h3"></path></svg></button>
    </div>`;
  } else if (left.length) {
    const cur = currentBlock(state);
    extra = `<span class="remind">${left.length} task ${esc(blockName(cur.block))}<br>belum selesai</span>`;
  } else {
    extra = `<span class="place">${place(settings.kabkotaName)}</span>`;
  }
  const below = stage === "peekfull" ? scheduleHtml(state, now)
    : stage === "peektask" ? tasksPanelHtml(state)
    : left.length ? leftoverPanelHtml(state, left) : "";
  el.innerHTML = `<div class="near fade">
    <div class="info">
      <span class="label">Menuju ${label(p)} · ${safeTime(state.next.time)}</span>
      <span class="count" id="count">${digits(formatLeft(state.msLeft))}</span>
      ${extra}
    </div>
    ${SCENES[p].window}
    <button class="collapse" id="collapse" aria-label="Kecilkan island"><span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg>
    </span></button>
  </div>${below}`;
  document.getElementById("collapse").addEventListener("click", () => {
    // Kecilkan selalu menang: tutup "intip", dan kalau sedang di rentang pengingat,
    // jangan buka otomatis lagi sampai masuk waktu.
    peekUntil = 0;
    panel = null;
    if (state.stage === "near") collapsedKey = state.eventKey;
    tick();
  });
  const toggle = (name) => {
    panel = panel === name ? null : name;
    peekUntil = Date.now() + (panel ? FULL_MS : PEEK_MS);
    refocus = name === "tasks" ? "tbtn" : "more";
    tick();
  };
  document.getElementById("more")?.addEventListener("click", () => toggle("schedule"));
  document.getElementById("tbtn")?.addEventListener("click", () => toggle("tasks"));
  document.getElementById("nbtn")?.addEventListener("click", () => {
    T?.core?.invoke("show_notes").catch((e) => console.warn("Jendela notes gagal dibuka", e));
  });
  bindTasks(state);
}

function renderTime(state) {
  el.style.width = "";
  const p = state.current.prayer;
  const s = SCENES[p];
  const c = s.colors;
  el.innerHTML = `<div class="time">
    ${s.full}
    <div class="text">
      <span class="label t1" style="color:${c.label}">${safeTime(state.current.time)} · ${place(settings.kabkotaName)}</span>
      <span class="title t2" style="color:${c.title}">Waktunya ${label(p)}</span>
      <div class="actions t3">
        <button id="ok" style="border:0;background:${c.primaryBg};color:${c.primaryFg}">Oke</button>
        <button id="mute" style="border:1.5px solid ${c.secondary};background:transparent;color:${c.secondary}">Matikan azan</button>
      </div>
    </div>
  </div>`;
  document.getElementById("ok").addEventListener("click", () => {
    dismissedKey = state.eventKey;
    stopAzan();
    tick();
  });
  document.getElementById("mute").addEventListener("click", (e) => {
    stopAzan();
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = "Azan dimatikan";
  });
}

// ---------- Siklus ----------

async function ensureDays(now) {
  const key = `${settings.kabkotaId}|${ymd(now)}`;
  if (key === loadedFor) return;
  loadedFor = key;
  const res = await loadDays(settings.kabkotaId, now);
  days = res.days;
  if (res.errors.length) console.warn("Sebagian jadwal gagal diambil", res.errors);
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try { await step(); } finally { ticking = false; }
}

async function step() {
  const now = new Date();
  await ensureDays(now);

  const state = computeState(days, now, { leadMinutes: settings.leadMinutes, dismissedKey });
  let stage = state.stage;

  // Selama masih ada ketikan di kolom tambah task, island jangan ditutup.
  const typing = document.activeElement?.id === "tadd-input" && document.activeElement.value.trim();
  if (typing) peekUntil = Math.max(peekUntil, now.getTime() + PEEK_MS);
  if (now >= peekUntil) panel = null;
  if (stage === "time") {
    snoozeUntil = 0; // masuk waktu selalu tampil, walau disembunyikan atau dikecilkan
  } else if (now < peekUntil && state.next) {
    stage = panel === "schedule" ? "peekfull" : panel === "tasks" ? "peektask" : "peek";
  } else if (stage === "near" && state.eventKey === collapsedKey) {
    stage = "idle";
  }

  if (downloaded && !installing && quietMoment(stage, state, now)) installUpdate(true);

  const hidden = now < snoozeUntil;
  if (hidden !== el.classList.contains("hidden")) {
    el.classList.toggle("hidden", hidden);
    // Saat disembunyikan, klik tembus ke aplikasi di bawahnya.
    win?.setIgnoreCursorEvents(hidden).catch(() => {});
  }
  const info = pillInfo(state, now, settings.leadMinutes);
  const key = stage === "idle"
    ? `idle|${info.mode}|${info.prayer}`
    : `${stage}|${state.eventKey || state.next?.prayer || ""}|${state.next?.date || ""}|${state.current?.prayer || ""}|${taskRev}`;

  if (key !== shownKey) {
    const h = heightFor(stage, state);
    const grow = h > 0 && (bigSize(h)[1] > winSize[1] || bigSize(h)[0] > winSize[0]);
    if (grow) await fitWindow(stage, h);
    shownKey = key;
    // Digambar ulang saat task berubah: jaga fokus dan ketikan yang belum dikirim.
    const active = el.contains(document.activeElement) ? document.activeElement : null;
    const keepId = refocus || active?.id || null;
    const draft = document.getElementById("tadd-input")?.value || "";
    refocus = null;
    el.dataset.stage = stage === "nodata" ? "idle" : stage;
    if (stage === "time") renderTime(state);
    else if (stage === "near" || stage === "peek" || stage === "peekfull" || stage === "peektask") renderNear(state, stage, now);
    else if (stage === "nodata") renderNoData();
    else renderIdle(state, info);
    el.style.height = DYNAMIC.has(stage) ? `${h}px` : "";
    const addInput = document.getElementById("tadd-input");
    if (addInput && draft && active?.id === "tadd-input") addInput.value = draft;
    if (keepId) document.getElementById(keepId)?.focus();
    if (!grow) fitWindow(stage, h);

    if (stage !== shownStage) {
      const prev = shownStage;
      shownStage = stage;
      if (stage === "near") {
        const p = state.next.prayer;
        const n = shownLeftovers(state).length;
        announce(`${label(p)} ${settings.leadMinutes} menit lagi, pukul ${safeTime(state.next.time)}${n ? `. ${n} task ${blockName(currentBlock(state).block)} belum selesai` : ""}`);
        if (!notified.has(`near:${state.eventKey}`)) {
          notified.add(`near:${state.eventKey}`);
          notify(`${label(p)} ${settings.leadMinutes} menit lagi`, `Masuk pukul ${safeTime(state.next.time)} · ${titleCase(settings.kabkotaName)}`);
        }
      } else if (stage === "time") {
        const p = state.current.prayer;
        announce(`Waktunya ${label(p)}`);
        if (!notified.has(`time:${state.eventKey}`)) {
          notified.add(`time:${state.eventKey}`);
          notify(`Waktunya ${label(p)}`, `${safeTime(state.current.time)} · ${titleCase(settings.kabkotaName)}`);
          playAzan(p);
        }
      } else if (stage === "peekfull") {
        announce("Jadwal sholat hari ini ditampilkan");
      } else if (stage === "peektask") {
        const bt = blockTasks(state);
        const pr = bt ? progress(bt.list) : { done: 0, total: 0 };
        announce(`Task ${bt ? blockName(bt.cur.block) : ""}: ${pr.total ? `${pr.done} dari ${pr.total} selesai` : "belum ada"}`);
      } else if (stage === "peek" && prev !== "peekfull" && prev !== "peektask") {
        announce(`Berikutnya ${label(state.next.prayer)} pukul ${safeTime(state.next.time)}, ${formatLeft(state.msLeft)} lagi`);
      }
    }
  } else if (stage === "near" || stage === "peek" || stage === "peekfull" || stage === "peektask") {
    const c = document.getElementById("count");
    if (c) c.innerHTML = digits(formatLeft(state.msLeft));
  } else if (stage === "idle") {
    const b = document.getElementById("pill-b");
    if (b) b.innerHTML = digits(info.value);
    if (info.value.length !== pillText) {
      // Lebar teks berubah (misalnya dari 1:00:00 ke 59:59): ukur ulang pil dan jendela.
      pillText = info.value.length;
      el.style.width = `${Math.ceil(document.getElementById("pill").scrollWidth)}px`;
      fitWindow(stage);
    }
  }
}

// Animasi: "Ikuti Windows" mematikannya bila efek animasi Windows dimatikan.
const reduceQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
function applyMotion() {
  const off = settings.motion === "off" || (settings.motion !== "on" && !!reduceQuery?.matches);
  document.body.classList.toggle("no-anim", off);
}
reduceQuery?.addEventListener?.("change", applyMotion);

function applySettings(next) {
  const locationChanged = next.kabkotaId !== settings.kabkotaId;
  settings = next;
  applyMotion();
  win?.setAlwaysOnTop(!!settings.alwaysOnTop).catch(() => {});
  if (locationChanged) loadedFor = null;
  shownKey = null;
  shownStage = null;
  tick().then(() => placeWindow(winSize));
}

// ---------- Lokasi otomatis ----------

async function autoLocate() {
  if (settings.locationMode !== "auto") return;
  if (settings.lastDetect && !settings.followMove) return;
  try {
    const hit = await detectLocation();
    const s = loadSettings();
    if (hit.id === s.kabkotaId) {
      s.lastDetect = hit;
      s.pendingLocation = null;
    } else if (!s.lastDetect) {
      // Deteksi pertama: langsung dipakai.
      Object.assign(s, { kabkotaId: hit.id, kabkotaName: hit.lokasi, lastDetect: hit, pendingLocation: null });
    } else {
      // Kota lain: jangan ganti diam-diam, tanyakan lewat Pengaturan.
      s.pendingLocation = { id: hit.id, lokasi: hit.lokasi };
      notify("Lokasi berubah?", `Kamu sepertinya di ${titleCase(hit.lokasi)}. Buka Pengaturan untuk mengganti jadwal.`);
    }
    saveSettings(s);
    applySettings(s);
    T?.event?.emit("location:detected", s);
  } catch (e) {
    console.warn("Deteksi lokasi gagal", e);
  }
}

// ---------- Pembaruan ----------
// Dicek tiap jam. Versi baru diunduh di belakang, lalu dipasang sendiri saat island diam
// (bukan dalam 30 menit menjelang waktu sholat, bukan saat masuk waktu, tidak saat panel terbuka).
// Di Windows, aplikasi keluar sebentar lalu dibuka lagi oleh installer.
// Pilihan "Pasang pembaruan" di menu tray tetap ada untuk memasang saat itu juga.

const CHECK_MS = 60 * 60 * 1000;
const QUIET_MS = 30 * 60 * 1000;     // jangan pasang bila waktu sholat tinggal 30 menit
const AFTER_QUIET_MS = 15 * 60 * 1000; // ...atau baru masuk 15 menit lalu
const RETRY_MS = 60 * 60 * 1000;
const UPDATED_KEY = "island.updatedTo";

let pendingUpdate = null;
let downloaded = false;
let downloading = false;
let installing = false;
let failedAt = 0;

async function checkUpdate(manual = false) {
  const u = T?.updater;
  if (!u || installing) return;
  try {
    const update = await u.check();
    if (!update) {
      if (manual) notify("Sudah versi terbaru", "Tidak ada pembaruan untuk Island Sholat saat ini.");
      return;
    }
    if (pendingUpdate?.version !== update.version) {
      pendingUpdate = update;
      downloaded = false;
      await T.core.invoke("set_update_available", { version: update.version });
      downloadUpdate();
    } else if (manual) {
      notify(`Pembaruan v${update.version} sedang disiapkan`, "Akan dipasang otomatis saat island sedang diam, atau pilih \"Pasang pembaruan\" di menu tray.");
    }
  } catch (e) {
    console.warn("Cek pembaruan gagal", e);
    if (manual) notify("Cek pembaruan gagal", "Periksa koneksi internet, lalu coba lagi dari menu tray.");
  }
}

async function downloadUpdate() {
  if (!pendingUpdate || downloading || downloaded) return;
  downloading = true;
  const version = pendingUpdate.version;
  try {
    await pendingUpdate.download();
    if (pendingUpdate?.version === version) downloaded = true;
  } catch (e) {
    console.warn("Pembaruan gagal diunduh", e);
  } finally {
    downloading = false;
  }
}

/** Saat yang aman untuk restart: island diam dan tidak dekat waktu sholat. */
function quietMoment(stage, state, now) {
  if (stage !== "idle" || now < peekUntil) return false;
  if (!state.next || state.next.at - now <= QUIET_MS) return false;
  if (state.current && now - state.current.at < AFTER_QUIET_MS) return false;
  return Date.now() - failedAt > RETRY_MS;
}

async function installUpdate(auto = false) {
  if (!pendingUpdate || installing) return;
  installing = true;
  try {
    stopAzan();
    localStorage.setItem(UPDATED_KEY, pendingUpdate.version);
    if (downloaded) await pendingUpdate.install();
    else await pendingUpdate.downloadAndInstall();
    // Di Windows installer sudah menutup dan membuka lagi aplikasi; ini untuk sistem lain.
    await T.process?.relaunch?.();
  } catch (e) {
    installing = false;
    failedAt = Date.now();
    localStorage.removeItem(UPDATED_KEY);
    console.warn("Pembaruan gagal dipasang", e);
    notify("Pembaruan gagal", auto
      ? "Akan dicoba lagi nanti. Island tetap berjalan dengan versi sekarang."
      : "Coba lagi nanti dari menu tray. Island tetap berjalan dengan versi sekarang.");
  }
}

/** Sesudah dibuka lagi oleh installer: beri tahu versi barunya. */
async function announceUpdated() {
  const to = localStorage.getItem(UPDATED_KEY);
  if (!to) return;
  localStorage.removeItem(UPDATED_KEY);
  try {
    const v = await T?.app?.getVersion?.();
    if (v === to) notify("Island Sholat diperbarui", `Sekarang memakai versi ${v}.`);
  } catch { /* tidak penting */ }
}

async function ensureAutostart() {
  // Saat pertama kali jalan, aktifkan autostart sesuai pengaturan default.
  const a = T?.autostart;
  if (!a || localStorage.getItem("island.autostartInit")) return;
  try {
    if (settings.autostart && !(await a.isEnabled())) await a.enable();
    localStorage.setItem("island.autostartInit", "1");
  } catch (e) {
    console.warn("Autostart gagal diaktifkan", e);
  }
}

// ---------- Mulai ----------

async function start() {
  try { await win?.setIgnoreCursorEvents(false); } catch { /* versi lama */ }
  applySettings(settings);
  ensureAutostart();
  autoLocate();
  announceUpdated();
  startSync({ place: () => ({ id: settings.kabkotaId, name: settings.kabkotaName }) })
    .catch((e) => console.warn("Sinkron gagal dimulai", e));
  setTimeout(checkUpdate, 60 * 1000);
  setInterval(checkUpdate, CHECK_MS);

  if (T?.event) {
    await T.event.listen("island:reset-pos", () => resetPos());
    await T.event.listen("island:peek", () => { collapsedKey = null; peekUntil = Date.now() + PEEK_MS; snoozeUntil = 0; tick(); });
    await T.event.listen("update:install", () => installUpdate());
    await T.event.listen("update:check", () => checkUpdate(true));
    await T.event.listen("tasks:changed", () => { tasks = loadTasks(); taskRev++; tick(); });
    await T.event.listen("island:snooze", (e) => { snoozeUntil = Date.now() + (Number(e.payload) || 60) * 60000; tick(); });
    await T.event.listen("settings:changed", (e) => applySettings({ ...loadSettings(), ...(e.payload || {}) }));
    await T.event.listen("schedule:refresh", async () => {
      await loadDays(settings.kabkotaId, new Date(), { force: true });
      loadedFor = null;
      shownKey = null;
      tick();
    });
  }

  // Dihitung ulang dari jam sungguhan tiap detik, jadi tetap tepat setelah sleep.
  setInterval(tick, 1000);
  document.addEventListener("visibilitychange", tick);
}

start();
