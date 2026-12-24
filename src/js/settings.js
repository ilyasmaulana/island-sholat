import { loadSettings, saveSettings, searchKabkota, fetchMonth, cachedMonth, detectLocation } from "./store.js";
import { PRAYERS, ym } from "./schedule.js";
import { SCENES } from "./scenes.js";
import { syncConfigured, WEB_APP_URL } from "./config.js";

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
let s = loadSettings();

function commit(patch) {
  s = { ...s, ...patch };
  saveSettings(s);
  // Island ada di jendela lain; kirim pengaturan lewat event supaya langsung berlaku.
  T?.event?.emit("settings:changed", s);
}

const titleCase = (n) => String(n || "").toLowerCase().replace(/(^|[\s.])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const ICONS = {
  pin: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#E3B65C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21z"></path><circle cx="12" cy="9.5" r="2.5"></circle></svg>',
  warn: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#F0A868" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2L12 3z"></path><path d="M12 10v5"></path><path d="M12 18h.01"></path></svg>',
  ring: '<svg class="spin" width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="#3A4544" stroke-width="2.5"></circle><path d="M12 3a9 9 0 0 1 9 9" stroke="#E3B65C" stroke-width="2.5" stroke-linecap="round"></path></svg>',
};
let detecting = false;
let detectError = null;

function button(text, cls, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `btn ${cls || ""}`;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

function renderLocation() {
  $("kota-sekarang").textContent = titleCase(s.kabkotaName);
  const auto = s.locationMode === "auto";
  $("auto-panel").hidden = !auto;
  $("follow-row").hidden = !auto;
  $("manual-panel").hidden = auto;
  document.querySelectorAll('input[name="locmode"]').forEach((r) => { r.checked = r.value === s.locationMode; });

  const box = $("auto-panel");
  const actions = $("loc-actions");
  actions.replaceChildren();
  box.classList.remove("ask", "fail");
  if (detecting) {
    $("loc-icon").innerHTML = ICONS.ring;
    $("loc-title").textContent = "Mencari lokasimu…";
    $("loc-sub").textContent = "Jadwal lama tetap dipakai sampai lokasi ditemukan.";
  } else if (s.pendingLocation) {
    box.classList.add("ask");
    $("loc-icon").innerHTML = ICONS.pin;
    $("loc-title").textContent = `Kamu sepertinya di ${titleCase(s.pendingLocation.lokasi)}`;
    $("loc-sub").textContent = `Jadwal sekarang masih memakai ${titleCase(s.kabkotaName)}.`;
    const p = s.pendingLocation;
    actions.append(
      button(`Ganti ke ${titleCase(p.lokasi).replace(/^(Kota|Kab\.) /, "")}`, "primary", () => applyDetected({ ...p, source: s.lastDetect?.source, at: Date.now() })),
      button("Tetap di sini", "", () => commit({ pendingLocation: null }) || renderLocation()),
    );
  } else if (detectError) {
    box.classList.add("fail");
    $("loc-icon").innerHTML = ICONS.warn;
    $("loc-title").textContent = "Lokasi tidak bisa dideteksi";
    $("loc-sub").textContent = `${detectError} Jadwal ${titleCase(s.kabkotaName)} tetap dipakai.`;
    actions.append(
      button("Coba lagi", "", redetect),
      button("Pilih manual", "", () => { commit({ locationMode: "manual" }); renderLocation(); }),
    );
  } else {
    const d = s.lastDetect;
    $("loc-icon").innerHTML = ICONS.pin;
    $("loc-title").textContent = titleCase(s.kabkotaName);
    $("loc-sub").textContent = d
      ? `${d.source} · dicek ${new Date(d.at).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
      : "Belum pernah dideteksi";
    actions.append(button("Deteksi ulang", "", redetect));
  }

  const entry = cachedMonth(s.kabkotaId, ym(new Date()));
  $("jadwal-status").textContent = entry
    ? `Tersimpan, diperbarui ${new Date(entry.savedAt).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })}`
    : "Belum tersimpan untuk bulan ini";
}

async function applyDetected(hit) {
  try {
    await fetchMonth(hit.id, ym(new Date()));
    commit({ kabkotaId: hit.id, kabkotaName: hit.lokasi, lastDetect: { ...hit, at: Date.now() }, pendingLocation: null });
    detectError = null;
  } catch {
    detectError = "Jadwal untuk lokasi itu gagal diambil.";
  }
  renderLocation();
}

async function redetect() {
  detecting = true;
  detectError = null;
  renderLocation();
  try {
    const hit = await detectLocation();
    detecting = false;
    if (hit.id === s.kabkotaId || !s.lastDetect) await applyDetected(hit);
    else { commit({ pendingLocation: { id: hit.id, lokasi: hit.lokasi }, lastDetect: { ...s.lastDetect, source: hit.source } }); renderLocation(); }
  } catch (err) {
    detecting = false;
    detectError = "Periksa koneksi internet, atau nyalakan layanan lokasi Windows.";
    console.warn(err);
    renderLocation();
  }
}

document.querySelectorAll('input[name="locmode"]').forEach((r) => {
  r.addEventListener("change", () => {
    if (!r.checked) return;
    commit({ locationMode: r.value });
    renderLocation();
    if (r.value === "auto" && !s.lastDetect) redetect();
  });
});

// Island mendeteksi lokasi saat mulai; tampilkan hasilnya di sini juga.
T?.event?.listen("location:detected", (e) => { s = { ...s, ...(e.payload || {}) }; renderLocation(); });

// ---------- Lokasi ----------

$("cari-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("cari").value;
  const status = $("cari-status");
  const list = $("hasil");
  if (!q.trim()) return;
  status.textContent = "Mencari…";
  list.replaceChildren();
  try {
    const rows = await searchKabkota(q);
    if (!rows.length) {
      status.textContent = "Tidak ada hasil. Coba kata lain, misalnya nama kota saja.";
      $("hasil-wrap").hidden = true;
      return;
    }
    for (const r of rows) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "kabkota";
      input.value = r.id;
      input.checked = r.id === s.kabkotaId;
      input.addEventListener("change", () => chooseLocation(r));
      label.append(input, document.createTextNode(r.lokasi));
      list.append(label);
    }
    $("hasil-wrap").hidden = false;
    status.textContent = `${rows.length} hasil. Pilih salah satu.`;
  } catch (err) {
    status.textContent = "Pencarian gagal. Periksa koneksi internet lalu coba lagi.";
    console.warn(err);
  }
});

async function chooseLocation(r) {
  const status = $("cari-status");
  status.textContent = `Mengambil jadwal ${r.lokasi}…`;
  try {
    await fetchMonth(r.id, ym(new Date()));
    commit({ kabkotaId: r.id, kabkotaName: r.lokasi, pendingLocation: null });
    status.textContent = `Lokasi diganti ke ${r.lokasi}.`;
    renderLocation();
  } catch (err) {
    status.textContent = "Jadwal untuk lokasi ini gagal diambil. Lokasi tidak diganti.";
    console.warn(err);
  }
}

// ---------- Pilihan lain ----------

function bindRadios(name, key, parse = (v) => v) {
  document.querySelectorAll(`input[name="${name}"]`).forEach((r) => {
    r.checked = String(s[key]) === r.value;
    r.addEventListener("change", () => r.checked && commit({ [key]: parse(r.value) }));
  });
}

function bindSwitches() {
  document.querySelectorAll("input[data-key]").forEach((c) => {
    c.checked = !!s[c.dataset.key];
    c.addEventListener("change", () => commit({ [c.dataset.key]: c.checked }));
  });
}

function renderChips() {
  const wrap = $("chips");
  wrap.replaceChildren();
  for (const p of PRAYERS) {
    const label = document.createElement("label");
    label.className = "chip";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = !!s.azanFor[p];
    input.addEventListener("change", () => commit({ azanFor: { ...s.azanFor, [p]: input.checked } }));
    const span = document.createElement("span");
    span.textContent = SCENES[p].name;
    label.append(input, span);
    wrap.append(label);
  }
}

function bindVolume() {
  const v = $("vol");
  const text = $("vol-teks");
  const show = () => {
    text.textContent = `${v.value}%`;
    v.setAttribute("aria-valuetext", `${v.value} persen`);
  };
  v.value = s.volume;
  show();
  v.addEventListener("input", show);
  v.addEventListener("change", () => commit({ volume: Number(v.value) }));
}

async function bindAutostart() {
  const c = $("autostart");
  const a = T?.autostart;
  if (!a) { c.checked = s.autostart; c.disabled = true; return; }
  try { c.checked = await a.isEnabled(); } catch { c.checked = s.autostart; }
  c.addEventListener("change", async () => {
    try {
      if (c.checked) await a.enable(); else await a.disable();
      commit({ autostart: c.checked });
    } catch (err) {
      c.checked = !c.checked;
      console.warn("Autostart gagal diubah", err);
    }
  });
}

$("perbarui").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  b.textContent = "Memperbarui…";
  try {
    await fetchMonth(s.kabkotaId, ym(new Date()));
    T?.event?.emit("schedule:refresh");
    b.textContent = "Perbarui";
  } catch (err) {
    b.textContent = "Gagal, coba lagi";
    console.warn(err);
  } finally {
    b.disabled = false;
    renderLocation();
  }
});

T?.app?.getVersion?.().then((v) => { $("versi").textContent = v; }).catch(() => {});
renderLocation();
bindRadios("lead", "leadMinutes", Number);
document.getElementById("pos-reset")?.addEventListener("click", () => {
  T?.event?.emit("island:reset-pos");
});
bindRadios("motion", "motion");

// ---------- Sinkron dengan HP ----------
// Login dijalankan oleh jendela island (pemegang sesi); di sini hanya formulir dan status.
function renderSync(st = { state: "off" }) {
  const on = !!st.email && st.state !== "off";
  const ready = syncConfigured();
  $("sync-form").hidden = on || !ready;
  $("sync-on").hidden = !on;
  $("sync-login").disabled = st.state === "syncing";
  $("sync-login").textContent = st.state === "syncing" && !on ? "Masuk…" : "Masuk";
  if (on) {
    $("sync-who").textContent = `Masuk sebagai ${st.email}`;
    $("sync-when").textContent = st.state === "syncing" ? "Menyinkronkan…"
      : st.at ? `Tersinkron ${new Date(st.at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}` : "";
  }
  $("sync-msg").textContent = !ready ? "Sinkron belum aktif di versi ini." : st.error || "";
  $("sync-help").textContent = ready ? `Di HP, buka ${WEB_APP_URL} di Chrome lalu masuk dengan akun yang sama.` : "";
}
renderSync();
T?.event?.listen("sync:status", (e) => renderSync(e.payload || {}));
T?.event?.emit("sync:get-status");
window.addEventListener("focus", () => T?.event?.emit("sync:get-status"));
$("sync-form").addEventListener("submit", (e) => {
  e.preventDefault();
  T?.event?.emit("sync:login", { email: $("sync-email").value, password: $("sync-pass").value });
  $("sync-pass").value = "";
});
$("sync-now").addEventListener("click", () => T?.event?.emit("sync:now"));
$("sync-out").addEventListener("click", () => T?.event?.emit("sync:logout"));
// Beri tahu bila Windows sedang meminta animasi dikurangi, karena itu yang membuat island diam.
const reduceQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
function motionHint() {
  const sys = s.motion === "system";
  $("motion-hint").textContent = sys && reduceQuery?.matches
    ? "Efek animasi Windows sedang mati, jadi island tidak beranimasi. Pilih \"Selalu\" untuk tetap menyalakannya."
    : "";
}
motionHint();
reduceQuery?.addEventListener?.("change", motionHint);
document.querySelectorAll('input[name="motion"]').forEach((r) => r.addEventListener("change", () => setTimeout(motionHint)));
bindSwitches();
renderChips();
bindVolume();
bindAutostart();
