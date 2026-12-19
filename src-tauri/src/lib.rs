use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, WindowEvent,
};

/// Membuka jendela pengaturan dan membawanya ke depan.
fn show_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Membuka jendela task dan membawanya ke depan.
fn open_tasks(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("tasks") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Dipanggil island lewat tombol "Semua task".
#[tauri::command]
fn show_tasks(app: AppHandle) {
    open_tasks(&app);
}

/// Menu tray. Bila ada pembaruan, pilihan "Pasang pembaruan" muncul paling atas.
fn build_menu(app: &AppHandle, update: Option<&str>) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    if let Some(v) = update {
        let install = MenuItem::with_id(app, "install_update", format!("Pasang pembaruan v{v}"), true, None::<&str>)?;
        menu.append(&install)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "today", "Tampilkan jadwal hari ini", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "tasks", "Task hari ini…", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "snooze", "Sembunyikan island 1 jam", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "settings", "Pengaturan…", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "check_update", "Cek pembaruan sekarang", true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Keluar", true, None::<&str>)?)?;
    Ok(menu)
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_menu(app, None)?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Island Sholat")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "check_update" => {
                let _ = app.emit_to("island", "update:check", ());
            }
            "install_update" => {
                let _ = app.emit_to("island", "update:install", ());
            }
            "today" => {
                let _ = app.emit_to("island", "island:peek", ());
            }
            "snooze" => {
                let _ = app.emit_to("island", "island:snooze", 60u32);
            }
            "settings" => show_settings(app),
            "tasks" => open_tasks(app),
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Dipanggil island saat menemukan versi baru: titik di ikon, tooltip, dan pilihan di menu.
#[tauri::command]
fn set_update_available(app: AppHandle, version: String) -> Result<(), String> {
    let tray = app.tray_by_id("main").ok_or("tray tidak ditemukan")?;
    let menu = build_menu(&app, Some(&version)).map_err(|e| e.to_string())?;
    tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    let _ = tray.set_tooltip(Some(format!("Island Sholat · pembaruan v{version} tersedia")));
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-update.png")) {
        let _ = tray.set_icon(Some(icon));
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

        builder = builder
            // Hanya satu instance: membuka aplikasi lagi cukup memunculkan pengaturan.
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                show_settings(app);
            }))
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--autostart"]),
            ))
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, shortcut, event| {
                        let peek = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyS);
                        if shortcut == &peek && event.state() == ShortcutState::Pressed {
                            let _ = app.emit_to("island", "island:peek", ());
                        }
                    })
                    .build(),
            )
            .setup(|app| {
                // Ctrl+Alt+S: buka island dari aplikasi mana pun (island tidak bisa dicapai dengan Tab).
                let peek = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyS);
                if let Err(e) = app.global_shortcut().register(peek) {
                    eprintln!("Pintasan Ctrl+Alt+S gagal didaftarkan: {e}");
                }
                build_tray(app.handle())?;
                Ok(())
            });
    }

    builder
        .invoke_handler(tauri::generate_handler![set_update_available, show_tasks])
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_http::init())
        .on_window_event(|window, event| {
            // Menutup pengaturan atau task hanya menyembunyikannya; aplikasi tetap jalan di tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "settings" || window.label() == "tasks" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("gagal menjalankan Island Sholat");
}
