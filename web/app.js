// Island Sholat untuk HP: task per waktu sholat dan notes, tersinkron dengan laptop lewat Supabase.
// Data disimpan juga di HP (localStorage), jadi tetap bisa dipakai saat offline dan dikirim saat online.
import { SUPABASE_URL, SUPABASE_KEY, syncConfigured } from "./shared/config.js";
import { computeState, formatLeft, ymd, addDays, PRAYERS, monthsNeeded } from "./shared/schedule.js";
import {
  BLOCKS, PRIORITIES, blockName, prayerName, priorityName, currentBlock, nextBlock, tasksIn, lateShown, nextUp,
  addTask, setDone, setPriority, removeTask, moveTasks, prune, newId,
} from "./shared/tasks.js";
import { buildPrompt, claudeUrl } from "./shared/askclaude.js";
import { taskToRow, rowToTask, noteToRow, rowToNote, mergeItems, changedIds, pullSince, missingColumn, withoutColumn } from "./shared/syncmerge.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HHMM = /^\d{2}:\d{2}$/;
const app = $("app");

const ICON = {
  check: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"></rect><path d="M8.5 12l2.5 2.5 4.5-5"></path></svg>',
  note: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="3"></rect><path d="M9 9h6M9 13h6M9 17h3"></path></svg>',
  plus: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
  x: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>',
  dots: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"></circle><circle cx="12" cy="12" r="1.9"></circle><circle cx="19" cy="12" r="1.9"></circle></svg>',
  flag: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 3h2v18H5zM8 4h11l-2.5 4L19 12H8z"></path></svg>',
  spark: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9zM19 14l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9z"></path></svg>',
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
    let { error } = await client.from(KINDS[kind].table).upsert(rows, { onConflict: "id" });
    const col = error && missingColumn(error); // SQL terbaru belum dijalankan: kirim tanpa kolom baru
    if (col) ({ error } = await client.from(KINDS[kind].table).upsert(withoutColumn(rows, col), { onConflict: "id" }));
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

const keepLate = new Set(); // task tertinggal yang baru dicentang tetap tampil sampai aplikasi ditutup
const ui = { tab: "task", day: 0, folder: "", sheet: null, editing: null };
let toastTimer = null;

function announce(text) {
  $("announce").textContent = "";
  setTimeout(() => { $("announce").textContent = text; }, 50);
}

function toast(text, undo) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div");
  t.className = "toast";
  const span = document.createElement("span");
  span.textContent = text;
  t.append(span);
  if (undo) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Urungkan";
    b.addEventListener("click", () => { t.remove(); undo(); });
    t.append(b);
  }
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), undo ? 6000 : 2200);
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

const P_SHORT = { 3: "Tinggi", 2: "Sedang", 1: "Rendah" };

function taskRow(t, { late = false } = {}) {
  const p = t.priority || 0;
  const sub = late ? `<span class="date">${esc(blockName(t.block))} · ${esc(new Date(`${t.date}T12:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" }))}</span>` : "";
  return `<li class="trow p${p}${t.done ? " done" : ""}">
    <label><input type="checkbox" id="c-${esc(t.id)}" data-act="done" data-id="${esc(t.id)}"${t.done ? " checked" : ""}>
      <span class="text">${esc(t.text)}${sub}</span></label>
    ${p ? `<span class="pill p${p}">${ICON.flag}${esc(P_SHORT[p])}</span>` : ""}
    ${late && !t.done ? `<button class="mini" type="button" data-act="today" data-id="${esc(t.id)}">Ke hari ini</button>` : ""}
    <button class="icon" type="button" id="o-${esc(t.id)}" data-act="taskmenu" data-id="${esc(t.id)}" aria-label="Pilihan untuk ${esc(t.text)}">${ICON.dots}</button>
  </li>`;
}

// ---------- Waktu sholat ----------

const SHOWN = ["subuh", "dzuhur", "ashar", "maghrib", "isya"];

