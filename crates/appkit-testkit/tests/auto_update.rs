//! The box "update automatically" (`appkit_hub::auto_update`) through the real server: it needs a session like every
//! route of an app, and nothing it refuses is written.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_hub::env::Env;
use appkit_hub::{
    auto_update, serve, GuardRules, HubStatus, Limits, Page, Pages, RunningServer, Runtime,
    ServeParts,
};
use appkit_scratch::Scratch;
use appkit_testkit::subjects::DEMO_IDENTITY as IDENTITY;
use appkit_testkit::wire::{request, send, Reply};

struct Nothing(HubStatus);

impl Runtime for Nothing {
    type Target = ();

    fn status(&self) -> &HubStatus {
        &self.0
    }

    fn stop(&self) {}
}

struct NoPages;

impl Pages for NoPages {
    fn page(&self, _request_path: &str) -> Option<Page> {
        None
    }

    fn has_index(&self) -> bool {
        false
    }
}

fn runtime() -> Nothing {
    Nothing(HubStatus {
        engine_ready: true,
        problem: None,
        capabilities: Vec::new(),
    })
}

/// A hub whose only route is the box, with its state and its family in `root`.
async fn start(root: &Path) -> (RunningServer, String) {
    let control = Secret::generate(TOKEN_BYTES).unwrap();
    let env = Env::from_pairs([
        ("XDG_STATE_HOME", root.join("state")),
        ("APPKIT_FAMILY_DIR", root.join("family")),
    ]);
    let server = serve(
        ServeParts {
            addr: "127.0.0.1:0".parse().unwrap(),
            limits: Limits::default(),
            clock: Arc::new(ManualClock::new()),
            pairing_ttl: Duration::from_secs(60),
            control_secret: control.clone(),
            instance: Secret::generate(CODE_BYTES).unwrap(),
            app: IDENTITY.app,
            version: "0.0.0",
            build_id: None,
            guard_rules: GuardRules::new(IDENTITY.route("hello"), []),
            ui: Arc::new(NoPages),
            runtime: runtime(),
            build: Arc::new(|()| runtime()),
            vaults: None,
        },
        |_| auto_update::routes(&IDENTITY.route("auto-update"), "demo", env),
    )
    .await
    .expect("the server starts");
    (server, control.to_hex())
}

async fn call(server: &RunningServer, method: &str, path: &str, auth: &str, body: &str) -> Reply {
    let host = format!("127.0.0.1:{}", server.addr().port());
    let origin = format!("http://{host}");
    let bearer = format!("Bearer {auth}");
    let length = body.len().to_string();
    let mut headers = vec![("Host", host.as_str())];
    if !auth.is_empty() {
        headers.push(("Authorization", &bearer));
    }
    if method == "POST" {
        headers.push(("Origin", &origin));
        headers.push(("Content-Type", "application/json"));
        headers.push(("Content-Length", &length));
    }
    send(
        server.addr(),
        request(method, path, &headers, body.as_bytes()),
    )
    .await
}

async fn session(server: &RunningServer, control: &str) -> String {
    let code = call(server, "POST", "/api/control/pair", control, "{}").await;
    let body = format!(r#"{{"code":{}}}"#, code.json()["code"]);
    let token = call(server, "POST", "/auth/exchange", "", &body).await;
    token.json()["token"].as_str().expect("a token").to_owned()
}

#[tokio::test]
async fn the_box_of_an_app_needs_a_session_and_writes_only_what_it_accepts() {
    let root = Scratch::new("auto-update-http");
    let (server, control) = start(&root).await;
    let path = IDENTITY.route("auto-update");
    let file = root.join("state/appkit-family/auto-update.json");

    for method in ["GET", "POST"] {
        let refused = call(&server, method, &path, "", r#"{"own": true}"#).await;
        assert_eq!(refused.status, 401, "{method}: {refused:?}");
    }
    let token = session(&server, &control).await;
    let long = format!(r#"{{"own": true{}}}"#, " ".repeat(2000));
    let refused = call(&server, "POST", &path, &token, &long).await;
    assert_eq!(refused.status, 413, "{refused:?}");
    let refused = call(&server, "GET", &format!("{path}?id=tasks"), &token, "").await;
    assert_eq!(refused.status, 400, "{refused:?}");
    assert!(!file.exists(), "a refused request wrote the choice");

    let saved = call(&server, "POST", &path, &token, r#"{"own": true}"#).await;
    assert_eq!(saved.status, 200, "{saved:?}");
    let shown = call(&server, "GET", &path, &token, "").await;
    assert_eq!(shown.status, 200, "{shown:?}");
    assert_eq!(shown.json(), saved.json());
    // No hub-desktop in this family: the box is kept, and the page can say that nobody acts on it.
    assert_eq!(shown.json()["own"], true);
    assert_eq!(shown.json()["state"], "no_hub");
    assert!(file.exists());
}
