//! The routes of pairing without a code ([`crate::pair_requests`]).
//!
//! The phone's three are open like `/auth/device/pair` (no session) and answer only through the tailnet name. The
//! decision is the PC's: with the control secret for a command, with the session of the page on the PC below
//! `/api/devices/requests`. A device can reach neither.

use std::net::IpAddr;
use std::sync::Arc;

use appkit_core::classes::Caller;
use appkit_core::pair_compare::{canonical_origin, Offer};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::devices::{DeviceStore, PairError};
use crate::pair_requests::{Approval, AskError, Status};
use crate::{error_body, single, Core, Runtime};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AskRequest {
    commit: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevealRequest {
    request: String,
    name: String,
    key: String,
    #[serde(default)]
    confirm_key: Option<String>,
    r_phone: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OneRequest {
    request: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApproveRequest {
    request: String,
    number: String,
}

fn bad_body() -> Response {
    error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body")
}

fn no_devices() -> Response {
    error_body(StatusCode::NOT_FOUND, "not_found", "no such route")
}

fn parsed<T: serde::de::DeserializeOwned>(body: &Bytes) -> Option<T> {
    // An object and nothing else: serde would also read a struct from a list of its values.
    body.trim_ascii_start()
        .starts_with(b"{")
        .then(|| serde_json::from_slice(body).ok())
        .flatten()
}

fn refused(e: AskError) -> Response {
    let (status, code, message) = match e {
        AskError::Paused => (
            StatusCode::TOO_MANY_REQUESTS,
            "paused",
            "the PC takes no requests for a while",
        ),
        AskError::Busy => (
            StatusCode::TOO_MANY_REQUESTS,
            "busy",
            "too many requests: wait",
        ),
        AskError::Bad => (
            StatusCode::BAD_REQUEST,
            "bad_device",
            "the request is not valid",
        ),
        AskError::Gone => (StatusCode::NOT_FOUND, "no_request", "no such request"),
        AskError::Random => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "no random source",
        ),
    };
    error_body(status, code, message)
}

/// The address Tailscale Serve names as the caller's: Serve sets the header itself and overwrites what a caller
/// brings. Without it (or with something that is no address) the requests share one count.
pub(crate) fn sender(headers: &HeaderMap) -> Option<String> {
    let value = single(
        headers,
        &axum::http::HeaderName::from_static("x-forwarded-for"),
    )
    .ok()
    .flatten()?;
    value.trim().parse::<IpAddr>().ok().map(|a| a.to_string())
}

/// First step of the phone: keep its commitment.
pub(crate) async fn request<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    let Some(asked) = parsed::<AskRequest>(&body) else {
        return bad_body();
    };
    match st
        .pair_requests
        .ask(&asked.commit, sender(&headers).as_deref())
    {
        Ok((request, r_hub)) => axum::Json(json!({
            "request": request,
            "hub": devices.hub_id(),
            "r_hub": r_hub,
            "protocol": crate::access::phone_protocol(),
        }))
        .into_response(),
        Err(e) => refused(e),
    }
}

/// Second step: the values behind the commitment. The origin that goes into the number is the hub's own, never
/// one a request names.
pub(crate) async fn reveal<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    let Some(shown) = parsed::<RevealRequest>(&body) else {
        return bad_body();
    };
    let Some(origin) = st.policy.remote_origin().and_then(|o| canonical_origin(&o)) else {
        return no_devices();
    };
    let offer = Offer {
        name: &shown.name,
        key: &shown.key,
        confirm_key: shown.confirm_key.as_deref(),
        r_phone: &shown.r_phone,
    };
    // Keys that are no points of the curve never reach the PC.
    if crate::devices::check_pairing(offer.name, offer.key, offer.confirm_key).is_err() {
        return refused(AskError::Bad);
    }
    match st
        .pair_requests
        .reveal(&shown.request, &offer, &origin, devices.hub_id())
    {
        Ok(()) => axum::Json(json!({ "status": "waiting" })).into_response(),
        Err(e) => refused(e),
    }
}