function prayerCard(now) {
  const d = days();
  const st = computeState(d, now);
  const row = d[ymd(now)];
  if (!row || !st.next) {
    return `<section class="prayer empty-p" aria-label="Waktu sholat">
      <p>Jadwal sholat muncul di sini setelah island di laptop tersinkron (Pengaturan › Sinkron dengan HP).</p>
    </section>`;
  }
  const place = schedule[monthsNeeded(now)[0]]?.place || "";
  const curP = st.current?.date === ymd(now) ? st.current.prayer : null;
  const nextP = st.next.date === ymd(now) ? st.next.prayer : null;
  return `<section class="prayer" aria-label="Waktu sholat">
    <div class="ptop">
      <div>
        <span class="plabel">Menuju ${esc(prayerName(st.next.prayer))} · ${esc(st.next.time)}</span>
        <span class="pcount" id="pcount">${esc(formatLeft(st.msLeft))}</span>
      </div>
      ${place ? `<span class="pplace">${esc(titleCase(place))}</span>` : ""}
    </div>
    <ol class="ptimes">${SHOWN.map((p) => `<li class="${p === nextP ? "next" : ""}${p === curP ? " cur" : ""}">
      <span>${esc(prayerName(p))}</span><strong>${esc(HHMM.test(row[p] || "") ? row[p] : "--:--")}</strong></li>`).join("")}</ol>
  </section>`;
}

/** Hitung mundur diperbarui tiap detik tanpa menggambar ulang seluruh layar. */
setInterval(() => {
  const c = $("pcount");
  if (!c) return;
  const st = computeState(days(), new Date());
  if (!st.next) return;
  const text = formatLeft(st.msLeft);
  if (c.textContent !== text) c.textContent = text;
  if (st.msLeft < 1000 && !ui.sheet && !ui.editing) render();
}, 1000);

