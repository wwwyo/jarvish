use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct Pane {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    #[serde(default = "opaque")]
    pub alpha: f64,
}

fn opaque() -> f64 {
    1.0
}

#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Panes {
    #[serde(default)]
    pub notch: Option<Pane>,
    #[serde(default)]
    pub reply: Option<Pane>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn frame_in(
    size: (f64, f64),
    flipped: bool,
    pane: Pane,
) -> Option<(f64, f64, f64, f64, f64)> {
    let numbers = [
        pane.x,
        pane.y,
        pane.width,
        pane.height,
        pane.radius,
        size.0,
        size.1,
    ];
    if numbers.iter().any(|number| !number.is_finite()) {
        return None;
    }
    let left = pane.x.clamp(0.0, size.0);
    let top = pane.y.clamp(0.0, size.1);
    let right = (pane.x + pane.width).clamp(left, size.0);
    let bottom = (pane.y + pane.height).clamp(top, size.1);
    let (width, height) = (right - left, bottom - top);
    if width < 1.0 || height < 1.0 {
        return None;
    }
    let y = if flipped { top } else { size.1 - bottom };
    let radius = pane.radius.clamp(0.0, width.min(height) / 2.0);
    Some((left, y, width, height, radius))
}

#[cfg(target_os = "macos")]
const TINT: f64 = 0.35;

#[cfg(target_os = "macos")]
const NAME: &str = "dev.wwwyo.jarvis.glass";

#[cfg(target_os = "macos")]
fn name_of(index: usize) -> String {
    format!("{NAME}.{index}")
}

#[cfg(target_os = "macos")]
pub(crate) fn place(window: &WebviewWindow, panes: &[Option<Pane>]) -> Vec<bool> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSUserInterfaceItemIdentification, NSWindow, NSWindowOrderingMode};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let nothing = vec![false; panes.len()];
    let Some(mtm) = MainThreadMarker::new() else {
        return nothing;
    };
    let Ok(pointer) = window.ns_window() else {
        return nothing;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    let Some(content) = ns_window.contentView() else {
        return nothing;
    };
    let bounds = content.bounds();
    let names: Vec<String> = (0..panes.len()).map(name_of).collect();
    for view in content.subviews().iter() {
        let stale = view.identifier().is_some_and(|name| {
            let name = name.to_string();
            name.starts_with(NAME) && !names.contains(&name)
        });
        if stale {
            view.removeFromSuperview();
        }
    }
    panes
        .iter()
        .zip(&names)
        .map(|(pane, name)| {
            let existing = content.subviews().iter().find(|view| {
                view.identifier()
                    .is_some_and(|found| found.to_string() == *name)
            });
            let frame = pane.and_then(|pane| {
                frame_in(
                    (bounds.size.width, bounds.size.height),
                    content.isFlipped(),
                    pane,
                )
            });
            let Some((x, y, width, height, radius)) = frame else {
                if let Some(view) = existing {
                    view.removeFromSuperview();
                }
                return false;
            };
            let view = match existing {
                Some(view) => view,
                None => {
                    let view = make(mtm, name);
                    content.addSubview_positioned_relativeTo(
                        &view,
                        NSWindowOrderingMode::Below,
                        None,
                    );
                    view
                }
            };
            view.setFrame(NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)));
            view.setAlphaValue(pane.map_or(1.0, |pane| pane.alpha.clamp(0.0, 1.0)));
            round(&view, radius);
            true
        })
        .collect()
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn place(_window: &WebviewWindow, panes: &[Option<Pane>]) -> Vec<bool> {
    vec![false; panes.len()]
}

/// How much of the blurred desktop shows behind the first-run steps: macOS's blur cannot be made softer, so it is
/// laid over the desktop at part strength and the desktop shows through it a little.
#[cfg(target_os = "macos")]
const BACKDROP_STRENGTH: f64 = 0.5;

#[cfg(target_os = "macos")]
const BACKDROP: &str = "dev.wwwyo.jarvis.backdrop";

