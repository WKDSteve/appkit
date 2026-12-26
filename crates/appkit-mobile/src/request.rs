//! The phone's side of pairing without a code: ask, show the number, wait for the PC (`docs/MOBILE.md`).
//!
//! What the app has to do around it:
//! - Use keys of their own for the request (another alias), so that an earlier pairing stays as it is.
//! - Keep the [`PendingPairing`] (it is plain data) until the answer is there: the app may be put away or ended while
//!   the person is at the PC.
//! - Show [`PendingPairing::number`], and after the approval ask the person: "Did your PC accept this number?" Only
//!   then keep the pairing and replace an earlier one ([`Unconfirmed::confirmed`]). A hub put in between can tell the
//!   phone "approved", but the own PC, where the person typed the number, does not say "Accepted" to it.

use std::sync::Arc;

use appkit_core::pair_compare::{canonical_origin, commitment, number, Offer};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::link::{
    check_protocol, hex_field, object, post_json, refusal, AppRoutes, Limits, LinkError, Method,
    Request, Signer, Transport,
};
use crate::state::Paired;
use crate::way::{HubAddress, Way};

/// The routes of the core (`appkit-hub`, `guard.rs`).
pub const DEVICE_REQUEST_PATH: &str = "/auth/device/request";
pub const DEVICE_REVEAL_PATH: &str = "/auth/device/request/reveal";
pub const DEVICE_STATUS_PATH: &str = "/auth/device/request/status";
/// The first protocol of a hub with these routes.
const SINCE_PROTOCOL: u64 = 2;

/// A request that waits for the person at the PC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPairing {
    pub address: HubAddress,
    /// The route namespace of the app.
    pub app: String,
    /// The id of the request at the hub. Whoever has it can ask for its state, so it stays on the phone.
    pub request: String,
    /// The id the hub named; another one later is another hub.
    pub hub: String,
    /// The name the person gave the phone.
    pub name: String,
    /// The six digits to show, and to ask about after the approval.
    pub number: String,
}

/// An approval the person has not confirmed yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unconfirmed(Paired);

impl Unconfirmed {
    /// The person said that their PC accepted the number: now the pairing may be kept.
    #[must_use]
    pub fn confirmed(self) -> Paired {
        self.0
    }
}

/// What the hub says about a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairingAnswer {
    Waiting,
    Approved(Unconfirmed),
    Denied,
    /// Over, or closed by another approval: ask again.
    Gone,
}

fn random_hex() -> Result<String, LinkError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| LinkError::NoRandom)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

async fn send(
    transport: &dyn Transport,
    address: &HubAddress,
    path: &str,
    body: Value,
    limits: Limits,
) -> Result<Value, LinkError> {
    let answer = post_json(transport, address, path, &body, limits).await?;
    if answer.status != 200 {
        return Err(refusal(&answer));
    }
    object(&answer)
}

