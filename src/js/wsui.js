// Bantuan tampilan bersama untuk jendela Task & Notes.
const $ = (id) => document.getElementById(id);

export function announce(text) {
  const a = $("announce");
  a.textContent = "";
  setTimeout(() => { a.textContent = text; }, 50);
}

let toastTimer = null;
/** Pesan singkat di bawah, dengan tombol "Urungkan" bila `undo` diberikan. */
export function toast(text, undo) {
  const t = $("toast");
  clearTimeout(toastTimer);
  t.innerHTML = "";
  const span = document.createElement("span");
  span.textContent = text;
  t.append(span);
  if (undo) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Urungkan";
    b.addEventListener("click", () => { hide(); undo(); });
    t.append(b);
  }
  t.hidden = false;
  announce(text);
  toastTimer = setTimeout(hide, undo ? 6000 : 2500);
}

function hide() {
  clearTimeout(toastTimer);
  $("toast").hidden = true;
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
