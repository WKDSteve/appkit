//! `GET` and `POST /api/<app>/auto-update`: the box "update automatically" of the app, on its own page.
//!
//! The updater is hub-desktop, and there is no second one: the box is the one hub-desktop shows for this app, read and
//! written through [`appkit_core::auto_update`]. An app takes the routes with [`routes`]. They need a session, like
//! every route of an app, and a paired device reaches them only where the app names them for devices.
//!
//! `GET` answers what the box shows:
//!
//! ```json
//! {"schema": 1, "kind": "hub.auto_update", "own": true, "all": false, "hint_shown": true, "state": "ready"}
//! ```
//!
//! `state` is `ready`; `no_hub` when hub-desktop is not installed, so that nobody would act on the box; `broken` when
//! the file of the choice cannot be used; or `no_folder` when this machine has no folder for it. In the last two nothing
//! is ticked and nothing can be. `POST` takes `{"own": true}`, `{"own": false}` or `{"hint_shown": true}` and answers
//! the same document. No answer names a path.

use std::path::PathBuf;
use std::sync::Arc;

use appkit_core::auto_update::{self, Change, Choice, Error};
use appkit_core::beat;
use appkit_core::family;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, RawQuery};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::env::Env;
use crate::guard::error_body;
use crate::hub::{Core, Runtime};
use crate::no_query;

/// The updater, by the name it registers itself with in the family.
const UPDATER: &str = "hub-desktop";
/// The body is one word and one boolean.
const BODY_BYTES: usize = 1024;

/// The routes at `path` (`identity.route("auto-update")`) for the app that hub-desktop knows as `id`. `env` says where
/// the state folder and the family folder are: the tests of an app name their own there (`XDG_STATE_HOME`,
/// `APPKIT_FAMILY_DIR`), or they would tick a box of the person.
pub fn routes<R: Runtime>(path: &str, id: &'static str, env: Env) -> Router<Arc<Core<R>>> {
    let at = Arc::new(At { id, env });
    let shown = Arc::clone(&at);
    Router::new().route(
        path,
        get(move |RawQuery(query): RawQuery| async move {
            if let Some(refused) = no_query(query.as_deref()) {
                return refused;
            }
            off_the_loop(move || axum::Json(shown.view()).into_response()).await
        })
        .post(move |body: Bytes| async move { off_the_loop(move || at.change(&body)).await })
        .layer(DefaultBodyLimit::max(BODY_BYTES)),
    )
}

/// Files are read, and a change may wait for the hub: not on a thread that serves the others.
async fn off_the_loop(work: impl FnOnce() -> Response + Send + 'static) -> Response {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|_| not_saved())
}

fn not_saved() -> Response {
    error_body(
        StatusCode::INTERNAL_SERVER_ERROR,
        "not_saved",
        "the choice was not saved",
    )
}

/// One thing at a time: `{"own": bool}` or `{"hint_shown": true}`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Body {
    own: Option<bool>,
    hint_shown: Option<bool>,
}

struct At {
    id: &'static str,
    env: Env,
}

