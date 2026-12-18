import { loadSettings, saveSettings, searchKabkota, fetchMonth, cachedMonth } from "./store.js";
import { PRAYERS, ym } from "./schedule.js";
import { SCENES } from "./scenes.js";

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
let s = loadSettings();

function commit(patch) {
  s = { ...s, ...patch };
  saveSettings(s);
  // Island ada di jendela lain; kirim pengaturan lewat event supaya langsung berlaku.
  T?.event?.emit("settings:changed", s);
}

function renderLocation() {
  $("kota-sekarang").textContent = s.kabkotaName;
  const entry = cachedMonth(s.kabkotaId, ym(new Date()));
  $("jadwal-status").textContent = entry
    ? `Tersimpan, diperbarui ${new Date(entry.savedAt).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })}`
    : "Belum tersimpan untuk bulan ini";
}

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
    commit({ kabkotaId: r.id, kabkotaName: r.lokasi });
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

renderLocation();
bindRadios("lead", "leadMinutes", Number);
bindRadios("position", "position");
bindSwitches();
renderChips();
bindVolume();
bindAutostart();
