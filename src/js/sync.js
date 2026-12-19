// Sinkron task dan jadwal dengan Supabase. Hanya berjalan di jendela island (selalu hidup),
// supaya hanya satu klien yang memegang sesi login dan memperbarui tokennya.
// Jendela Pengaturan meminta masuk/keluar lewat event; status dikirim balik lewat "sync:status".
import { SUPABASE_URL, SUPABASE_KEY, syncConfigured } from "./config.js";
import { taskToRow, rowToTask, mergeItems, pullSince } from "./syncmerge.js";
import { loadTasks, saveTasks, loadDirty, saveDirty } from "./taskstore.js";
import { cachedMonth } from "./store.js";
import { monthsNeeded } from "./schedule.js";

const T = window.__TAURI__;
const PULLED_KEY = "island.sync.lastPulled";
const EVERY_MS = 5 * 60 * 1000;

let client = null;
let channel = null;
let session = null;
let running = false;
let pushTimer = null;
let status = { state: "off" };
let getPlace = () => ({ id: "", name: "" });

function setStatus(patch) {
  status = { ...status, ...patch, email: session?.user?.email || null, configured: syncConfigured() };
  T?.event?.emit("sync:status", status);
}

function makeClient() {
  if (client || !syncConfigured() || !window.supabase?.createClient) return client;
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "island.sb.auth", detectSessionInUrl: false },
  });
  client.auth.onAuthStateChange((_event, s) => {
    session = s;
    if (!s) stopRealtime();
  });
  return client;
}

// ---------- Kirim dan ambil ----------

async function push() {
  const ids = loadDirty();
  if (!session || !ids.length) return;
  const set = new Set(ids);
  const rows = loadTasks().filter((t) => set.has(t.id)).map(taskToRow);
  if (rows.length) {
    const { error } = await client.from("tasks").upsert(rows, { onConflict: "id" });
    if (error) throw error;
  }
  // Hanya hapus yang benar-benar terkirim; perubahan baru selama mengirim tetap menunggu.
  saveDirty(loadDirty().filter((id) => !set.has(id)));
}

async function pull() {
  if (!session) return;
  const startedAt = new Date().toISOString();
  const since = pullSince(localStorage.getItem(PULLED_KEY));
  let from = 0;
  const all = [];
  // Per halaman 1000 baris (batas bawaan Supabase).
  for (;;) {
    let q = client.from("tasks").select("*").order("updated_at", { ascending: true }).range(from, from + 999);
    if (since) q = q.gt("updated_at", since);
    const { data, error } = await q;
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) break;
    from += 1000;
  }
  applyRemote(all);
  localStorage.setItem(PULLED_KEY, startedAt);
}

function applyRemote(rows) {
  if (!rows.length) return;
  const { items, changed } = mergeItems(loadTasks(), rows.map(rowToTask));
  if (changed) saveTasks(items, { fromSync: true });
}

/** Jadwal bulan ini dan bulan berikutnya, supaya HP memakai jadwal Kemenag yang sama. */
async function pushSchedule() {
  if (!session) return;
  const place = getPlace();
  if (!place.id) return;
  const rows = [];
  for (const month of monthsNeeded(new Date())) {
    const entry = cachedMonth(place.id, month);
    if (entry?.jadwal) rows.push({ month, place: place.name, days: entry.jadwal, updated_at: new Date().toISOString() });
  }
  if (!rows.length) return;
  const { error } = await client.from("schedule").upsert(rows, { onConflict: "user_id,month" });
  if (error) throw error;
}

export async function syncNow() {
  if (!session || running) return;
  running = true;
  setStatus({ state: "syncing" });
  try {
    await push();
    await pull();
    await pushSchedule();
    setStatus({ state: "ok", at: Date.now(), error: null });
  } catch (e) {
    console.warn("Sinkron gagal", e);
    setStatus({ state: "error", error: friendly(e) });
  } finally {
    running = false;
  }
}

function friendly(e) {
  const m = String(e?.message || e || "");
  if (/invalid login credentials/i.test(m)) return "Email atau password salah.";
  if (/failed to fetch|network|load failed/i.test(m)) return "Tidak tersambung ke internet. Perubahan disimpan di laptop dan dikirim nanti.";
  if (/email not confirmed/i.test(m)) return "Email belum dikonfirmasi. Konfirmasi akunnya di dashboard Supabase.";
  return m.slice(0, 160) || "Terjadi kesalahan.";
}

// ---------- Realtime: perubahan dari HP langsung masuk ----------

function startRealtime() {
  if (channel || !session) return;
  channel = client.channel("tasks-laptop")
    .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, (payload) => {
      if (payload.new?.id) applyRemote([payload.new]);
    })
    .subscribe((s) => {
      // Tersambung lagi setelah putus: ambil yang terlewat.
      if (s === "SUBSCRIBED") syncNow();
    });
}

function stopRealtime() {
  if (channel) { client?.removeChannel(channel); channel = null; }
}

// ---------- Masuk dan keluar ----------

async function login({ email, password }) {
  if (!makeClient()) return setStatus({ state: "off", error: "Sinkron belum disiapkan di versi ini." });
  setStatus({ state: "syncing", error: null });
  const { data, error } = await client.auth.signInWithPassword({ email: String(email || "").trim(), password: String(password || "") });
  if (error) return setStatus({ state: "off", error: friendly(error) });
  session = data.session;
  // Task yang sudah ada di laptop ikut dikirim sekali.
  saveDirty([...loadDirty(), ...loadTasks().map((t) => t.id)]);
  localStorage.removeItem(PULLED_KEY);
  startRealtime();
  await syncNow();
}

async function logout() {
  stopRealtime();
  try { await client?.auth.signOut(); } catch { /* tetap keluar di laptop */ }
  session = null;
  localStorage.removeItem(PULLED_KEY);
  setStatus({ state: "off", at: null, error: null });
}

/** Dipanggil island saat mulai. `place` mengembalikan kab/kota yang sedang dipakai. */
export async function startSync({ place }) {
  getPlace = place;
  if (T?.event) {
    await T.event.listen("sync:login", (e) => login(e.payload || {}));
    await T.event.listen("sync:logout", () => logout());
    await T.event.listen("sync:now", () => syncNow());
    await T.event.listen("sync:get-status", () => setStatus({}));
    await T.event.listen("tasks:changed", (e) => {
      if (e.payload?.fromSync || !session) return;
      clearTimeout(pushTimer);
      pushTimer = setTimeout(() => syncNow(), 1500);
    });
    await T.event.listen("schedule:refresh", () => setTimeout(() => syncNow(), 3000));
  }
  setInterval(syncNow, EVERY_MS);
  window.addEventListener("online", () => syncNow());
  if (!makeClient()) return setStatus({ state: "off" });
  const { data } = await client.auth.getSession();
  session = data.session;
  if (!session) return setStatus({ state: "off" });
  startRealtime();
  syncNow();
}
