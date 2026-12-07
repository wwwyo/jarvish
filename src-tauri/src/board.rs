use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

use crate::beside::placed;
use crate::shared::{BOARD_HEIGHT, BOARD_PATH, BOARD_WIDTH};
use crate::{bring_forward, open_in_browser, port, web_link_allowed};

pub(crate) use crate::shared::BOARD;

const TICKET_LEN: usize = 43;

#[tauri::command]
pub(crate) async fn open_board(
    app: AppHandle,
    ticket: String,
    title: String,
) -> Result<(), String> {
    if let Some(open) = app.get_webview_window(BOARD) {
        let now = open.url().ok();
        let back = now
            .as_ref()
            .filter(|now| stays(port(), now) && now.scheme() == "http");
        let url = board_url(port(), &ticket, back).ok_or("not a ticket for the board")?;
        open.navigate(url).map_err(|error| error.to_string())?;
        return bring_forward(&app, BOARD);
    }
    let url = board_url(port(), &ticket, None).ok_or("not a ticket for the board")?;
    let (size, at) = placed(&app, BOARD, BOARD_WIDTH, BOARD_HEIGHT)?;
    let wrapper = port();
    let made = WebviewWindowBuilder::new(&app, BOARD, WebviewUrl::External(url))
        .title(title)
        .inner_size(size.0, size.1)
        .min_inner_size(480.0, 320.0)
        .visible(false)
        .on_navigation(move |url| stays(wrapper, url) || leaves(url))
        .on_new_window(|url, _| {
            leaves(&url);
            NewWindowResponse::Deny
        })
        .build()
        .map_err(|error| error.to_string())?;
    made.set_position(at).map_err(|error| error.to_string())?;
    bring_forward(&app, BOARD)
}

fn board_url(port: u16, ticket: &str, back: Option<&Url>) -> Option<Url> {
    let shaped = ticket.len() == TICKET_LEN
        && ticket
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if !shaped {
        return None;
    }
    let mut url = Url::parse(&format!("http://127.0.0.1:{port}{BOARD_PATH}/open")).ok()?;
    url.query_pairs_mut().append_pair("ticket", ticket);
    if let Some(back) = back {
        let then = match back.query() {
            Some(query) => format!("{}?{query}", back.path()),
            None => back.path().to_string(),
        };
        url.query_pairs_mut().append_pair("then", &then);
    }
    Some(url)
}

fn stays(port: u16, url: &Url) -> bool {
    let path = url.path();
    match url.scheme() {
        "http" => {
            url.host_str() == Some("127.0.0.1")
                && url.port() == Some(port)
                && (path == BOARD_PATH || path.starts_with(&format!("{BOARD_PATH}/")))
        }
        "blob" => Url::parse(path).is_ok_and(|inner| {
            inner.scheme() == "http"
                && inner.host_str() == Some("127.0.0.1")
                && inner.port() == Some(port)
        }),
        "about" => path == "blank",
        _ => false,
    }
}

fn leaves(url: &Url) -> bool {
    if web_link_allowed(url.as_str()) {
        let _ = open_in_browser(url.as_str());
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{BOARD_PATH, TICKET_LEN, board_url, stays};
    use tauri::Url;

    fn url(text: &str) -> Url {
        Url::parse(text).expect("a url")
    }

    #[test]
    fn opens_only_the_wrapper_s_board_page_with_a_ticket_shaped_ticket() {
        let ticket = "a".repeat(TICKET_LEN);
        assert_eq!(
            board_url(8790, &ticket, None).map(String::from),
            Some(format!(
                "http://127.0.0.1:8790{BOARD_PATH}/open?ticket={ticket}"
            ))
        );
        for bad in [
            "",
            "short",
            &"a".repeat(TICKET_LEN + 1),
            &format!("{}&x=1", "a".repeat(TICKET_LEN - 4)),
        ] {
            assert_eq!(board_url(8790, bad, None), None, "{bad}");
        }
    }

    #[test]
    fn brings_an_open_window_back_to_where_it_was_with_a_fresh_ticket() {
        let ticket = "b".repeat(TICKET_LEN);
        let back = url(&format!(
            "http://127.0.0.1:8790{BOARD_PATH}/tasks?state=ready&channel=wwwyo/jarvis"
        ));
        let opened = board_url(8790, &ticket, Some(&back)).expect("a url");
        let pairs: Vec<(String, String)> = opened
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        assert_eq!(opened.path(), format!("{BOARD_PATH}/open"));
        assert_eq!(
            pairs,
            vec![
                ("ticket".to_string(), ticket),
                (
                    "then".to_string(),
                    format!("{BOARD_PATH}/tasks?state=ready&channel=wwwyo/jarvis")
                ),
            ]
        );
    }

    #[test]
    fn keeps_the_window_on_the_board_page_and_sends_every_other_page_out() {
        assert!(stays(
            8790,
            &url(&format!("http://127.0.0.1:8790{BOARD_PATH}"))
        ));
        assert!(stays(
            8790,
            &url(&format!(
                "http://127.0.0.1:8790{BOARD_PATH}/tasks?state=ready"
            ))
        ));
        assert!(stays(8790, &url("blob:http://127.0.0.1:8790/5f1c2d4e")));
        assert!(stays(8790, &url("about:blank")));
        assert!(!stays(
            8790,
            &url(&format!("http://127.0.0.1:8791{BOARD_PATH}"))
        ));
        assert!(!stays(
            8790,
            &url(&format!("http://localhost:8790{BOARD_PATH}"))
        ));
        assert!(!stays(
            8790,
            &url("http://127.0.0.1:8790/conversations/main/events")
        ));
        assert!(!stays(
            8790,
            &url(&format!("http://127.0.0.1:8790{BOARD_PATH}-other"))
        ));
        assert!(!stays(8790, &url("https://vercel.com/")));
        assert!(!stays(8790, &url("blob:https://vercel.com/5f1c2d4e")));
    }
}
