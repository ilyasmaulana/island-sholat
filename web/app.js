// Island Sholat untuk HP: task per waktu sholat dan notes, tersinkron dengan laptop lewat Supabase.
// Data disimpan juga di HP (localStorage), jadi tetap bisa dipakai saat offline dan dikirim saat online.
import { SUPABASE_URL, SUPABASE_KEY, syncConfigured } from "./shared/config.js";
import { computeState, ymd, addDays, PRAYERS, monthsNeeded } from "./shared/schedule.js";
import {
  BLOCKS, blockName, currentBlock, nextBlock, tasksIn, overdue, addTask, setDone, removeTask, moveTasks, prune, newId,
} from "./shared/tasks.js";
import { taskToRow, rowToTask, noteToRow, rowToNote, mergeItems, changedIds, pullSince } from "./shared/syncmerge.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HHMM = /^\d{2}:\d{2}$/;
const app = $("app");

const ICON = {
  check: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"></rect><path d="M8.5 12l2.5 2.5 4.5-5"></path></svg>',
  note: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="3"></rect><path d="M9 9h6M9 13h6M9 17h3"></path></svg>',
  plus: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
  x: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>',
  back: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>',
};

// ---------- Data lokal ----------

const KINDS = {
  tasks: { table: "tasks", toRow: taskToRow, fromRow: rowToTask },
  notes: { table: "notes", toRow: noteToRow, fromRow: rowToNote },
};
const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn("Gagal menyimpan", e); } };

const data = { tasks: read("web.tasks", []), notes: read("web.notes", []) };
let schedule = read("web.schedule", {}); // { "2026-12": { place, days } }

function save(kind, items, { fromSync = false } = {}) {
  const kept = kind === "tasks" ? prune(items) : items.filter((n) => !(n.deleted && Date.now() - n.updatedAt > 30 * 864e5));
  if (!fromSync) {
    const ids = changedIds(data[kind], kept);
    if (ids.length) write(`web.${kind}.dirty`, [...new Set([...read(`web.${kind}.dirty`, []), ...ids])]);
  }
  data[kind] = kept;
  write(`web.${kind}`, kept);
  if (!fromSync) schedulePush();
  render();
}

// ---------- Sinkron ----------

let client = null;
let session = null;
let syncState = { state: "off" };
let pushTimer = null;
let syncing = false;
let channel = null;

function makeClient() {
  if (client || !syncConfigured()) return client;
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "web.sb.auth", detectSessionInUrl: false },
  });
  client.auth.onAuthStateChange((_e, s) => { session = s; });
  return client;
}

async function pushKind(kind) {
  const ids = read(`web.${kind}.dirty`, []);
  if (!ids.length) return;
  const set = new Set(ids);
  const rows = data[kind].filter((x) => set.has(x.id)).map(KINDS[kind].toRow);
  if (rows.length) {
    const { error } = await client.from(KINDS[kind].table).upsert(rows, { onConflict: "id" });
    if (error) throw error;
  }
  write(`web.${kind}.dirty`, read(`web.${kind}.dirty`, []).filter((id) => !set.has(id)));
}

async function pullKind(kind) {
  const startedAt = new Date().toISOString();
  const since = pullSince(localStorage.getItem(`web.${kind}.pulled`));
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = client.from(KINDS[kind].table).select("*").order("updated_at", { ascending: true }).range(from, from + 999);
    if (since) q = q.gt("updated_at", since);
    const { data: page, error } = await q;
    if (error) throw error;
    rows.push(...page);
    if (page.length < 1000) break;
  }
  applyRemote(kind, rows);
  localStorage.setItem(`web.${kind}.pulled`, startedAt);
}

function applyRemote(kind, rows) {
  if (!rows.length) return;
  const { items, changed } = mergeItems(data[kind], rows.map(KINDS[kind].fromRow));
  if (changed) save(kind, items, { fromSync: true });
}

async function pullSchedule() {
  const { data: rows, error } = await client.from("schedule").select("month, place, days").in("month", monthsNeeded(new Date()));
  if (error) throw error;
  for (const r of rows) schedule[r.month] = { place: r.place, days: r.days };
  write("web.schedule", schedule);
}

