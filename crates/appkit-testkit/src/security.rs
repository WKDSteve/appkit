//! The security tests of the guard (concept 5.5), written once and run for every app.
//!
//! Requests are written as raw bytes over a TCP socket: a real HTTP client would "repair" the very
//! things under test (the `Host` header, a header that is too long, a content type). Each test
//! runs against a real server bound to port 0.
//!
//! A test is a function of a [`Subject`], the app whose hub is under test; the macro
//! [`security_matrix!`](crate::security_matrix) makes a `#[tokio::test]` of each. The paths come
//! from the identity of the subject, never from a literal: what the matrix asserts about the guard
//! must hold under any namespace.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_core::identity::AppIdentity;
use appkit_hub::{HubStatus, Limits, RunningServer};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::subject::{StartConfig, Subject};
use crate::wire::{request, send, Reply};

/// A method, a path and the extra headers of one request.
type Attempt<'a> = (&'a str, &'a str, Vec<(&'a str, &'a str)>);

// ── harness ─────────────────────────────────────────────────────────────────

struct Harness {
    server: RunningServer,
    clock: Arc<ManualClock>,
    control: String,
    identity: &'static AppIdentity,
}

impl Harness {
    async fn new(s: &dyn Subject) -> Self {
        Self::with(s, Limits::default()).await
    }

    async fn with(s: &dyn Subject, limits: Limits) -> Self {
        let clock = Arc::new(ManualClock::new());
        let control = Secret::generate(TOKEN_BYTES).unwrap();
        let server = s
            .start(StartConfig {
                addr: "127.0.0.1:0".parse().unwrap(),
                limits,
                clock: clock.clone(),
                pairing_ttl: Duration::from_secs(60),
                control_secret: control.clone(),
                instance: Secret::generate(CODE_BYTES).unwrap(),
                status: HubStatus {
                    engine_ready: true,
                    problem: None,
                    capabilities: Vec::new(),
                },
            })
            .await
            .expect("the server starts");
        Self {
            server,
            clock,
            control: control.to_hex(),
            identity: s.identity(),
        }
    }

    /// The path of a route of the app.
    fn route(&self, name: &str) -> String {
        self.identity.route(name)
    }

    fn addr(&self) -> SocketAddr {
        self.server.addr()
    }

    fn port(&self) -> u16 {
        self.server.addr().port()
    }

    fn host(&self) -> String {
        format!("127.0.0.1:{}", self.port())
    }

    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }
}

/// A GET with a good `Host` and the extra headers given.
async fn get(h: &Harness, path: &str, extra: &[(&str, &str)]) -> Reply {
    let host = h.host();
    let mut headers = vec![("Host", host.as_str())];
    headers.extend_from_slice(extra);
    send(h.addr(), request("GET", path, &headers, b"")).await
}

/// A POST of JSON text with a good `Host`, and the extra headers given.
async fn post(h: &Harness, path: &str, extra: &[(&str, &str)], body: &str) -> Reply {
    let host = h.host();
    let len = body.len().to_string();
    let mut headers = vec![
        ("Host", host.as_str()),
        ("Content-Type", "application/json"),
        ("Content-Length", len.as_str()),
    ];
    headers.extend_from_slice(extra);
    send(h.addr(), request("POST", path, &headers, body.as_bytes())).await
}

fn bearer(token: &str) -> String {
    format!("Bearer {token}")
}

/// Ask for a pairing code the way `<program> open` does.
async fn mint_code(h: &Harness) -> String {
    let auth = bearer(&h.control);
    let r = post(h, "/api/control/pair", &[("Authorization", &auth)], "{}").await;
    assert_eq!(r.status, 200, "{r:?}");
    r.json()["code"].as_str().expect("a code").to_owned()
}

