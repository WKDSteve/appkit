//! The page that is part of a program, from the build script to the answer of a hub: `appkit_embed` writes the table,
//! `appkit_hub::embedded_pages!` reads it, and a request is answered from it or not at all.

use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_hub::{HubStatus, Limits, Pages as _};
use appkit_testkit::security;
use appkit_testkit::subject::{StartConfig, Subject};
use appkit_testkit::subjects::{example_page, DemoEmbedded, INSTALLABLE_PREFIX};
use appkit_testkit::wire::{request, send};

#[test]
fn the_build_puts_the_files_of_both_pages_into_the_program_and_no_other() {
    let page = example_page();
    let mut names: Vec<&str> = page.names().collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "assets/app.js",
            "index.html",
            "m/icons/icon.svg",
            "m/index.html",
            "m/manifest.webmanifest",
            "m/sw.js"
        ]
    );
    assert!(page.encoded("/m/sw.js", "gzip").is_some());
    assert!(page.encoded("/assets/app.js", "gzip").is_none());
}

/// The bytes go out as they stand here: no client tidies the path first.
#[tokio::test]
async fn a_path_that_climbs_or_names_the_disk_is_not_found() {
    let server = DemoEmbedded
        .start(StartConfig {
            addr: "127.0.0.1:0".parse().unwrap(),
            limits: Limits::default(),
            clock: Arc::new(ManualClock::new()),
            pairing_ttl: Duration::from_secs(60),
            control_secret: Secret::generate(TOKEN_BYTES).unwrap(),
            instance: Secret::generate(CODE_BYTES).unwrap(),
            status: HubStatus {
                engine_ready: false,
                problem: None,
                capabilities: Vec::new(),
            },
        })
        .await
        .expect("the hub starts");
    let host = format!("127.0.0.1:{}", server.addr().port());
    let headers = [("Host", host.as_str())];
    let get = |path: String| send(server.addr(), request("GET", &path, &headers, b""));

    for (path, says) in [
        ("/", "desk"),
        ("/assets/app.js", "desk"),
        ("/m/", "phone"),
        ("/m/icons/icon.svg", "svg"),
    ] {
        let there = get(path.to_owned()).await;
        assert_eq!(there.status, 200, "{path}: {there:?}");
        assert!(there.body.contains(says), "{path}: {there:?}");
    }

    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/page/desk").replace('\\', "/");
    assert!(std::path::Path::new(&folder).join("secret.html").is_file());
    for path in [
        "/secret.html".to_owned(),
        "/assets/../secret.html".to_owned(),
        "/assets/%2e%2e/secret.html".to_owned(),
        "/assets/..%2fsecret.html".to_owned(),
        "/assets/..%5csecret.html".to_owned(),
        "/m/../secret.html".to_owned(),
        "/m/icons/../../secret.html".to_owned(),
        format!("/{folder}/secret.html"),
        format!("/assets/{folder}/secret.html"),
        format!("/assets/file:///{folder}/secret.html"),
    ] {
        let answer = get(path.clone()).await;
        assert!(
            matches!(answer.status, 400 | 404),
            "{path}: {}",
            answer.status
        );
        assert!(!answer.raw.contains("beside the page"), "{path}");
    }
    server.shutdown().await;
}

#[tokio::test]
async fn the_embedded_page_passes_the_checks_of_a_page() {
    security::the_page_needs_no_token_and_has_its_headers(&DemoEmbedded).await;
    security::the_files_of_the_pages_are_never_cached(&DemoEmbedded, INSTALLABLE_PREFIX).await;
}