async function syncNow() {
  if (!session || syncing) return;
  syncing = true;
  syncState = { ...syncState, state: "syncing" };
  renderSyncDot();
  try {
    for (const k of Object.keys(KINDS)) { await pushKind(k); await pullKind(k); }
    await pullSchedule();
    syncState = { state: "ok", at: Date.now() };
  } catch (e) {
    console.warn("Sinkron gagal", e);
    syncState = { state: "error", error: e?.message };
  } finally {
    syncing = false;
    render();
  }
}

function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(syncNow, 800);
}

function startRealtime() {
  if (channel || !session) return;
  channel = client.channel("hp")
    .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, (p) => p.new?.id && applyRemote("tasks", [p.new]))
    .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, (p) => p.new?.id && applyRemote("notes", [p.new]))
    .on("postgres_changes", { event: "*", schema: "public", table: "schedule" }, () => syncNow())
    .subscribe((s) => { if (s === "SUBSCRIBED") syncNow(); });
}

// ---------- Keadaan tampilan ----------

const ui = { tab: "task", day: 0, folder: "", sheet: null, editing: null };
let toastTimer = null;

function announce(text) {
  $("announce").textContent = "";
  setTimeout(() => { $("announce").textContent = text; }, 50);
}

function toast(text) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = text;
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2200);
  announce(text);
}

function days() {
  const out = {};
  for (const m of Object.values(schedule)) Object.assign(out, m.days || {});
  return out;
}

function range(d, date, block) {
  if (block === "any") return "";
  const row = d[date];
  const start = row?.[block];
  if (!HHMM.test(start || "")) return "";
  if (block === "isya") return `mulai ${start}`;
  const end = row[PRAYERS[PRAYERS.indexOf(block) + 1]];
  return HHMM.test(end || "") ? `${start} – ${end}` : `mulai ${start}`;
}

function renderSyncDot() {
  const el = document.querySelector(".syncdot");
  if (!el) return;
  const s = syncState;
  el.className = `syncdot${s.state === "error" ? " err" : s.state === "ok" || s.state === "syncing" ? "" : " off"}`;
  el.textContent = s.state === "syncing" ? "Menyinkronkan…"
    : s.state === "error" ? (navigator.onLine ? "Gagal sinkron" : "Offline")
    : s.at ? `Tersinkron ${new Date(s.at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}` : "Belum sinkron";
}

// ---------- Layar Task ----------

function taskRow(t, extra = "") {
  return `<li class="trow${t.done ? " done" : ""}">
    <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}"${t.done ? " checked" : ""}>
      <span class="text">${esc(t.text)}${extra}</span></label>
    <button class="icon" type="button" data-act="del" data-id="${esc(t.id)}" aria-label="Hapus ${esc(t.text)}">${ICON.x}</button>
  </li>`;
}

