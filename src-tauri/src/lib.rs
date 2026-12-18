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

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let today = MenuItem::with_id(app, "today", "Tampilkan jadwal hari ini", true, None::<&str>)?;
    let snooze = MenuItem::with_id(app, "snooze", "Sembunyikan island 1 jam", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Pengaturan…", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Keluar", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&today, &snooze, &settings, &sep, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Island Sholat")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "today" => {
                let _ = app.emit_to("island", "island:peek", ());
            }
            "snooze" => {
                let _ = app.emit_to("island", "island:snooze", 60u32);
            }
            "settings" => show_settings(app),
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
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
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_http::init())
        .on_window_event(|window, event| {
            // Menutup pengaturan hanya menyembunyikannya; aplikasi tetap jalan di tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "settings" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("gagal menjalankan Island Sholat");
}
