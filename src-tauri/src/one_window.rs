use std::sync::{Mutex, PoisonError};

static OPENING: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Opened {
    AlreadyOpen,
    Made,
}

pub(crate) fn open_once(
    is_open: impl FnOnce() -> bool,
    make: impl FnOnce() -> Result<(), String>,
) -> Result<Opened, String> {
    let _opening = OPENING.lock().unwrap_or_else(PoisonError::into_inner);
    if is_open() {
        return Ok(Opened::AlreadyOpen);
    }
    make().map(|()| Opened::Made)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Barrier, Mutex};
    use std::thread;
    use std::time::Duration;

    use super::{Opened, open_once};

    #[test]
    fn makes_one_window_when_the_same_label_is_asked_for_at_once() {
        let windows = Arc::new(Mutex::new(Vec::<&str>::new()));
        let asks = 8;
        let start = Arc::new(Barrier::new(asks));
        let opened: Vec<Opened> = (0..asks)
            .map(|_| {
                let windows = Arc::clone(&windows);
                let start = Arc::clone(&start);
                thread::spawn(move || {
                    start.wait();
                    open_once(
                        || windows.lock().unwrap().contains(&"space-a"),
                        || {
                            thread::sleep(Duration::from_millis(30));
                            windows.lock().unwrap().push("space-a");
                            Ok(())
                        },
                    )
                    .unwrap()
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|ask| ask.join().unwrap())
            .collect();
        assert_eq!(*windows.lock().unwrap(), vec!["space-a"]);
        assert_eq!(opened.iter().filter(|it| **it == Opened::Made).count(), 1);
    }

    #[test]
    fn makes_nothing_when_the_window_is_open() {
        let opened = open_once(|| true, || Err("made again".into()));
        assert_eq!(opened, Ok(Opened::AlreadyOpen));
    }
}