function taskView() {
  const now = new Date();
  const d = days();
  const date = ymd(addDays(now, ui.day));
  const cur = ui.day === 0 ? currentBlock(computeState(d, now)) : null;
  const place = schedule[monthsNeeded(now)[0]]?.place || Object.values(schedule)[0]?.place || "";
  const dateText = addDays(now, ui.day).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" });
  let html = ui.day === 0 ? prayerCard(now) : "";
  html += `<div class="head"><div><h1>${ui.day ? "Besok" : "Hari ini"}</h1>
      <div class="sub">${esc(dateText)}${place && ui.day ? ` · ${esc(titleCase(place))}` : ""}</div></div>
    <div class="seg" role="group" aria-label="Hari">
      <button type="button" data-act="day" data-day="0" aria-pressed="${ui.day === 0}">Hari ini</button>
      <button type="button" data-act="day" data-day="1" aria-pressed="${ui.day === 1}">Besok</button>
    </div></div>
    <div><span class="syncdot"></span></div>`;
  if (ui.day === 0) {
    const up = nextUp(data.tasks, computeState(d, now), ymd(now));
    if (up) {
      html += `<section class="focus p${up.priority}" aria-labelledby="h-focus">
        <span class="flabel" id="h-focus">Kerjakan dulu</span>
        <label><input type="checkbox" id="f-${esc(up.id)}" data-act="done" data-id="${esc(up.id)}"><span class="text">${esc(up.text)}</span></label>
        <span class="meta">${esc(priorityName(up.priority))} · ${esc(blockName(up.block))}</span>
      </section>`;
    }
  }
  const late = ui.day === 0 ? lateShown(data.tasks, ymd(now), keepLate) : [];
  if (late.length) {
    html += `<section class="block late" aria-labelledby="h-late"><div class="bhead"><h2 id="h-late">Belum selesai dari kemarin</h2></div><ul>${
      late.map((t) => taskRow(t, { late: true })).join("")}</ul></section>`;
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
  html += `<button class="ask" type="button" data-act="ask">${ICON.spark}<span><b>Tanya Claude</b><small>Minta saran urutan kerja di claude.ai</small></span></button>`;
  return html;
}

// "Tanya Claude": daftar task disalin sebagai prompt dan claude.ai dibuka (tanpa API key, tanpa biaya).
function askClaude() {
  const now = new Date();
  const place = schedule[monthsNeeded(now)[0]]?.place || "";
  const prompt = buildPrompt({ tasks: data.tasks, days: days(), now, place: titleCase(place) });
  const { url, prefilled } = claudeUrl(prompt);
  const copy = navigator.clipboard?.writeText(prompt).catch(() => null);
  // Dibuka langsung di dalam klik, supaya tidak dianggap pop-up.
  const win = window.open(url, "_blank", "noopener");
  Promise.resolve(copy).then((ok) => {
    if (!win && !prefilled) toast(ok !== null ? "Prompt disalin. Buka claude.ai lalu tempel." : "Gagal membuka claude.ai");
    else toast(prefilled ? "Membuka claude.ai dengan daftar task kamu" : "Prompt disalin. Tempel di claude.ai.");
  });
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
    <fieldset class="field"><legend>Prioritas</legend><div class="opts prio">${[0, 3, 2, 1].map((p) =>
      `<button type="button" class="opt popt p${p}" data-prio="${p}" aria-pressed="${p === 0}">${esc(p ? P_SHORT[p] : "Tanpa")}</button>`).join("")}</div></fieldset>
    <button class="primary" type="submit">Simpan</button>`;
  sheet.addEventListener("click", (e) => {
    const o = e.target.closest(".opt");
    if (!o) return;
    const group = o.dataset.prio !== undefined ? ".popt" : ".opt[data-block]";
    sheet.querySelectorAll(group).forEach((x) => x.setAttribute("aria-pressed", String(x === o)));
  });
  sheet.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("new-text").value;
    const block = sheet.querySelector('.opt[data-block][aria-pressed="true"]')?.dataset.block || "any";
    const priority = Number(sheet.querySelector('.popt[aria-pressed="true"]')?.dataset.prio) || 0;
    if (!text.trim()) return;
    save("tasks", addTask(data.tasks, { text, date, block, priority }));
    closeSheet();
    toast(`Ditambahkan ke ${blockName(block)}`);
  });
  sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
  document.body.append(scrim, sheet);
  ui.sheet = { scrim, sheet };
  setTimeout(() => $("new-text")?.focus(), 50);
}

/** Lembar pilihan task: prioritas, pindah ke waktu lain, hapus. */
function openTaskSheet(t) {
  closeSheet();
  const date = ymd(addDays(new Date(), ui.day));
  const other = ymd(addDays(new Date(), ui.day ? 0 : 1));
  const targets = BLOCKS.filter((b) => !(t.date === date && t.block === b)).map((b) => ({ date, block: b, label: blockName(b) }));
  targets.push({ date: other, block: t.block, label: ui.day ? "Hari ini" : "Besok" });
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  scrim.addEventListener("click", closeSheet);
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", t.text);
  sheet.innerHTML = `<span class="grip" aria-hidden="true"></span>
    <p class="stitle">${esc(t.text)}</p>
    <fieldset class="field"><legend>Prioritas</legend><div class="opts prio">${[3, 2, 1, 0].map((p) =>
      `<button type="button" class="opt popt p${p}" data-prio="${p}" aria-pressed="${(t.priority || 0) === p}">${esc(p ? P_SHORT[p] : "Tanpa")}</button>`).join("")}</div></fieldset>
    <fieldset class="field"><legend>Pindah ke</legend><div class="opts">${targets.map((x, i) =>
      `<button type="button" class="opt" data-move="${i}">${esc(x.label)}</button>`).join("")}</div></fieldset>
    <button class="ghost" type="button" data-del="1">Hapus task</button>`;
  sheet.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.prio !== undefined) {
      const p = Number(b.dataset.prio);
      save("tasks", setPriority(data.tasks, t.id, p));
      closeSheet();
      toast(`Prioritas: ${priorityName(p)}`);
    } else if (b.dataset.move !== undefined) {
      const x = targets[Number(b.dataset.move)];
      save("tasks", moveTasks(data.tasks, [t.id], { date: x.date, block: x.block }));
      closeSheet();
      toast(`Dipindah ke ${x.block === t.block ? `${x.label}, ${blockName(x.block)}` : x.label}`);
    } else if (b.dataset.del) {
      save("tasks", removeTask(data.tasks, t.id));
      closeSheet();
      toast(`"${t.text}" dihapus`, () => save("tasks", data.tasks.map((x) => (x.id === t.id ? { ...x, deleted: false, updatedAt: Date.now() } : x))));
    }
  });
  sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
  document.body.append(scrim, sheet);
  ui.sheet = { scrim, sheet };
  setTimeout(() => sheet.querySelector('.popt[aria-pressed="true"]')?.focus(), 50);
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
    if (created) toast("Note dihapus", () => save("notes", data.notes.map((n) => (n.id === note.id ? { ...n, deleted: false, updatedAt: Date.now() } : n))));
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
  if (!box) return;
  const t = data.tasks.find((x) => x.id === box.dataset.id);
  if (!t) return;
  const done = box.checked;
  if (done && t.date < ymd(new Date())) keepLate.add(t.id);
  save("tasks", setDone(data.tasks, t.id, done));
  toast(done ? `"${t.text}" selesai` : `"${t.text}" belum selesai`, () => save("tasks", setDone(data.tasks, t.id, !done)));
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
  else if (act === "ask") askClaude();
  else if (act === "taskmenu") {
    const t = data.tasks.find((x) => x.id === b.dataset.id);
    if (t) openTaskSheet(t);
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
