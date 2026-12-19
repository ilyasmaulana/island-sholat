// Alamat proyek Supabase untuk sinkron dengan HP.
// Publishable key memang dibuat untuk dipasang di aplikasi; data tetap terkunci per akun
// oleh aturan Row Level Security di supabase/schema.sql. Jangan pernah menaruh kunci secret di sini.
export const SUPABASE_URL = "https://jwzudqsbohnzvambvijk.supabase.co";
export const SUPABASE_KEY = "sb_publishable_7t2VZjE7jlcf3HaN2JsBTg_0JDOnr-2";

/** Alamat web app untuk HP (GitHub Pages). */
export const WEB_APP_URL = "https://ilyasmaulana.github.io/island-sholat/";

export const syncConfigured = () => /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SUPABASE_URL) && SUPABASE_KEY.length > 20;
