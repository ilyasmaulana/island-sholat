// Jendela "Notes": daftar di kiri, editor di kanan. Data sama dengan notes di web app HP (lewat sync.js).
import { newId } from "./tasks.js";
import { loadNotes, saveNotes, liveNotes, folderList, searchNotes } from "./notestore.js";

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const MAX_TITLE = 200;
const MAX_BODY = 20000;
const SAVE_MS = 600;

let notes = loadNotes();
let selected = null; // id note yang terbuka
let draft = null; // note baru yang belum disimpan (belum ada isinya)
let q = "";
let folder = "";
let timer = null;
let undo = null; // note yang baru dihapus

const ICON = {
  pin: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 6 4 3v2H6v-2l4-3-1-6z"></path><path d="M12 15v5"></path></svg>',
  pinSmall: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9 4h6l-1 6 4 3v2h-5v5h-2v-5H6v-2l4-3-1-6z"></path></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"></path></svg>',
  back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>',
  note: '<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="3"></rect><path d="M9 9h6M9 13h6M9 17h3"></path></svg>',
};

function announce(text) {
  $("announce").textContent = "";
  setTimeout(() => { $("announce").textContent = text; }, 50);
}

const firstLine = (s) => String(s || "").split("\n").find((l) => l.trim()) || "";
const titleOf = (n) => n.title.trim() || firstLine(n.body).slice(0, 80) || "Tanpa judul";
const preview = (n) => (n.title.trim() ? n.body : n.body.split("\n").slice(1).join("\n")).replace(/\s+/g, " ").trim().slice(0, 160);

function when(ms) {
  const d = new Date(ms);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

const current = () => (draft && draft.id === selected ? draft : notes.find((n) => n.id === selected && !n.deleted)) || null;

// ---------- Daftar ----------

function renderList() {
  const folders = folderList(notes);
  if (folder && !folders.includes(folder)) folder = "";
  $("folders").innerHTML = folders.length
    ? `<button type="button" data-folder="" aria-pressed="${!folder}">Semua</button>${folders.map((f) =>
      `<button type="button" data-folder="${esc(f)}" aria-pressed="${folder === f}">${esc(f)}</button>`).join("")}`
    : "";
  const all = liveNotes(notes);
  const shown = searchNotes(folder ? all.filter((n) => n.folder === folder) : all, q);
  $("list").innerHTML = shown.map((n) => `<li><button class="item" type="button" data-id="${esc(n.id)}" aria-current="${n.id === selected}">
      <strong>${n.pinned ? ICON.pinSmall : ""}<span>${esc(titleOf(n))}</span></strong>
      ${preview(n) ? `<span class="pre">${esc(preview(n))}</span>` : ""}
      <span class="when">${esc(when(n.updatedAt))}${n.folder && !folder ? ` · ${esc(n.folder)}` : ""}</span>
    </button></li>`).join("");
  if (!shown.length) {
    $("list").innerHTML = `<li><p class="empty">${all.length ? "Tidak ada note yang cocok." : "Belum ada notes. Tekan “Note baru” untuk menulis. Notes dari HP muncul di sini setelah kamu masuk di Pengaturan › Sinkron dengan HP."}</p></li>`;
  }
}

$("folders").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-folder]");
  if (!b) return;
  folder = b.dataset.folder;
  renderList();
});

$("list").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-id]");
  if (b) open(b.dataset.id);
});

$("q").addEventListener("input", () => { q = $("q").value; renderList(); });
$("new").addEventListener("click", () => open(null));

// ---------- Editor ----------

function renderBlank() {
  document.body.classList.remove("editing");
  $("pane").innerHTML = `<div class="blank">${ICON.note}
    ${undo ? `<p>Note “${esc(titleOf(undo))}” dihapus.</p><button class="icon" id="undo" type="button">Urungkan</button>`
    : `<p>Pilih note di kiri, atau buat yang baru.<br><kbd>Ctrl</kbd> + <kbd>N</kbd> note baru · <kbd>Ctrl</kbd> + <kbd>F</kbd> cari</p>`}
  </div>`;
  $("undo")?.addEventListener("click", () => {
    const n = undo;
    undo = null;
    notes = saveNotes(notes.map((x) => (x.id === n.id ? { ...x, deleted: false, updatedAt: Date.now() } : x)));
    open(n.id);
    announce("Note dikembalikan");
  });
}

function open(id) {
  flush();
  undo = null;
  if (id === null) {
    const now = Date.now();
    draft = { id: newId(now), title: "", body: "", folder, pinned: false, deleted: false, createdAt: now, updatedAt: now };
    selected = draft.id;
  } else {
    draft = null;
    selected = id;
  }
  const n = current();
  if (!n) { selected = null; renderList(); return renderBlank(); }
  document.body.classList.add("editing");
  const folders = folderList(notes);
  $("pane").innerHTML = `<div class="bar">
      <button class="icon back" id="e-back" type="button" aria-label="Kembali ke daftar">${ICON.back}</button>
      <span class="saved" id="e-saved" role="status">${draft ? "" : `Diubah ${esc(when(n.updatedAt))}`}</span>
      <button class="icon" id="e-pin" type="button" aria-pressed="${!!n.pinned}" title="Sematkan di atas">${ICON.pin}<span>${n.pinned ? "Tersemat" : "Sematkan"}</span></button>
      <button class="icon danger" id="e-del" type="button" title="Hapus note">${ICON.trash}<span>Hapus</span></button>
    </div>
    <div class="ebody">
      <label class="sr-only" for="e-title">Judul</label>
      <input class="etitle" id="e-title" maxlength="${MAX_TITLE}" placeholder="Judul" value="${esc(n.title)}" autocomplete="off">
      <label class="sr-only" for="e-folder">Folder</label>
      <input class="efolder" id="e-folder" maxlength="60" placeholder="Folder (opsional)" list="e-folders" value="${esc(n.folder)}" autocomplete="off">
      <datalist id="e-folders">${folders.map((f) => `<option value="${esc(f)}"></option>`).join("")}</datalist>
      <label class="sr-only" for="e-body">Isi</label>
      <textarea class="etext" id="e-body" maxlength="${MAX_BODY}" placeholder="Tulis di sini"></textarea>
    </div>`;
  $("e-body").value = n.body;
  ["e-title", "e-body", "e-folder"].forEach((i) => $(i).addEventListener("input", onInput));
  $("e-pin").addEventListener("click", togglePin);
  $("e-del").addEventListener("click", remove);
  $("e-back").addEventListener("click", () => { flush(); selected = null; draft = null; renderList(); renderBlank(); $("q").focus(); });
  renderList();
  (draft ? $("e-title") : $("e-body")).focus();
}

