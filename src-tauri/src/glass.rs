// The glass under the notch's card. The top row stays black, as the camera's notch is black; below it the card is
// see-through, and macOS draws the desktop behind it as glass: Liquid Glass (NSGlassEffectView) on macOS 26 and
// later, the dark HUD blur (NSVisualEffectView) before that. A web page cannot blur what is behind its window, so
// the glass is a native view placed under the page, at the card's place and with its round corners.

use serde::Deserialize;
use tauri::WebviewWindow;

/// Where the glass goes, in points from the window's top-left corner, and how round its corners are. Its top
/// corners sit under the black top row, so only the card's rounded bottom is seen.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct Pane {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

/// The pane kept within the window (`size` in points), in the native view's own coordinates: from the bottom
/// unless the view is `flipped`. None when nothing of it is left to draw.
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

/// How dark the glass is tinted, so the card's light words stay readable over a bright desktop (Apple's own
/// advice for glass over bright content is a 35% dimming layer).
#[cfg(target_os = "macos")]
const TINT: f64 = 0.35;

/// The glass view's name among the window's views, so it is found again and moved rather than made twice.
#[cfg(target_os = "macos")]
const NAME: &str = "dev.wwwyo.jarvis.glass";

/// Puts the glass under the page at `pane`, moves it there if it is already in, or takes it away for None.
/// Answers whether glass is drawn, so the page lets the card be see-through only then.
#[cfg(target_os = "macos")]
pub(crate) fn place(window: &WebviewWindow, pane: Option<Pane>) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSUserInterfaceItemIdentification, NSWindow, NSWindowOrderingMode};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    // AppKit only on the main thread, where Tauri runs this command.
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let Ok(pointer) = window.ns_window() else {
        return false;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    let Some(content) = ns_window.contentView() else {
        return false;
    };
    let existing = content.subviews().iter().find(|view| {
        view.identifier()
            .is_some_and(|name| name.to_string() == NAME)
    });
    let bounds = content.bounds();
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
            let view = make(mtm);
            // Under every other view: the page is drawn over it.
            content.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, None);
            view
        }
    };
    view.setFrame(NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)));
    round(&view, radius);
    true
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn place(_window: &WebviewWindow, _pane: Option<Pane>) -> bool {
    false
}

/// How much of the blurred desktop shows behind the first-run steps: macOS's blur cannot be made softer, so it is
/// laid over the desktop at part strength and the desktop shows through it a little.
#[cfg(target_os = "macos")]
const BACKDROP_STRENGTH: f64 = 0.5;

/// The full-screen blur's name among the window's views.
#[cfg(target_os = "macos")]
const BACKDROP: &str = "dev.wwwyo.jarvis.backdrop";

/// Blurs the desktop behind the whole window, softly, while it covers the screen (the first-run steps and the
/// sign-in), or takes the blur away. It fills the window and follows its size.
#[cfg(target_os = "macos")]
pub(crate) fn backdrop(window: &WebviewWindow, on: bool) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSAutoresizingMaskOptions, NSUserInterfaceItemIdentification, NSView,
        NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
        NSVisualEffectView, NSWindow, NSWindowOrderingMode,
    };
    use objc2_foundation::NSString;

    // AppKit only on the main thread, where Tauri runs this command.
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
            // Under every other view: the page is drawn over it.
            content.addSubview_positioned_relativeTo(view, NSWindowOrderingMode::Below, None);
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn backdrop(_window: &WebviewWindow, _on: bool) {}

/// Whether this Mac has Liquid Glass (macOS 26 and later). The class is looked up by name, so an older macOS
/// gets the blur instead of a missing class.
#[cfg(target_os = "macos")]
fn liquid() -> bool {
    objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some()
}

/// A new glass view, dark like the notch: Liquid Glass where there is, the HUD blur otherwise.
#[cfg(target_os = "macos")]
fn make(mtm: objc2::MainThreadMarker) -> objc2::rc::Retained<objc2_app_kit::NSView> {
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
    view.setIdentifier(Some(&NSString::from_str(NAME)));
    // No shadow under the glass: the notch is flat against the screen, its edge only the light rim the page draws.
    view.setWantsLayer(true);
    if let Some(layer) = view.layer() {
        layer.setShadowOpacity(0.0);
    }
    // SAFETY: a constant AppKit defines.
    let dark = NSAppearance::appearanceNamed(unsafe { NSAppearanceNameDarkAqua });
    view.setAppearance(dark.as_deref());
    view
}

/// Rounds the glass's corners: Liquid Glass draws its own; the blur is clipped by its layer.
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
    use super::{Pane, frame_in};

    fn pane(x: f64, y: f64, width: f64, height: f64, radius: f64) -> Pane {
        Pane {
            x,
            y,
            width,
            height,
            radius,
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
}
