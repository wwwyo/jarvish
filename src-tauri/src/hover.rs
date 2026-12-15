use std::collections::HashMap;

use tauri::AppHandle;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) type Spot = [f64; 2];

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Default)]
pub(crate) struct Seen(HashMap<String, Spot>);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Seen {
    pub(crate) fn change(&mut self, label: &str, now: Option<Spot>) -> Option<Option<Spot>> {
        let before = match now {
            Some(spot) => self.0.insert(label.to_string(), spot),
            None => self.0.remove(label),
        };
        (before != now).then_some(now)
    }

    pub(crate) fn keep<'a>(&mut self, labels: impl IntoIterator<Item = &'a String>) {
        let labels: Vec<&String> = labels.into_iter().collect();
        self.0.retain(|label, _| labels.contains(&label));
    }
}

#[cfg(target_os = "macos")]
const LOOK_EVERY: std::time::Duration = std::time::Duration::from_millis(40);

#[cfg(target_os = "macos")]
pub(crate) fn watch_pointer(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(LOOK_EVERY);
            let handle = app.clone();
            if app
                .run_on_main_thread(move || {
                    look(&handle);
                    crate::carrying::look(&handle);
                    crate::holding::look(&handle);
                })
                .is_err()
            {
                return;
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn watch_pointer(_app: AppHandle) {}

#[cfg(target_os = "macos")]
fn look(app: &AppHandle) {
    use std::cell::RefCell;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSWindow};
    use tauri::{Emitter, Manager};

    use crate::shared::POINTER_AT;

    thread_local! {
        static SEEN: RefCell<Seen> = RefCell::new(Seen::default());
    }

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let at = NSEvent::mouseLocation();
    let top = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(at, 0, mtm);
    let windows = app.webview_windows();
    SEEN.with_borrow_mut(|seen| {
        seen.keep(windows.keys());
        for (label, window) in &windows {
            let spot = window.ns_window().ok().and_then(|pointer| {
                // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
                let ns_window: &NSWindow = unsafe { &*pointer.cast() };
                if !ns_window.isVisible() || ns_window.windowNumber() != top {
                    return None;
                }
                let local = ns_window.convertPointFromScreen(at);
                let height = ns_window.contentView()?.frame().size.height;
                Some([local.x.round(), (height - local.y).round()])
            });
            if let Some(change) = seen.change(label, spot) {
                let _ = app.emit_to(label.as_str(), POINTER_AT, change);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::Seen;

    #[test]
    fn tells_a_window_only_when_the_pointer_moves_over_it() {
        let mut seen = Seen::default();
        assert_eq!(seen.change("main", None), None);
        assert_eq!(
            seen.change("main", Some([4.0, 8.0])),
            Some(Some([4.0, 8.0]))
        );
        assert_eq!(seen.change("main", Some([4.0, 8.0])), None);
        assert_eq!(
            seen.change("main", Some([5.0, 8.0])),
            Some(Some([5.0, 8.0]))
        );
        assert_eq!(seen.change("main", None), Some(None));
        assert_eq!(seen.change("main", None), None);
    }

    #[test]
    fn keeps_each_window_apart() {
        let mut seen = Seen::default();
        seen.change("main", Some([1.0, 1.0]));
        assert_eq!(
            seen.change("space-a", Some([1.0, 1.0])),
            Some(Some([1.0, 1.0]))
        );
        assert_eq!(seen.change("main", None), Some(None));
    }

    #[test]
    fn forgets_a_window_that_closed() {
        let mut seen = Seen::default();
        seen.change("space-a", Some([1.0, 1.0]));
        seen.keep(&["main".to_string()]);
        assert_eq!(
            seen.change("space-a", Some([1.0, 1.0])),
            Some(Some([1.0, 1.0]))
        );
    }
}
