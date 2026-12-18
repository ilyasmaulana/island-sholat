import { computeState, formatLeft, ymd, PRAYERS } from "./schedule.js";
import { loadSettings, loadDays } from "./store.js";
import { SCENES } from "./scenes.js";

const T = window.__TAURI__;
const win = T?.window?.getCurrentWindow?.();
const el = document.getElementById("island");
const announceEl = document.getElementById("announce");

const PEEK_MS = 8000;
const HHMM = /^\d{2}:\d{2}$/;

let settings = loadSettings();
let days = {};
let loadedFor = null;          // "id|YYYY-MM-DD" yang jadwalnya sudah dimuat
let dismissedKey = null;       // waktu sholat yang sudah ditutup dengan "Oke"
let peekUntil = 0;
let snoozeUntil = 0;
let shownStage = null;
let shownKey = null;
let notified = new Set();
let audio = null;

const label = (p) => SCENES[p]?.name ?? p;
const safeTime = (t) => (HHMM.test(t) ? t : "--:--");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** "KOTA TANGERANG SELATAN" → "Kota Tangerang Selatan" */
const place = (n) => esc(String(n || "").toLowerCase().replace(/(^|[\s.])([a-z])/g, (m, a, b) => a + b.toUpperCase()));
/** Digit selebar sama, tapi titik dua tetap rapat. */
const digits = (t) => esc(t).replace(/:/g, '<span class="colon">:</span>');
const prevPrayer = (p) => PRAYERS[(PRAYERS.indexOf(p) + PRAYERS.length - 1) % PRAYERS.length];

// ---------- Jendela ----------

async function placeWindow() {
  if (!win || !T.window.currentMonitor) return;
  try {
    const mon = await T.window.currentMonitor();
    if (!mon) return;
    const scale = mon.scaleFactor || 1;
    const left = mon.position.x / scale;
    const top = mon.position.y / scale;
    const width = mon.size.width / scale;
    const x = settings.position === "right" ? left + width - 520 - 12 : left + (width - 520) / 2;
    await win.setPosition(new T.dpi.LogicalPosition(Math.round(x), Math.round(top)));
    await win.setAlwaysOnTop(!!settings.alwaysOnTop);
  } catch (e) {
    console.warn("Posisi jendela gagal diatur", e);
  }
}

let clickThrough = null;
async function setClickThrough(on) {
  if (!win || clickThrough === on) return;
  clickThrough = on;
  try { await win.setIgnoreCursorEvents(on); } catch (e) { console.warn(e); }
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

function renderIdle(state) {
  const icon = SCENES[state.current?.prayer || prevPrayer(state.next?.prayer || "subuh")]?.icon || "";
  el.innerHTML = `<div class="pill fade">${icon}<span class="t">${digits(safeTime(state.next?.time || ""))}</span></div>`;
  el.setAttribute("aria-label", state.next ? `Berikutnya ${label(state.next.prayer)} pukul ${safeTime(state.next.time)}` : "");
}

function renderNoData() {
  el.innerHTML = `<div class="pill fade"><span class="t">Jadwal belum tersedia</span></div>`;
}

function renderNear(state) {
  const p = state.next.prayer;
  el.innerHTML = `<div class="near fade">
    <div class="info">
      <span class="label">Menuju ${label(p)} · ${safeTime(state.next.time)}</span>
      <span class="count" id="count">${digits(formatLeft(state.msLeft))}</span>
      <span class="place">${place(settings.kabkotaName)}</span>
    </div>
    ${SCENES[p].window}
  </div>`;
}

function renderTime(state) {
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

async function tick() {
  const now = new Date();
  await ensureDays(now);

  let state = computeState(days, now, { leadMinutes: settings.leadMinutes, dismissedKey });
  let stage = state.stage;

  if (stage === "time") {
    snoozeUntil = 0; // masuk waktu selalu tampil, walau sedang disembunyikan
  } else if (now < peekUntil && state.next) {
    stage = "peek";
  }

  el.classList.toggle("hidden", now < snoozeUntil);
  const key = `${stage}|${state.eventKey || state.next?.prayer || ""}`;

  if (key !== shownKey) {
    shownKey = key;
    el.dataset.stage = stage;
    if (stage === "time") renderTime(state);
    else if (stage === "near" || stage === "peek") renderNear(state);
    else if (stage === "nodata") renderNoData();
    else renderIdle(state);

    // Klik hanya diterima saat ada tombol; selebihnya klik tembus ke aplikasi di bawahnya.
    setClickThrough(stage !== "time");

    if (stage !== shownStage) {
      shownStage = stage;
      if (stage === "near") {
        const p = state.next.prayer;
        announce(`${label(p)} ${settings.leadMinutes} menit lagi, pukul ${safeTime(state.next.time)}`);
        if (!notified.has(`near:${state.eventKey}`)) {
          notified.add(`near:${state.eventKey}`);
          notify(`${label(p)} ${settings.leadMinutes} menit lagi`, `Masuk pukul ${safeTime(state.next.time)} · ${settings.kabkotaName}`);
        }
      } else if (stage === "time") {
        const p = state.current.prayer;
        announce(`Waktunya ${label(p)}`);
        if (!notified.has(`time:${state.eventKey}`)) {
          notified.add(`time:${state.eventKey}`);
          notify(`Waktunya ${label(p)}`, `${safeTime(state.current.time)} · ${settings.kabkotaName}`);
          playAzan(p);
        }
      } else if (stage === "peek") {
        announce(`Berikutnya ${label(state.next.prayer)} pukul ${safeTime(state.next.time)}, ${formatLeft(state.msLeft)} lagi`);
      }
    }
  } else if (stage === "near" || stage === "peek") {
    const c = document.getElementById("count");
    if (c) c.innerHTML = digits(formatLeft(state.msLeft));
  }
}

function applySettings(next) {
  const locationChanged = next.kabkotaId !== settings.kabkotaId;
  settings = next;
  document.body.classList.toggle("no-anim", !settings.animation);
  if (locationChanged) loadedFor = null;
  shownKey = null;
  placeWindow();
  tick();
}

// ---------- Mulai ----------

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

async function start() {
  applySettings(settings);
  ensureAutostart();

  if (T?.event) {
    await T.event.listen("island:peek", () => { peekUntil = Date.now() + PEEK_MS; snoozeUntil = 0; tick(); });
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
