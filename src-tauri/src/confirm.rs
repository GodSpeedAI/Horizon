//! The native confirmation dialog. It is shown and answered here, in Rust: there is no webview command and no JS capability, so
//! the page cannot open, read or answer it. Cancel is the default and Escape cancels; only choosing Confirm approves.

use std::sync::mpsc;

use tauri::{AppHandle, WebviewWindow};

const TITLE: &str = "Confirm in Horizon";
const LEAD: &str = "Horizon is about to do this in your name. Allow it only if you asked for it.";
const CANCEL: &str = "Cancel";
const CONFIRM: &str = "Confirm";

/// Shows one question and blocks until it is answered. Call from a thread that is not the main one. Anything that goes wrong
/// is a no.
pub fn ask(app: &AppHandle, window: &WebviewWindow, text: &str) -> bool {
    let (answer, answered) = mpsc::channel::<bool>();
    let window = window.clone();
    let text = text.to_string();
    if app.run_on_main_thread(move || show(&window, &text, answer)).is_err() {
        return false;
    }
    answered.recv().unwrap_or(false)
}

/// GTK, directly: the text scrolls, so all of it can always be read, and the default button is set rather than left to chance.
#[cfg(target_os = "linux")]
fn show(window: &WebviewWindow, text: &str, answer: mpsc::Sender<bool>) {
    use gtk::prelude::*;

    let parent = window.gtk_window().ok();
    let dialog = gtk::Dialog::with_buttons(
        Some(TITLE),
        parent.as_ref(),
        gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
        &[(CANCEL, gtk::ResponseType::Cancel), (CONFIRM, gtk::ResponseType::Accept)],
    );
    dialog.set_default_size(520, 320);
    let label = gtk::Label::new(Some(&format!("{LEAD}\n\n{text}")));
    label.set_line_wrap(true);
    label.set_line_wrap_mode(gtk::pango::WrapMode::WordChar);
    label.set_max_width_chars(70);
    label.set_xalign(0.0);
    label.set_yalign(0.0);
    label.set_margin(12);
    let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    scroll.set_policy(gtk::PolicyType::Never, gtk::PolicyType::Automatic);
    scroll.set_vexpand(true);
    scroll.add(&label);
    dialog.content_area().add(&scroll);
    dialog.set_default_response(gtk::ResponseType::Cancel);
    // Escape and closing the window arrive as DeleteEvent, which is not Accept.
    dialog.connect_response(move |dialog, response| {
        let _ = answer.send(response == gtk::ResponseType::Accept);
        dialog.close();
    });
    dialog.show_all();
    if let Some(cancel) = dialog.widget_for_response(gtk::ResponseType::Cancel) {
        cancel.grab_focus();
    }
}

/// The system dialog. Cancel is the first button, which is the default on macOS and Windows; Escape and closing are not Confirm.
#[cfg(not(target_os = "linux"))]
fn show(window: &WebviewWindow, text: &str, answer: mpsc::Sender<bool>) {
    let chosen = rfd::AsyncMessageDialog::new()
        .set_level(rfd::MessageLevel::Warning)
        .set_title(TITLE)
        .set_description(format!("{LEAD}\n\n{text}"))
        .set_buttons(rfd::MessageButtons::OkCancelCustom(CANCEL.into(), CONFIRM.into()))
        .set_parent(window)
        .show();
    // The dialog is created here on the main thread and waited for off it.
    tauri::async_runtime::spawn(async move {
        let approved = matches!(chosen.await, rfd::MessageDialogResult::Custom(label) if label == CONFIRM);
        let _ = answer.send(approved);
    });
}