/// Third step, asked again and again. The first question after an approval adds the device.
pub(crate) async fn status<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    let Some(asked) = parsed::<OneRequest>(&body) else {
        return bad_body();
    };
    let level = st.guard_rules.device_default_level();
    let answer = st.pair_requests.status(&asked.request, |c| {
        devices.pair(&c.name, &c.key, c.confirm_key.as_deref(), level)
    });
    let body = match answer {
        Status::Waiting => json!({ "status": "waiting" }),
        Status::Approved { device } => {
            json!({ "status": "approved", "device": device, "hub": devices.hub_id() })
        }
        Status::Denied => json!({ "status": "denied" }),
        Status::Gone => json!({ "status": "gone" }),
        Status::TooSoon => {
            return error_body(
                StatusCode::TOO_MANY_REQUESTS,
                "too_soon",
                "ask again in a moment",
            )
        }
    };
    axum::Json(body).into_response()
}

fn list<R: Runtime>(st: &Core<R>) -> Response {
    let requests: Vec<_> = st
        .pair_requests
        .waiting()
        .into_iter()
        .map(|w| {
            json!({
                "request": w.id,
                "name": w.name,
                "sender": w.sender,
                "seconds": w.left.as_secs(),
            })
        })
        .collect();
    let paused = st.pair_requests.paused().map(|d| d.as_secs());
    axum::Json(json!({ "requests": requests, "paused_seconds": paused })).into_response()
}

fn approve<R: Runtime>(st: &Core<R>, devices: &DeviceStore, body: &Bytes) -> Response {
    let Some(asked) = parsed::<ApproveRequest>(body) else {
        return bad_body();
    };
    let answer = st
        .pair_requests
        .approve(&asked.request, &asked.number, |c, promised| {
            let promised: Vec<_> = promised
                .iter()
                .map(|p| (p.key.as_str(), p.confirm_key.as_deref()))
                .collect();
            devices.admits(&c.name, &c.key, c.confirm_key.as_deref(), &promised)
        });
    let body = match answer {
        Approval::Approved { number } => json!({ "status": "approved", "number": number }),
        Approval::Wrong { left } => json!({ "status": "wrong", "left": left }),
        Approval::Closed => json!({ "status": "closed" }),
        Approval::NotWaiting => return refused(AskError::Gone),
        Approval::Refused(PairError::Full) => {
            return error_body(
                StatusCode::CONFLICT,
                "devices_full",
                "the list of devices is full: revoke one first",
            )
        }
        Approval::Refused(PairError::Known) => {
            return error_body(
                StatusCode::CONFLICT,
                "device_known",
                "this key is paired already",
            )
        }
        Approval::Refused(_) => return refused(AskError::Bad),
    };
    axum::Json(body).into_response()
}

fn deny<R: Runtime>(st: &Core<R>, body: &Bytes) -> Response {
    let Some(asked) = parsed::<OneRequest>(body) else {
        return bad_body();
    };
    if st.pair_requests.deny(&asked.request) {
        axum::Json(json!({ "status": "denied" })).into_response()
    } else {
        refused(AskError::Gone)
    }
}

fn resume<R: Runtime>(st: &Core<R>) -> Response {
    st.pair_requests.lift_pause();
    axum::Json(json!({ "status": "ok" })).into_response()
}

pub(crate) async fn control_list<R: Runtime>(State(st): State<Arc<Core<R>>>) -> Response {
    list(&st)
}

pub(crate) async fn control_approve<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    body: Bytes,
) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    approve(&st, devices, &body)
}

pub(crate) async fn control_deny<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    body: Bytes,
) -> Response {
    deny(&st, &body)
}

pub(crate) async fn control_resume<R: Runtime>(State(st): State<Arc<Core<R>>>) -> Response {
    resume(&st)
}

/// The page on the PC only, also when an app should release one of these routes to devices.
pub(crate) fn not_the_pc(caller: Option<&axum::Extension<Caller>>) -> Option<Response> {
    if matches!(caller, Some(axum::Extension(Caller::Pc))) {
        return None;
    }
    Some(error_body(
        StatusCode::FORBIDDEN,
        "not_for_devices",
        "this route is for the PC only",
    ))
}

pub(crate) async fn page_list<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
) -> Response {
    not_the_pc(caller.as_ref()).unwrap_or_else(|| list(&st))
}

pub(crate) async fn page_approve<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
    body: Bytes,
) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    not_the_pc(caller.as_ref()).unwrap_or_else(|| approve(&st, devices, &body))
}

pub(crate) async fn page_deny<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
    body: Bytes,
) -> Response {
    not_the_pc(caller.as_ref()).unwrap_or_else(|| deny(&st, &body))
}

pub(crate) async fn page_resume<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
) -> Response {
    not_the_pc(caller.as_ref()).unwrap_or_else(|| resume(&st))
}
