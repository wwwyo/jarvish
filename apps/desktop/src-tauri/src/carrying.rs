#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const FILE_TYPES: [&str; 4] = [
    "public.file-url",
    "NSFilenamesPboardType",
    "com.apple.pasteboard.promised-file-url",
    "com.apple.NSFilePromiseItemMetaData",
];

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Default)]
pub(crate) struct Carrying {
    settled: Option<isize>,
    now: bool,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Carrying {
    pub(crate) fn step(&mut self, held: bool, count: isize, files: bool) -> Option<bool> {
        if !held {
            self.settled = Some(count);
        }
        let now = held && files && self.settled.is_some_and(|settled| settled != count);
        (now != self.now).then(|| {
            self.now = now;
            now
        })
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn look(app: &tauri::AppHandle) {
    use std::cell::RefCell;

    use objc2_app_kit::{NSEvent, NSPasteboard, NSPasteboardNameDrag};
    use tauri::Emitter;

    use crate::shared::{CARRYING, PANEL};

    thread_local! {
        static SEEN: RefCell<Carrying> = RefCell::new(Carrying::default());
        static BOARD: objc2::rc::Retained<NSPasteboard> =
            // SAFETY: AppKit's constant name for the drag pasteboard, valid for the app's life.
            NSPasteboard::pasteboardWithName(unsafe { NSPasteboardNameDrag });
    }

    let held = NSEvent::pressedMouseButtons() & 1 == 1;
    let (count, files) = BOARD.with(|board| {
        let count = board.changeCount();
        let files = held
            && board.types().is_some_and(|types| {
                types
                    .to_vec()
                    .iter()
                    .any(|kind| FILE_TYPES.contains(&kind.to_string().as_str()))
            });
        (count, files)
    });
    if let Some(now) = SEEN.with_borrow_mut(|seen| seen.step(held, count, files)) {
        let _ = app.emit_to(PANEL, CARRYING, now);
    }
}

#[cfg(test)]
mod tests {
    use super::Carrying;

    #[test]
    fn carries_files_only_from_a_drag_begun_after_the_button_was_last_up() {
        let mut carrying = Carrying::default();
        assert_eq!(carrying.step(false, 3, false), None);
        assert_eq!(carrying.step(true, 3, false), None);
        assert_eq!(carrying.step(true, 4, true), Some(true));
        assert_eq!(carrying.step(true, 4, true), None);
        assert_eq!(carrying.step(false, 4, false), Some(false));
        assert_eq!(carrying.step(true, 4, true), None);
    }

    #[test]
    fn leaves_a_drag_of_something_other_than_files_alone() {
        let mut carrying = Carrying::default();
        carrying.step(false, 1, false);
        assert_eq!(carrying.step(true, 2, false), None);
    }

    #[test]
    fn waits_for_the_button_to_come_up_once_after_starting() {
        let mut carrying = Carrying::default();
        assert_eq!(carrying.step(true, 7, true), None);
        carrying.step(false, 7, false);
        assert_eq!(carrying.step(true, 8, true), Some(true));
    }
}
