//! Linux without a Secret Service: the store says so, it neither panics nor waits.
//!
//! The address of the session bus is a variable of the process, so each case asks a copy of this test program
//! ([`probe`]) that was started with its own. The keyring of the machine is never asked.
#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};

use appkit_scratch::Scratch;

/// What [`probe`] says in front of its answer.
const ANSWER: &str = "the store says: ";
const SWITCH: &str = "APPKIT_KEYRING_PROBE";

/// Not a test of its own: opens the store on the bus its caller set and says what came of it.
#[test]
#[ignore = "the program the tests of this file start"]
fn probe() {
    if std::env::var(SWITCH).as_deref() != Ok("1") {
        return;
    }
    println!("{ANSWER}{:?}", appkit_keyring::SystemStore::new());
}

/// The answer of [`probe`] on the bus at `address`. `timeout` ends one that waits.
fn ask(address: &str) -> String {
    let out = Command::new("timeout")
        .arg("30")
        .arg(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "probe", "--nocapture"])
        .env(SWITCH, "1")
        .env("DBUS_SESSION_BUS_ADDRESS", address)
        .output()
        .expect("start the probe");
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(
        out.status.success(),
        "{:?}\n{text}{}",
        out.status,
        String::from_utf8_lossy(&out.stderr)
    );
    let at = text.find(ANSWER).expect("the probe answers") + ANSWER.len();
    text[at..].lines().next().unwrap_or_default().to_owned()
}

#[test]
fn without_a_session_bus_there_is_no_access() {
    let dir = Scratch::new("keyring-no-bus");
    let address = format!("unix:path={}", dir.join("bus").display());
    assert_eq!(ask(&address), "Err(NoAccess)");
}

/// A session bus of the test, ended when it is dropped.
struct Bus(Child);

impl Drop for Bus {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn on_a_bus_without_a_secret_service_there_is_no_access() {
    let dir = Scratch::new("keyring-bare-bus");
    let config = dir.join("bus.conf");
    // No `servicedir`: the bus starts no program, so nobody ever takes the name of the Secret Service.
    std::fs::write(
        &config,
        format!(
            "<busconfig><type>session</type><listen>unix:path={}</listen><policy context=\"default\">\
             <allow send_destination=\"*\" eavesdrop=\"true\"/><allow eavesdrop=\"true\"/><allow own=\"*\"/>\
             </policy></busconfig>",
            dir.join("bus").display()
        ),
    )
    .unwrap();
    let started = Command::new("dbus-daemon")
        .arg(format!("--config-file={}", config.display()))
        .args(["--nofork", "--print-address"])
        .stdout(Stdio::piped())
        .spawn();
    let mut bus = match started {
        Ok(child) => Bus(child),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            println!("n/a  this machine has no dbus-daemon");
            return;
        }
        Err(err) => panic!("start dbus-daemon: {err}"),
    };
    let mut address = String::new();
    BufReader::new(bus.0.stdout.take().unwrap())
        .read_line(&mut address)
        .unwrap();
    assert!(address.starts_with("unix:"), "{address:?}");
    assert_eq!(ask(address.trim()), "Err(NoAccess)");
}
