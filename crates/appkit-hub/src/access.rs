//! The routes of the page and of the pairing: the shell, `hello`, `exchange` and `control_pair`.

use crate::*;

// ── routes ──────────────────────────────────────────────────────────────────

/// The encodings a request accepts, best first among those the hub knows (`br`, then `gzip`); one with `q=0` is
/// refused, as is every other.
fn accepted_encodings(headers: &HeaderMap) -> Vec<&'static str> {
    let mut accepted = Vec::new();
    for value in headers.get_all(header::ACCEPT_ENCODING) {
        let Ok(text) = value.to_str() else { continue };
        for item in text.split(',') {
            let mut parts = item.split(';');
            let name = parts.next().unwrap_or("").trim().to_ascii_lowercase();
            let refused = parts.any(|p| {
                p.trim()
                    .strip_prefix("q=")
                    .and_then(|q| q.trim().parse::<f32>().ok())
                    .is_some_and(|q| q <= 0.0)
            });
            if refused {
                continue;
            }
            for known in ["br", "gzip"] {
                if name == known && !accepted.contains(&known) {
                    accepted.push(known);
                }
            }
        }
    }
    accepted.sort_by_key(|e| usize::from(*e != "br"));
    accepted
}

pub async fn shell<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> Response {
    if let Some(file) = st.ui.page(uri.path()) {
        let path = uri.path();
        // A file that has a compressed version differs by `Accept-Encoding` in every answer, also the plain one.
        let has_variants = ["br", "gzip"]
            .iter()
            .any(|e| st.ui.encoded(path, e).is_some());
        for encoding in accepted_encodings(&headers) {
            if let Some(bytes) = st.ui.encoded(path, encoding) {
                return (
                    [
                        (header::CONTENT_TYPE, file.content_type),
                        (header::CONTENT_ENCODING, encoding),
                        (header::VARY, "Accept-Encoding"),
                    ],
                    Body::from(bytes),
                )
                    .into_response();
            }
        }
        if has_variants {
            return (
                [
                    (header::CONTENT_TYPE, file.content_type),
                    (header::VARY, "Accept-Encoding"),
                ],
                Body::from(file.bytes),
            )
                .into_response();
        }
        return (
            [(header::CONTENT_TYPE, file.content_type)],
            Body::from(file.bytes),
        )
            .into_response();
    }
    // Under /assets/ only what the build holds; the page itself is the
    // placeholder until an interface is there.
    if uri.path().starts_with("/assets/")
        || st.guard_rules.is_installable(uri.path())
        || st.ui.has_index()
    {
        return error_body(StatusCode::NOT_FOUND, "not_found", "no such file");
    }
    let app = st.app;
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>{app}</title></head><body><p>{app} hub is running. The interface is not built yet.</p></body></html>"
    );
    (
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        Body::from(html),
    )
        .into_response()
}

/// The version of the protocol between a phone app and its hub this hub speaks: the routes of pairing and
/// login and the form of their answers. It is raised when a change would make an older phone app misread an answer.
pub const PHONE_PROTOCOL: u32 = 2;
/// The oldest version of a phone app's protocol this hub takes. A phone app older than this shows "update needed" and
/// sends nothing.
pub const PHONE_PROTOCOL_OLDEST: u32 = 1;

/// What `hello` and the challenge of a device say about the protocol: the phone checks it before it sends a key or
/// signs anything.
pub(crate) fn phone_protocol() -> serde_json::Value {
    json!({ "version": PHONE_PROTOCOL, "oldest": PHONE_PROTOCOL_OLDEST })
}

pub async fn hello<R: Runtime>(State(st): State<Arc<Core<R>>>) -> Response {
    let rt = st.rt();
    // Version and abilities only: no task, no area, no path, no vault name.
    let setup = rt.setup_required();
    let body = json!({
        "schema": 1,
        "kind": "hub.hello",
        "app": st.app,
        "version": st.version,
        // The short commit id of a rolling build, else null; added to schema 1 like the keys below.
        "build": st.build_id.and_then(crate::hub::clean_build_id),
        "instance": st.instance,
        // Added to schema 1: a reader that does not know them ignores them.
        "setup_required": setup.is_some(),
        "setup_reason": setup,
        "engine": {
            "ready": rt.status().engine_ready,
            "problem": rt.status().problem,
            "capabilities": rt.status().capabilities,
        },
        "capabilities": ["pairing"],
        // Added to schema 1: what a phone app checks before it pairs.
        "protocol": phone_protocol(),
    });
    axum::Json(body).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExchangeRequest {
    pub code: String,
}

pub async fn exchange<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    if !st.exchange_limit.allow() {
        return error_body(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "too many attempts",
        );
    }
    let Ok(request) = serde_json::from_slice::<ExchangeRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    // The same answer for an unknown, a spent and an expired code.
    if !st.pairing.redeem(&request.code) {
        return error_body(
            StatusCode::UNAUTHORIZED,
            "bad_code",
            "the code is not valid",
        );
    }
    match st.sessions.create() {
        Ok(token) => axum::Json(json!({ "token": token.to_hex() })).into_response(),
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "no session could be made",
        ),
    }
}