pub async fn a_request_through_funnel_gets_nothing(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    let marked = ("Tailscale-Funnel-Request", "?1");
    for path in ["/".to_owned(), h.route("hello")] {
        let r = get(&h, &path, &[marked]).await;
        assert_eq!(r.status, 403, "{path}: {r:?}");
        assert!(r.body.contains("funnel_refused"), "{path}: {r:?}");
    }
    let origin = h.origin();
    let body = format!(r#"{{"code":"{code}"}}"#);
    let headers = [("Origin", origin.as_str()), marked];
    let r = post(&h, "/auth/exchange", &headers, &body).await;
    assert_eq!(r.status, 403, "{r:?}");
    let auth = bearer(&h.control);
    let headers = [("Authorization", auth.as_str()), marked];
    let r = post(&h, "/api/control/pair", &headers, "{}").await;
    assert_eq!(r.status, 403, "{r:?}");
    // The refusal did not spend the code.
    let r = exchange(&h, &code).await;
    assert_eq!(r.status, 200, "{r:?}");
}

/// Ask `/api/control/pair` with this body.
async fn ask_code(h: &Harness, body: &str) -> Reply {
    let auth = bearer(&h.control);
    post(h, "/api/control/pair", &[("Authorization", &auth)], body).await
}

pub async fn a_pairing_code_lasts_longer_only_when_asked_and_five_minutes_at_most(s: &dyn Subject) {
    let h = Harness::new(s).await;
    for bad in [
        r#"{"valid_secs":0}"#,
        r#"{"valid_secs":301}"#,
        r#"{"valid_secs":-1}"#,
        r#"{"valid_secs":1.5}"#,
        r#"{"valid_secs":"300"}"#,
        r#"{"valid_minutes":5}"#,
        "[300]",
    ] {
        let r = ask_code(&h, bad).await;
        assert_eq!(r.status, 400, "{bad}: {r:?}");
    }

    let r = ask_code(&h, "{}").await;
    assert_eq!(r.json()["valid_secs"], 60, "{r:?}");
    let plain = r.json()["code"].as_str().expect("a code").to_owned();
    let r = ask_code(&h, r#"{"valid_secs":300}"#).await;
    assert_eq!(r.json()["valid_secs"], 300, "{r:?}");
    let long = r.json()["code"].as_str().expect("a code").to_owned();
    let r = ask_code(&h, r#"{"valid_secs":300}"#).await;
    let over = r.json()["code"].as_str().expect("a code").to_owned();

    h.clock.advance(Duration::from_secs(61));
    let r = exchange(&h, &plain).await;
    assert_eq!(r.status, 401, "the plain code is still a minute: {r:?}");
    let r = exchange(&h, &long).await;
    assert_eq!(r.status, 200, "{r:?}");
    let r = exchange(&h, &long).await;
    assert_eq!(r.status, 401, "once: {r:?}");

    h.clock.advance(Duration::from_secs(240));
    let r = exchange(&h, &over).await;
    assert_eq!(r.status, 401, "{r:?}");
}

/// Exchange a code the way the browser does: with its Origin.
async fn exchange(h: &Harness, code: &str) -> Reply {
    let origin = h.origin();
    let body = format!(r#"{{"code":"{code}"}}"#);
    post(h, "/auth/exchange", &[("Origin", &origin)], &body).await
}

async fn session(h: &Harness) -> String {
    let code = mint_code(h).await;
    let r = exchange(h, &code).await;
    assert_eq!(r.status, 200, "{r:?}");
    r.json()["token"].as_str().expect("a token").to_owned()
}

// ── 1, 2: Host ──────────────────────────────────────────────────────────────

pub async fn a_wrong_host_is_forbidden(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let port = h.port();
    for bad in [
        "evil.example".to_owned(),
        "127.0.0.1".to_owned(),
        "127.0.0.1:1".to_owned(),
        "0x7f.1".to_owned(),
        format!("127.0.0.1:{port}.evil.example"),
        format!("evil.example:{port}"),
        format!("LOCALHOST:{port}"),
        format!("127.0.0.1:{port}@evil.example"),
    ] {
        let r = send(
            h.addr(),
            request("GET", h.route("hello").as_str(), &[("Host", &bad)], b""),
        )
        .await;
        assert_eq!(r.status, 403, "Host {bad:?} was accepted: {r:?}");
    }
}

pub async fn the_loopback_names_are_accepted(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let port = h.port();
    for good in [
        format!("127.0.0.1:{port}"),
        format!("localhost:{port}"),
        format!("[::1]:{port}"),
    ] {
        let r = send(
            h.addr(),
            request("GET", h.route("hello").as_str(), &[("Host", &good)], b""),
        )
        .await;
        assert_eq!(r.status, 200, "Host {good:?} was refused: {r:?}");
    }
}

pub async fn two_host_headers_are_a_bad_request(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let r = send(
        h.addr(),
        request(
            "GET",
            h.route("hello").as_str(),
            &[("Host", &host), ("Host", "evil.example")],
            b"",
        ),
    )
    .await;
    assert!(matches!(r.status, 400 | 403), "{r:?}");
}

// ── 3, 5: Origin and Fetch Metadata ─────────────────────────────────────────

pub async fn a_mutation_needs_a_good_origin(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    let body = format!(r#"{{"code":"{code}"}}"#);
    // Wrong, "null", and a look-alike: refused. The code stays unspent.
    for bad in [
        "null".to_owned(),
        "http://evil.example".to_owned(),
        format!("{}.evil.example", h.origin()),
        format!("{}/", h.origin()),
        "https://127.0.0.1".to_owned(),
    ] {
        let r = post(&h, "/auth/exchange", &[("Origin", &bad)], &body).await;
        assert_eq!(r.status, 403, "Origin {bad:?} was accepted: {r:?}");
    }
    // Missing: a browser always sends one with a POST, so this is refused too.
    let r = post(&h, "/auth/exchange", &[], &body).await;
    assert_eq!(r.status, 403, "{r:?}");
    // The code was never spent by the refused tries.
    assert_eq!(exchange(&h, &code).await.status, 200);
}

pub async fn cross_site_requests_are_forbidden(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let token = session(&h).await;
    let auth = bearer(&token);
    for site in ["cross-site", "same-site", ""] {
        let r = get(&h, h.route("hello").as_str(), &[("Sec-Fetch-Site", site)]).await;
        assert_eq!(r.status, 403, "Sec-Fetch-Site {site:?}: {r:?}");
        let r = get(
            &h,
            h.route("anything").as_str(),
            &[("Sec-Fetch-Site", site), ("Authorization", &auth)],
        )
        .await;
        assert_eq!(r.status, 403, "Sec-Fetch-Site {site:?} with token: {r:?}");
    }
}

pub async fn a_same_origin_get_without_origin_header_gets_through(s: &dyn Subject) {
    // What an EventSource-by-fetch looks like in a browser: a token, a
    // `Sec-Fetch-Site` of the same origin, and no `Origin` header at all.
    let h = Harness::new(s).await;
    let token = session(&h).await;
    let auth = bearer(&token);
    for site in [Some("same-origin"), Some("none"), None] {
        let mut extra = vec![("Authorization", auth.as_str())];
        if let Some(s) = site {
            extra.push(("Sec-Fetch-Site", s));
        }
        let r = get(&h, h.route("not-built-yet").as_str(), &extra).await;
        // Past the guard, so the route says "not found", not "forbidden".
        assert_eq!(r.status, 404, "site {site:?}: {r:?}");
    }
}

pub async fn a_browser_mutation_without_origin_is_refused_but_a_program_may(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let token = session(&h).await;
    let auth = bearer(&token);
    // A program client: a token, no Origin, no Fetch Metadata.
    let r = post(
        &h,
        h.route("not-built-yet").as_str(),
        &[("Authorization", &auth)],
        "{}",
    )
    .await;
    assert_eq!(r.status, 404, "{r:?}");
    // Looks like a browser (it sends Fetch Metadata) but has no Origin.
    let r = post(
        &h,
        h.route("not-built-yet").as_str(),
        &[("Authorization", &auth), ("Sec-Fetch-Site", "same-origin")],
        "{}",
    )
    .await;
    assert_eq!(r.status, 403, "{r:?}");
}

pub async fn there_is_no_cors(s: &dyn Subject) {
    let h = Harness::new(s).await;
    // A preflight from another origin, and every method that is not ours.
    let host = h.host();
    let r = send(
        h.addr(),
        request(
            "OPTIONS",
            h.route("hello").as_str(),
            &[
                ("Host", &host),
                ("Origin", "http://evil.example"),
                ("Access-Control-Request-Method", "POST"),
            ],
            b"",
        ),
    )
    .await;
    assert_eq!(r.status, 403, "{r:?}");
    assert!(r.header("access-control-allow-origin").is_none());
    for method in ["PUT", "DELETE", "PATCH", "OPTIONS", "HEAD", "TRACE"] {
        let r = send(
            h.addr(),
            request(method, h.route("hello").as_str(), &[("Host", &host)], b""),
        )
        .await;
        assert_eq!(r.status, 405, "{method}: {r:?}");
        assert!(r.header("access-control-allow-origin").is_none());
    }
    let r = get(&h, h.route("hello").as_str(), &[("Origin", &h.origin())]).await;
    assert!(r.header("access-control-allow-origin").is_none(), "{r:?}");
}

// ── 4: credentials ──────────────────────────────────────────────────────────

pub async fn every_data_route_needs_a_session(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let token = session(&h).await;
    let control = h.control.clone();
    let wrong_token = Secret::generate(TOKEN_BYTES).unwrap().to_hex();
    // The routes the app names, and a few that are not any route: the guard decides by the
    // path alone, before a route is looked for.
    let mut paths: Vec<String> = s.data_routes().iter().map(|n| h.route(n)).collect();
    assert!(
        !paths.is_empty(),
        "a subject names the routes that need a session"
    );
    paths.extend([
        "/api/anything-at-all".to_owned(),
        format!("{}/", h.route("hello")),
        h.route("%68ello"),
        "/api/control/pair/".to_owned(),
    ]);
    for path in &paths {
        // No credential, and credentials of the wrong shape or kind.
        let attempts: Vec<Vec<(&str, String)>> = vec![
            vec![],
            vec![("Authorization", String::new())],
            vec![("Authorization", "Bearer".to_owned())],
            vec![("Authorization", "Bearer ".to_owned())],
            vec![("Authorization", format!("Basic {token}"))],
            vec![("Authorization", format!("bearer {token}"))],
            vec![("Authorization", token.clone())],
            vec![("Authorization", bearer(&token[..62]))],
            vec![("Authorization", bearer(&token.to_uppercase()))],
            vec![("Authorization", bearer(&wrong_token))],
            // The control secret is no session.
            vec![("Authorization", bearer(&control))],
        ];
        for extra in attempts {
            let extra: Vec<(&str, &str)> = extra.iter().map(|(k, v)| (*k, v.as_str())).collect();
            let r = get(&h, path, &extra).await;
            assert_eq!(r.status, 401, "{path} with {extra:?}: {r:?}");
        }
    }
}

pub async fn the_control_secret_and_a_session_are_not_interchangeable(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let token = session(&h).await;
    // A session cannot mint a pairing code ...
    let auth = bearer(&token);
    let r = post(&h, "/api/control/pair", &[("Authorization", &auth)], "{}").await;
    assert_eq!(r.status, 401, "{r:?}");
    // ... and the control secret is no session.
    let auth = bearer(&h.control);
    let r = get(
        &h,
        h.route("not-built-yet").as_str(),
        &[("Authorization", &auth)],
    )
    .await;
    assert_eq!(r.status, 401, "{r:?}");
    // No credential at all cannot mint a code either.
    let r = post(&h, "/api/control/pair", &[], "{}").await;
    assert_eq!(r.status, 401, "{r:?}");
}

pub async fn a_code_is_not_a_token(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    let auth = bearer(&code);
    let r = get(
        &h,
        h.route("not-built-yet").as_str(),
        &[("Authorization", &auth)],
    )
    .await;
    assert_eq!(r.status, 401, "{r:?}");
}

// ── 6, 7, 8: content type and size ──────────────────────────────────────────

pub async fn a_mutation_must_be_json(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let token = session(&h).await;
    let auth = bearer(&token);
    let origin = h.origin();
    let host = h.host();
    for ct in [
        "text/plain",
        "application/x-www-form-urlencoded",
        "multipart/form-data; boundary=x",
        "application/json-patch+json",
        "text/plain; application/json",
    ] {
        for (path, extra) in [
            ("/auth/exchange", vec![("Origin", origin.as_str())]),
            (
                h.route("not-built-yet").as_str(),
                vec![("Authorization", auth.as_str())],
            ),
        ] {
            let mut headers = vec![
                ("Host", host.as_str()),
                ("Content-Type", ct),
                ("Content-Length", "2"),
            ];
            headers.extend(extra);
            let r = send(h.addr(), request("POST", path, &headers, b"{}")).await;
            assert_eq!(r.status, 415, "{path} with {ct:?}: {r:?}");
        }
    }
    // No content type at all.
    let r = send(
        h.addr(),
        request(
            "POST",
            "/auth/exchange",
            &[
                ("Host", &host),
                ("Origin", &origin),
                ("Content-Length", "2"),
            ],
            b"{}",
        ),
    )
    .await;
    assert_eq!(r.status, 415, "{r:?}");
    // The proper forms do pass the guard.
    for ct in [
        "application/json",
        "application/json; charset=utf-8",
        "Application/JSON",
    ] {
        let headers = [
            ("Host", host.as_str()),
            ("Origin", origin.as_str()),
            ("Content-Type", ct),
            ("Content-Length", "2"),
        ];
        let r = send(h.addr(), request("POST", "/auth/exchange", &headers, b"{}")).await;
        // Past the guard: the body is missing its `code`, so 400.
        assert_eq!(r.status, 400, "{ct:?}: {r:?}");
    }
}

pub async fn a_body_over_the_limit_is_refused_unread(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let origin = h.origin();
    // 2 MiB declared; only the head is sent, the server must not wait for it.
    let r = send(
        h.addr(),
        request(
            "POST",
            "/auth/exchange",
            &[
                ("Host", &host),
                ("Origin", &origin),
                ("Content-Type", "application/json"),
                ("Content-Length", "2097152"),
            ],
            b"",
        ),
    )
    .await;
    assert_eq!(r.status, 413, "{r:?}");
    // Exactly at the limit is not refused by the size rule.
    let r = send(
        h.addr(),
        request(
            "POST",
            "/auth/exchange",
            &[
                ("Host", &host),
                ("Origin", &origin),
                ("Content-Type", "application/json"),
                ("Content-Length", "-1"),
            ],
            b"",
        ),
    )
    .await;
    assert_eq!(r.status, 400, "{r:?}");
}

pub async fn a_chunked_body_over_the_limit_is_refused_while_it_is_read(s: &dyn Subject) {
    let limits = Limits {
        max_body_bytes: 64,
        small_body_bytes: 64,
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let host = h.host();
    let origin = h.origin();
    let mut body = Vec::new();
    for _ in 0..4 {
        body.extend_from_slice(b"32\r\n");
        body.extend_from_slice(&[b'a'; 0x32]);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(b"0\r\n\r\n");
    let r = send(
        h.addr(),
        request(
            "POST",
            "/auth/exchange",
            &[
                ("Host", &host),
                ("Origin", &origin),
                ("Content-Type", "application/json"),
                ("Transfer-Encoding", "chunked"),
            ],
            &body,
        ),
    )
    .await;
    assert_eq!(r.status, 413, "{r:?}");
}

pub async fn an_overlong_request_line_or_header_is_refused_and_the_server_lives(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let long_path = format!("/{}", "a".repeat(10 * 1024));
    let r = send(
        h.addr(),
        request("GET", &long_path, &[("Host", &host)], b""),
    )
    .await;
    assert!(matches!(r.status, 400 | 414 | 431), "long path: {r:?}");
    let long_value = "b".repeat(10 * 1024);
    let r = send(
        h.addr(),
        request(
            "GET",
            h.route("hello").as_str(),
            &[("Host", &host), ("X-Long", &long_value)],
            b"",
        ),
    )
    .await;
    assert!(matches!(r.status, 400 | 431), "long header: {r:?}");
    // Still answering.
    assert_eq!(get(&h, h.route("hello").as_str(), &[]).await.status, 200);
}

// ── 9, 10: what needs no credential ─────────────────────────────────────────

pub async fn hello_needs_no_token_and_carries_no_data(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let r = get(&h, h.route("hello").as_str(), &[]).await;
    assert_eq!(r.status, 200, "{r:?}");
    let doc = r.json();
    let mut keys: Vec<&str> = doc
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "app",
            "build",
            "capabilities",
            "engine",
            "instance",
            "kind",
            "protocol",
            "schema",
            "setup_reason",
            "setup_required",
            "version"
        ]
    );
    // The protocol of a phone app: two numbers, nothing else.
    let protocol = doc["protocol"].as_object().expect("protocol is an object");
    assert_eq!(protocol.len(), 2, "{}", r.body);
    assert!(
        doc["protocol"]["version"].is_u64() && doc["protocol"]["oldest"].is_u64(),
        "{}",
        r.body
    );
    // A hub that is set up says so with a boolean and no reason; a reason is a short code.
    assert!(doc["setup_required"].is_boolean(), "{}", r.body);
    match doc["setup_reason"].as_str() {
        None => assert!(doc["setup_reason"].is_null() && doc["setup_required"] == false),
        Some(code) => {
            assert_eq!(doc["setup_required"], true);
            assert!(
                !code.is_empty()
                    && code.len() <= 32
                    && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
                "setup_reason is not a short code: {code:?}"
            );
        }
    }
    // The build is the short commit id of a rolling build, or null: never a path or a sentence.
    if let Some(build) = doc["build"].as_str() {
        assert!(
            !build.is_empty()
                && build.len() <= 40
                && build.bytes().all(|b| b.is_ascii_alphanumeric()),
            "build is not a commit id: {build:?}"
        );
    } else {
        assert!(doc["build"].is_null(), "{}", r.body);
    }
    assert_eq!(doc["app"], s.identity().app);
    assert_eq!(doc["instance"], h.server.instance());
    // No path, no drive letter, no vault, no area.
    for needle in ["\\", ":/", "vault", "area", "ROADMAP", "Users"] {
        assert!(
            !r.body.contains(needle),
            "hello holds {needle:?}: {}",
            r.body
        );
    }
}

pub async fn the_page_needs_no_token_and_has_its_headers(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let r = get(&h, "/", &[]).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert!(r.header("content-type").unwrap().starts_with("text/html"));
    assert_eq!(r.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(r.header("referrer-policy"), Some("no-referrer"));
    assert_eq!(r.header("cache-control"), Some("no-store"));
    assert!(r
        .header("content-security-policy")
        .unwrap()
        .contains("frame-ancestors 'none'"));
    // The page reaches this origin and, at most, one plain https host the app named: no wildcard, no scheme
    // but https, no second host.
    let csp = r.header("content-security-policy").unwrap();
    let connect = csp
        .split(';')
        .map(str::trim)
        .find_map(|d| d.strip_prefix("connect-src "))
        .expect("the policy has a connect-src");
    let mut sources = connect.split(' ');
    assert_eq!(sources.next(), Some("'self'"), "{connect}");
    if let Some(extra) = sources.next() {
        assert!(
            extra.starts_with("https://") && !extra.contains('*') && !extra[8..].contains('/'),
            "{connect}"
        );
    }
    assert_eq!(sources.next(), None, "{connect}");
    // The page may write the clipboard (on a gesture), never read it, and no frame may do either.
    let policy = r.header("permissions-policy").unwrap();
    assert!(policy.contains("clipboard-write=(self)"), "{policy}");
    assert!(policy.contains("clipboard-read=()"), "{policy}");
    // Anything else outside /api is not found, with no token needed.
    let r = get(&h, "/etc/passwd", &[]).await;
    assert_eq!(r.status, 404, "{r:?}");
}

/// The page of the app may fetch from this origin and from `extra` (an `https` host the app named), and from
/// nothing else.
pub async fn the_page_may_connect_to(s: &dyn Subject, extra: Option<&str>) {
    let h = Harness::new(s).await;
    let r = get(&h, "/", &[]).await;
    assert_eq!(r.status, 200, "{r:?}");
    let csp = r.header("content-security-policy").unwrap();
    let want = match extra {
        Some(origin) => format!("connect-src 'self' {origin};"),
        None => "connect-src 'self';".to_owned(),
    };
    assert!(csp.contains(&want), "{csp}");
}

/// The directives of a policy, by name.
fn directives(csp: &str) -> std::collections::HashMap<String, String> {
    csp.split(';')
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(|d| match d.split_once(' ') {
            Some((name, value)) => (name.to_owned(), value.to_owned()),
            None => (d.to_owned(), String::new()),
        })
        .collect()
}

/// An app with an installable page under `prefix` (`GuardRules::with_installable_page`) that serves `{prefix}/`:
/// that page and the files below it are shells with no token needed, `GET` only; their policy is the page's plus
/// `manifest-src 'self'`, `worker-src 'self'` and the worker policy next to Svelte's, and nothing else is wider;
/// the policy of `/` stays without them; `{prefix}` without a slash and a path below the prefix the app does not
/// serve are not found, and a path that climbs out of the prefix reaches no data route. An app that let the page
/// record (`GuardRules::with_installable_microphone`) has exactly two more differences there and nowhere else:
/// `media-src 'self' blob:` and `microphone=(self)` in the permissions.
pub async fn the_installable_page_has_its_own_policy_and_nothing_more(
    s: &dyn Subject,
    prefix: &str,
    worker_policy: &str,
) {
    let h = Harness::new(s).await;
    let desk = get(&h, "/", &[]).await;
    let page = get(&h, &format!("{prefix}/"), &[]).await;
    assert_eq!(page.status, 200, "{page:?}");
    let desk_csp = directives(desk.header("content-security-policy").unwrap());
    let page_csp = directives(page.header("content-security-policy").unwrap());
    let records = page
        .header("permissions-policy")
        .is_some_and(|p| p.contains("microphone=(self)"));
    if records {
        assert_eq!(
            page_csp.get("media-src").map(String::as_str),
            Some("'self' blob:"),
            "a page that records plays back its own recording, nothing else"
        );
    } else {
        assert!(
            !page_csp.contains_key("media-src"),
            "a page that does not record plays nothing: {page_csp:?}"
        );
    }
    assert_eq!(
        page_csp.get("manifest-src").map(String::as_str),
        Some("'self'")
    );
    assert_eq!(
        page_csp.get("worker-src").map(String::as_str),
        Some("'self'")
    );
    assert_eq!(
        page_csp.get("trusted-types").map(String::as_str),
        Some(format!("svelte-trusted-html {worker_policy}").as_str())
    );
    // Everything else is the desktop page's, word for word.
    for (name, value) in &desk_csp {
        if name != "trusted-types" && name != "media-src" {
            assert_eq!(page_csp.get(name), Some(value), "{name} differs");
        }
    }
    assert_eq!(
        without_media(&page_csp),
        without_media(&desk_csp) + 2,
        "only manifest-src and worker-src (and media-src on a page that records) are added: {page_csp:?}"
    );
    assert!(!desk_csp.contains_key("manifest-src") && !desk_csp.contains_key("worker-src"));
    assert_eq!(
        desk_csp.get("media-src").map(String::as_str),
        page_media(s),
        "what the desktop page plays"
    );
    assert_eq!(
        desk_csp.get("trusted-types").map(String::as_str),
        Some("svelte-trusted-html")
    );
    for header in ["x-content-type-options", "referrer-policy", "cache-control"] {
        assert_eq!(page.header(header), desk.header(header), "{header}");
    }
    // The permissions are those of a page with everything off; a page that records differs in the microphone only.
    // The desktop page has them word for word, or with the camera and the microphone when the subject says its app
    // let it capture (`Subject::page_may_capture`, `GuardRules::with_page_capture`); that switch never reaches the
    // installable page.
    let desk_perms = desk.header("permissions-policy").unwrap();
    assert_eq!(
        desk_perms,
        page_permissions(s),
        "the permissions of the desktop page"
    );
    let page_perms = page.header("permissions-policy").unwrap();
    let want = if records {
        PERMISSIONS_OFF.replace("microphone=()", "microphone=(self)")
    } else {
        PERMISSIONS_OFF.to_owned()
    };
    assert_eq!(page_perms, want, "permissions-policy");
    // A file below the prefix carries the same policy.
    let worker = get(&h, &format!("{prefix}/sw.js"), &[]).await;
    assert_eq!(worker.status, 200, "{worker:?}");
    assert_eq!(
        worker.header("content-security-policy"),
        page.header("content-security-policy")
    );
    // No credential needed, no other method, nothing that is not there.
    for path in [
        prefix.to_owned(),
        format!("{prefix}/nope.js"),
        format!("{prefix}x/"),
    ] {
        let r = get(&h, &path, &[]).await;
        assert_eq!(r.status, 404, "{path}: {r:?}");
        assert!(
            !r.header("content-security-policy")
                .unwrap_or("")
                .contains("worker-src")
                || path.starts_with(&format!("{prefix}/")),
            "{path} has the installable policy"
        );
    }
    let r = post(
        &h,
        &format!("{prefix}/"),
        &[("Origin", h.origin().as_str())],
        "{}",
    )
    .await;
    assert_eq!(r.status, 405, "{r:?}");
    // Climbing out of the prefix is not a way to a data route without a session.
    let climb = format!("{prefix}/..{}", h.route(s.data_routes()[0]));
    let r = get(&h, &climb, &[]).await;
    assert_eq!(r.status, 404, "{climb}: {r:?}");
}

pub async fn every_answer_carries_the_security_headers(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let answers = vec![
        get(&h, h.route("hello").as_str(), &[]).await,
        get(&h, h.route("snapshot").as_str(), &[]).await,
        get(&h, "/nope", &[]).await,
        post(&h, "/auth/exchange", &[], "{}").await,
        send(
            h.addr(),
            request(
                "GET",
                h.route("hello").as_str(),
                &[("Host", "evil.example")],
                b"",
            ),
        )
        .await,
        send(h.addr(), request("TRACE", "/", &[("Host", &host)], b"")).await,
    ];
    for r in answers {
        assert_eq!(r.header("x-content-type-options"), Some("nosniff"), "{r:?}");
        assert_eq!(r.header("referrer-policy"), Some("no-referrer"), "{r:?}");
        assert_eq!(r.header("cache-control"), Some("no-store"), "{r:?}");
    }
}

/// An answer says what it is and betrays nothing. One answer of each kind the guard can give without an
/// engine (the page, JSON, an error of the guard, a refusal, a 404, a method it does not know) is read raw.
pub async fn answers_say_what_they_are_and_betray_nothing(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let page = get(&h, "/", &[]).await;
    let json = get(&h, h.route("hello").as_str(), &[]).await;
    let two_hosts = send(
        h.addr(),
        request(
            "GET",
            h.route("hello").as_str(),
            &[("Host", &host), ("Host", &host)],
            b"",
        ),
    )
    .await;
    let wrong_host = send(
        h.addr(),
        request(
            "GET",
            h.route("hello").as_str(),
            &[("Host", "evil.example")],
            b"",
        ),
    )
    .await;
    let unknown_method = send(h.addr(), request("TRACE", "/", &[("Host", &host)], b"")).await;
    let no_session = get(&h, h.route("snapshot").as_str(), &[]).await;
    let not_found = get(&h, "/nope", &[]).await;
    let refused = post(&h, "/auth/exchange", &[], "{}").await;
    let others = [
        ("json", &json),
        ("401 without a session", &no_session),
        ("404", &not_found),
        ("403 wrong host", &wrong_host),
        ("400 two hosts", &two_hosts),
        ("405 unknown method", &unknown_method),
        ("exchange refused", &refused),
    ];
    // Content-Type: a type that fits and, for text, a charset.
    let ct = page.header("content-type").expect("the page has a type");
    assert!(
        ct.starts_with("text/html") && ct.contains("charset=utf-8"),
        "page: {ct}"
    );
    for (kind, r) in others.iter().chain([("page", &page)].iter()) {
        assert!(
            r.header("set-cookie").is_none(),
            "{kind} sets a cookie: {r:?}"
        );
        if !r.body.is_empty() {
            let ct = r
                .header("content-type")
                .unwrap_or_else(|| panic!("{kind} has no type: {r:?}"));
            assert!(
                ct.starts_with("application/json") || ct.contains("charset=utf-8"),
                "{kind}: {ct}"
            );
        }
    }
    // Everything that is not a document says nothing may run in it.
    for (kind, r) in &others {
        let csp = r
            .header("content-security-policy")
            .unwrap_or_else(|| panic!("{kind} has no policy: {r:?}"));
        let d = directives(csp);
        assert_eq!(
            d.get("default-src").map(String::as_str),
            Some("'none'"),
            "{kind}: {csp}"
        );
        assert_eq!(
            d.get("frame-ancestors").map(String::as_str),
            Some("'none'"),
            "{kind}: {csp}"
        );
        assert!(d.contains_key("sandbox"), "{kind}: {csp}");
    }
    // The page alone has the opener policy and a permissions policy.
    assert_eq!(
        page.header("cross-origin-opener-policy"),
        Some("same-origin"),
        "{page:?}"
    );
    assert!(page.header("permissions-policy").is_some(), "{page:?}");
    // No answer tells a path, a system text or a stack.
    for (kind, r) in &others {
        for needle in [
            "\\",
            "/home/",
            "/Users/",
            "C:",
            "os error",
            "panicked",
            "at src/",
            "BACKTRACE",
        ] {
            assert!(
                !r.body.contains(needle),
                "{kind} holds {needle:?}: {}",
                r.body
            );
        }
    }
}

/// Behind a proxy the hub reads a message the way the strictest reader does, and believes no header a
/// proxy sets. Ambiguous messages get 400 and the connection is closed; `X-Forwarded-*` and identity headers
/// decide nothing.
pub async fn an_ambiguous_message_is_refused_and_a_proxy_is_not_believed(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let path = "/auth/exchange";
    let ambiguous: Vec<(&str, Vec<u8>)> = vec![
        (
            "Transfer-Encoding with Content-Length",
            format!(
                "POST {path} HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nContent-Type: application/json\r\n\
                 Content-Length: 4\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n"
            )
            .into_bytes(),
        ),
        (
            "a Transfer-Encoding the hub does not read",
            format!(
                "POST {path} HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nContent-Type: application/json\r\n\
                 Transfer-Encoding: gzip, chunked\r\nConnection: close\r\n\r\n0\r\n\r\n"
            )
            .into_bytes(),
        ),
        (
            "a CR in a header value",
            format!(
                "GET {} HTTP/1.1\r\nHost: {host}\r\nX-Note: a\rb\r\nConnection: close\r\n\r\n",
                h.route("hello")
            )
            .into_bytes(),
        ),
        (
            "a bare LF in a header value (a second header behind it)",
            format!(
                "GET {} HTTP/1.1\r\nHost: {host}\r\nX-Note: a\nX-Smuggled: 1\r\nConnection: close\r\n\r\n",
                h.route("hello")
            )
            .into_bytes(),
        ),
        (
            "a bare LF in the request line",
            format!(
                "GET {} HTTP/1.1\nHost: {host}\r\nConnection: close\r\n\r\n",
                h.route("hello")
            )
            .into_bytes(),
        ),
        (
            "two Content-Length headers that differ",
            format!(
                "POST {path} HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nContent-Type: application/json\r\n\
                 Content-Length: 2\r\nContent-Length: 40\r\nConnection: close\r\n\r\n{{}}"
            )
            .into_bytes(),
        ),
    ];
    for (what, bytes) in ambiguous {
        let started = std::time::Instant::now();
        let r = send(h.addr(), bytes).await;
        assert_eq!(r.status, 400, "{what}: {r:?}");
        // `send` reads to the end: it returns when the hub closed the connection, not when the timeout ended.
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{what}: the connection stayed open"
        );
    }
    // No header a proxy sets is a credential or changes a decision.
    let forwarded: &[(&str, &str)] = &[
        ("X-Forwarded-For", "127.0.0.1"),
        ("X-Forwarded-Host", "127.0.0.1"),
        ("X-Forwarded-Proto", "https"),
        ("X-Real-IP", "127.0.0.1"),
        ("Forwarded", "for=127.0.0.1;host=127.0.0.1;proto=https"),
        ("Tailscale-User-Login", "anna@example.com"),
        ("Tailscale-User-Name", "Anna"),
        ("X-Forwarded-User", "anna"),
        ("X-Authenticated-User", "anna"),
        ("Remote-User", "anna"),
    ];
    for route in s.data_routes() {
        let r = get(&h, h.route(route).as_str(), forwarded).await;
        assert_eq!(r.status, 401, "{route}: {r:?}");
    }
    // The host is the Host header, whatever the proxy says it was.
    let mut headers = forwarded.to_vec();
    headers.push(("Host", "evil.example"));
    let r = send(
        h.addr(),
        request("GET", h.route("hello").as_str(), &headers, b""),
    )
    .await;
    assert_eq!(r.status, 403, "{r:?}");
    // The origin is the Origin header: a forwarded host does not make a foreign origin the hub's own.
    let mut headers = forwarded.to_vec();
    headers.extend([
        ("Host", host.as_str()),
        ("Origin", "http://evil.example"),
        ("Content-Type", "application/json"),
    ]);
    let r = send(h.addr(), request("POST", "/auth/exchange", &headers, b"{}")).await;
    assert_eq!(r.status, 403, "{r:?}");
    // A limit hangs on the session or the pairing, not on an address a header names.
    let limits = Limits {
        exchange_max: 3,
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let host = h.host();
    let body = format!("{{\"code\":\"{}\"}}", "0".repeat(32));
    for n in 0..4 {
        let address = format!("10.0.0.{n}");
        let origin = format!("http://{host}");
        let r = send(
            h.addr(),
            request(
                "POST",
                "/auth/exchange",
                &[
                    ("Host", host.as_str()),
                    ("Origin", origin.as_str()),
                    ("Content-Type", "application/json"),
                    ("Content-Length", &body.len().to_string()),
                    ("X-Forwarded-For", address.as_str()),
                    ("X-Real-IP", address.as_str()),
                ],
                body.as_bytes(),
            ),
        )
        .await;
        assert_eq!(r.status, if n < 3 { 401 } else { 429 }, "{n}: {r:?}");
    }
}

/// A session ends when the person signs out. The token is at least 128 bits, a new one comes with each
/// pairing, signing out closes exactly the session that asks, and the next request with the token is a 401.
pub async fn a_session_ends_when_the_person_signs_out(s: &dyn Subject) {
    let h = Harness::new(s).await;
    // At least 128 bits, new for each pairing.
    let first = session(&h).await;
    let second = session(&h).await;
    assert!(
        first.len() >= 32 && first.bytes().all(|b| b.is_ascii_hexdigit()),
        "{first}"
    );
    assert_ne!(first, second);
    let route = s.data_routes()[0];
    let data = h.route(route);
    let auth = bearer(&first);
    let other = bearer(&second);
    assert_ne!(
        get(&h, &data, &[("Authorization", &auth)]).await.status,
        401
    );
    // Signing out needs a session, and a request that is not JSON is refused like any mutation.
    let logout = appkit_hub::guard::LOGOUT_PATH;
    assert_eq!(post(&h, logout, &[], "{}").await.status, 401);
    // It ends this session and no other.
    let r = post(&h, logout, &[("Authorization", &auth)], "{}").await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(r.json()["signed_out"], true, "{r:?}");
    assert_eq!(
        get(&h, &data, &[("Authorization", &auth)]).await.status,
        401
    );
    assert_ne!(
        get(&h, &data, &[("Authorization", &other)]).await.status,
        401
    );
    // The token is gone for good: signing out again is refused, and the code that made it is spent.
    assert_eq!(
        post(&h, logout, &[("Authorization", &auth)], "{}")
            .await
            .status,
        401
    );
}

/// An open event stream of a session ends when the session does (sign-out), and the stream of
/// another session does not.
pub async fn an_event_stream_ends_with_its_session(s: &dyn Subject) {
    if !s.has_stream() {
        return;
    }
    let h = Harness::new(s).await;
    let first = session(&h).await;
    let second = session(&h).await;
    let host = h.host();
    let open = |token: String| {
        let addr = h.addr();
        let path = h.route("stream");
        let host = host.clone();
        async move {
            let mut stream = TcpStream::connect(addr).await.expect("connect");
            let auth = bearer(&token);
            let head =
                format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: {auth}\r\n\r\n");
            stream.write_all(head.as_bytes()).await.unwrap();
            // The first event arrives: the stream is open.
            let mut seen = Vec::new();
            let mut buf = [0u8; 512];
            while !String::from_utf8_lossy(&seen).contains("data: hello") {
                let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf))
                    .await
                    .expect("the first event comes")
                    .unwrap();
                assert!(n > 0, "the stream closed before the first event");
                seen.extend_from_slice(&buf[..n]);
            }
            stream
        }
    };
    let mut a = open(first.clone()).await;
    let mut b = open(second.clone()).await;
    let auth = bearer(&first);
    let r = post(
        &h,
        appkit_hub::guard::LOGOUT_PATH,
        &[("Authorization", &auth)],
        "{}",
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    // The stream of the signed-out session ends: the body is finished (the last chunk) or the server closed it.
    let mut rest = Vec::new();
    let finished = async {
        let mut buf = [0u8; 256];
        loop {
            let n = a.read(&mut buf).await.unwrap();
            if n == 0 {
                return;
            }
            rest.extend_from_slice(&buf[..n]);
            if rest.ends_with(b"0\r\n\r\n") {
                return;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(3), finished)
        .await
        .expect("the stream of a signed-out session ends");
    // ... and the stream of the other session is still open.
    let mut buf = [0u8; 16];
    assert!(
        tokio::time::timeout(Duration::from_millis(300), b.read(&mut buf))
            .await
            .is_err(),
        "the stream of another session ended"
    );
}

/// Decided 2026-11-22: a hub on loopback keeps `no-store` on every file of its pages, the hashed
/// ones under `/assets/` included. The page sits in the binary and matches the API of that very version; a cached
/// older script against a newer API is the failure `no-store` prevents. The exception is held here: no file of a
/// page, no 404 on a path of the page and no worker or manifest of the installable page may be kept by the browser.
pub async fn the_files_of_the_pages_are_never_cached(s: &dyn Subject, prefix: &str) {
    let h = Harness::new(s).await;
    for path in [
        "/".to_owned(),
        format!("{prefix}/"),
        format!("{prefix}/sw.js"),
        format!("{prefix}/manifest.webmanifest"),
        "/assets/app-0123abcd.js".to_owned(),
    ] {
        let r = get(&h, &path, &[]).await;
        assert_eq!(r.header("cache-control"), Some("no-store"), "{path}: {r:?}");
        assert!(r.header("etag").is_none(), "{path} has an etag: {r:?}");
        assert!(
            r.header("last-modified").is_none(),
            "{path} has a date of change: {r:?}"
        );
        assert!(
            r.header("expires").is_none() && r.header("age").is_none(),
            "{path}: {r:?}"
        );
    }
}

/// A file that the app holds compressed ahead of time is sent so to a request that accepts the encoding, with
/// `Content-Encoding`, `Vary: Accept-Encoding` and the length of the compressed bytes; any other request gets the plain
/// file, also with `Vary`. No file is ever cacheable (`no-store` stays), and one without a compressed version has
/// neither header.
pub async fn a_precompressed_file_is_sent_to_a_request_that_accepts_it(
    s: &dyn Subject,
    prefix: &str,
) {
    let h = Harness::new(s).await;
    let path = format!("{prefix}/sw.js");
    let plain = get(&h, &path, &[]).await;
    assert_eq!(plain.status, 200, "{plain:?}");
    assert!(plain.header("content-encoding").is_none(), "{plain:?}");
    assert_eq!(plain.header("vary"), Some("Accept-Encoding"), "{plain:?}");
    assert!(plain.body.starts_with("self.addEventListener"), "{plain:?}");
    for asked in ["gzip", "br, gzip;q=0.5", "deflate, GZIP"] {
        let r = get(&h, &path, &[("Accept-Encoding", asked)]).await;
        assert_eq!(r.status, 200, "{asked}: {r:?}");
        assert_eq!(r.header("content-encoding"), Some("gzip"), "{asked}: {r:?}");
        assert_eq!(r.header("vary"), Some("Accept-Encoding"), "{asked}: {r:?}");
        assert_eq!(r.header("content-length"), Some("10"), "{asked}: {r:?}");
        assert_eq!(r.body, "gzip-of-sw", "{asked}: {r:?}");
        assert_eq!(
            r.header("cache-control"),
            Some("no-store"),
            "{asked}: {r:?}"
        );
        assert!(r.header("etag").is_none(), "{asked}: {r:?}");
    }
    // Refused, or an encoding the app has no version of: the plain file.
    for asked in ["gzip;q=0", "identity", "br", "zstd"] {
        let r = get(&h, &path, &[("Accept-Encoding", asked)]).await;
        assert!(r.header("content-encoding").is_none(), "{asked}: {r:?}");
        assert!(
            r.body.starts_with("self.addEventListener"),
            "{asked}: {r:?}"
        );
    }
    // A file without a compressed version keeps its answer as it was.
    let other = get(
        &h,
        &format!("{prefix}/manifest.webmanifest"),
        &[("Accept-Encoding", "gzip")],
    )
    .await;
    assert!(other.header("content-encoding").is_none(), "{other:?}");
    assert!(other.header("vary").is_none(), "{other:?}");
}

// ── 11 to 14, 17: pairing ───────────────────────────────────────────────────

pub async fn a_pairing_code_is_good_once(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    let first = exchange(&h, &code).await;
    assert_eq!(first.status, 200, "{first:?}");
    let token = first.json()["token"].as_str().unwrap().to_owned();
    assert_eq!(token.len(), 64);
    let second = exchange(&h, &code).await;
    assert_eq!(second.status, 401, "{second:?}");
    // The session works.
    let auth = bearer(&token);
    let r = get(
        &h,
        h.route("not-built-yet").as_str(),
        &[("Authorization", &auth)],
    )
    .await;
    assert_eq!(r.status, 404, "{r:?}");
}

pub async fn a_pairing_code_expires(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    h.clock.advance(Duration::from_secs(61));
    let r = exchange(&h, &code).await;
    assert_eq!(r.status, 401, "{r:?}");
    // The answer for an expired code is the answer for an unknown one.
    let unknown = exchange(&h, &"0".repeat(32)).await;
    assert_eq!(r.body, unknown.body);
}

pub async fn a_pairing_code_cannot_be_got_without_the_control_secret(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let origin = h.origin();
    let wrong = bearer(&Secret::generate(TOKEN_BYTES).unwrap().to_hex());
    let hello_pair = format!("{}?pair=1", h.route("hello"));
    let pair_in_namespace = h.route("pair");
    let attempts: Vec<Attempt> = vec![
        ("POST", "/api/control/pair", vec![]),
        (
            "POST",
            "/api/control/pair",
            vec![("Origin", origin.as_str())],
        ),
        (
            "POST",
            "/api/control/pair",
            vec![("Authorization", wrong.as_str())],
        ),
        ("GET", "/api/control/pair", vec![]),
        // The hub is asked to end with the control secret only.
        ("POST", appkit_hub::guard::CONTROL_STOP_PATH, vec![]),
        (
            "POST",
            appkit_hub::guard::CONTROL_STOP_PATH,
            vec![("Authorization", wrong.as_str())],
        ),
        ("GET", appkit_hub::guard::CONTROL_STOP_PATH, vec![]),
        ("GET", "/auth/exchange", vec![]),
        ("POST", pair_in_namespace.as_str(), vec![]),
        ("POST", "/auth/pair", vec![]),
        ("GET", hello_pair.as_str(), vec![]),
    ];
    for (method, path, extra) in attempts {
        let host = h.host();
        let mut headers = vec![
            ("Host", host.as_str()),
            ("Content-Type", "application/json"),
            ("Content-Length", "2"),
        ];
        headers.extend(extra);
        let body: &[u8] = if method == "POST" { b"{}" } else { b"" };
        let r = send(h.addr(), request(method, path, &headers, body)).await;
        assert!(
            matches!(r.status, 200 | 401 | 403 | 404 | 405)
                && !has_code(&r.body.replace(h.server.instance(), "")),
            "{method} {path}: {r:?}"
        );
        if path != hello_pair {
            assert_ne!(r.status, 200, "{method} {path}: {r:?}");
        }
    }
}

fn has_code(text: &str) -> bool {
    // 32 lowercase hex characters in a row.
    let mut run = 0;
    for c in text.chars() {
        if c.is_ascii_digit() || ('a'..='f').contains(&c) {
            run += 1;
            if run >= 32 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

pub async fn a_token_is_never_echoed(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    let issued = exchange(&h, &code).await;
    let token = issued.json()["token"].as_str().unwrap().to_owned();
    let auth = bearer(&token);
    let mut answers = vec![
        get(&h, h.route("hello").as_str(), &[("Authorization", &auth)]).await,
        get(
            &h,
            h.route("not-built-yet").as_str(),
            &[("Authorization", &auth)],
        )
        .await,
        get(&h, "/", &[("Authorization", &auth)]).await,
        post(
            &h,
            h.route("not-built-yet").as_str(),
            &[("Authorization", &auth)],
            "{}",
        )
        .await,
        post(&h, "/auth/exchange", &[("Authorization", &auth)], "{}").await,
        // A bad request that has the token in it.
        get(&h, &h.route(&token), &[("Authorization", &auth)]).await,
    ];
    answers.push(
        send(
            h.addr(),
            request(
                "GET",
                h.route("hello").as_str(),
                &[("Host", "evil.example"), ("Authorization", &auth)],
                b"",
            ),
        )
        .await,
    );
    for r in answers {
        assert!(!r.raw.contains(&token), "the token came back: {r:?}");
        assert!(!r.raw.contains(&h.control), "the control secret came back");
    }
}

/// A read the app named (`GuardRules::with_long_path`, here `long`) may take longer than `Limits::request_timeout`;
/// every other one (`other`) is still ended at it. Both routes take longer than the short limit of this check.
pub async fn a_long_path_may_take_longer_than_a_request(s: &dyn Subject, long: &str, other: &str) {
    let limits = Limits {
        request_timeout: Duration::from_millis(300),
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let auth = bearer(&session(&h).await);
    let r = get(&h, &h.route(long), &[("Authorization", &auth)]).await;
    assert_eq!(r.status, 200, "the long read is answered: {r:?}");
    let r = get(&h, &h.route(other), &[("Authorization", &auth)]).await;
    assert_eq!(r.status, 408, "any other read is ended: {r:?}");
}

pub async fn exchange_attempts_are_rate_limited(s: &dyn Subject) {
    let limits = Limits {
        exchange_max: 3,
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    for _ in 0..3 {
        assert_eq!(exchange(&h, &"0".repeat(32)).await.status, 401);
    }
    assert_eq!(exchange(&h, &"0".repeat(32)).await.status, 429);
    // A good code does not get past the limit either.
    let code = mint_code(&h).await;
    assert_eq!(exchange(&h, &code).await.status, 429);
    // The window ends.
    h.clock.advance(Duration::from_secs(61));
    let fresh = mint_code(&h).await;
    assert_eq!(exchange(&h, &fresh).await.status, 200);
}

pub async fn mutations_are_rate_limited(s: &dyn Subject) {
    let limits = Limits {
        post_max: 3,
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    for _ in 0..3 {
        assert_eq!(exchange(&h, &"0".repeat(32)).await.status, 401);
    }
    assert_eq!(exchange(&h, &"0".repeat(32)).await.status, 429);
    // Reads are not counted.
    assert_eq!(get(&h, h.route("hello").as_str(), &[]).await.status, 200);
    h.clock.advance(Duration::from_secs(11));
    assert_eq!(exchange(&h, &"0".repeat(32)).await.status, 401);
}

// ── 18, 20: binding and connections ─────────────────────────────────────────

pub async fn the_server_binds_loopback_only(s: &dyn Subject) {
    let h = Harness::new(s).await;
    assert!(h.addr().ip().is_loopback(), "{}", h.addr());
    let cfg = |addr: &str| StartConfig {
        addr: addr.parse().unwrap(),
        limits: Limits::default(),
        clock: Arc::new(ManualClock::new()),
        pairing_ttl: Duration::from_secs(60),
        control_secret: Secret::generate(TOKEN_BYTES).unwrap(),
        instance: Secret::generate(CODE_BYTES).unwrap(),
        status: HubStatus {
            engine_ready: false,
            problem: Some("no_vault"),
            capabilities: Vec::new(),
        },
    };
    for bad in ["0.0.0.0:0", "[::]:0", "192.168.1.10:0", "10.0.0.1:0"] {
        let err = s.start(cfg(bad)).await.err().expect("must refuse");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput, "{bad}");
    }
}

pub async fn the_connection_limit_closes_the_extra_connection(s: &dyn Subject) {
    let limits = Limits {
        max_connections: 2,
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let _a = TcpStream::connect(h.addr()).await.unwrap();
    let _b = TcpStream::connect(h.addr()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    let reply = send(
        h.addr(),
        request(
            "GET",
            h.route("hello").as_str(),
            &[("Host", &h.host())],
            b"",
        ),
    )
    .await;
    assert_eq!(
        reply.status, 0,
        "the third connection was served: {reply:?}"
    );
    // A slot is free again once one connection ends.
    drop(_a);
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(get(&h, h.route("hello").as_str(), &[]).await.status, 200);
}

pub async fn a_client_that_sends_nothing_is_dropped(s: &dyn Subject) {
    let limits = Limits {
        header_timeout: Duration::from_millis(300),
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let mut idle = TcpStream::connect(h.addr()).await.unwrap();
    let mut buf = Vec::new();
    // Half a request line, then silence.
    let hello = h.route("hello");
    let half = format!("GET {}", &hello[..hello.len() - 2]);
    idle.write_all(half.as_bytes()).await.unwrap();
    let ended = tokio::time::timeout(Duration::from_secs(5), idle.read_to_end(&mut buf)).await;
    assert!(ended.is_ok(), "the slow client was not dropped");
}

pub async fn a_silent_connection_is_dropped(s: &dyn Subject) {
    // Not even half a request line: the slot must not be held for ever.
    let limits = Limits {
        header_timeout: Duration::from_millis(300),
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let mut silent = TcpStream::connect(h.addr()).await.unwrap();
    let mut buf = Vec::new();
    let ended = tokio::time::timeout(Duration::from_secs(4), silent.read_to_end(&mut buf)).await;
    assert!(ended.is_ok(), "a connection that sent nothing was kept");
}

pub async fn an_idle_keep_alive_connection_is_dropped(s: &dyn Subject) {
    let limits = Limits {
        header_timeout: Duration::from_millis(300),
        ..Limits::default()
    };
    let h = Harness::with(s, limits).await;
    let mut conn = TcpStream::connect(h.addr()).await.unwrap();
    let head = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\n\r\n",
        h.route("hello"),
        h.host()
    );
    conn.write_all(head.as_bytes()).await.unwrap();
    // Read the first answer (a short JSON body), then say nothing more.
    let mut seen = Vec::new();
    let mut chunk = [0u8; 1024];
    let first = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let n = conn.read(&mut chunk).await.unwrap();
            assert!(n > 0, "closed before the answer");
            seen.extend_from_slice(&chunk[..n]);
            if String::from_utf8_lossy(&seen).contains("\"capabilities\"") {
                break;
            }
        }
    })
    .await;
    assert!(first.is_ok(), "no answer");
    let mut rest = Vec::new();
    let ended = tokio::time::timeout(Duration::from_secs(4), conn.read_to_end(&mut rest)).await;
    assert!(ended.is_ok(), "an idle keep-alive connection was kept");
}

pub async fn the_routes_that_take_a_few_bytes_take_only_a_few_bytes(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    let origin = h.origin();
    // Declared: refused unread.
    let r = send(
        h.addr(),
        request(
            "POST",
            "/auth/exchange",
            &[
                ("Host", &host),
                ("Origin", &origin),
                ("Content-Type", "application/json"),
                ("Content-Length", "4096"),
            ],
            b"",
        ),
    )
    .await;
    assert_eq!(r.status, 413, "{r:?}");
    // Chunked, so not declared: refused while it is read.
    let mut body = Vec::new();
    for _ in 0..4 {
        body.extend_from_slice(b"200\r\n");
        body.extend_from_slice(&[b'a'; 0x200]);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(b"0\r\n\r\n");
    let r = send(
        h.addr(),
        request(
            "POST",
            "/auth/exchange",
            &[
                ("Host", &host),
                ("Origin", &origin),
                ("Content-Type", "application/json"),
                ("Transfer-Encoding", "chunked"),
            ],
            &body,
        ),
    )
    .await;
    assert_eq!(r.status, 413, "{r:?}");
}

pub async fn what_is_not_ours_is_not_found_whatever_is_asked(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let host = h.host();
    for (method, path) in [
        ("GET", "/nope"),
        ("POST", "/nope"),
        ("DELETE", "/etc/passwd"),
    ] {
        let r = send(h.addr(), request(method, path, &[("Host", &host)], b"")).await;
        assert_eq!(r.status, 404, "{method} {path}: {r:?}");
    }
    // Even here the guard speaks first about a foreign origin.
    let r = send(
        h.addr(),
        request(
            "POST",
            "/nope",
            &[("Host", &host), ("Origin", "http://evil.example")],
            b"",
        ),
    )
    .await;
    assert_eq!(r.status, 403, "{r:?}");
}

/// Makes a `#[tokio::test]` of each test of the matrix, for the subject the expression gives. The
/// crate that calls it needs `tokio` with `macros` and `rt-multi-thread`.
///
/// ```ignore
/// mod my_app {
///     appkit_testkit::security_matrix!(my_app_testkit::MyApp);
/// }
/// ```
#[macro_export]
macro_rules! security_matrix {
    ($subject:expr) => {
        $crate::security_matrix!(@each $subject;
        a_wrong_host_is_forbidden,
        the_loopback_names_are_accepted,
        two_host_headers_are_a_bad_request,
        a_mutation_needs_a_good_origin,
        cross_site_requests_are_forbidden,
        a_same_origin_get_without_origin_header_gets_through,
        a_browser_mutation_without_origin_is_refused_but_a_program_may,
        there_is_no_cors,
        every_data_route_needs_a_session,
        the_control_secret_and_a_session_are_not_interchangeable,
        a_code_is_not_a_token,
        a_mutation_must_be_json,
        a_body_over_the_limit_is_refused_unread,
        a_chunked_body_over_the_limit_is_refused_while_it_is_read,
        an_overlong_request_line_or_header_is_refused_and_the_server_lives,
        hello_needs_no_token_and_carries_no_data,
        the_page_needs_no_token_and_has_its_headers,
        every_answer_carries_the_security_headers,
        answers_say_what_they_are_and_betray_nothing,
        an_ambiguous_message_is_refused_and_a_proxy_is_not_believed,
        a_session_ends_when_the_person_signs_out,
        an_event_stream_ends_with_its_session,
        a_pairing_code_is_good_once,
        a_pairing_code_expires,
        a_pairing_code_lasts_longer_only_when_asked_and_five_minutes_at_most,
        a_request_through_funnel_gets_nothing,
        a_pairing_code_cannot_be_got_without_the_control_secret,
        a_token_is_never_echoed,
        exchange_attempts_are_rate_limited,
        mutations_are_rate_limited,
        the_server_binds_loopback_only,
        the_connection_limit_closes_the_extra_connection,
        a_client_that_sends_nothing_is_dropped,
        a_silent_connection_is_dropped,
        an_idle_keep_alive_connection_is_dropped,
        the_routes_that_take_a_few_bytes_take_only_a_few_bytes,
        what_is_not_ours_is_not_found_whatever_is_asked,
        the_page_captures_as_the_subject_says,
        the_page_plays_as_the_subject_says,
        );
    };
    (@each $subject:expr; $($name:ident),* $(,)?) => {
        $(
            #[tokio::test]
            async fn $name() {
                $crate::security::$name(&$subject).await
            }
        )*
    };
}

// ── device keys (`GuardRules::with_devices`) ────────────────────────────────

/// A device as a page makes it: a P-256 key pair; the public half as SEC1 uncompressed hex.
struct TestDevice {
    key: p256::ecdsa::SigningKey,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl TestDevice {
    fn new(seed: u8) -> Self {
        Self {
            key: p256::ecdsa::SigningKey::from_slice(&[seed; 32]).expect("a key"),
        }
    }

    fn public(&self) -> String {
        hex(self.key.verifying_key().to_sec1_point(false).as_bytes())
    }

    fn sign(&self, origin: &str, device: &str, challenge: &str) -> String {
        self.sign_text(&appkit_hub::devices::login_message(
            origin, device, challenge,
        ))
    }

    fn sign_text(&self, message: &str) -> String {
        use p256::ecdsa::signature::Signer;
        let sig: p256::ecdsa::Signature = self.key.sign(message.as_bytes());
        hex(&sig.to_bytes())
    }
}

async fn device_pair(h: &Harness, code: &str, name: &str, key: &str) -> Reply {
    let origin = h.origin();
    let body = serde_json::json!({ "code": code, "name": name, "key": key }).to_string();
    post(
        h,
        appkit_hub::guard::DEVICE_PAIR_PATH,
        &[("Origin", &origin)],
        &body,
    )
    .await
}

/// A challenge and a signed session for `device`, signed for `sign_origin`, sent with the hub's origin.
async fn device_login(h: &Harness, device: &TestDevice, id: &str, sign_origin: &str) -> Reply {
    let origin = h.origin();
    let body = serde_json::json!({ "device": id }).to_string();
    let r = post(
        h,
        appkit_hub::guard::DEVICE_CHALLENGE_PATH,
        &[("Origin", &origin)],
        &body,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    let challenge = r.json()["challenge"]
        .as_str()
        .expect("a challenge")
        .to_owned();
    let body = serde_json::json!({
        "device": id,
        "challenge": challenge,
        "signature": device.sign(sign_origin, id, &challenge),
    })
    .to_string();
    post(
        h,
        appkit_hub::guard::DEVICE_SESSION_PATH,
        &[("Origin", &origin)],
        &body,
    )
    .await
}

/// The status of a data route with this session: 401 when the hub does not take it; anything else when it does (an app
/// without an engine answers 503, which still means the session got past the guard).
async fn data_status(h: &Harness, s: &dyn Subject, token: &str) -> u16 {
    let auth = bearer(token);
    get(h, &h.route(s.data_routes()[0]), &[("Authorization", &auth)])
        .await
        .status
}

/// An app that keeps devices: a device pairs with a one-time code and its public key and gets a session; later it opens
/// sessions with a signed challenge, as often as it starts, without a code; the pairing outlives a restart of the hub
/// (the list is a file); a signature for another origin or another key opens nothing.
pub async fn a_device_pairs_once_and_then_logs_in_with_its_key(s: &dyn Subject) {
    let device = TestDevice::new(7);
    let id = {
        let h = Harness::new(s).await;
        let code = mint_code(&h).await;
        let r = device_pair(&h, &code, "Phone", &device.public()).await;
        assert_eq!(r.status, 200, "{r:?}");
        let id = r.json()["device"].as_str().expect("a device id").to_owned();
        let token = r.json()["token"].as_str().expect("a token").to_owned();
        assert_ne!(
            data_status(&h, s, &token).await,
            401,
            "the session is taken"
        );
        // The code is spent, also for a second pairing.
        let again = device_pair(&h, &code, "Phone 2", &TestDevice::new(8).public()).await;
        assert_eq!(again.status, 401, "{again:?}");
        id
    };
    // Another run of the hub: its sessions are gone, the device is not.
    let h = Harness::new(s).await;
    let r = device_login(&h, &device, &id, &h.origin()).await;
    assert_eq!(r.status, 200, "{r:?}");
    let token = r.json()["token"].as_str().expect("a token").to_owned();
    assert_ne!(
        data_status(&h, s, &token).await,
        401,
        "the session is taken"
    );
    // Signed for another origin: a page elsewhere relaying the challenge gets nothing.
    let r = device_login(&h, &device, &id, "http://127.0.0.1:1").await;
    assert_eq!(r.status, 401, "{r:?}");
    // Another key under this id.
    let r = device_login(&h, &TestDevice::new(9), &id, &h.origin()).await;
    assert_eq!(r.status, 401, "{r:?}");
    assert!(!r.body.contains("challenge"), "{}", r.body);
}

/// A bad name or key is refused before the code is spent; a pairing route without an Origin (a program) or with a
/// foreign one is refused like `/auth/exchange`.
pub async fn device_pairing_checks_before_it_spends_the_code(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let code = mint_code(&h).await;
    let good = TestDevice::new(7).public();
    let bidi = format!("a{}b", char::from_u32(0x202E).expect("a char"));
    for (name, key) in [
        ("", good.as_str()),
        ("Phone", "04"),
        (bidi.as_str(), good.as_str()),
    ] {
        let r = device_pair(&h, &code, name, key).await;
        assert_eq!(r.status, 400, "{name:?} {key}: {r:?}");
    }
    let body = serde_json::json!({ "code": code, "name": "Phone", "key": good }).to_string();
    let r = post(&h, appkit_hub::guard::DEVICE_PAIR_PATH, &[], &body).await;
    assert_eq!(r.status, 403, "no Origin: {r:?}");
    let r = post(
        &h,
        appkit_hub::guard::DEVICE_PAIR_PATH,
        &[("Origin", "http://evil.example")],
        &body,
    )
    .await;
    assert_eq!(r.status, 403, "foreign Origin: {r:?}");
    // The code still works.
    let r = device_pair(&h, &code, "Phone", &good).await;
    assert_eq!(r.status, 200, "{r:?}");
}

/// The PC lists and revokes devices with the control secret, never with a session; a revoked device's sessions end
/// at once and it cannot log in again.
pub async fn the_pc_revokes_a_device_and_its_sessions_end(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let device = TestDevice::new(7);
    let code = mint_code(&h).await;
    let r = device_pair(&h, &code, "Phone", &device.public()).await;
    let id = r.json()["device"].as_str().expect("a device id").to_owned();
    let token = r.json()["token"].as_str().expect("a token").to_owned();
    let control = bearer(&h.control);
    let session = bearer(&token);
    let revoke_body = serde_json::json!({ "device": id }).to_string();
    // A session (the phone's own) cannot list or revoke.
    for path in [
        appkit_hub::guard::CONTROL_DEVICES_PATH,
        appkit_hub::guard::CONTROL_REVOKE_PATH,
    ] {
        let r = post(&h, path, &[("Authorization", &session)], &revoke_body).await;
        assert_eq!(r.status, 401, "{path}: {r:?}");
    }
    let r = post(
        &h,
        appkit_hub::guard::CONTROL_DEVICES_PATH,
        &[("Authorization", &control)],
        "{}",
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    let list = r.json();
    assert_eq!(list["devices"][0]["id"], id.as_str());
    assert_eq!(list["devices"][0]["name"], "Phone");
    assert!(
        !r.body.contains(&device.public()),
        "the list shows no key: {}",
        r.body
    );
    let r = post(
        &h,
        appkit_hub::guard::CONTROL_REVOKE_PATH,
        &[("Authorization", &control)],
        &revoke_body,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(r.json()["revoked"], true);
    assert_eq!(
        data_status(&h, s, &token).await,
        401,
        "the session of the revoked device ends"
    );
    let r = device_login(&h, &device, &id, &h.origin()).await;
    assert_eq!(r.status, 401, "{r:?}");
}

/// An app that let its installable page record (`GuardRules::with_installable_microphone`): the page and the files
/// below it allow the microphone to this origin and media from its own blobs; the desktop page and every other answer
/// keep the microphone off and play nothing.
pub async fn the_installable_page_may_record_and_nothing_else(s: &dyn Subject, prefix: &str) {
    let h = Harness::new(s).await;
    for path in [format!("{prefix}/"), format!("{prefix}/sw.js")] {
        let r = get(&h, &path, &[]).await;
        assert_eq!(r.status, 200, "{path}: {r:?}");
        let perms = r.header("permissions-policy").unwrap();
        assert!(perms.contains("microphone=(self)"), "{path}: {perms}");
        assert!(perms.contains("camera=()"), "{path}: {perms}");
        let csp = directives(r.header("content-security-policy").unwrap());
        assert_eq!(
            csp.get("media-src").map(String::as_str),
            Some("'self' blob:"),
            "{path}"
        );
    }
    for path in [
        "/".to_owned(),
        format!("{prefix}x/"),
        "/etc/passwd".to_owned(),
    ] {
        let r = get(&h, &path, &[]).await;
        // (The desktop page of an app with `with_page_capture` has the microphone by that switch, not by this one,
        // and only when the subject says so.)
        if let Some(perms) = r.header("permissions-policy") {
            if path == "/" {
                assert_eq!(
                    perms,
                    page_permissions(s),
                    "{path}: the permissions of the desktop page"
                );
            } else {
                assert!(perms.contains("microphone=()"), "{path}: {perms}");
            }
        }
        if let Some(csp) = r.header("content-security-policy") {
            // (The desktop page of an app with `with_page_playback` plays its own blobs by that switch.)
            let want = if path == "/" { page_media(s) } else { None };
            assert_eq!(
                directives(csp).get("media-src").map(String::as_str),
                want,
                "{path}: {csp}"
            );
        }
    }
}

/// The permissions of a page of an app that asked for nothing: every device off, the clipboard write-only.
pub const PERMISSIONS_OFF: &str = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), \
                                   clipboard-read=(), clipboard-write=(self)";

/// The permissions of the page of an app that let it capture (`GuardRules::with_page_capture`): the same, with the
/// camera and the microphone for this origin.
fn permissions_capturing() -> String {
    PERMISSIONS_OFF
        .replace("camera=()", "camera=(self)")
        .replace("microphone=()", "microphone=(self)")
}

/// The permissions the page of the app at `/` has by what the subject says (`Subject::page_may_capture`).
fn page_permissions(s: &dyn Subject) -> String {
    if s.page_may_capture() {
        permissions_capturing()
    } else {
        PERMISSIONS_OFF.to_owned()
    }
}

/// What the page of the app at `/` plays by what the subject says (`Subject::page_may_play`): its own blobs or nothing.
fn page_media(s: &dyn Subject) -> Option<&'static str> {
    s.page_may_play().then_some("blob:")
}

/// How many directives a policy has beside `media-src`.
fn without_media(csp: &std::collections::HashMap<String, String>) -> usize {
    csp.keys().filter(|name| *name != "media-src").count()
}

/// The page plays exactly what the subject says (`Subject::page_may_play`, `GuardRules::with_page_playback`): its own
/// blobs, never an address of the hub or of another host, or nothing at all. An answer that is no page plays nothing
/// either way. Part of `security_matrix!`, so an app that sets the switch by mistake is red.
pub async fn the_page_plays_as_the_subject_says(s: &dyn Subject) {
    let h = Harness::new(s).await;
    for path in ["/", "/index.html"] {
        let r = get(&h, path, &[]).await;
        assert_eq!(r.status, 200, "{path}: {r:?}");
        let csp = directives(r.header("content-security-policy").unwrap());
        assert_eq!(
            csp.get("media-src").map(String::as_str),
            page_media(s),
            "what the page at {path} plays: {csp:?}"
        );
        assert_eq!(csp.get("default-src").map(String::as_str), Some("'none'"));
    }
    let mut others = vec![h.route("hello"), "/etc/passwd".to_owned()];
    others.extend(s.data_routes().iter().map(|n| h.route(n)));
    for path in others {
        let r = get(&h, &path, &[]).await;
        let csp = directives(r.header("content-security-policy").unwrap());
        assert!(!csp.contains_key("media-src"), "{path}: {csp:?}");
    }
}

/// The page captures exactly as the subject says (`Subject::page_may_capture`): `the_page_may_capture` with that
/// value. Part of `security_matrix!`, so an app that sets `GuardRules::with_page_capture` by mistake is red.
pub async fn the_page_captures_as_the_subject_says(s: &dyn Subject) {
    the_page_may_capture(s, s.page_may_capture(), None).await;
}

/// The camera and the microphone of the page of the app (`GuardRules::with_page_capture`). With `allowed`, the page
/// at `/` and the files below `/assets/` say `camera=(self), microphone=(self)` and differ in nothing else from a
/// page with everything off; without, the permissions are `PERMISSIONS_OFF` byte for byte. That holds for the
/// loopback host and, when the subject names one (`Subject::tailnet_name`), for the shell through the tailnet as well:
/// a phone in the tailnet gets the same ceiling, and its browser asks the person on that device. Either way the
/// policy of the page names the `media-src` of `Subject::page_may_play` only, an answer of `hello`, of a route of data and of a path that is not ours
/// carries no permissions at all, and an installable page below `installable` (if the app has one) keeps the camera
/// off.
pub async fn the_page_may_capture(s: &dyn Subject, allowed: bool, installable: Option<&str>) {
    let h = Harness::new(s).await;
    let want = if allowed {
        permissions_capturing()
    } else {
        PERMISSIONS_OFF.to_owned()
    };
    for path in ["/", "/index.html", "/assets/nothing.js"] {
        let r = get(&h, path, &[]).await;
        assert_eq!(
            r.header("permissions-policy"),
            Some(want.as_str()),
            "{path}: {r:?}"
        );
        if let Some(tailnet) = s.tailnet_name() {
            let r = through_tailnet(&h, tailnet, "GET", path, &[], "").await;
            assert_eq!(
                r.header("permissions-policy"),
                Some(want.as_str()),
                "{path} through the tailnet as {tailnet}: {r:?}"
            );
        }
    }
    let page = get(&h, "/", &[]).await;
    assert_eq!(page.status, 200, "{page:?}");
    let csp = directives(page.header("content-security-policy").unwrap());
    assert_eq!(
        csp.get("media-src").map(String::as_str),
        page_media(s),
        "capturing shows a stream, it plays no address: {csp:?}"
    );
    assert_eq!(csp.get("default-src").map(String::as_str), Some("'none'"));
    // The other classes of answers: no permissions, switch or not.
    let mut others = vec![h.route("hello"), "/etc/passwd".to_owned()];
    others.extend(s.data_routes().iter().map(|n| h.route(n)));
    for path in others {
        let r = get(&h, &path, &[]).await;
        assert_eq!(r.header("permissions-policy"), None, "{path}: {r:?}");
    }
    if let Some(prefix) = installable {
        for path in [format!("{prefix}/"), format!("{prefix}/sw.js")] {
            let r = get(&h, &path, &[]).await;
            assert_eq!(r.status, 200, "{path}: {r:?}");
            let perms = r.header("permissions-policy").unwrap();
            assert!(perms.contains("camera=()"), "{path}: {perms}");
        }
    }
}

/// Another app (a share target, a link) opens the installable page: the browser sends `Sec-Fetch-Site: cross-site`
/// with a navigation to a document. That opens the page below `prefix` and nothing else: not the desktop page, not a
/// fetch, not a script, not a route of data.
pub async fn another_app_may_open_the_installable_page_and_nothing_else(
    s: &dyn Subject,
    prefix: &str,
) {
    let h = Harness::new(s).await;
    let nav = [
        ("Sec-Fetch-Site", "cross-site"),
        ("Sec-Fetch-Mode", "navigate"),
        ("Sec-Fetch-Dest", "document"),
    ];
    let page = format!("{prefix}/");
    let r = get(&h, &format!("{page}?share_title=x"), &nav).await;
    assert_eq!(r.status, 200, "{r:?}");
    let r = get(&h, "/", &nav).await;
    assert_eq!(r.status, 403, "the desktop page: {r:?}");
    let fetch = [
        ("Sec-Fetch-Site", "cross-site"),
        ("Sec-Fetch-Mode", "cors"),
        ("Sec-Fetch-Dest", "empty"),
    ];
    let r = get(&h, &page, &fetch).await;
    assert_eq!(r.status, 403, "a fetch from elsewhere: {r:?}");
    let script = [
        ("Sec-Fetch-Site", "cross-site"),
        ("Sec-Fetch-Mode", "no-cors"),
        ("Sec-Fetch-Dest", "script"),
    ];
    let r = get(&h, &format!("{prefix}/sw.js"), &script).await;
    assert_eq!(r.status, 403, "a script from elsewhere: {r:?}");
    let token = session(&h).await;
    let auth = bearer(&token);
    let mut with_session = nav.to_vec();
    with_session.push(("Authorization", &auth));
    let r = get(&h, &h.route(s.data_routes()[0]), &with_session).await;
    assert_eq!(
        r.status, 403,
        "a route of data, even as a navigation: {r:?}"
    );
}

/// The SHA-256 of a body, as hex.
fn sha256_hex(body: &str) -> String {
    use sha2::Digest;
    hex(&sha2::Sha256::digest(body.as_bytes()))
}

/// A challenge of the hub for `id`.
async fn challenge_for(h: &Harness, id: &str) -> String {
    let origin = h.origin();
    let r = post(
        h,
        appkit_hub::guard::DEVICE_CHALLENGE_PATH,
        &[("Origin", &origin)],
        &serde_json::json!({ "device": id }).to_string(),
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    r.json()["challenge"]
        .as_str()
        .expect("a challenge")
        .to_owned()
}

/// The PC sets the level of a device with the control secret.
async fn set_level(h: &Harness, id: &str, level: &str) -> Reply {
    let control = bearer(&h.control);
    post(
        h,
        appkit_hub::guard::CONTROL_LEVEL_PATH,
        &[("Authorization", &control)],
        &serde_json::json!({ "device": id, "level": level }).to_string(),
    )
    .await
}

/// The levels of a device, enforced by the hub per request (`GuardRules::with_device_route`): a new device
/// reads and creates (`read_route`, `create_route`), but cannot change (`change_route`) or trigger (`trigger_route`);
/// the PC raises it (never a session, never through the tailnet), an open session follows at once, and lowering works
/// the same way. A trigger also needs the device's confirmation of that very request: none, a wrong one, one for
/// another body or path, a spent one, or a device paired without a confirmation key are all refused; a good one passes
/// the body to the route unchanged. A session of the PC is not held to levels.
pub async fn a_device_does_only_what_its_level_allows_and_triggers_only_confirmed(
    s: &dyn Subject,
    read_route: &str,
    create_route: &str,
    change_route: &str,
    trigger_route: &str,
) {
    let h = Harness::new(s).await;
    let origin = h.origin();
    let login = TestDevice::new(7);
    let confirm = TestDevice::new(8);
    let code = mint_code(&h).await;
    let body = serde_json::json!({
        "code": code, "name": "Phone", "key": login.public(), "confirm_key": confirm.public(),
    })
    .to_string();
    let r = post(
        &h,
        appkit_hub::guard::DEVICE_PAIR_PATH,
        &[("Origin", &origin)],
        &body,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    let id = r.json()["device"].as_str().expect("an id").to_owned();
    let auth = bearer(r.json()["token"].as_str().expect("a token"));
    let send = |path: String, extra: Vec<(&'static str, String)>, body: &'static str| {
        let auth = auth.clone();
        let origin = origin.clone();
        let h = &h;
        async move {
            let mut headers: Vec<(&str, &str)> = vec![
                ("Authorization", auth.as_str()),
                ("Origin", origin.as_str()),
            ];
            for (k, v) in &extra {
                headers.push((k, v.as_str()));
            }
            post(h, &path, &headers, body).await
        }
    };
    let status = |r: &Reply| {
        (
            r.status,
            r.json()["error"]["code"].as_str().map(str::to_owned),
        )
    };
    // A new device: read and create.
    let r = get(&h, &h.route(read_route), &[("Authorization", &auth)]).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(send(h.route(create_route), vec![], "{}").await.status, 200);
    for route in [change_route, trigger_route] {
        let r = send(h.route(route), vec![], "{}").await;
        assert_eq!(
            status(&r),
            (403, Some("level_too_low".to_owned())),
            "{route}"
        );
    }
    // Only the PC sets a level: not a session, not the device itself.
    let r = post(
        &h,
        appkit_hub::guard::CONTROL_LEVEL_PATH,
        &[("Authorization", &auth)],
        &serde_json::json!({ "device": id, "level": "trigger" }).to_string(),
    )
    .await;
    assert_eq!(r.status, 401, "{r:?}");
    assert_eq!(set_level(&h, &id, "everything").await.status, 400);
    assert_eq!(set_level(&h, &id, "change").await.status, 200);
    assert_eq!(send(h.route(change_route), vec![], "{}").await.status, 200);
    let r = send(h.route(trigger_route), vec![], "{}").await;
    assert_eq!(status(&r), (403, Some("level_too_low".to_owned())));
    // Trigger: only with the confirmation of this very request.
    assert_eq!(set_level(&h, &id, "trigger").await.status, 200);
    let path = h.route(trigger_route);
    let body = r#"{"key":"lib.nvim"}"#;
    let confirm_header = |challenge: &str, signer: &TestDevice, method: &str, p: &str, b: &str| {
        let message = appkit_hub::devices::confirm_message(
            &origin,
            &id,
            challenge,
            method,
            p,
            &sha256_hex(b),
        );
        format!("{challenge}.{}", signer.sign_text(&message))
    };
    let r = send(path.clone(), vec![], body).await;
    assert_eq!(
        status(&r),
        (403, Some("confirm_required".to_owned())),
        "none"
    );
    // Each wrong one with a fresh challenge of its own: the login key instead of the confirmation key, another body,
    // another path, a challenge the hub never gave, no signature at all.
    let other = h.route(create_route);
    let cases: [(&TestDevice, &str, &str, bool); 4] = [
        (&login, path.as_str(), body, false),
        (&confirm, path.as_str(), "{}", false),
        (&confirm, other.as_str(), body, false),
        (&confirm, path.as_str(), body, true),
    ];
    for (signer, p, b, made_up) in cases {
        let c = if made_up {
            "00".repeat(32)
        } else {
            challenge_for(&h, &id).await
        };
        let header = confirm_header(&c, signer, "POST", p, b);
        let r = send(
            path.clone(),
            vec![("x-device-confirm", header.clone())],
            body,
        )
        .await;
        assert_eq!(
            status(&r),
            (403, Some("confirm_required".to_owned())),
            "{p} {b} {made_up}"
        );
    }
    let r = send(
        path.clone(),
        vec![("x-device-confirm", "garbage".to_owned())],
        body,
    )
    .await;
    assert_eq!(status(&r), (403, Some("confirm_required".to_owned())));
    let c = challenge_for(&h, &id).await;
    let good = confirm_header(&c, &confirm, "POST", &path, body);
    let r = send(path.clone(), vec![("x-device-confirm", good.clone())], body).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(r.body, body, "the route got the body as it was confirmed");
    // Spent.
    let r = send(path.clone(), vec![("x-device-confirm", good)], body).await;
    assert_eq!(
        status(&r),
        (403, Some("confirm_required".to_owned())),
        "replay"
    );
    // Lowered again: the open session follows at once.
    assert_eq!(set_level(&h, &id, "read").await.status, 200);
    let r = send(h.route(create_route), vec![], "{}").await;
    assert_eq!(status(&r), (403, Some("level_too_low".to_owned())));
    // A device paired without a confirmation key never triggers, whatever its level.
    let plain = TestDevice::new(9);
    let code = mint_code(&h).await;
    let r = device_pair(&h, &code, "Old phone", &plain.public()).await;
    let plain_id = r.json()["device"].as_str().expect("an id").to_owned();
    let plain_auth = bearer(r.json()["token"].as_str().expect("a token"));
    assert_eq!(set_level(&h, &plain_id, "trigger").await.status, 200);
    let c = challenge_for(&h, &plain_id).await;
    let message = appkit_hub::devices::confirm_message(
        &origin,
        &plain_id,
        &c,
        "POST",
        &path,
        &sha256_hex(body),
    );
    let header = format!("{c}.{}", plain.sign_text(&message));
    let r = post(
        &h,
        &path,
        &[
            ("Authorization", plain_auth.as_str()),
            ("Origin", origin.as_str()),
            ("x-device-confirm", header.as_str()),
        ],
        body,
    )
    .await;
    assert_eq!(status(&r), (403, Some("confirm_required".to_owned())));
    // The list says the levels and whether a device can confirm, and no key.
    let control = bearer(&h.control);
    let r = post(
        &h,
        appkit_hub::guard::CONTROL_DEVICES_PATH,
        &[("Authorization", &control)],
        "{}",
    )
    .await;
    let list = r.json();
    let entry = |want: &str| {
        list["devices"]
            .as_array()
            .and_then(|a| a.iter().find(|d| d["id"] == want).cloned())
            .expect("listed")
    };
    assert_eq!(entry(&id)["level"], "read");
    assert_eq!(entry(&id)["confirm"], true);
    assert_eq!(entry(&plain_id)["confirm"], false);
    assert!(!r.body.contains(&confirm.public()), "{}", r.body);
    // The PC's own session is not a device: no level, no confirmation.
    let pc = bearer(&session(&h).await);
    let r = post(
        &h,
        &path,
        &[("Authorization", pc.as_str()), ("Origin", origin.as_str())],
        body,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
}

/// Web Push of a hub (`GuardRules::with_push`): a device reads the key, subscribes for kinds, and unsubscribes; a
/// session of the PC cannot (push is for devices); an endpoint on the PC, in the local network or not `https` is
/// refused (the hub would post to it); revoking the device forgets its subscription. `subscribed` tells whether the
/// hub keeps a subscription for a device id.
pub async fn devices_subscribe_to_push_and_nothing_else_can(
    s: &dyn Subject,
    subscribed: &dyn Fn(&str) -> bool,
) {
    let h = Harness::new(s).await;
    let origin = h.origin();
    let code = mint_code(&h).await;
    let r = device_pair(&h, &code, "Phone", &TestDevice::new(7).public()).await;
    let id = r.json()["device"].as_str().expect("an id").to_owned();
    let auth = bearer(r.json()["token"].as_str().expect("a token"));
    let pc = bearer(&session(&h).await);
    let key_path = appkit_hub::push::PUSH_KEY_PATH;
    let r = get(&h, key_path, &[("Authorization", &auth)]).await;
    assert_eq!(r.status, 200, "{r:?}");
    let key = r.json()["key"].as_str().expect("the key").to_owned();
    assert_eq!(
        appkit_hub::push::b64url_decode(&key).map(|k| k.len()),
        Some(65)
    );
    let r = get(&h, key_path, &[("Authorization", &pc)]).await;
    assert_eq!(r.status, 403, "the PC: {r:?}");
    // A device's own key pair as a browser makes it for push.
    let ua = TestDevice::new(11);
    let sub = |endpoint: &str| {
        serde_json::json!({
            "endpoint": endpoint,
            "p256dh": appkit_hub::push::b64url(&crate::security::hex_bytes(&ua.public())),
            "auth": appkit_hub::push::b64url(&[9u8; 16]),
            "kinds": ["ci_red"],
        })
        .to_string()
    };
    let path = appkit_hub::push::PUSH_SUBSCRIBE_PATH;
    for bad in [
        "http://push.example.org/x",
        "https://127.0.0.1/x",
        "https://192.168.1.2/x",
        "https://localhost/x",
        "https://pc.example.ts.net/x",
    ] {
        let r = post(
            &h,
            path,
            &[("Authorization", &auth), ("Origin", &origin)],
            &sub(bad),
        )
        .await;
        assert_eq!(r.status, 400, "{bad}: {r:?}");
    }
    assert!(!subscribed(&id));
    let good = sub("https://push.example.org/wpush/v2/abc");
    let r = post(
        &h,
        path,
        &[("Authorization", &pc), ("Origin", &origin)],
        &good,
    )
    .await;
    assert_eq!(r.status, 403, "the PC: {r:?}");
    let r = post(
        &h,
        path,
        &[("Authorization", &auth), ("Origin", &origin)],
        &good,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    assert!(subscribed(&id));
    let r = post(
        &h,
        appkit_hub::push::PUSH_UNSUBSCRIBE_PATH,
        &[("Authorization", &auth), ("Origin", &origin)],
        "{}",
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    assert!(!subscribed(&id));
    // Subscribed again, then revoked on the PC: the subscription goes with the device.
    let r = post(
        &h,
        path,
        &[("Authorization", &auth), ("Origin", &origin)],
        &good,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    let control = bearer(&h.control);
    let r = post(
        &h,
        appkit_hub::guard::CONTROL_REVOKE_PATH,
        &[("Authorization", &control)],
        &serde_json::json!({ "device": id }).to_string(),
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    assert!(!subscribed(&id));
}

/// Hex to bytes (a key of a test device).
fn hex_bytes(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex"))
        .collect()
}

/// A device and its session, paired with a fresh code.
async fn device_session(h: &Harness) -> String {
    let code = mint_code(h).await;
    let r = device_pair(h, &code, "Phone", &TestDevice::new(7).public()).await;
    assert_eq!(r.status, 200, "{r:?}");
    r.json()["token"].as_str().expect("a token").to_owned()
}

/// Data classes fail closed for a device (`GuardRules::with_device_route`, `Caller`): a device reaches only
/// the routes released for it (`released`), with any method; every other route below `/api/` (the core's choice of
/// vault, a route the app keeps for the PC: `pc_only`) answers `not_for_devices` before it runs, also when the request
/// looks like a write. A released route that holds areas (`classified`, its areas in `areas`: a name and the class the
/// setting names) gives a device only the `public` and `internal` ones, never a private or an unclassified name, not
/// even as a part of the answer; the PC gets them all.
pub async fn a_device_reaches_only_released_routes_and_no_private_data(
    s: &dyn Subject,
    released: &[&str],
    pc_only: &str,
    classified: &str,
    areas: &[(&str, Option<&str>)],
) {
    let h = Harness::new(s).await;
    let auth = bearer(&device_session(&h).await);
    let origin = h.origin();
    for name in released {
        let r = get(&h, &h.route(name), &[("Authorization", &auth)]).await;
        assert!(
            r.status != 401 && r.status != 403,
            "{name} is released: {r:?}"
        );
    }
    let refused = [
        ("GET", h.route(pc_only)),
        ("POST", h.route(pc_only)),
        ("GET", "/api/vaults".to_owned()),
        ("POST", "/api/vaults/select".to_owned()),
        ("POST", "/api/vaults/add".to_owned()),
        ("GET", h.route("no-such-route")),
    ];
    for (method, path) in refused {
        let extra = [
            ("Authorization", auth.as_str()),
            ("Origin", origin.as_str()),
        ];
        let r = if method == "GET" {
            get(&h, &path, &extra).await
        } else {
            post(&h, &path, &extra, r#"{"name":"main"}"#).await
        };
        assert_eq!(r.status, 403, "{method} {path}: {r:?}");
        assert!(r.body.contains("not_for_devices"), "{method} {path}: {r:?}");
    }
    let r = get(&h, &h.route(classified), &[("Authorization", &auth)]).await;
    assert_eq!(r.status, 200, "{r:?}");
    for (name, class) in areas {
        let released_class = matches!(class, Some("public" | "internal"));
        assert_eq!(
            r.body.contains(name),
            released_class,
            "{name} ({class:?}) in the answer to a device: {}",
            r.body
        );
    }
    // The PC is given all of them.
    let pc = bearer(&session(&h).await);
    let r = get(&h, &h.route(classified), &[("Authorization", &pc)]).await;
    assert_eq!(r.status, 200, "{r:?}");
    for (name, _) in areas {
        assert!(r.body.contains(name), "{name}: {}", r.body);
    }
    let r = get(&h, &h.route(pc_only), &[("Authorization", &pc)]).await;
    assert_eq!(r.status, 200, "{r:?}");
}

/// One request through the tailnet: the `Host` is the tailnet name; a POST carries JSON.
async fn through_tailnet(
    h: &Harness,
    tailnet: &str,
    method: &str,
    path: &str,
    extra: &[(&str, &str)],
    body: &str,
) -> Reply {
    let len = body.len().to_string();
    let mut headers: Vec<(&str, &str)> = vec![("Host", tailnet)];
    if method == "POST" {
        headers.push(("Content-Type", "application/json"));
        headers.push(("Content-Length", len.as_str()));
    }
    headers.extend_from_slice(extra);
    send(h.addr(), request(method, path, &headers, body.as_bytes())).await
}

/// Pairing without a code: the phone asks through the tailnet, the PC types the number the phone shows, and the
/// device is there when the phone fetches the answer. Neither the PC's own loopback nor a page without an origin may
/// ask; the decision is not to be had through the tailnet.
pub async fn a_phone_pairs_without_a_code(s: &dyn Subject, tailnet: &str) {
    use appkit_core::pair_compare::{commitment, number, Offer};
    use appkit_hub::guard::{
        CONTROL_APPROVE_PATH, CONTROL_REQUESTS_PATH, DEVICE_REQUEST_PATH, DEVICE_REVEAL_PATH,
        DEVICE_STATUS_PATH, PAGE_APPROVE_PATH, PAGE_REQUESTS_PATH,
    };

    let h = Harness::new(s).await;
    let origin = format!("https://{tailnet}");
    let with_origin = [("Origin", origin.as_str())];
    let device = TestDevice::new(9);
    let key = device.public();
    let offer = Offer {
        name: "Fairphone",
        key: &key,
        confirm_key: None,
        r_phone: "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
    };
    let ask = serde_json::json!({ "commit": commitment(&offer) }).to_string();

    // Not from the PC itself, and not without an origin.
    let own = h.origin();
    let r = post(&h, DEVICE_REQUEST_PATH, &[("Origin", &own)], &ask).await;
    assert_eq!(r.status, 403, "{r:?}");
    assert!(r.body.contains("tailnet_only"), "{r:?}");
    let r = through_tailnet(&h, tailnet, "POST", DEVICE_REQUEST_PATH, &[], &ask).await;
    assert_eq!(r.status, 403, "{r:?}");
    assert!(r.body.contains("origin_required"), "{r:?}");

    let sender = [
        ("Origin", origin.as_str()),
        ("X-Forwarded-For", "100.64.0.7"),
    ];
    let r = through_tailnet(&h, tailnet, "POST", DEVICE_REQUEST_PATH, &sender, &ask).await;
    assert_eq!(r.status, 200, "{r:?}");
    let lost = r.json()["request"].as_str().expect("an id").to_owned();
    // The phone lost it and asks again: the new one takes its place.
    let r = through_tailnet(&h, tailnet, "POST", DEVICE_REQUEST_PATH, &sender, &ask).await;
    assert_eq!(r.status, 200, "{r:?}");
    let asked = r.json();
    let request = asked["request"].as_str().expect("an id").to_owned();
    assert_ne!(request, lost);
    let hub = asked["hub"].as_str().expect("the hub").to_owned();
    let r_hub = asked["r_hub"].as_str().expect("its value").to_owned();

    let shown = serde_json::json!({
        "request": request, "name": offer.name, "key": key, "r_phone": offer.r_phone,
    })
    .to_string();
    let r = through_tailnet(
        &h,
        tailnet,
        "POST",
        DEVICE_REVEAL_PATH,
        &with_origin,
        &shown,
    )
    .await;
    assert_eq!(r.status, 200, "{r:?}");
    let right = number(&origin, &hub, &offer, &r_hub);
    let wrong = if right == "000000" {
        "000001"
    } else {
        "000000"
    };

    // The PC sees the name, not the number.
    let auth = bearer(&h.control);
    let control = [("Authorization", auth.as_str())];
    let r = post(&h, CONTROL_REQUESTS_PATH, &control, "{}").await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(r.json()["requests"][0]["name"], "Fairphone", "{r:?}");
    assert_eq!(r.json()["requests"][0]["sender"], "100.64.0.7", "{r:?}");
    assert!(!r.body.contains(&right), "{r:?}");
    let page = bearer(&session(&h).await);
    let r = get(&h, PAGE_REQUESTS_PATH, &[("Authorization", &page)]).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(
        r.json()["requests"][0]["request"],
        request.as_str(),
        "{r:?}"
    );

    // Through the tailnet nobody decides.
    let approve =
        |typed: &str| serde_json::json!({ "request": request, "number": typed }).to_string();
    for (path, credential) in [
        (CONTROL_APPROVE_PATH, auth.as_str()),
        (PAGE_APPROVE_PATH, page.as_str()),
    ] {
        let extra = [("Origin", origin.as_str()), ("Authorization", credential)];
        let r = through_tailnet(&h, tailnet, "POST", path, &extra, &approve(&right)).await;
        assert_eq!(r.status, 403, "{path}: {r:?}");
    }

    let status = serde_json::json!({ "request": request }).to_string();
    let r = through_tailnet(
        &h,
        tailnet,
        "POST",
        DEVICE_STATUS_PATH,
        &with_origin,
        &status,
    )
    .await;
    assert_eq!(r.json()["status"], "waiting", "{r:?}");

    let r = post(&h, CONTROL_APPROVE_PATH, &control, &approve(wrong)).await;
    assert_eq!(r.json()["status"], "wrong", "{r:?}");
    let r = post(&h, CONTROL_APPROVE_PATH, &control, &approve(&right)).await;
    assert_eq!(r.json()["status"], "approved", "{r:?}");
    assert_eq!(r.json()["number"], right.as_str(), "{r:?}");

    h.clock.advance(Duration::from_secs(2));
    let r = through_tailnet(
        &h,
        tailnet,
        "POST",
        DEVICE_STATUS_PATH,
        &with_origin,
        &status,
    )
    .await;
    assert_eq!(r.json()["status"], "approved", "{r:?}");
    let id = r.json()["device"].as_str().expect("a device id").to_owned();
    let r = device_login(&h, &device, &id, &h.origin()).await;
    assert_eq!(r.status, 200, "{r:?}");

    // The questions of the phone are counted apart: pairing by code still works.
    for _ in 0..30 {
        let r = through_tailnet(
            &h,
            tailnet,
            "POST",
            DEVICE_STATUS_PATH,
            &with_origin,
            &status,
        )
        .await;
        assert_eq!(r.status, 429, "{r:?}");
    }
    let code = mint_code(&h).await;
    let r = exchange(&h, &code).await;
    assert_eq!(r.status, 200, "{r:?}");

    // One sender that asks without end does not stop another.
    let mut limited = false;
    for _ in 0..70 {
        let r = through_tailnet(&h, tailnet, "POST", DEVICE_STATUS_PATH, &sender, &status).await;
        limited |= r.body.contains("rate_limited");
    }
    assert!(limited, "a flood from one sender is not limited");
    let other = [
        ("Origin", origin.as_str()),
        ("X-Forwarded-For", "100.64.0.8"),
    ];
    let r = through_tailnet(&h, tailnet, "POST", DEVICE_REQUEST_PATH, &other, &ask).await;
    assert_eq!(r.status, 200, "{r:?}");
}

/// The list of the devices and the removing of one are the page's on the PC: no session, a foreign origin and a
/// device at any level are refused, on the PC and through the tailnet. The list holds no key. A removed device's open
/// session is dead at once.
pub async fn the_devices_are_listed_and_removed_on_the_pc_only(s: &dyn Subject, tailnet: &str) {
    use appkit_hub::guard::{CONTROL_LEVEL_PATH, PAGE_DEVICES_PATH, PAGE_REVOKE_PATH};

    let h = Harness::new(s).await;
    // A route that asks for a session.
    let data = h.route(s.data_routes().first().expect("a route with data"));
    let own = h.origin();
    let origin = format!("https://{tailnet}");
    let device = TestDevice::new(11);
    let code = mint_code(&h).await;
    let body = serde_json::json!({ "code": code, "name": "Fairphone", "key": device.public() })
        .to_string();
    let path = appkit_hub::guard::DEVICE_PAIR_PATH;
    let r = post(&h, path, &[("Origin", &own)], &body).await;
    assert_eq!(r.status, 200, "{r:?}");
    let id = r.json()["device"].as_str().expect("a device id").to_owned();
    let remove = serde_json::json!({ "device": id }).to_string();

    let page = bearer(&session(&h).await);
    let with_page = [("Origin", own.as_str()), ("Authorization", page.as_str())];
    let r = get(&h, PAGE_DEVICES_PATH, &[("Authorization", &page)]).await;
    assert_eq!(r.status, 200, "{r:?}");
    let listed = r.json()["devices"][0].clone();
    assert_eq!(listed["id"], id.as_str(), "{r:?}");
    assert_eq!(listed["name"], "Fairphone", "{r:?}");
    let mut fields: Vec<&str> = listed
        .as_object()
        .expect("an object")
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort_unstable();
    assert_eq!(
        fields,
        ["confirm", "id", "last_used", "level", "name", "paired"]
    );
    assert!(!r.body.contains(&device.public()), "{r:?}");

    // Without a session, and from another origin.
    let r = get(&h, PAGE_DEVICES_PATH, &[]).await;
    assert_eq!(r.status, 401, "{r:?}");
    let r = post(&h, PAGE_REVOKE_PATH, &[("Origin", &own)], &remove).await;
    assert_eq!(r.status, 401, "{r:?}");
    let foreign = [
        ("Origin", "https://evil.example"),
        ("Authorization", page.as_str()),
    ];
    let r = post(&h, PAGE_REVOKE_PATH, &foreign, &remove).await;
    assert_eq!(r.status, 403, "{r:?}");
    // Through the tailnet the page's session is nothing.
    let extra = [
        ("Origin", origin.as_str()),
        ("Authorization", page.as_str()),
    ];
    let r = through_tailnet(&h, tailnet, "GET", PAGE_DEVICES_PATH, &extra, "").await;
    assert_eq!(r.status, 403, "{r:?}");
    let r = through_tailnet(&h, tailnet, "POST", PAGE_REVOKE_PATH, &extra, &remove).await;
    assert_eq!(r.status, 403, "{r:?}");

    // A device, at every level.
    let control = bearer(&h.control);
    let mut token = String::new();
    for level in ["read", "create", "change", "trigger"] {
        let set = serde_json::json!({ "device": id, "level": level }).to_string();
        let r = post(&h, CONTROL_LEVEL_PATH, &[("Authorization", &control)], &set).await;
        assert_eq!(r.status, 200, "{level}: {r:?}");
        let r = device_login(&h, &device, &id, &own).await;
        assert_eq!(r.status, 200, "{level}: {r:?}");
        token = bearer(r.json()["token"].as_str().expect("a session"));
        let r = get(&h, PAGE_DEVICES_PATH, &[("Authorization", &token)]).await;
        assert_eq!(r.status, 403, "{level}: {r:?}");
        let extra = [("Origin", own.as_str()), ("Authorization", token.as_str())];
        let r = post(&h, PAGE_REVOKE_PATH, &extra, &remove).await;
        assert_eq!(r.status, 403, "{level}: {r:?}");
    }
    let r = get(&h, &data, &[("Authorization", &token)]).await;
    assert_eq!(r.status, 200, "{r:?}");

    // What the page may send: the id and nothing else, and one that exists.
    let more = serde_json::json!({ "device": id, "more": 1 }).to_string();
    let r = post(&h, PAGE_REVOKE_PATH, &with_page, &more).await;
    assert_eq!(r.status, 400, "{r:?}");
    let unknown = serde_json::json!({ "device": "0".repeat(32) }).to_string();
    let r = post(&h, PAGE_REVOKE_PATH, &with_page, &unknown).await;
    assert_eq!(r.status, 404, "{r:?}");
    let r = post(&h, PAGE_REVOKE_PATH, &with_page, &remove).await;
    assert_eq!(r.status, 200, "{r:?}");
    let r = get(&h, &data, &[("Authorization", &token)]).await;
    assert_eq!(r.status, 401, "{r:?}");
    let r = get(&h, PAGE_DEVICES_PATH, &[("Authorization", &page)]).await;
    assert_eq!(r.json()["devices"], serde_json::json!([]), "{r:?}");
}

/// A request through the tailnet (`GuardRules::with_tailnet_name`): the `Host` is the tailnet name and the origin its
/// `https` form. A device pairs and logs in there and uses its session; the control secret, a pairing code exchanged for
/// a session and a session that is not a device's are refused; a name close to the tailnet name is no host of ours.
/// The pairing and every challenge name the same id of the hub.
pub async fn the_tailnet_takes_devices_only(s: &dyn Subject, tailnet: &str) {
    let h = Harness::new(s).await;
    let origin = format!("https://{tailnet}");
    let with_origin = [("Origin", origin.as_str())];
    // hello answers through the tailnet.
    let r = through_tailnet(&h, tailnet, "GET", &h.route("hello"), &[], "").await;
    assert_eq!(r.status, 200, "{r:?}");
    // A name that only looks like it is not ours.
    for bad in [
        format!("{tailnet}:443"),
        format!("evil.{tailnet}"),
        tailnet.to_uppercase(),
    ] {
        let r = through_tailnet(&h, &bad, "GET", &h.route("hello"), &[], "").await;
        assert_eq!(r.status, 403, "{bad}: {r:?}");
    }
    // What Funnel brings in from the internet gets nothing, not even what a phone may ask.
    let funnel = [
        ("Origin", origin.as_str()),
        ("Tailscale-Funnel-Request", "?1"),
    ];
    for path in [
        appkit_hub::guard::DEVICE_PAIR_PATH,
        appkit_hub::guard::DEVICE_CHALLENGE_PATH,
        appkit_hub::guard::DEVICE_SESSION_PATH,
    ] {
        let r = through_tailnet(&h, tailnet, "POST", path, &funnel, "{}").await;
        assert_eq!(r.status, 403, "{path}: {r:?}");
        assert!(r.body.contains("funnel_refused"), "{path}: {r:?}");
    }
    // The control secret is the PC's: refused through the tailnet, whatever the route.
    let control = bearer(&h.control);
    for path in [
        "/api/control/pair",
        appkit_hub::guard::CONTROL_DEVICES_PATH,
        appkit_hub::guard::CONTROL_REVOKE_PATH,
        appkit_hub::guard::CONTROL_STOP_PATH,
    ] {
        let extra = [
            ("Origin", origin.as_str()),
            ("Authorization", control.as_str()),
        ];
        let r = through_tailnet(&h, tailnet, "POST", path, &extra, "{}").await;
        assert_eq!(r.status, 403, "{path}: {r:?}");
        assert!(r.body.contains("not_on_tailnet"), "{path}: {r:?}");
    }
    // A pairing code is not exchanged for a plain session there, and the refusal does not spend it.
    let code = mint_code(&h).await;
    let body = format!(r#"{{"code":"{code}"}}"#);
    let r = through_tailnet(&h, tailnet, "POST", "/auth/exchange", &with_origin, &body).await;
    assert_eq!(r.status, 403, "{r:?}");
    let device = TestDevice::new(7);
    let body =
        serde_json::json!({ "code": code, "name": "Phone", "key": device.public() }).to_string();
    let path = appkit_hub::guard::DEVICE_PAIR_PATH;
    let r = through_tailnet(&h, tailnet, "POST", path, &with_origin, &body).await;
    assert_eq!(r.status, 200, "{r:?}");
    let id = r.json()["device"].as_str().expect("a device id").to_owned();
    let hub = r.json()["hub"]
        .as_str()
        .expect("the id of the hub")
        .to_owned();
    assert_eq!(hub.len(), 32, "{hub}");
    // A login signed for the tailnet origin.
    let body = serde_json::json!({ "device": id }).to_string();
    let path = appkit_hub::guard::DEVICE_CHALLENGE_PATH;
    let r = through_tailnet(&h, tailnet, "POST", path, &with_origin, &body).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(
        r.json()["hub"],
        hub.as_str(),
        "every challenge names the hub"
    );
    let challenge = r.json()["challenge"]
        .as_str()
        .expect("a challenge")
        .to_owned();
    let body = serde_json::json!({
        "device": id,
        "challenge": challenge,
        "signature": device.sign(&origin, &id, &challenge),
    })
    .to_string();
    let path = appkit_hub::guard::DEVICE_SESSION_PATH;
    let r = through_tailnet(&h, tailnet, "POST", path, &with_origin, &body).await;
    assert_eq!(r.status, 200, "{r:?}");
    let token = r.json()["token"].as_str().expect("a token").to_owned();
    let data = h.route(s.data_routes()[0]);
    let auth = bearer(&token);
    let r = through_tailnet(&h, tailnet, "GET", &data, &[("Authorization", &auth)], "").await;
    assert!(
        r.status != 401 && r.status != 403,
        "a device session gets through: {r:?}"
    );
    // A session of a pairing code (made on the PC) does not, through the tailnet; on the PC it still does.
    let auth = bearer(&session(&h).await);
    let r = through_tailnet(&h, tailnet, "GET", &data, &[("Authorization", &auth)], "").await;
    assert_eq!(r.status, 403, "{r:?}");
    assert!(r.body.contains("device_required"), "{r:?}");
    let r = get(&h, &data, &[("Authorization", &auth)]).await;
    assert!(r.status != 401 && r.status != 403, "{r:?}");
}

/// An app that keeps no devices has none of their routes.
pub async fn without_devices_there_are_no_device_routes(s: &dyn Subject) {
    let h = Harness::new(s).await;
    let origin = h.origin();
    for path in [
        appkit_hub::guard::DEVICE_PAIR_PATH,
        appkit_hub::guard::DEVICE_CHALLENGE_PATH,
        appkit_hub::guard::DEVICE_SESSION_PATH,
    ] {
        let r = post(&h, path, &[("Origin", &origin)], "{}").await;
        assert_eq!(r.status, 404, "{path}: {r:?}");
    }
    let control = bearer(&h.control);
    let r = post(
        &h,
        appkit_hub::guard::CONTROL_DEVICES_PATH,
        &[("Authorization", &control)],
        "{}",
    )
    .await;
    assert_eq!(r.status, 404, "{r:?}");
}