#[cfg(target_os = "macos")]
pub(crate) fn backdrop(window: &WebviewWindow, on: bool) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSAutoresizingMaskOptions, NSUserInterfaceItemIdentification, NSView,
        NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
        NSVisualEffectView, NSWindow, NSWindowOrderingMode,
    };
    use objc2_foundation::NSString;

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    let Some(content) = ns_window.contentView() else {
        return;
    };
    let existing = content.subviews().iter().find(|view| {
        view.identifier()
            .is_some_and(|name| name.to_string() == BACKDROP)
    });
    match (existing, on) {
        (Some(view), false) => view.removeFromSuperview(),
        (Some(view), true) => view.setFrame(content.bounds()),
        (None, false) => {}
        (None, true) => {
            let blur = NSVisualEffectView::initWithFrame(mtm.alloc(), content.bounds());
            blur.setMaterial(NSVisualEffectMaterial::FullScreenUI);
            blur.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
            blur.setState(NSVisualEffectState::Active);
            let view: &NSView = &blur;
            view.setIdentifier(Some(&NSString::from_str(BACKDROP)));
            view.setAutoresizingMask(
                NSAutoresizingMaskOptions::ViewWidthSizable
                    | NSAutoresizingMaskOptions::ViewHeightSizable,
            );
            view.setAlphaValue(BACKDROP_STRENGTH);
            content.addSubview_positioned_relativeTo(view, NSWindowOrderingMode::Below, None);
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn backdrop(_window: &WebviewWindow, _on: bool) {}

#[cfg(target_os = "macos")]
fn liquid() -> bool {
    objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some()
}

#[cfg(target_os = "macos")]
fn make(mtm: objc2::MainThreadMarker, name: &str) -> objc2::rc::Retained<objc2_app_kit::NSView> {
    use objc2::rc::Retained;
    use objc2_app_kit::{
        NSAppearance, NSAppearanceCustomization, NSAppearanceNameDarkAqua, NSColor,
        NSGlassEffectView, NSGlassEffectViewStyle, NSUserInterfaceItemIdentification, NSView,
        NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
        NSVisualEffectView,
    };
    use objc2_foundation::{NSRect, NSString};

    let view: Retained<NSView> = if liquid() {
        let glass = NSGlassEffectView::initWithFrame(mtm.alloc(), NSRect::ZERO);
        glass.setStyle(NSGlassEffectViewStyle::Regular);
        glass.setTintColor(Some(&NSColor::colorWithWhite_alpha(0.0, TINT)));
        Retained::into_super(glass)
    } else {
        let blur = NSVisualEffectView::initWithFrame(mtm.alloc(), NSRect::ZERO);
        blur.setMaterial(NSVisualEffectMaterial::HUDWindow);
        blur.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        blur.setState(NSVisualEffectState::Active);
        blur.setWantsLayer(true);
        Retained::into_super(blur)
    };
    view.setIdentifier(Some(&NSString::from_str(name)));
    view.setWantsLayer(true);
    if let Some(layer) = view.layer() {
        layer.setShadowOpacity(0.0);
    }
    // SAFETY: a constant AppKit defines.
    let dark = NSAppearance::appearanceNamed(unsafe { NSAppearanceNameDarkAqua });
    view.setAppearance(dark.as_deref());
    view
}

#[cfg(target_os = "macos")]
fn round(view: &objc2_app_kit::NSView, radius: f64) {
    use objc2_app_kit::NSGlassEffectView;

    if liquid() {
        if let Some(glass) = view.downcast_ref::<NSGlassEffectView>() {
            glass.setCornerRadius(radius);
        }
        return;
    }
    if let Some(layer) = view.layer() {
        layer.setCornerRadius(radius);
        layer.setMasksToBounds(true);
    }
}

#[cfg(test)]
mod tests {
    use super::{Pane, Panes, frame_in};

    fn pane(x: f64, y: f64, width: f64, height: f64, radius: f64) -> Pane {
        Pane {
            x,
            y,
            width,
            height,
            radius,
            alpha: 1.0,
        }
    }

    #[test]
    fn counts_from_the_bottom_unless_flipped() {
        let card = pane(10.0, 14.0, 400.0, 200.0, 24.0);
        assert_eq!(
            frame_in((420.0, 300.0), false, card),
            Some((10.0, 86.0, 400.0, 200.0, 24.0))
        );
        assert_eq!(
            frame_in((420.0, 300.0), true, card),
            Some((10.0, 14.0, 400.0, 200.0, 24.0))
        );
    }

    #[test]
    fn keeps_the_pane_within_the_window() {
        let (x, y, width, height, radius) =
            frame_in((300.0, 100.0), false, pane(-20.0, 50.0, 400.0, 200.0, 80.0)).unwrap();
        assert_eq!((x, y, width, height), (0.0, 0.0, 300.0, 50.0));
        assert_eq!(radius, 25.0);
    }

    #[test]
    fn draws_nothing_for_an_empty_or_broken_pane() {
        assert_eq!(
            frame_in((300.0, 100.0), false, pane(0.0, 0.0, 0.0, 50.0, 4.0)),
            None
        );
        assert_eq!(
            frame_in((300.0, 100.0), false, pane(0.0, 120.0, 50.0, 50.0, 4.0)),
            None
        );
        assert_eq!(
            frame_in((300.0, 100.0), false, pane(f64::NAN, 0.0, 50.0, 50.0, 4.0)),
            None
        );
    }

    #[test]
    fn reads_the_notch_and_reply_panes_either_of_which_may_be_missing() {
        let both: Panes = serde_json::from_str(
            r#"{"notch":{"x":1,"y":2,"width":3,"height":4,"radius":5},"reply":null}"#,
        )
        .unwrap();
        assert_eq!(both.notch, Some(pane(1.0, 2.0, 3.0, 4.0, 5.0)));
        assert_eq!(both.reply, None);
        let faded: Panes = serde_json::from_str(
            r#"{"reply":{"x":1,"y":2,"width":3,"height":4,"radius":5,"alpha":0.4}}"#,
        )
        .unwrap();
        assert_eq!(faded.reply.map(|pane| pane.alpha), Some(0.4));
        let empty: Panes = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, Panes::default());
    }
}