/// The longest a code may be asked to last (a person who switches between apps on one phone needs more than a minute).
pub const MAX_PAIR_SECONDS: u64 = 300;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PairCodeRequest {
    /// How long the code is good, instead of the hub's own lifetime.
    valid_secs: Option<u64>,
}

/// Make a pairing code, for the PC (control secret). An empty body and `{}` give the hub's own lifetime;
/// `valid_secs` asks for another one, up to [`MAX_PAIR_SECONDS`]. The answer says how long the code is good, so
/// that a caller sees that it got what it asked for.
pub async fn control_pair<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    // An object and nothing else: serde would also read a struct from a list of its values.
    let asked = if body.is_empty() {
        None
    } else {
        match serde_json::from_slice::<PairCodeRequest>(&body) {
            Ok(request) if body.trim_ascii_start().starts_with(b"{") => request.valid_secs,
            _ => return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body"),
        }
    };
    if asked.is_some_and(|secs| !(1..=MAX_PAIR_SECONDS).contains(&secs)) {
        return error_body(
            StatusCode::BAD_REQUEST,
            "bad_validity",
            "a code is good for 300 seconds at most",
        );
    }
    let ttl = asked.map_or_else(|| st.pairing.ttl(), std::time::Duration::from_secs);
    match st.pairing.mint_for(ttl) {
        Ok(code) => {
            debug_assert_eq!(code.to_hex().len(), CODE_BYTES * 2);
            axum::Json(json!({ "code": code.to_hex(), "valid_secs": ttl.as_secs() }))
                .into_response()
        }
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "no code could be made",
        ),
    }
}

/// `<program> stop` asks the hub to end itself. The answer says that the hub heard it; the app ends
/// when it waits for [`crate::presence::Presence::left_alone`] (as `background::left_alone` does)
/// or for `asked_to_end`. Who asked watches the process and ends it the hard way if it stays.
pub async fn control_stop(here: Option<axum::Extension<Arc<crate::presence::Here>>>) -> Response {
    match here {
        Some(axum::Extension(here)) => {
            here.presence().ask_to_end();
            axum::Json(json!({ "ending": true })).into_response()
        }
        None => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "the hub cannot be asked to end",
        ),
    }
}

// ── device keys ─────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct DevicePairRequest {
    pub code: String,
    pub name: String,
    /// The public key, SEC1 uncompressed P-256, lower-case hex.
    pub key: String,
    /// The key that confirms a trigger, kept by the device behind its biometrics or lock; as `key`. Optional: a
    /// device without it never triggers.
    #[serde(default)]
    pub confirm_key: Option<String>,
}

#[derive(Deserialize)]
pub struct DeviceChallengeRequest {
    pub device: String,
}

#[derive(Deserialize)]
pub struct DeviceSessionRequest {
    pub device: String,
    pub challenge: String,
    /// P1363 (r and s), lower-case hex, as WebCrypto signs.
    pub signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeviceRevokeRequest {
    pub device: String,
}

#[derive(Deserialize)]
pub struct DeviceLevelRequest {
    pub device: String,
    pub level: String,
}

fn no_devices() -> Response {
    error_body(StatusCode::NOT_FOUND, "not_found", "no such route")
}

fn session_answer(
    made: Result<Secret, appkit_core::authn::RandomError>,
    device: Option<(&str, &str)>,
) -> Response {
    match made {
        Ok(token) => match device {
            Some((id, hub)) => {
                axum::Json(json!({ "device": id, "hub": hub, "token": token.to_hex() }))
                    .into_response()
            }
            None => axum::Json(json!({ "token": token.to_hex() })).into_response(),
        },
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "no session could be made",
        ),
    }
}

