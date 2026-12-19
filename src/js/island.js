import { computeState, formatLeft, pillInfo, ymd, PRAYERS } from "./schedule.js";
import { loadSettings, saveSettings, loadDays, detectLocation } from "./store.js";
import { SCENES } from "./scenes.js";

const T = window.__TAURI__;
const win = T?.window?.getCurrentWindow?.();
const el = document.getElementById("island");
const announceEl = document.getElementById("announce");

const PEEK_MS = 8000;
const HHMM = /^\d{2}:\d{2}$/;
const BIG = { near: [520, 172], peek: [520, 172], time: [520, 190] };
const MORPH_MS = 650;

let settings = loadSettings();
let days = {};
let loadedFor = null;          // "id|YYYY-MM-DD" yang jadwalnya sudah dimuat
let dismissedKey = null;       // waktu sholat yang sudah ditutup dengan "Oke"
let collapsedKey = null;       // pengingat yang sudah dikecilkan
let peekUntil = 0;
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

async function placeWindow([w, h] = winSize) {
  if (!win || !T.window.currentMonitor) return;
  try {
    const mon = await T.window.currentMonitor();
    if (!mon) return;
    const scale = mon.scaleFactor || 1;
    const left = mon.position.x / scale;
    const top = mon.position.y / scale;
    const width = mon.size.width / scale;
    const x = settings.position === "right" ? left + width - w - 12 : left + (width - w) / 2;
    await win.setSize(new T.dpi.LogicalSize(w, h));
    await win.setPosition(new T.dpi.LogicalPosition(Math.round(x), Math.round(top)));
    winSize = [w, h];
  } catch (e) {
    console.warn("Ukuran atau posisi jendela gagal diatur", e);
  }
}

/** Besarkan jendela dulu sebelum island membesar; kecilkan sesudah animasi selesai. */
async function fitWindow(stage) {
  clearTimeout(resizeTimer);
  if (BIG[stage]) {
    await placeWindow(BIG[stage]);
  } else {
    const w = Math.ceil(el.getBoundingClientRect().width) + 16;
    const target = [Math.max(80, w), 42];
    if (winSize[0] > target[0]) resizeTimer = setTimeout(() => placeWindow(target), MORPH_MS);
    else await placeWindow(target);
  }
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

function renderNear(state, isPeek) {
  el.style.width = "";
  const p = state.next.prayer;
  el.innerHTML = `<div class="near fade">
    <div class="info">
      <span class="label">Menuju ${label(p)} · ${safeTime(state.next.time)}</span>
      <span class="count" id="count">${digits(formatLeft(state.msLeft))}</span>
      <span class="place">${place(settings.kabkotaName)}</span>
    </div>
    ${SCENES[p].window}
    <button class="collapse" id="collapse" aria-label="Kecilkan island"><span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg>
    </span></button>
  </div>`;
  document.getElementById("collapse").addEventListener("click", () => {
    // Kecilkan selalu menang: tutup "intip", dan kalau sedang di rentang pengingat,
    // jangan buka otomatis lagi sampai masuk waktu.
    peekUntil = 0;
    if (state.stage === "near") collapsedKey = state.eventKey;
    tick();
  });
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

  if (stage === "time") {
    snoozeUntil = 0; // masuk waktu selalu tampil, walau disembunyikan atau dikecilkan
  } else if (now < peekUntil && state.next) {
    stage = "peek";
  } else if (stage === "near" && state.eventKey === collapsedKey) {
    stage = "idle";
  }

  const hidden = now < snoozeUntil;
  if (hidden !== el.classList.contains("hidden")) {
    el.classList.toggle("hidden", hidden);
    // Saat disembunyikan, klik tembus ke aplikasi di bawahnya.
    win?.setIgnoreCursorEvents(hidden).catch(() => {});
  }
  const info = pillInfo(state, now, settings.leadMinutes);
  const key = stage === "idle"
    ? `idle|${info.mode}|${info.prayer}`
    : `${stage}|${state.eventKey || state.next?.prayer || ""}`;

  if (key !== shownKey) {
    const grow = BIG[stage] && !BIG[shownStage];
    if (grow) await fitWindow(stage);
    shownKey = key;
    el.dataset.stage = stage === "nodata" ? "idle" : stage;
    if (stage === "time") renderTime(state);
    else if (stage === "near" || stage === "peek") renderNear(state, stage === "peek");
    else if (stage === "nodata") renderNoData();
    else renderIdle(state, info);
    if (!grow) fitWindow(stage);

    if (stage !== shownStage) {
      shownStage = stage;
      if (stage === "near") {
        const p = state.next.prayer;
        announce(`${label(p)} ${settings.leadMinutes} menit lagi, pukul ${safeTime(state.next.time)}`);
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
      } else if (stage === "peek") {
        announce(`Berikutnya ${label(state.next.prayer)} pukul ${safeTime(state.next.time)}, ${formatLeft(state.msLeft)} lagi`);
      }
    }
  } else if (stage === "near" || stage === "peek") {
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

function applySettings(next) {
  const locationChanged = next.kabkotaId !== settings.kabkotaId;
  settings = next;
  document.body.classList.toggle("no-anim", !settings.animation);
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
// Versi baru tidak dipasang diam-diam: muncul notifikasi, titik di ikon tray,
// dan pilihan "Pasang pembaruan" di menu tray. Dipasang saat pilihan itu diklik.

let pendingUpdate = null;
let installing = false;

async function checkUpdate() {
  const u = T?.updater;
  if (!u || installing) return;
  try {
    const update = await u.check();
    if (!update) return;
    const isNew = pendingUpdate?.version !== update.version;
    pendingUpdate = update;
    if (!isNew) return;
    await T.core.invoke("set_update_available", { version: update.version });
    notify("Pembaruan tersedia", `Island Sholat v${update.version} siap dipasang. Klik ikon bulan sabit di tray, lalu pilih "Pasang pembaruan".`);
  } catch (e) {
    console.warn("Cek pembaruan gagal", e);
  }
}

async function installUpdate() {
  if (!pendingUpdate || installing) return;
  installing = true;
  try {
    stopAzan();
    await pendingUpdate.downloadAndInstall();
    await T.process?.relaunch?.();
  } catch (e) {
    installing = false;
    console.warn("Pembaruan gagal dipasang", e);
    notify("Pembaruan gagal", "Coba lagi nanti dari menu tray. Island tetap berjalan dengan versi sekarang.");
  }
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
  setTimeout(checkUpdate, 60 * 1000);
  setInterval(checkUpdate, 6 * 60 * 60 * 1000);

  if (T?.event) {
    await T.event.listen("island:peek", () => { collapsedKey = null; peekUntil = Date.now() + PEEK_MS; snoozeUntil = 0; tick(); });
    await T.event.listen("update:install", () => installUpdate());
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