/// Ask the hub at `address` (through the tailnet; no other way has these routes) to pair this phone under `name`.
///
/// # Errors
///
/// [`LinkError`]: the hub is of another app or too old, it takes no requests now, the key could not be read, or the
/// network failed.
pub async fn ask_pairing(
    transport: Arc<dyn Transport>,
    signer: Arc<dyn Signer>,
    confirm: Option<Arc<dyn Signer>>,
    routes: &AppRoutes,
    address: &HubAddress,
    name: &str,
    limits: Limits,
) -> Result<PendingPairing, LinkError> {
    if address.way() != Way::Tailnet {
        return Err(LinkError::NotAllowed);
    }
    let origin = canonical_origin(address.origin()).ok_or(LinkError::NotAllowed)?;
    let hello = transport
        .send(
            Request {
                method: Method::Get,
                url: format!("{}/api/{}/hello", address.base(), routes.namespace),
                headers: vec![("Origin", address.origin().to_owned())],
                body: Vec::new(),
            },
            limits,
        )
        .await?;
    if hello.status != 200 {
        return Err(refusal(&hello));
    }
    let hello = object(&hello)?;
    if hello["app"].as_str() != Some(routes.app.as_str()) {
        return Err(LinkError::OtherApp);
    }
    check_protocol(&hello)?;
    if hello["protocol"]["version"].as_u64().unwrap_or(1) < SINCE_PROTOCOL {
        return Err(LinkError::HubTooOld);
    }

    let name = name.trim();
    let key = signer.public_key().await?;
    let confirm_key = match &confirm {
        Some(confirm) => Some(confirm.public_key().await?),
        None => None,
    };
    let r_phone = random_hex()?;
    let offer = Offer {
        name,
        key: &key,
        confirm_key: confirm_key.as_deref(),
        r_phone: &r_phone,
    };
    // The commitment first: the hub says its part before it knows ours.
    let asked = send(
        transport.as_ref(),
        address,
        DEVICE_REQUEST_PATH,
        json!({ "commit": commitment(&offer) }),
        limits,
    )
    .await?;
    let request = hex_field(&asked, "request", 16)?;
    let hub = hex_field(&asked, "hub", 16)?;
    let r_hub = hex_field(&asked, "r_hub", 16)?;
    let mut shown = json!({
        "request": request, "name": name, "key": key, "r_phone": r_phone,
    });
    if let Some(confirm_key) = &confirm_key {
        shown["confirm_key"] = Value::String(confirm_key.clone());
    }
    send(
        transport.as_ref(),
        address,
        DEVICE_REVEAL_PATH,
        shown,
        limits,
    )
    .await?;
    Ok(PendingPairing {
        number: number(&origin, &hub, &offer, &r_hub),
        address: address.clone(),
        app: routes.namespace.clone(),
        request,
        hub,
        name: name.to_owned(),
    })
}

/// Ask how a request stands. Not more often than every two seconds; sooner counts as still waiting.
///
/// # Errors
///
/// [`LinkError::OtherHub`] when the hub names another id than at the start; else the network or the hub's answer.
pub async fn pairing_answer(
    transport: &dyn Transport,
    pending: &PendingPairing,
    limits: Limits,
) -> Result<PairingAnswer, LinkError> {
    // Read back from the kept state: ask only where `ask_pairing` could have asked.
    let address = pending.address.clone().checked();
    if address.is_none_or(|a| a.way() != Way::Tailnet) {
        return Err(LinkError::NotAllowed);
    }
    let answer = post_json(
        transport,
        &pending.address,
        DEVICE_STATUS_PATH,
        &json!({ "request": pending.request }),
        limits,
    )
    .await?;
    if answer.status == 429 {
        return Ok(PairingAnswer::Waiting);
    }
    if answer.status != 200 {
        return Err(refusal(&answer));
    }
    let doc = object(&answer)?;
    match doc["status"].as_str() {
        Some("waiting") => Ok(PairingAnswer::Waiting),
        Some("denied") => Ok(PairingAnswer::Denied),
        Some("gone") => Ok(PairingAnswer::Gone),
        Some("approved") => {
            if hex_field(&doc, "hub", 16)? != pending.hub {
                return Err(LinkError::OtherHub);
            }
            Ok(PairingAnswer::Approved(Unconfirmed(Paired {
                address: pending.address.clone(),
                app: pending.app.clone(),
                device: hex_field(&doc, "device", 16)?,
                hub: pending.hub.clone(),
                name: pending.name.clone(),
            })))
        }
        _ => Err(LinkError::BadReply),
    }
}