/// Pair a device with a one-time code and its public key; the answer is its id and a first session.
pub async fn device_pair<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    if !st.exchange_limit.allow() {
        return error_body(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "too many attempts",
        );
    }
    let Ok(request) = serde_json::from_slice::<DevicePairRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    // The key and the name are checked before the code is spent: a mistake of the page does not cost the code.
    if crate::devices::check_pairing(&request.name, &request.key, request.confirm_key.as_deref())
        .is_err()
    {
        return error_body(
            StatusCode::BAD_REQUEST,
            "bad_device",
            "the name or the key is not valid",
        );
    }
    if !st.pairing.redeem(&request.code) {
        return error_body(
            StatusCode::UNAUTHORIZED,
            "bad_code",
            "the code is not valid",
        );
    }
    match devices.pair(
        &request.name,
        &request.key,
        request.confirm_key.as_deref(),
        st.guard_rules.device_default_level(),
    ) {
        Ok(id) => session_answer(
            st.sessions.create_for_device(&id),
            Some((&id, devices.hub_id())),
        ),
        Err(crate::devices::PairError::Full) => error_body(
            StatusCode::CONFLICT,
            "devices_full",
            "the list of devices is full: revoke one on the PC",
        ),
        Err(crate::devices::PairError::Known) => error_body(
            StatusCode::CONFLICT,
            "device_known",
            "this key is paired already",
        ),
        Err(crate::devices::PairError::BadName | crate::devices::PairError::BadKey) => error_body(
            StatusCode::BAD_REQUEST,
            "bad_device",
            "the name or the key is not valid",
        ),
        Err(crate::devices::PairError::Io | crate::devices::PairError::Random) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "the device could not be kept",
        ),
    }
}

/// A challenge for a device to sign. Every id gets one: the answer does not tell which devices exist.
pub async fn device_challenge<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    if !st.exchange_limit.allow() {
        return error_body(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "too many attempts",
        );
    }
    let Ok(request) = serde_json::from_slice::<DeviceChallengeRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    match devices.challenge(&request.device) {
        Ok(challenge) => axum::Json(json!({
            "challenge": challenge,
            "hub": devices.hub_id(),
            "protocol": phone_protocol(),
        }))
        .into_response(),
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "no challenge could be made",
        ),
    }
}

/// A session for a device that signed its challenge, for the origin the request comes from (the guard has
/// checked it is this hub's).
pub async fn device_session<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    if !st.exchange_limit.allow() {
        return error_body(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "too many attempts",
        );
    }
    let Ok(request) = serde_json::from_slice::<DeviceSessionRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    // The guard requires an Origin on this route and has checked it; it is signed with the challenge, so a
    // signature made for another origin opens nothing here.
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return error_body(
            StatusCode::FORBIDDEN,
            "origin_required",
            "an Origin is required",
        );
    };
    // The same answer for an unknown device, a wrong signature and a spent or old challenge.
    if !devices.login(
        &request.device,
        &request.challenge,
        &request.signature,
        origin,
    ) {
        return error_body(
            StatusCode::UNAUTHORIZED,
            "bad_signature",
            "the device could not be verified",
        );
    }
    session_answer(
        st.sessions.create_for_device(&request.device),
        Some((&request.device, devices.hub_id())),
    )
}

// ── push ────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PushSubscribeRequest {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub kinds: Vec<String>,
}

/// The device of a request; `None` for the PC: push is for devices.
fn device_of(caller: Option<&Caller>) -> Option<&str> {
    match caller {
        Some(Caller::Device(id)) => Some(id),
        _ => None,
    }
}

fn not_a_device() -> Response {
    error_body(
        StatusCode::FORBIDDEN,
        "device_required",
        "push is for paired devices",
    )
}

/// The public key a device subscribes with.
pub async fn push_key<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
) -> Response {
    let Some(push) = st.guard_rules.push() else {
        return no_devices();
    };
    if device_of(caller.as_deref()).is_none() {
        return not_a_device();
    }
    axum::Json(json!({ "key": push.public_key() })).into_response()
}

/// Subscribe the device of the session for kinds of events, in place of what it had.
pub async fn push_subscribe<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
    body: Bytes,
) -> Response {
    let Some(push) = st.guard_rules.push() else {
        return no_devices();
    };
    let Some(device) = device_of(caller.as_deref()).map(str::to_owned) else {
        return not_a_device();
    };
    let Ok(request) = serde_json::from_slice::<PushSubscribeRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    let sub = crate::push::Subscription {
        endpoint: request.endpoint,
        p256dh: request.p256dh,
        auth: request.auth,
        kinds: request.kinds,
    };
    match push.subscribe(&device, sub) {
        Ok(()) => axum::Json(json!({ "kinds": push.kinds_of(&device) })).into_response(),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidInput => error_body(
            StatusCode::BAD_REQUEST,
            "bad_subscription",
            "the subscription is not one this hub sends to",
        ),
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "the subscription could not be kept",
        ),
    }
}

