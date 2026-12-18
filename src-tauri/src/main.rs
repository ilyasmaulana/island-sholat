// Mencegah jendela konsol tambahan muncul di Windows saat build rilis.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    island_sholat_lib::run()
}
