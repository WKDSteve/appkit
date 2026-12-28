//! The request a command of the program makes to the hub that runs (`appkit_hub::frame`), against a real hub and against
//! another program on the port of a stale `hub.json`: that one never gets the control secret.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_core::registry::{self, HubRecord};
use appkit_hub::{frame, HubStatus, Limits, RunningServer};
use appkit_scratch::Scratch;
use appkit_testkit::subject::{StartConfig, Subject};
use appkit_testkit::subjects::{Demo, DEMO_IDENTITY};
use appkit_testkit::wire::{request, send};

fn record(port: u16, instance: &str) -> HubRecord {
    HubRecord {
        app: DEMO_IDENTITY.app.to_owned(),
        port,
        pid: std::process::id(),
        version: "0.0.0".to_owned(),
        instance: instance.to_owned(),
    }
}

/// A hub that runs, with its files in `dir`.
async fn hub(dir: &Scratch) -> RunningServer {
    let secret = Secret::generate(TOKEN_BYTES).unwrap();
    let server = Demo
        .start(StartConfig {
            addr: "127.0.0.1:0".parse().unwrap(),
            limits: Limits::default(),
            clock: Arc::new(ManualClock::new()),
            pairing_ttl: Duration::from_secs(60),
            control_secret: secret.clone(),
            instance: Secret::generate(CODE_BYTES).unwrap(),
            status: HubStatus {
                engine_ready: true,
                problem: None,
                capabilities: Vec::new(),
            },
        })
        .await
        .expect("the hub starts");
    registry::write_secret(dir, &secret.to_hex()).unwrap();
    registry::write_record(dir, &record(server.addr().port(), server.instance())).unwrap();
    server
}

#[tokio::test]
async fn the_running_hub_gives_a_link_that_pairs_a_page() {
    let dir = Scratch::new("frame-link");
    let server = hub(&dir).await;
    let port = server.addr().port();
    let pairing = frame::pairing(&DEMO_IDENTITY, &dir).await.unwrap();
    assert_eq!(pairing.port, port);
    assert_eq!(frame::own_link(&pairing.link(), |_| false), Some(port));

    let origin = format!("http://127.0.0.1:{port}");
    let host = format!("127.0.0.1:{port}");
    let body = format!("{{\"code\":\"{}\"}}", pairing.code);
    let length = body.len().to_string();
    let headers = [
        ("Host", host.as_str()),
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
        ("Content-Length", length.as_str()),
    ];
    let exchanged = send(
        server.addr(),
        request("POST", "/auth/exchange", &headers, body.as_bytes()),
    )
    .await;
    assert_eq!(exchanged.status, 200, "{exchanged:?}");

    // What the hub does not know is its answer, not an error of the request.
    let answer = frame::control(&DEMO_IDENTITY, &dir, "/api/control/nothing", "{}")
        .await
        .unwrap();
    assert!((400..500).contains(&answer.status), "{answer:?}");
    server.shutdown().await;
}

#[tokio::test]
async fn without_a_hub_or_with_the_file_of_another_app_there_is_no_link() {
    let dir = Scratch::new("frame-none");
    let ask = || frame::pairing(&DEMO_IDENTITY, &dir);
    let none = ask().await.unwrap_err();
    assert!(none.none_runs && none.why.contains("no hub is running"));
    let mut other = record(1, "ab");
    other.app = "other-desktop".to_owned();
    registry::write_record(&dir, &other).unwrap();
    let foreign = ask().await.unwrap_err();
    assert!(!foreign.none_runs && foreign.why.contains("not from this app"));
    registry::write_record(&dir, &record(1, "ab")).unwrap();
    let half = ask().await.unwrap_err();
    assert!(half.none_runs && half.why.contains("no control secret"));
}

/// The port of a `hub.json` that was left behind is another program's now. It answers `hello` as `says` and keeps what
/// it was sent.
#[tokio::test]
async fn another_program_on_the_port_never_gets_the_control_secret() {
    let app = DEMO_IDENTITY.app;
    for (name, says) in [
        (
            "instance",
            format!("{{\"app\":\"{app}\",\"instance\":\"someone-else\"}}"),
        ),
        ("app", "{\"app\":\"other\",\"instance\":\"ab\"}".to_owned()),
        ("none", format!("{{\"app\":\"{app}\"}}")),
        ("text", "hello".to_owned()),
    ] {
        let dir = Scratch::new(&format!("frame-other-{name}"));
        let secret = Secret::generate(TOKEN_BYTES).unwrap().to_hex();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        registry::write_secret(&dir, &secret).unwrap();
        registry::write_record(&dir, &record(listener.local_addr().unwrap().port(), "ab")).unwrap();
        listener.set_nonblocking(true).unwrap();
        let (done, over) = std::sync::mpsc::channel::<()>();
        let program = std::thread::spawn(move || {
            let mut heard = Vec::new();
            loop {
                if let Ok((mut stream, _)) = listener.accept() {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    heard.push(String::from_utf8_lossy(&buffer[..read]).into_owned());
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{says}",
                        says.len()
                    );
                } else if over.try_recv().is_ok() {
                    return heard;
                } else {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        });
        let why = frame::pairing(&DEMO_IDENTITY, &dir).await.unwrap_err().why;
        assert!(why.contains("not") && why.contains("port"), "{name}: {why}");
        done.send(()).unwrap();
        let heard = program.join().unwrap();
        // It was asked who it is, and nothing after that.
        assert_eq!(heard.len(), 1, "{name}: {heard:?}");
        assert!(heard[0].starts_with("GET "), "{name}: {heard:?}");
        assert!(!heard.concat().contains(&secret), "{name}");
    }
}