#[cfg(all(test, feature = "software-signer"))]
pub(crate) mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::link::{BoxFuture, NetError, Response, SoftwareSigner};

    const HUB: &str = "00112233445566778899aabbccddeeff";
    const OTHER: &str = "ffeeddccbbaa99887766554433221100";
    const R_HUB: &str = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
    const ID: &str = "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3";

    /// A hub as far as these routes go: it checks the commitment and keeps the number it would compute.
    #[derive(Default)]
    pub(crate) struct FakeHub {
        /// What the status question answers; empty: approved.
        status: Mutex<&'static str>,
        /// Requests taken so far: each gets an id of its own, as at a hub.
        taken: Mutex<u32>,
        commit: Mutex<String>,
        number: Mutex<String>,
        /// The id the status answer names.
        answers_as: Mutex<String>,
        protocol: u32,
    }

    impl Transport for FakeHub {
        fn send(&self, request: Request, _: Limits) -> BoxFuture<'_, Result<Response, NetError>> {
            let body: Value = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
            let path = request.url.split_once(".ts.net").unwrap().1.to_owned();
            let answer = match path.as_str() {
                "/api/testing/hello" => json!({
                    "app": "testing-desktop",
                    "protocol": { "version": self.protocol, "oldest": 1 },
                }),
                DEVICE_REQUEST_PATH => {
                    *self.commit.lock().unwrap() = body["commit"].as_str().unwrap().to_owned();
                    let mut taken = self.taken.lock().unwrap();
                    let id = match *taken {
                        0 => ID.to_owned(),
                        n => format!("{n:032x}"),
                    };
                    *taken += 1;
                    json!({ "request": id, "hub": HUB, "r_hub": R_HUB })
                }
                DEVICE_REVEAL_PATH => {
                    let of = |k: &str| body[k].as_str().unwrap();
                    let offer = Offer {
                        name: of("name"),
                        key: of("key"),
                        confirm_key: None,
                        r_phone: of("r_phone"),
                    };
                    assert_eq!(*self.commit.lock().unwrap(), commitment(&offer));
                    *self.number.lock().unwrap() =
                        number("https://pc.example.ts.net", HUB, &offer, R_HUB);
                    json!({ "status": "waiting" })
                }
                DEVICE_STATUS_PATH => json!({
                    "status": match *self.status.lock().unwrap() {
                        "" => "approved",
                        other => other,
                    },
                    "device": ID,
                    "hub": *self.answers_as.lock().unwrap(),
                }),
                other => panic!("unexpected route {other}"),
            };
            Box::pin(async move {
                Ok(Response {
                    status: 200,
                    content_type: None,
                    etag: None,
                    body: answer.to_string().into_bytes(),
                })
            })
        }
    }

    impl FakeHub {
        pub(crate) fn says(&self, status: &'static str) {
            *self.status.lock().unwrap() = status;
        }
    }

    pub(crate) fn hub(protocol: u32) -> Arc<FakeHub> {
        Arc::new(FakeHub {
            protocol,
            answers_as: Mutex::new(HUB.to_owned()),
            ..FakeHub::default()
        })
    }

    async fn ask(hub: &Arc<FakeHub>) -> Result<PendingPairing, LinkError> {
        ask_pairing(
            hub.clone(),
            Arc::new(SoftwareSigner::random()),
            None,
            &AppRoutes::new("testing-desktop", "testing"),
            &HubAddress::tailnet("pc.example.ts.net").unwrap(),
            " Fairphone ",
            Limits::default(),
        )
        .await
    }

    #[tokio::test]
    async fn the_phone_commits_first_shows_the_number_of_both_and_keeps_nothing_unconfirmed() {
        let hub = hub(2);
        let pending = ask(&hub).await.unwrap();
        assert_eq!(pending.number, *hub.number.lock().unwrap());
        assert_eq!(pending.name, "Fairphone");
        // It survives the app being ended.
        let kept = serde_json::to_string(&pending).unwrap();
        let pending: PendingPairing = serde_json::from_str(&kept).unwrap();

        let answer = pairing_answer(hub.as_ref(), &pending, Limits::default())
            .await
            .unwrap();
        let PairingAnswer::Approved(unconfirmed) = answer else {
            panic!("{answer:?}");
        };
        assert_eq!(unconfirmed.confirmed().device, ID);

        *hub.answers_as.lock().unwrap() = OTHER.to_owned();
        assert_eq!(
            pairing_answer(hub.as_ref(), &pending, Limits::default()).await,
            Err(LinkError::OtherHub)
        );
    }

    #[tokio::test]
    async fn a_kept_request_with_another_address_asks_nobody() {
        let hub = hub(2);
        let kept = serde_json::to_string(&ask(&hub).await.unwrap()).unwrap();
        let kept = kept.replace("https://pc.example.ts.net", "http://pc.example.ts.net");
        let pending: PendingPairing = serde_json::from_str(&kept).unwrap();
        assert_eq!(
            pairing_answer(hub.as_ref(), &pending, Limits::default()).await,
            Err(LinkError::NotAllowed)
        );
    }

    #[tokio::test]
    async fn a_hub_from_before_these_routes_is_not_asked() {
        let hub = hub(1);
        assert_eq!(ask(&hub).await, Err(LinkError::HubTooOld));
        assert!(hub.commit.lock().unwrap().is_empty());
    }
}