function taskView() {
  const now = new Date();
  const d = days();
  const date = ymd(addDays(now, ui.day));
  const cur = ui.day === 0 ? currentBlock(computeState(d, now)) : null;
  const place = schedule[monthsNeeded(now)[0]]?.place || Object.values(schedule)[0]?.place || "";
  const dateText = addDays(now, ui.day).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" });
  let html = `<div class="head"><div><h1>${ui.day ? "Besok" : "Hari ini"}</h1>
      <div class="sub">${esc(dateText)}${place ? ` · ${esc(titleCase(place))}` : ""}</div></div>
    <div class="seg" role="group" aria-label="Hari">
      <button type="button" data-act="day" data-day="0" aria-pressed="${ui.day === 0}">Hari ini</button>
      <button type="button" data-act="day" data-day="1" aria-pressed="${ui.day === 1}">Besok</button>
    </div></div>
    <div><span class="syncdot"></span></div>`;
  const late = ui.day === 0 ? overdue(data.tasks, ymd(now)) : [];
  if (late.length) {
    html += `<section class="block late" aria-labelledby="h-late"><div class="bhead"><h2 id="h-late">Belum selesai dari kemarin</h2></div><ul>${
      late.map((t) => `<li class="trow">
        <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}">
          <span class="text">${esc(t.text)}<span class="date">${esc(blockName(t.block))} · ${esc(new Date(`${t.date}T12:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" }))}</span></span></label>
        <button class="mini" type="button" data-act="today" data-id="${esc(t.id)}">Ke hari ini</button>
      </li>`).join("")}</ul></section>`;
  }
  for (const b of BLOCKS) {
    const list = tasksIn(data.tasks, date, b);
    const isNow = cur && cur.block === b && cur.date === date;
    const r = range(d, date, b);
    html += `<section class="block${isNow ? " now" : ""}" aria-labelledby="h-${b}">
      <div class="bhead"><h2 id="h-${b}">${esc(blockName(b))}</h2>${isNow ? '<span class="badge">Sekarang</span>' : ""}${r ? `<span class="range">${esc(r)}</span>` : ""}</div>
      ${list.length ? `<ul>${list.map((t) => taskRow(t)).join("")}</ul>` : `<p class="empty">${b === "any" ? "Untuk task yang tidak terikat waktu sholat" : "Belum ada task"}</p>`}
    </section>`;
  }
  return html;
}

const titleCase = (n) => String(n || "").toLowerCase().replace(/(^|[\s.])([a-z])/g, (m, a, c) => a + c.toUpperCase());

function openAddSheet() {
  const now = new Date();
  const d = days();
  const st = computeState(d, now);
  const date = ymd(addDays(now, ui.day));
  const nb = nextBlock(st);
  const cur = currentBlock(st);
  // Bawaannya blok berikutnya (hari ini) atau Subuh (besok); tanpa jadwal: Kapan saja.
  let sel = ui.day === 0 ? (nb && nb.date === date ? nb.block : "any") : "subuh";
  if (!Object.keys(d).length) sel = "any";
  const sub = (b) => {
    if (ui.day !== 0) return "";
    if (cur && cur.block === b && cur.date === date) return "sekarang";
    if (nb && nb.block === b && nb.date === date) return `berikutnya · ${d[date]?.[b] || ""}`;
    return "";
  };
  closeSheet();
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  scrim.addEventListener("click", closeSheet);
  const sheet = document.createElement("form");
  sheet.className = "sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", "Task baru");
  sheet.innerHTML = `<span class="grip" aria-hidden="true"></span>
    <label class="field"><span>Task baru · ${ui.day ? "besok" : "hari ini"}</span><input class="input" id="new-text" maxlength="200" autocomplete="off" placeholder="Tulis task" required></label>
    <fieldset class="field"><legend>Kerjakan</legend><div class="opts">${BLOCKS.map((b) => {
      const s = sub(b);
      return `<button type="button" class="opt" data-block="${b}" aria-pressed="${b === sel}">${esc(blockName(b))}${s ? `<small>${esc(s)}</small>` : ""}</button>`;
    }).join("")}</div></fieldset>
    <button class="primary" type="submit">Simpan</button>`;
  sheet.addEventListener("click", (e) => {
    const o = e.target.closest(".opt");
    if (!o) return;
    sheet.querySelectorAll(".opt").forEach((x) => x.setAttribute("aria-pressed", String(x === o)));
  });
  sheet.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("new-text").value;
    const block = sheet.querySelector('.opt[aria-pressed="true"]')?.dataset.block || "any";
    if (!text.trim()) return;
    save("tasks", addTask(data.tasks, { text, date, block }));
    closeSheet();
    toast(`Ditambahkan ke ${blockName(block)}`);
  });
  sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
  document.body.append(scrim, sheet);
  ui.sheet = { scrim, sheet };
  setTimeout(() => $("new-text")?.focus(), 50);
}

function closeSheet() {
  if (!ui.sheet) return;
  ui.sheet.scrim.remove();
  ui.sheet.sheet.remove();
  ui.sheet = null;
  document.querySelector(".fab")?.focus();
}

// ---------- Layar Notes ----------

function liveNotes() {
  return data.notes.filter((n) => !n.deleted).sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
}

function notesView() {
  const notes = liveNotes();
  const folders = [...new Set(notes.map((n) => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, "id"));
  if (ui.folder && !folders.includes(ui.folder)) ui.folder = "";
  const shown = ui.folder ? notes.filter((n) => n.folder === ui.folder) : notes;
  const fmt = (ms) => new Date(ms).toLocaleDateString("id-ID", { day: "numeric", month: "long" });
  return `<div class="head"><h1>Notes</h1><span class="syncdot"></span></div>
    ${folders.length ? `<div class="chips" role="group" aria-label="Folder">
      <button type="button" data-act="folder" data-folder="" aria-pressed="${!ui.folder}">Semua</button>
      ${folders.map((f) => `<button type="button" data-act="folder" data-folder="${esc(f)}" aria-pressed="${ui.folder === f}">${esc(f)}</button>`).join("")}
    </div>` : ""}
    ${shown.length ? `<div class="grid">${shown.map((n) => `<button type="button" class="note" data-act="open" data-id="${esc(n.id)}">
        <strong>${esc(n.title || firstLine(n.body) || "Tanpa judul")}</strong>
        ${n.body ? `<span class="body">${esc(n.title ? n.body : n.body.split("\n").slice(1).join("\n"))}</span>` : ""}
        <span class="when">${esc(fmt(n.updatedAt))}${n.folder && !ui.folder ? ` · ${esc(n.folder)}` : ""}</span>
      </button>`).join("")}</div>` : `<p class="empty">Belum ada notes. Tekan tombol + untuk menulis.</p>`}`;
}

const firstLine = (s) => String(s || "").split("\n")[0].slice(0, 80);

function openEditor(id) {
  let note = data.notes.find((n) => n.id === id);
  const isNew = !note;
  if (isNew) {
    const now = Date.now();
    note = { id: newId(now), title: "", body: "", folder: ui.folder || "", pinned: false, deleted: false, createdAt: now, updatedAt: now };
  }
  ui.editing = note.id;
  const folders = [...new Set(liveNotes().map((n) => n.folder).filter(Boolean))];
  const ed = document.createElement("div");
  ed.className = "editor";
  ed.setAttribute("role", "dialog");
  ed.setAttribute("aria-modal", "true");
  ed.setAttribute("aria-label", "Edit note");
  ed.innerHTML = `<div class="ebar">
      <button class="icon" type="button" id="e-back" aria-label="Kembali">${ICON.back}</button>
      <span class="saved" id="e-saved" role="status">${isNew ? "" : "Tersimpan"}</span>
      <button class="ghost" type="button" id="e-del">Hapus</button>
    </div>
    <div class="ebody">
      <label class="sr-only" for="e-title">Judul</label>
      <input class="etitle" id="e-title" maxlength="200" placeholder="Judul" value="${esc(note.title)}">
      <label class="sr-only" for="e-folder">Folder</label>
      <input class="efolder" id="e-folder" maxlength="60" placeholder="Folder (opsional)" list="e-folders" value="${esc(note.folder)}">
      <datalist id="e-folders">${folders.map((f) => `<option value="${esc(f)}"></option>`).join("")}</datalist>
      <label class="sr-only" for="e-body">Isi</label>
      <textarea class="etext" id="e-body" maxlength="20000" placeholder="Tulis di sini">${esc(note.body)}</textarea>
    </div>`;
  document.body.append(ed);
  let timer = null;
  let created = !isNew;
  const commit = () => {
    const title = $("e-title").value.slice(0, 200);
    const body = $("e-body").value.slice(0, 20000);
    const folder = $("e-folder").value.trim().slice(0, 60);
    if (!created && !title.trim() && !body.trim()) return; // note kosong tidak disimpan
    const now = Date.now();
    const base = data.notes.find((n) => n.id === note.id) || note;
    const next = { ...base, title, body, folder, updatedAt: now };
    save("notes", created ? data.notes.map((n) => (n.id === note.id ? next : n)) : [...data.notes, next]);
    created = true;
    $("e-saved").textContent = "Tersimpan";
  };
  const onInput = () => {
    $("e-saved").textContent = "Menyimpan…";
    clearTimeout(timer);
    timer = setTimeout(commit, 600);
  };
  ["e-title", "e-body", "e-folder"].forEach((i) => $(i).addEventListener("input", onInput));
  const close = () => {
    clearTimeout(timer);
    commit();
    ed.remove();
    ui.editing = null;
    render();
  };
  $("e-back").addEventListener("click", close);
  ed.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  $("e-del").addEventListener("click", () => {
    clearTimeout(timer);
    if (created) save("notes", data.notes.map((n) => (n.id === note.id ? { ...n, deleted: true, updatedAt: Date.now() } : n)));
    ed.remove();
    ui.editing = null;
    render();
    toast("Note dihapus");
  });
  (isNew ? $("e-title") : $("e-body")).focus();
}

// ---------- Kerangka ----------

function render() {
  if (!session) return renderLogin();
  if (document.querySelector(".login")) app.innerHTML = "";
  const active = document.activeElement?.id || null;
  const scrollY = window.scrollY;
  app.innerHTML = `<main class="page">${ui.tab === "task" ? taskView() : notesView()}</main>
    <button class="fab" type="button" data-act="add" aria-label="${ui.tab === "task" ? "Tambah task" : "Tulis note baru"}">${ICON.plus}</button>
    <nav class="tabs" aria-label="Menu">
      <button type="button" data-act="tab" data-tab="task" ${ui.tab === "task" ? 'aria-current="page"' : ""}>${ICON.check}Task</button>
      <button type="button" data-act="tab" data-tab="notes" ${ui.tab === "notes" ? 'aria-current="page"' : ""}>${ICON.note}Notes</button>
    </nav>`;
  renderSyncDot();
  window.scrollTo(0, scrollY);
  if (active && $(active) && !ui.sheet && !ui.editing) $(active).focus();
}

function renderLogin(message = "") {
  app.innerHTML = `<main class="login">
    <h1>Island Sholat</h1>
    <p>${syncConfigured() ? "Masuk dengan akun yang sama seperti di laptop. Task dan notes akan tersinkron." : "Sinkron belum disiapkan di versi ini."}</p>
    <form id="login" class="field" ${syncConfigured() ? "" : "hidden"}>
      <label class="field"><span>Email</span><input class="input" id="l-email" type="email" autocomplete="username" required></label>
      <label class="field"><span>Password</span><input class="input" id="l-pass" type="password" autocomplete="current-password" required></label>
      <button class="primary" type="submit" id="l-btn">Masuk</button>
      <p class="msg" id="l-msg" role="status">${esc(message)}</p>
    </form>
  </main>`;
  $("login")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    $("l-btn").disabled = true;
    $("l-btn").textContent = "Masuk…";
    const { data: res, error } = await client.auth.signInWithPassword({ email: $("l-email").value.trim(), password: $("l-pass").value });
    if (error) {
      const m = /invalid login/i.test(error.message) ? "Email atau password salah."
        : /fetch|network/i.test(error.message) ? "Tidak tersambung ke internet." : error.message;
      return renderLogin(m);
    }
    session = res.session;
    // Data di HP ini (kalau ada) ikut dikirim.
    for (const k of Object.keys(KINDS)) write(`web.${k}.dirty`, data[k].map((x) => x.id));
    render();
    startRealtime();
    syncNow();
  });
}

app.addEventListener("change", (e) => {
  const box = e.target.closest('input[data-act="done"]');
  if (box) save("tasks", setDone(data.tasks, box.dataset.id, box.checked));
});

app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "INPUT") return;
  const act = b.dataset.act;
  if (act === "tab") { ui.tab = b.dataset.tab; window.scrollTo(0, 0); render(); }
  else if (act === "day") { ui.day = Number(b.dataset.day) || 0; render(); }
  else if (act === "folder") { ui.folder = b.dataset.folder; render(); }
  else if (act === "add") { if (ui.tab === "task") openAddSheet(); else openEditor(null); }
  else if (act === "open") openEditor(b.dataset.id);
  else if (act === "del") {
    const t = data.tasks.find((x) => x.id === b.dataset.id);
    save("tasks", removeTask(data.tasks, b.dataset.id));
    if (t) toast(`"${t.text}" dihapus`);
  } else if (act === "today") {
    save("tasks", moveTasks(data.tasks, [b.dataset.id], { date: ymd(new Date()), block: "any" }));
    toast("Dipindah ke hari ini · Kapan saja");
  }
});

// ---------- Mulai ----------

async function start() {
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Service worker gagal", e));
  }
  if (!makeClient()) return renderLogin();
  const { data: s } = await client.auth.getSession();
  session = s.session;
  render();
  if (!session) return;
  startRealtime();
  syncNow();
}

setInterval(() => { if (session) syncNow(); }, 5 * 60 * 1000);
setInterval(() => { if (session && !ui.sheet && !ui.editing) render(); }, 60 * 1000); // tanda "Sekarang" berganti
window.addEventListener("online", () => syncNow());
document.addEventListener("visibilitychange", () => { if (!document.hidden && session) syncNow(); });

start();
