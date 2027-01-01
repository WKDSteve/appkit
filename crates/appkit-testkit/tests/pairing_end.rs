//! The command that shows a pairing code ends when its phone paired (`appkit_hub::phone::wait_for_pairing`), against a
//! real hub with devices.

use std::sync::Arc;
use std::time::{Duration, Instant};

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_core::registry::{self, HubRecord};
use appkit_hub::phone::{pairing_link, wait_for_pairing, PhoneWay};
use appkit_hub::{HubStatus, Limits, RunningServer};
use appkit_scratch::Scratch;
use appkit_testkit::subject::{StartConfig, Subject};
use appkit_testkit::subjects::{DemoDevices, DEMO_IDENTITY};
use appkit_testkit::wire::{request, send, Reply};

async fn hub(dir: &Scratch, subject: &DemoDevices) -> RunningServer {
    let secret = Secret::generate(TOKEN_BYTES).unwrap();
    let server = subject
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
    let record = HubRecord {
        app: DEMO_IDENTITY.app.to_owned(),
        port: server.addr().port(),
        pid: std::process::id(),
        version: "0.0.0".to_owned(),
        instance: server.instance().to_owned(),
    };
    registry::write_record(dir, &record).unwrap();
    server
}

fn code(link: &str) -> &str {
    link.rsplit_once("code=").expect("a code").1
}

/// A phone pairs: the key `seed` gives.
async fn pair(server: &RunningServer, link: &str, name: &str, seed: u8) -> Reply {
    let key = p256::ecdsa::SigningKey::from_slice(&[seed; 32]).unwrap();
    let point = key.verifying_key().to_sec1_point(false);
    let hex: String = point
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let body = serde_json::json!({ "code": code(link), "name": name, "key": hex }).to_string();
    let host = format!("127.0.0.1:{}", server.addr().port());
    let origin = format!("http://{host}");
    let length = body.len().to_string();
    let headers = [
        ("Host", host.as_str()),
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
        ("Content-Length", length.as_str()),
    ];
    let path = appkit_hub::guard::DEVICE_PAIR_PATH;
    send(
        server.addr(),
        request("POST", path, &headers, body.as_bytes()),
    )
    .await
}

#[tokio::test]
async fn the_command_ends_when_the_phone_with_its_code_paired_and_names_it() {
    let (dir, subject) = (Scratch::new("pairing-end"), DemoDevices::new());
    let server = hub(&dir, &subject).await;
    let link = || pairing_link(&dir, &DEMO_IDENTITY, &PhoneWay::Tunnel);
    let (mine, other) = (link().await.unwrap(), link().await.unwrap());

    // Another phone with another code is not the one this command waits for.
    assert_eq!(pair(&server, &other, "Tablet", 8).await.status, 200);
    let short = Duration::from_millis(300);
    assert_eq!(
        wait_for_pairing(&dir, &DEMO_IDENTITY, &mine, short).await,
        None
    );

    let long = Duration::from_secs(30);
    let started = Instant::now();
    let (paired, reply) =
        tokio::join!(wait_for_pairing(&dir, &DEMO_IDENTITY, &mine, long), async {
            tokio::time::sleep(short).await;
            pair(&server, &mine, "Fairphone", 9).await
        });
    assert_eq!(reply.status, 200, "{reply:?}");
    assert_eq!(paired.as_deref(), Some("Fairphone"));
    assert!(started.elapsed() < long / 2, "{:?}", started.elapsed());
    server.shutdown().await;
}

#[tokio::test]
async fn a_hub_that_does_not_answer_is_nobody_yet_and_no_error() {
    let dir = Scratch::new("pairing-end-none");
    let link = format!(
        "http://127.0.0.1:1/#appkit-pair=1&app=demo&code={}",
        "a".repeat(32)
    );
    let time = Duration::from_millis(200);
    assert_eq!(
        wait_for_pairing(&dir, &DEMO_IDENTITY, &link, time).await,
        None
    );
}