impl At {
    fn vars(&self) -> impl Fn(&str) -> Option<PathBuf> + '_ {
        |name| self.env.path(name)
    }

    fn view(&self) -> Value {
        let folder = beat::state_dir(&self.vars());
        let read = folder.map(|dir| auto_update::read(&dir, self.id));
        let (choice, state) = match read {
            None => (Choice::default(), "no_folder"),
            Some(Err(_)) => (Choice::default(), "broken"),
            Some(Ok(choice)) if self.updater_is_here() => (choice, "ready"),
            Some(Ok(choice)) => (choice, "no_hub"),
        };
        json!({
            "schema": 1,
            "kind": "hub.auto_update",
            "own": choice.own,
            "all": choice.all,
            "hint_shown": choice.hint_shown,
            "state": state,
        })
    }

    fn updater_is_here(&self) -> bool {
        family::family_apps(&self.vars(), &[])
            .iter()
            .any(|app| app.app == UPDATER && app.installed)
    }

    fn change(&self, body: &[u8]) -> Response {
        let change = match serde_json::from_slice(body) {
            Ok(Body {
                own: Some(on),
                hint_shown: None,
            }) => Change::Own(on),
            Ok(Body {
                own: None,
                hint_shown: Some(true),
            }) => Change::HintShown,
            _ => {
                return error_body(
                    StatusCode::BAD_REQUEST,
                    "bad_request",
                    "the body is {\"own\": true or false} or {\"hint_shown\": true}",
                )
            }
        };
        let Some(folder) = beat::state_dir(&self.vars()) else {
            return error_body(
                StatusCode::CONFLICT,
                "no_folder",
                "this machine has no folder for the choice",
            );
        };
        match auto_update::change(&folder, self.id, change) {
            Ok(()) => axum::Json(self.view()).into_response(),
            Err(Error::Broken) => error_body(
                StatusCode::CONFLICT,
                "broken",
                "the file of the choice cannot be used and stays as it is",
            ),
            Err(why) => {
                // It may name a path: for the console, never for the page.
                eprintln!("auto update: {why}");
                not_saved()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use appkit_core::family::{write_manifest, Manifest, FAMILY_DIR_VAR, MANIFEST_SCHEMA};
    use appkit_scratch::Scratch;

    use super::*;

    fn at(root: &Scratch) -> At {
        At {
            id: "rules",
            env: Env::from_pairs([
                ("XDG_STATE_HOME", root.join("state")),
                (FAMILY_DIR_VAR, root.join("family")),
            ]),
        }
    }

    fn install_the_hub(root: &Scratch) {
        let program = root.join("hub-desktop.exe");
        std::fs::create_dir_all(&**root).unwrap();
        std::fs::write(&program, b"x").unwrap();
        let manifest = Manifest {
            schema: MANIFEST_SCHEMA.to_owned(),
            app: UPDATER.to_owned(),
            version: None,
            program,
            env_prefix: "HUB_DESKTOP".to_owned(),
        };
        write_manifest(&root.join("family"), &manifest).unwrap();
    }

    fn choices(root: &Scratch) -> PathBuf {
        root.join("state/appkit-family/auto-update.json")
    }

    async fn said(response: Response) -> (StatusCode, Value) {
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 16)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn the_box_is_clear_until_it_is_ticked_and_is_the_one_the_hub_reads() {
        let root = Scratch::new("auto-update-route");
        install_the_hub(&root);
        let at = at(&root);
        let clear = json!({"schema": 1, "kind": "hub.auto_update", "own": false, "all": false,
            "hint_shown": false, "state": "ready"});
        assert_eq!(at.view(), clear);
        let (status, doc) = said(at.change(br#"{"own": true}"#)).await;
        assert_eq!((status, &doc["own"]), (StatusCode::OK, &json!(true)));
        let (_, doc) = said(at.change(br#"{"hint_shown": true}"#)).await;
        assert_eq!(
            (&doc["own"], &doc["hint_shown"]),
            (&json!(true), &json!(true))
        );
        let file: Value =
            serde_json::from_str(&std::fs::read_to_string(choices(&root)).unwrap()).unwrap();
        assert_eq!(file, json!({"apps": {"rules": true}, "hint_shown": true}));
    }

    #[test]
    fn without_the_updater_the_page_is_told_that_nobody_acts_on_the_box() {
        let root = Scratch::new("auto-update-no-hub");
        assert_eq!(at(&root).view()["state"], "no_hub");
        install_the_hub(&root);
        assert_eq!(at(&root).view()["state"], "ready");
        std::fs::remove_file(root.join("hub-desktop.exe")).unwrap();
        assert_eq!(at(&root).view()["state"], "no_hub");
    }

    #[tokio::test]
    async fn a_choice_that_cannot_be_used_is_off_and_stays() {
        let root = Scratch::new("auto-update-route-broken");
        install_the_hub(&root);
        std::fs::create_dir_all(choices(&root).parent().unwrap()).unwrap();
        std::fs::write(choices(&root), r#"{"all": true, "apps": 1}"#).unwrap();
        let at = at(&root);
        let doc = at.view();
        assert_eq!(
            (&doc["state"], &doc["all"], &doc["own"]),
            (&json!("broken"), &json!(false), &json!(false))
        );
        let (status, doc) = said(at.change(br#"{"own": true}"#)).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(doc["error"]["code"], "broken");
        assert_eq!(
            std::fs::read_to_string(choices(&root)).unwrap(),
            r#"{"all": true, "apps": 1}"#
        );
        let nowhere = At {
            id: "rules",
            env: Env::from_pairs::<_, &str, &str>([]),
        };
        assert_eq!(nowhere.view()["state"], "no_folder");
        let (status, _) = said(nowhere.change(br#"{"own": true}"#)).await;
        assert_eq!(status, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn an_app_changes_nothing_but_its_own_box() {
        let root = Scratch::new("auto-update-route-body");
        for body in [
            &b""[..],
            b"{}",
            br#"{"all": true}"#,
            br#"{"id": "tasks", "own": true}"#,
            br#"{"own": true, "hint_shown": true}"#,
            br#"{"hint_shown": false}"#,
            br#"{"own": "yes"}"#,
        ] {
            let (status, _) = said(at(&root).change(body)).await;
            assert_eq!(
                status,
                StatusCode::BAD_REQUEST,
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        assert!(!choices(&root).exists());
    }
}