function onInput() {
  $("e-saved").textContent = "Menyimpan…";
  clearTimeout(timer);
  timer = setTimeout(commit, SAVE_MS);
}

/** Simpan isi editor. Note baru yang masih kosong tidak disimpan. */
function commit() {
  clearTimeout(timer);
  timer = null;
  const n = current();
  if (!n || !$("e-title")) return;
  const title = $("e-title").value.slice(0, MAX_TITLE);
  const body = $("e-body").value.slice(0, MAX_BODY);
  const f = $("e-folder").value.trim().slice(0, 60);
  if (draft && !title.trim() && !body.trim()) return;
  if (!draft && title === n.title && body === n.body && f === n.folder) return;
  const next = { ...n, title, body, folder: f, updatedAt: Date.now() };
  notes = saveNotes(draft ? [...notes, next] : notes.map((x) => (x.id === n.id ? next : x)));
  draft = null;
  if ($("e-saved")) $("e-saved").textContent = "Tersimpan";
  renderList();
}

/** Simpan yang masih menunggu (saat pindah note, menutup jendela, dll). */
function flush() {
  if (timer) commit();
}

function togglePin() {
  flush();
  const n = current();
  if (!n) return;
  if (draft) commit();
  const saved = notes.find((x) => x.id === n.id);
  if (!saved) return; // note kosong belum bisa disematkan
  const pinned = !saved.pinned;
  notes = saveNotes(notes.map((x) => (x.id === n.id ? { ...x, pinned, updatedAt: Date.now() } : x)));
  $("e-pin").setAttribute("aria-pressed", String(pinned));
  $("e-pin").querySelector("span").textContent = pinned ? "Tersemat" : "Sematkan";
  renderList();
}

function remove() {
  clearTimeout(timer);
  timer = null;
  const n = current();
  if (n && !draft) {
    notes = saveNotes(notes.map((x) => (x.id === n.id ? { ...x, deleted: true, updatedAt: Date.now() } : x)));
    undo = n;
    announce("Note dihapus");
  }
  draft = null;
  selected = null;
  renderList();
  renderBlank();
  $("undo")?.focus();
}

/** Perubahan dari HP masuk: perbarui daftar, dan editor bila kamu sedang tidak mengetik di note itu. */
function onRemote() {
  notes = loadNotes();
  renderList();
  if (!selected || draft) return;
  const n = notes.find((x) => x.id === selected);
  if (!n || n.deleted) {
    selected = null;
    renderBlank();
    announce("Note ini dihapus di perangkat lain");
    return;
  }
  if (timer || !$("e-title")) return; // sedang mengetik: versi laptop yang dikirim nanti
  const fields = [["e-title", n.title], ["e-folder", n.folder], ["e-body", n.body]];
  for (const [id, value] of fields) {
    const input = $(id);
    if (input.value === value) continue;
    const focused = document.activeElement === input;
    const pos = focused ? [input.selectionStart, input.selectionEnd] : null;
    input.value = value;
    if (pos) input.setSelectionRange(Math.min(pos[0], value.length), Math.min(pos[1], value.length));
  }
  $("e-saved").textContent = `Diubah ${when(n.updatedAt)}`;
  $("e-pin").setAttribute("aria-pressed", String(!!n.pinned));
  $("e-pin").querySelector("span").textContent = n.pinned ? "Tersemat" : "Sematkan";
}

// ---------- Status sinkron ----------

function renderSync(s) {
  let text = "";
  if (s?.configured === false) text = "";
  else if (!s?.email) text = "Belum tersinkron dengan HP. Masuk di Pengaturan › Sinkron dengan HP.";
  else if (s.state === "error") text = s.error || "Sinkron gagal.";
  else if (s.state === "syncing") text = "Menyinkronkan…";
  else if (s.at) text = `Tersinkron dengan HP · ${new Date(s.at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}`;
  else text = "Tersinkron dengan HP";
  $("sync").textContent = text;
}

// ---------- Mulai ----------

document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); open(null); }
  else if (mod && e.key.toLowerCase() === "f") { e.preventDefault(); $("q").focus(); $("q").select(); }
  else if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); flush(); }
  else if (e.key === "Escape" && document.body.classList.contains("editing") && matchMedia("(max-width: 620px)").matches) {
    $("e-back")?.click();
  }
});

renderList();
renderBlank();
T?.event?.listen("notes:changed", (e) => { if (e.payload?.fromSync) onRemote(); });
T?.event?.listen("sync:status", (e) => renderSync(e.payload));
T?.event?.emit("sync:get-status");
// Jendela disembunyikan, bukan ditutup: simpan saat ditinggal, segarkan saat dibuka lagi.
window.addEventListener("blur", flush);
window.addEventListener("beforeunload", flush);
window.addEventListener("focus", () => { if (!timer) onRemote(); });