/// Unsubscribe the device of the session from everything.
pub async fn push_unsubscribe<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
) -> Response {
    let Some(push) = st.guard_rules.push() else {
        return no_devices();
    };
    let Some(device) = device_of(caller.as_deref()).map(str::to_owned) else {
        return not_a_device();
    };
    match push.forget(&device) {
        Ok(found) => axum::Json(json!({ "unsubscribed": found })).into_response(),
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "the subscription could not be removed",
        ),
    }
}

/// The paired devices, for the PC (control secret).
pub async fn control_devices<R: Runtime>(State(st): State<Arc<Core<R>>>) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    axum::Json(json!({ "devices": devices.list() })).into_response()
}

/// Set the level of a device, for the PC (control secret). Its open sessions keep going at the new level: the guard
/// asks the level on every request.
pub async fn control_level<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    let Ok(request) = serde_json::from_slice::<DeviceLevelRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    let Some(level) = crate::devices::Level::parse(&request.level) else {
        return error_body(
            StatusCode::BAD_REQUEST,
            "bad_level",
            "read, create, change or trigger",
        );
    };
    match devices.set_level(&request.device, level) {
        Ok(found) => axum::Json(json!({ "set": found })).into_response(),
        Err(_) => error_body(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "the list of devices could not be written; the level is as it was",
        ),
    }
}

/// Revoke a device, for the PC (control secret): it is forgotten and its sessions are closed.
pub async fn control_revoke<R: Runtime>(State(st): State<Arc<Core<R>>>, body: Bytes) -> Response {
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    let Ok(request) = serde_json::from_slice::<DeviceRevokeRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    match revoke(&st, devices, &request.device) {
        Some(found) => axum::Json(json!({ "revoked": found })).into_response(),
        None => not_written(),
    }
}

/// Forget a device and end all of its sessions, for the command and the page alike: whether there was one. `None`:
/// the list could not be written ([`not_written`]).
fn revoke<R: Runtime>(
    st: &Core<R>,
    devices: &crate::devices::DeviceStore,
    device: &str,
) -> Option<bool> {
    let revoked = devices.revoke(device);
    // Closed also when the file could not be written: a revoke that half failed still ends the sessions.
    st.sessions.close_device(device);
    st.presence.device_revoked(device);
    let found = revoked.ok()?;
    if let Some(push) = st.guard_rules.push() {
        let _ = push.forget(device);
    }
    Some(found)
}

fn not_written() -> Response {
    error_body(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "the list of devices could not be written; the device's sessions are closed",
    )
}

/// The paired devices for the page on the PC: id, name, level, when paired and last used, and whether it can confirm.
/// No key and nothing made from one.
pub(crate) async fn page_devices<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
) -> Response {
    if let Some(refused) = crate::pair_routes::not_the_pc(caller.as_ref()) {
        return refused;
    }
    control_devices(State(st)).await
}

/// Remove a device from the page on the PC: as the command does; an unknown id is a 404.
pub(crate) async fn page_revoke<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    caller: Option<axum::Extension<Caller>>,
    body: Bytes,
) -> Response {
    if let Some(refused) = crate::pair_routes::not_the_pc(caller.as_ref()) {
        return refused;
    }
    let Some(devices) = &st.devices else {
        return no_devices();
    };
    let Ok(request) = serde_json::from_slice::<DeviceRevokeRequest>(&body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "invalid request body");
    };
    match revoke(&st, devices, &request.device) {
        Some(true) => axum::Json(json!({ "revoked": true })).into_response(),
        Some(false) => error_body(StatusCode::NOT_FOUND, "unknown_device", "no such device"),
        None => not_written(),
    }
}

/// Sign out: the session of the token that sent the request ends at once. The guard has checked the
/// session, so the token is there; the next request with it is a 401.
pub async fn logout<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    headers: axum::http::HeaderMap,
) -> Response {
    let closed = crate::guard::bearer(&headers).is_some_and(|token| st.sessions.close(&token));
    axum::Json(json!({ "signed_out": closed })).into_response()
}
