// Jendela "Task & Notes": task per waktu sholat di kiri, notes di kanan.
// Jendela sempit: satu kolom, pindah lewat tab di atas (Ctrl+1 / Ctrl+2).
import "./taskswin.js";
import "./noteswin.js";

const T = window.__TAURI__;
const $ = (id) => document.getElementById(id);

function setPane(pane) {
  document.body.dataset.pane = pane;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.pane === pane));
}

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-pane]");
  if (b) setPane(b.dataset.pane);
});

document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key === "1") { e.preventDefault(); setPane("task"); }
  else if (e.key === "2") { e.preventDefault(); setPane("notes"); }
});

function renderSync(s) {
  let text = "";
  if (s?.configured === false) text = "";
  else if (!s?.email) text = "Belum tersinkron dengan HP · masuk di Pengaturan › Sinkron dengan HP";
  else if (s.state === "error") text = s.error || "Sinkron gagal";
  else if (s.state === "syncing") text = "Menyinkronkan…";
  else if (s.error) text = s.error;
  else if (s.at) text = `Tersinkron dengan HP · ${new Date(s.at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}`;
  else text = "Tersinkron dengan HP";
  $("sync").textContent = text;
  $("sync").classList.toggle("warn", !!s?.error);
}

setPane("task");
T?.event?.listen("workspace:show", (e) => {
  const pane = e.payload === "notes" ? "notes" : "task";
  setPane(pane);
  if (pane === "notes" && !document.querySelector("#pane .etitle")) $("q")?.focus();
});
T?.event?.listen("sync:status", (e) => renderSync(e.payload));
T?.event?.emit("sync:get-status");
