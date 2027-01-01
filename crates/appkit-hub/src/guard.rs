//! The guard: every request passes these nine steps, in this order, before any route runs.

use crate::*;

// ── the guard ───────────────────────────────────────────────────────────────

/// What a route that streams reads from the request (`parts.extensions`): resolves when the session of the request
/// ends, so that an event stream ends with it.
#[derive(Clone)]
pub struct SessionEnd {
    sessions: Arc<SessionStore>,
    token: String,
}

impl SessionEnd {
    /// Resolves when the session is signed out, revoked, pushed out or cleared.
    pub async fn ended(&self) {
        self.sessions.ended(&self.token).await;
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Class {
    /// The static page of the app, no credential.
    Shell,
    /// `hello`: version and abilities, no credential and no data.
    Hello,
    /// Pairing code for a session token.
    Exchange,
    /// Mints a pairing code, for a local program with the control secret.
    ControlPair,
    /// Everything else under `/api/`: a session is needed.
    Api,
    /// Not ours.
    Other,
}

/// What an app tells the guard about its routes: paths and nothing else. The checks, their order
/// and the classes are the guard's own, so an app cannot loosen one.
#[derive(Debug, Clone)]
pub struct GuardRules {
    /// The path of `hello`: version and abilities, no credential and no data.
    hello_path: String,
    /// POST paths that are counted by the coarse limit of `ops` (a read that is a POST, or a write
    /// that only its body tells from a dry run) and not by the strict one of the other mutations.
    coarse_post_paths: Vec<String>,
    /// The one address besides this origin that the page may fetch from (`https://api.github.com`); none:
    /// this origin only.
    connect_src: Option<String>,
    /// POST paths that take a file as it is: any size, any type, and as long as it takes. A session and the origin are
    /// asked as for any other route; the route itself has to stream the body and give up on one that stalls.
    upload_paths: Vec<String>,
    /// GET paths that may take longer than `Limits::request_timeout`, each with its own limit (`with_long_path`).
    long_paths: Vec<(String, std::time::Duration)>,
    /// A second page of the app that can be installed (a PWA for a phone), below its own path prefix.
    installable: Option<Installable>,
    /// Where the hub keeps its paired devices (`devices.json` in the settings); none: no device keys, only codes.
    devices: Option<std::path::PathBuf>,
    /// The name of this machine in the tailnet (`with_tailnet_name`); none: loopback names only.
    tailnet: Option<String>,
    /// The routes a paired device may reach (`with_device_route`), each with the level it needs; every other route
    /// below `/api/` refuses a device.
    device_routes: Vec<(String, Level)>,
    /// The level of a newly paired device (`with_device_default_level`).
    device_default: Level,
    /// Web Push to devices (`with_push`).
    push: Option<std::sync::Arc<crate::push::Push>>,
    /// The page of the app may use the camera and the microphone (`with_page_capture`).
    page_capture: bool,
    /// The page of the app may play a video or a sound from its own blobs (`with_page_playback`).
    page_playback: bool,
    /// What only makes sense at the machine of the hub (`with_local_action`): a name and the routes behind it.
    local_actions: Vec<LocalAction>,
    /// This hub offers none of them (`without_local_actions`).
    local_off: bool,
}

/// Something that happens on the machine of the hub (an editor opens, a folder dialog), and the routes that do it.
#[derive(Debug, Clone)]
struct LocalAction {
    name: String,
    paths: Vec<String>,
}

/// The header `tailscale funnel` marks a request from the internet with.
const FUNNEL_HEADER: &str = "tailscale-funnel-request";

/// The routes of device keys (`with_devices`): pair with a code and a public key, ask a challenge, open a session.
pub const DEVICE_PAIR_PATH: &str = "/auth/device/pair";
pub const DEVICE_CHALLENGE_PATH: &str = "/auth/device/challenge";
pub const DEVICE_SESSION_PATH: &str = "/auth/device/session";
/// Pairing without a code, the phone's three steps (`pair_requests`). They answer through the tailnet name only.
pub const DEVICE_REQUEST_PATH: &str = "/auth/device/request";
pub const DEVICE_REVEAL_PATH: &str = "/auth/device/request/reveal";
pub const DEVICE_STATUS_PATH: &str = "/auth/device/request/status";
/// The decision about them for a command on the PC, with the control secret.
pub const CONTROL_REQUESTS_PATH: &str = "/api/control/pair-requests";
pub const CONTROL_APPROVE_PATH: &str = "/api/control/pair-approve";
pub const CONTROL_DENY_PATH: &str = "/api/control/pair-deny";
pub const CONTROL_RESUME_PATH: &str = "/api/control/pair-resume";
/// The same for the page on the PC, with its session.
pub const PAGE_REQUESTS_PATH: &str = "/api/devices/requests";
pub const PAGE_APPROVE_PATH: &str = "/api/devices/requests/approve";
pub const PAGE_DENY_PATH: &str = "/api/devices/requests/deny";
pub const PAGE_RESUME_PATH: &str = "/api/devices/requests/resume";

fn is_request_path(path: &str) -> bool {
    matches!(
        path,
        DEVICE_REQUEST_PATH | DEVICE_REVEAL_PATH | DEVICE_STATUS_PATH
    )
}
/// The routes of the PC for its devices, with the control secret: the list, and revoking one.
pub const CONTROL_DEVICES_PATH: &str = "/api/control/devices";
/// Whether a device paired with a code (control secret).
pub const CONTROL_PAIRED_PATH: &str = "/api/control/paired";
/// Signs the caller out: the session of the token that sends it ends. Below `/api/`, so it needs a session,
/// and released for every device at the lowest level: signing out is never a privilege.
pub const LOGOUT_PATH: &str = "/api/session/logout";
pub const CONTROL_REVOKE_PATH: &str = "/api/control/devices/revoke";
/// The route of the PC that sets the level of a device, with the control secret.
pub const CONTROL_LEVEL_PATH: &str = "/api/control/devices/level";
/// The route of the PC that asks the hub to end itself (`<program> stop`), with the control secret.
pub const CONTROL_STOP_PATH: &str = "/api/control/stop";
/// The header of a trigger: `<challenge>.<signature>` of the device's confirmation key over `confirm_message`.
pub const CONFIRM_HEADER: &str = "x-device-confirm";

/// A page below `prefix` (`/m`) that a browser can install: it is a shell like `/`, and its policy also lets the
/// page name its manifest and its service worker, and make one more Trusted Types policy (`worker_policy`), the one
/// the page turns the address of its worker into a script URL with. Everything else of the policy is the shell's.
#[derive(Debug, Clone)]
struct Installable {
    prefix: String,
    worker_policy: String,
    /// The page may record from the microphone (`with_installable_microphone`).
    microphone: bool,
    /// The page may play a video or a sound from its own blobs (`with_installable_playback`).
    playback: bool,
}

/// The first parts of a path that are the core's: an installable page cannot live there.
const RESERVED_PREFIXES: [&str; 4] = ["/api", "/assets", "/auth", "/index.html"];

/// Is `prefix` one plain path part after a slash: lower-case letters, digits and `-`, at most 32 of them?
fn plain_prefix(prefix: &str) -> bool {
    prefix.strip_prefix('/').is_some_and(|part| {
        (1..=32).contains(&part.len())
            && !part.starts_with('-')
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// Is `name` a name for a Trusted Types policy that cannot widen the policy list: lower-case letters, digits and `-`,
/// starting with a letter, not a keyword of the directive and not the shell's own policy?
fn plain_policy_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && name != "svelte-trusted-html"
        && name != "default"
        && name != "none"
}

/// The routes of the core itself: an app cannot name one of them as its own.
const CORE_PATHS: [&str; 16] = [
    crate::family::FAMILY_PATH,
    crate::push::PUSH_KEY_PATH,
    crate::push::PUSH_SUBSCRIBE_PATH,
    crate::push::PUSH_UNSUBSCRIBE_PATH,
    "/api/control/pair",
    CONTROL_PAIRED_PATH,
    CONTROL_DEVICES_PATH,
    CONTROL_REVOKE_PATH,
    CONTROL_LEVEL_PATH,
    CONTROL_STOP_PATH,
    "/api/vaults",
    "/api/vaults/add",
    "/api/vaults/remove",
    "/api/vaults/select",
    "/api/vaults/update",
    "/auth/exchange",
];

/// Is `path` a plain route below `/api/`: one that the guard will ask a session for?
fn plain_api_path(path: &str) -> bool {
    path.len() > "/api/".len()
        && path.starts_with("/api/")
        && !path.ends_with('/')
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'.'))
        && path
            .split('/')
            .skip(1)
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// Is `origin` exactly `https://` + a host name (labels of lower-case letters, digits and `-`, at least
/// two of them, none empty or starting or ending with `-`, the last one not all digits) + an optional port?
fn plain_https_origin(origin: &str) -> bool {
    let Some(rest) = origin.strip_prefix("https://") else {
        return false;
    };
    let (host, port) = match rest.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (rest, None),
    };
    let port_ok = port.is_none_or(|p| {
        (1..=5).contains(&p.len())
            && p.bytes().all(|b| b.is_ascii_digit())
            && p.parse::<u16>().is_ok_and(|n| n > 0)
    });
    let labels: Vec<&str> = host.split('.').collect();
    port_ok
        && labels.len() >= 2
        && labels.iter().all(|label| {
            !label.is_empty()
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        // A host of digits only is an address, not a name.
        && labels
            .last()
            .is_some_and(|tld| tld.bytes().any(|b| b.is_ascii_lowercase()))
}

impl GuardRules {
    /// The rules of an app.
    ///
    /// The paths are the app's own routes and are checked here, once, when the hub is made: a mistake in
    /// them would open a route to anyone (`hello` needs no session) or hide the limit of another, so it
    /// is a fault of the program that makes the hub and ends it at once, not a thing to be found at run
    /// time.
    ///
    /// # Panics
    ///
    /// When `hello_path` or one of the `coarse_post_paths` is not a plain route below `/api/` (letters,
    /// digits, `/ _ - .`, no empty or dot part, no trailing slash), or when `hello_path` is one of the
    /// routes of the core (`/api/control/pair`, `/api/vaults*`).
    #[must_use]
    pub fn new(
        hello_path: impl Into<String>,
        coarse_post_paths: impl IntoIterator<Item = String>,
    ) -> Self {
        let hello_path = hello_path.into();
        assert!(
            plain_api_path(&hello_path),
            "the path of hello must be a plain route below /api/, not {hello_path:?}: hello needs no session"
        );
        assert!(
            !CORE_PATHS.contains(&hello_path.as_str()),
            "the path of hello is a route of the core: {hello_path:?}"
        );
        let coarse_post_paths: Vec<String> = coarse_post_paths.into_iter().collect();
        for path in &coarse_post_paths {
            assert!(
                plain_api_path(path),
                "a coarse POST path must be a plain route below /api/, not {path:?}"
            );
        }
        Self {
            hello_path,
            coarse_post_paths,
            upload_paths: Vec::new(),
            long_paths: Vec::new(),
            connect_src: None,
            installable: None,
            devices: None,
            tailnet: None,
            device_routes: Vec::new(),
            device_default: Level::Create,
            push: None,
            page_capture: false,
            page_playback: false,
            local_actions: Vec::new(),
            local_off: false,
        }
    }

    /// Something of the app that happens on the machine of the hub: a program is started there, a dialog opens on its
    /// screen, or a path of its disk is taken. `hello` names it, so that the page offers it only where it does something,
    /// and a hub that offers none (`without_local_actions`) refuses its routes, whatever the page shows. This is the one
    /// list of such routes: name each one here. A route of the core below `/api/` may be among them (`/api/vaults/add`
    /// takes a path).
    ///
    /// # Panics
    ///
    /// When `name` is not lower-case letters, digits and `_` (starting with a letter, at most 32) or is named twice;
    /// when `paths` is empty, or one of them is not a plain route below `/api/` that needs a session, or belongs to
    /// another action already.
    #[must_use]
    pub fn with_local_action(
        mut self,
        name: &str,
        paths: impl IntoIterator<Item = String>,
    ) -> Self {
        assert!(
            (1..=32).contains(&name.len())
                && name.starts_with(|c: char| c.is_ascii_lowercase())
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'),
            "a local action is a short lower-case word, not {name:?}"
        );
        assert!(
            self.local_actions.iter().all(|a| a.name != name),
            "a local action is named once: {name:?}"
        );
        let paths: Vec<String> = paths.into_iter().collect();
        assert!(!paths.is_empty(), "a local action has a route: {name:?}");
        for path in &paths {
            assert!(
                plain_api_path(path) && matches!(classify(path, &self), Class::Api),
                "a local action is a route below /api/ that needs a session, not {path:?}"
            );
            assert!(
                self.local_action_of(path).is_none(),
                "a route belongs to one local action: {path:?}"
            );
        }
        self.local_actions.push(LocalAction {
            name: name.to_owned(),
            paths,
        });
        self
    }

    /// Nobody sits at the machine of this hub (a server, a container): `hello` names no local action, and each of
    /// their routes answers `403 local_action_off`, for every caller and method, before the route runs. It does not
    /// matter whether it is called before or after `with_local_action`.
    #[must_use]
    pub fn without_local_actions(mut self) -> Self {
        self.local_off = true;
        self
    }

    /// The local actions this hub offers, as `hello` names them; `None` for an app that named none.
    #[must_use]
    pub fn local_actions(&self) -> Option<Vec<&str>> {
        if self.local_actions.is_empty() {
            return None;
        }
        let offered = self.local_actions.iter().filter(|_| !self.local_off);
        Some(offered.map(|a| a.name.as_str()).collect())
    }

    /// The local action the route `path` belongs to, whether this hub offers it or not. For a test of the app that
    /// holds its list against its routes.
    #[must_use]
    pub fn local_action_of(&self, path: &str) -> Option<&str> {
        self.local_actions
            .iter()
            .find(|a| a.paths.iter().any(|p| p == path))
            .map(|a| a.name.as_str())
    }

    /// Let paired devices subscribe to Web Push of this hub (`src/push.rs`): adds `/api/push/key`,
    /// `/api/push/subscribe` and `/api/push/unsubscribe`, released for devices at the level `read` and for nobody
    /// else (a session of the PC gets `403 device_required` there). The app keeps a clone of `push` to tell devices
    /// what happened (`Push::notify`). A revoked device's subscription goes with it.
    ///
    /// # Panics
    ///
    /// When the app keeps no devices (`with_devices` first), or when it is called twice.
    #[must_use]
    pub fn with_push(mut self, push: std::sync::Arc<crate::push::Push>) -> Self {
        assert!(self.devices.is_some(), "with_push needs with_devices first");
        assert!(self.push.is_none(), "with_push is called once");
        self.push = Some(push);
        for path in [
            crate::push::PUSH_KEY_PATH,
            crate::push::PUSH_SUBSCRIBE_PATH,
            crate::push::PUSH_UNSUBSCRIBE_PATH,
        ] {
            self.device_routes.push((path.to_owned(), Level::Read));
        }
        self
    }

    /// The push of the hub, if the app has one.
    #[must_use]
    pub fn push(&self) -> Option<&std::sync::Arc<crate::push::Push>> {
        self.push.as_ref()
    }

    /// Release one route of the app for paired devices with the level it needs. A session of a
    /// device reaches only the routes released this way; every other route below `/api/` (the core's `/api/vaults*`
    /// among them) answers it `403 not_for_devices`, whatever the method, before the route runs. Without a call, a
    /// device reaches nothing: fail closed. A device below the level gets `403 level_too_low`. A route of
    /// [`Level::Trigger`] also needs, for each request, the confirmation of the device (`x-device-confirm`, see
    /// `devices::confirm_message`); without it, or with a wrong or spent one, `403 confirm_required`. The route still
    /// cuts its answer by class for a device (`Caller`).
    ///
    /// # Panics
    ///
    /// When `path` is not a plain route below `/api/`, or is `hello` or a route of the core, or is released twice.
    #[must_use]
    pub fn with_device_route(mut self, path: impl Into<String>, level: Level) -> Self {
        let path = path.into();
        assert!(
            plain_api_path(&path),
            "a device route must be a plain route below /api/, not {path:?}"
        );
        assert!(
            path != self.hello_path && !CORE_PATHS.contains(&path.as_str()),
            "a device route must be a route of the app, not {path:?}"
        );
        assert!(
            self.device_level(&path).is_none(),
            "a device route is released once: {path:?}"
        );
        self.device_routes.push((path, level));
        self
    }

    /// The level a device needs for `path`; `None`: the route is not released for devices.
    #[must_use]
    pub fn device_level(&self, path: &str) -> Option<Level> {
        if path == LOGOUT_PATH {
            return Some(Level::Read);
        }
        self.device_routes
            .iter()
            .find(|(p, _)| p == path)
            .map(|(_, l)| *l)
    }

    /// The level a newly paired device gets (the kit's default is [`Level::Create`]).
    ///
    /// # Panics
    ///
    /// For [`Level::Trigger`]: triggering is granted on the PC, one device at a time, never by default.
    #[must_use]
    pub fn with_device_default_level(mut self, level: Level) -> Self {
        assert!(
            level < Level::Trigger,
            "trigger is never the default level of a device"
        );
        self.device_default = level;
        self
    }

    /// The level a newly paired device gets.
    #[must_use]
    pub fn device_default_level(&self) -> Level {
        self.device_default
    }

    /// Let a phone reach the hub through Tailscale Serve (`tailscale serve` forwards
    /// `https://<name>` to the loopback port of the hub; the hub still binds loopback only).
    /// The guard then also takes the `Host` `name` and the `Origin` `https://<name>`, exactly, and holds a
    /// request with that host to what a device may: no session of a pairing code (`/auth/exchange` is refused),
    /// no route of the control secret, and every route below `/api/` only with a session of a paired device.
    /// Pairing a device (`/auth/device/*`) is what this host is for. Needs `with_devices`.
    ///
    /// `name` may carry a port (`pc.example.ts.net:8443`) when Serve forwards another HTTPS port than 443 to this
    /// hub, so that two hubs of one machine each have one (`appkit_core::authn::tailnet_name_ok`).
    ///
    /// # Panics
    ///
    /// When `name` is not a plain host name (lower-case labels of letters, digits and `-`, at least two, the last
    /// not all digits; no scheme) with an optional port other than 443, or when the app keeps no devices.
    #[must_use]
    pub fn with_tailnet_name(mut self, name: impl Into<String>) -> Self {
        let name = name.into();
        assert!(
            appkit_core::authn::tailnet_name_ok(&name),
            "the tailnet name must be a plain host name like pc.example.ts.net (or pc.example.ts.net:8443), not {name:?}"
        );
        assert!(
            self.devices.is_some(),
            "with_tailnet_name needs with_devices first: only devices come through the tailnet"
        );
        self.tailnet = Some(name);
        self
    }

    /// The name of this machine in the tailnet, if the app named one.
    #[must_use]
    pub fn tailnet_name(&self) -> Option<&str> {
        self.tailnet.as_deref()
    }

    /// Let devices pair once with a key of their own (`src/devices.rs`) and keep them in `path` (a file in the
    /// settings of the app, `devices.json`). Adds the routes `/auth/device/pair`, `/auth/device/challenge` and
    /// `/auth/device/session` (no session needed, like `/auth/exchange`, and counted by its limit) and, for the PC with
    /// the control secret, `/api/control/devices` and `/api/control/devices/revoke`.
    #[must_use]
    pub fn with_devices(mut self, path: impl Into<std::path::PathBuf>) -> Self {
        self.devices = Some(path.into());
        self
    }

    /// The file of the devices, if the app keeps them.
    #[must_use]
    pub fn devices_file(&self) -> Option<&std::path::Path> {
        self.devices.as_deref()
    }

    /// Serve a second page that can be installed (a PWA) below `prefix` (`/m`): `/m/` and every file below it are
    /// asked for by the app's `Pages` as `/m/...`, as shells (no credential, `GET` only), with the shell's headers.
    /// Their policy also says `manifest-src 'self'; worker-src 'self'` and allows the Trusted Types policy
    /// `worker_policy` next to Svelte's: the page needs it to register its service worker under
    /// `require-trusted-types-for 'script'`, and should let it turn exactly one string, the worker's address, into a
    /// script URL. The policy of every other path stays as it is.
    ///
    /// # Panics
    ///
    /// When `prefix` is not one plain part (`/` + lower-case letters, digits, `-`), or is a part of the core
    /// (`/api`, `/assets`, `/auth`), or when `worker_policy` is not a plain name (lower-case letters, digits, `-`,
    /// starting with a letter) or is Svelte's own, `default` or `none`; or when it is called twice.
    #[must_use]
    pub fn with_installable_page(
        mut self,
        prefix: impl Into<String>,
        worker_policy: impl Into<String>,
    ) -> Self {
        let prefix = prefix.into();
        let worker_policy = worker_policy.into();
        assert!(
            plain_prefix(&prefix) && !RESERVED_PREFIXES.contains(&prefix.as_str()),
            "the prefix of an installable page must be one plain path part like /m, not {prefix:?}"
        );
        assert!(
            plain_policy_name(&worker_policy),
            "the worker policy must be a plain name of its own, not {worker_policy:?}"
        );
        assert!(
            self.installable.is_none(),
            "an app has at most one installable page"
        );
        self.installable = Some(Installable {
            prefix,
            worker_policy,
            microphone: false,
            playback: false,
        });
        self
    }

    /// Let the installable page record from the microphone (a voice note): on its paths only, the permissions say
    /// `microphone=(self)` instead of `microphone=()`, and the policy adds `media-src 'self' blob:`, so the page can
    /// play back a recording it made itself before it sends it. The browser still asks the person; every other path
    /// keeps the microphone off.
    ///
    /// # Panics
    ///
    /// When the app has no installable page (`with_installable_page` first).
    #[must_use]
    pub fn with_installable_microphone(mut self) -> Self {
        let page = self
            .installable
            .as_mut()
            .expect("with_installable_microphone needs with_installable_page first");
        page.microphone = true;
        self
    }

    /// Let the installable page play a video or a sound from a `blob:` it made itself: on its paths only, the policy
    /// adds `media-src blob:`, and nothing else changes, the microphone stays off. It is `with_page_playback` for that
    /// page; the one switch does not reach the page of the other. With `with_installable_microphone` as well the
    /// policy is the one of that switch, which allows the blobs already.
    ///
    /// # Panics
    ///
    /// When the app has no installable page (`with_installable_page` first).
    #[must_use]
    pub fn with_installable_playback(mut self) -> Self {
        let page = self
            .installable
            .as_mut()
            .expect("with_installable_playback needs with_installable_page first");
        page.playback = true;
        self
    }

    /// Let the page of the app (`/`, not the installable one) use the camera and the microphone: a photo or a video
    /// taken for an attachment. On the answers of that page only, the permissions say `camera=(self)` and
    /// `microphone=(self)` instead of `camera=()` and `microphone=()`. Nothing else changes: the policy of the page
    /// stays word for word (a live preview is a stream on the element, not an address), the installable page keeps
    /// its own permissions, and an answer of a route of data carries no permissions at all. The browser still asks
    /// the person before it hands out either device. An app that does not call this keeps both off.
    #[must_use]
    pub fn with_page_capture(mut self) -> Self {
        self.page_capture = true;
        self
    }

    /// Let the page of the app (`/`, not the installable one) play a video or a sound from a `blob:` it made itself:
    /// the policy of that page adds `media-src blob:`, and nothing else changes. A file of the app is played by
    /// reading it with the session and handing the bytes to the player; an address of the hub is no source, since a
    /// `<video src>` sends no session and a key in an address would be written into logs. An app that does not call
    /// this plays nothing.
    #[must_use]
    pub fn with_page_playback(mut self) -> Self {
        self.page_playback = true;
        self
    }

    /// May the page at `path` play its own blobs: the app asked for it, for the installable page with
    /// `with_installable_playback`, for its other page with `with_page_playback`?
    fn plays(&self, path: &str) -> bool {
        self.installable_for(path)
            .map_or(self.page_playback, |page| page.playback)
    }

    /// May the answer for `path` allow the camera and the microphone: the app asked for it (`with_page_capture`)
    /// and the path is not on the installable page?
    fn captures(&self, path: &str) -> bool {
        self.page_capture && !self.is_installable(path)
    }

    /// The prefix of the installable page, if the app has one (`/m`).
    #[must_use]
    pub fn installable_prefix(&self) -> Option<&str> {
        self.installable.as_ref().map(|i| i.prefix.as_str())
    }

    /// Is `path` the installable page or a file below it (`/m/`, `/m/sw.js`)? `/m` itself is not: relative
    /// addresses of the page would resolve against `/`.
    #[must_use]
    pub fn is_installable(&self, path: &str) -> bool {
        self.installable.as_ref().is_some_and(|i| {
            path.strip_prefix(i.prefix.as_str())
                .is_some_and(|rest| rest.starts_with('/'))
        })
    }

    /// The installable page, when `path` is on it.
    fn installable_for(&self, path: &str) -> Option<&Installable> {
        if self.is_installable(path) {
            self.installable.as_ref()
        } else {
            None
        }
    }

    /// Let the page fetch from one more address, besides this origin (`connect-src 'self' <origin>`).
    ///
    /// This widens what the page can reach, so it is narrow on purpose: one origin, `https` only, a host
    /// name with a dot (no wildcard, no address, no path, no query, no scheme other than `https`), checked
    /// here when the hub is made. An app that does not call this keeps `connect-src 'self'`.
    ///
    /// # Panics
    ///
    /// When `origin` is not of the form `https://host[:port]` as above.
    #[must_use]
    pub fn with_connect_src(mut self, origin: impl Into<String>) -> Self {
        let origin = origin.into();
        assert!(
            plain_https_origin(&origin),
            "the extra connect-src must be https://host[:port] with a host name, not {origin:?}"
        );
        self.connect_src = Some(origin);
        self
    }

    /// Let the page fetch from a server on this machine instead (`connect-src 'self' http://127.0.0.1:<port>`):
    /// the fake of a test or a demo that stands in for the host of [`GuardRules::with_connect_src`]. For tests and
    /// demos only: it replaces that host, and the app decides when (hub-desktop: a debug build told so by a
    /// variable, never a release build). Loopback by address and plain `http`, so nothing off the machine is
    /// reachable through it; [`GuardRules::with_connect_src`] stays as strict as it is.
    ///
    /// # Panics
    ///
    /// When `port` is 0 (no server listens there).
    #[must_use]
    pub fn with_loopback_connect_src(mut self, port: u16) -> Self {
        assert!(
            port > 0,
            "the loopback connect-src needs the port of a server"
        );
        self.connect_src = Some(format!("http://127.0.0.1:{port}"));
        self
    }

    /// A route that takes a file as it is (see `upload_paths`). It has to read the body as a stream, with
    /// `DefaultBodyLimit::disable()`, and end a transfer that stalls: the guard no longer does.
    ///
    /// # Panics
    ///
    /// When `path` is not a plain route below `/api/`, or is `hello` or a route of the core.
    #[must_use]
    pub fn with_upload_path(mut self, path: impl Into<String>) -> Self {
        let path = path.into();
        assert!(
            plain_api_path(&path),
            "an upload path must be a plain route below /api/, not {path:?}"
        );
        assert!(
            path != self.hello_path && !CORE_PATHS.contains(&path.as_str()),
            "an upload path must be a route of the app, not {path:?}"
        );
        self.upload_paths.push(path);
        self
    }

    /// A GET route that may take up to `limit` instead of `Limits::request_timeout`: one that waits for a scan of the
    /// whole vault (the first snapshot of a large one takes far longer than a question). Everything else the guard asks
    /// of a request is asked as before.
    ///
    /// # Panics
    ///
    /// When `path` is not a plain route below `/api/`, or is `hello` or a route of the core.
    #[must_use]
    pub fn with_long_path(mut self, path: impl Into<String>, limit: std::time::Duration) -> Self {
        let path = path.into();
        assert!(
            plain_api_path(&path),
            "a long path must be a plain route below /api/, not {path:?}"
        );
        assert!(
            path != self.hello_path && !CORE_PATHS.contains(&path.as_str()),
            "a long path must be a route of the app, not {path:?}"
        );
        self.long_paths.retain(|(p, _)| *p != path);
        self.long_paths.push((path, limit));
        self
    }

    /// The time limit of a GET of `path` when it has one of its own (`with_long_path`).
    #[must_use]
    pub fn long_limit(&self, path: &str) -> Option<std::time::Duration> {
        self.long_paths
            .iter()
            .find(|(p, _)| p == path)
            .map(|(_, limit)| *limit)
    }

    /// Is `path` a route that takes a file as it is?
    #[must_use]
    pub fn is_upload(&self, path: &str) -> bool {
        self.upload_paths.iter().any(|p| p == path)
    }

    /// The extra address of `connect-src`, if the app named one.
    #[must_use]
    pub fn connect_src(&self) -> Option<&str> {
        self.connect_src.as_deref()
    }

    /// The path of `hello`.
    #[must_use]
    pub fn hello_path(&self) -> &str {
        &self.hello_path
    }

    fn is_coarse(&self, path: &str) -> bool {
        self.coarse_post_paths.iter().any(|p| p == path)
    }
}

pub fn classify(path: &str, rules: &GuardRules) -> Class {
    match path {
        "/" | "/index.html" => Class::Shell,
        p if p.starts_with("/assets/") => Class::Shell,
        p if rules.is_installable(p) => Class::Shell,
        p if p == rules.hello_path => Class::Hello,
        "/auth/exchange" => Class::Exchange,
        DEVICE_PAIR_PATH | DEVICE_CHALLENGE_PATH | DEVICE_SESSION_PATH
            if rules.devices.is_some() =>
        {
            Class::Exchange
        }
        p if is_request_path(p) && rules.devices.is_some() => Class::Exchange,
        "/api/control/pair"
        | CONTROL_PAIRED_PATH
        | CONTROL_DEVICES_PATH
        | CONTROL_REVOKE_PATH
        | CONTROL_LEVEL_PATH
        | CONTROL_STOP_PATH
        | CONTROL_REQUESTS_PATH
        | CONTROL_APPROVE_PATH
        | CONTROL_DENY_PATH
        | CONTROL_RESUME_PATH => Class::ControlPair,
        p if p.starts_with("/api/") => Class::Api,
        _ => Class::Other,
    }
}

/// Another app opens the installable page: a share target, a link in a mail, a launcher. The browser says
/// `Sec-Fetch-Site: cross-site` then. Only that, only as the page itself (`GET`, a navigation to a document) and only
/// below the installable prefix, gets past the rule of `Sec-Fetch-Site`: the page is static and needs no credential,
/// what it loads afterwards comes from this origin, and every route of data keeps the rule. The desktop page is not
/// opened this way.
fn navigation_into_installable_page(
    rules: &GuardRules,
    parts: &axum::http::request::Parts,
    fetch_site: Option<&str>,
) -> bool {
    let header = |name: &str| parts.headers.get(name).and_then(|v| v.to_str().ok());
    matches!(fetch_site, Some("cross-site" | "same-site"))
        && parts.method == Method::GET
        && rules.is_installable(parts.uri.path())
        && header("sec-fetch-mode") == Some("navigate")
        && header("sec-fetch-dest") == Some("document")
}

pub fn method_allowed(class: Class, method: &Method) -> bool {
    match class {
        Class::Shell | Class::Hello => method == Method::GET,
        Class::Exchange | Class::ControlPair => method == Method::POST,
        Class::Api => method == Method::GET || method == Method::POST,
        // The fallback answers 404 to anything.
        Class::Other => true,
    }
}

pub fn error_body(status: StatusCode, code: &str, message: &str) -> Response {
    let body = json!({ "error": { "code": code, "message": message } });
    (status, axum::Json(body)).into_response()
}

/// A header that must be there at most once and be plain ASCII.
// The one answer to a header that is not is a refusal; there is nothing more to say about it.
#[allow(clippy::result_unit_err)]
pub fn single(headers: &HeaderMap, name: &HeaderName) -> Result<Option<String>, ()> {
    let mut values = headers.get_all(name).iter();
    let Some(first) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(());
    }
    first.to_str().map(|s| Some(s.to_owned())).map_err(|_| ())
}

pub fn bearer(headers: &HeaderMap) -> Option<String> {
    let value = single(headers, &header::AUTHORIZATION).ok()??;
    value.strip_prefix("Bearer ").map(str::to_owned)
}

pub fn is_json_content_type(headers: &HeaderMap) -> bool {
    let Ok(Some(value)) = single(headers, &header::CONTENT_TYPE) else {
        return false;
    };
    let value = value.to_ascii_lowercase();
    let mut parts = value.split(';').map(str::trim);
    if parts.next() != Some("application/json") {
        return false;
    }
    parts.all(|p| p == "charset=utf-8")
}

pub static SEC_FETCH_SITE: HeaderName = HeaderName::from_static("sec-fetch-site");

pub async fn guard<R: Runtime>(
    State(st): State<Arc<Core<R>>>,
    req: Request,
    next: Next,
) -> Response {
    let class = classify(req.uri().path(), &st.guard_rules);
    let page = st.guard_rules.installable_for(req.uri().path()).cloned();
    let capture = st.guard_rules.captures(req.uri().path());
    let playback = st.guard_rules.plays(req.uri().path());
    let mut response = judge(&st, class, req, next).await;
    page_headers(
        &mut response,
        class,
        st.guard_rules.connect_src(),
        page.as_ref().map(|p| p.worker_policy.as_str()),
        page.as_ref().is_some_and(|p| p.microphone),
        capture,
        playback,
    );
    response
}

pub async fn judge<R: Runtime>(st: &Core<R>, class: Class, req: Request, next: Next) -> Response {
    let (parts, body) = req.into_parts();
    let headers = &parts.headers;

    // 1. Host
    let remote = match single(headers, &header::HOST) {
        Ok(Some(host)) if st.policy.host_ok(&host) => st.policy.is_remote(&host),
        Ok(_) => return error_body(StatusCode::FORBIDDEN, "bad_host", "unknown host"),
        Err(()) => return error_body(StatusCode::BAD_REQUEST, "bad_header", "invalid Host header"),
    };
    // `tailscale funnel` puts a hub on the public internet, which is never the way. Serve marks such a request and
    // takes the header away from what a caller brings, so nobody but Funnel sets it.
    if headers.contains_key(FUNNEL_HEADER) {
        return error_body(
            StatusCode::FORBIDDEN,
            "funnel_refused",
            "this hub is not for the public internet",
        );
    }

    let mutation = parts.method != Method::GET;

    // 2. Declared body size
    // (No header at all is fine: a GET, or a chunked body that the body
    // limit of the extractor bounds while it is read.)
    let upload = class == Class::Api && st.guard_rules.is_upload(parts.uri.path());
    let body_limit = match class {
        Class::Exchange | Class::ControlPair => st.limits.small_body_bytes,
        _ if upload => usize::MAX,
        _ => st.limits.max_body_bytes,
    };
    match single(headers, &header::CONTENT_LENGTH) {
        Ok(None) => {}
        Ok(Some(len)) => match len.parse::<usize>() {
            Ok(n) if n <= body_limit => {}
            Ok(_) => {
                let mut r =
                    error_body(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "body too large");
                r.headers_mut()
                    .insert(header::CONNECTION, HeaderValue::from_static("close"));
                return r;
            }
            Err(_) => {
                return error_body(
                    StatusCode::BAD_REQUEST,
                    "bad_header",
                    "invalid Content-Length",
                );
            }
        },
        Err(()) => {
            return error_body(
                StatusCode::BAD_REQUEST,
                "bad_header",
                "invalid Content-Length",
            );
        }
    }

    // 3. Origin and Fetch Metadata
    let origin = match single(headers, &header::ORIGIN) {
        Ok(o) => o,
        Err(()) => {
            return error_body(
                StatusCode::BAD_REQUEST,
                "bad_header",
                "invalid Origin header",
            )
        }
    };
    if origin.as_deref().is_some_and(|o| !st.policy.origin_ok(o)) {
        return error_body(StatusCode::FORBIDDEN, "bad_origin", "unknown origin");
    }
    let fetch_site = match single(headers, &SEC_FETCH_SITE) {
        Ok(v) => v,
        Err(()) => {
            return error_body(
                StatusCode::BAD_REQUEST,
                "bad_header",
                "invalid Sec-Fetch-Site header",
            );
        }
    };
    if !fetch_site_ok(fetch_site.as_deref())
        && !navigation_into_installable_page(&st.guard_rules, &parts, fetch_site.as_deref())
    {
        return error_body(
            StatusCode::FORBIDDEN,
            "bad_fetch_site",
            "cross-site request",
        );
    }

    // 4. Method (after Origin: a foreign origin is told so whatever it tried)
    if !method_allowed(class, &parts.method) {
        return error_body(
            StatusCode::METHOD_NOT_ALLOWED,
            "bad_method",
            "method not allowed",
        );
    }

    // What is not one of our routes ends here, so that a route which is
    // later added to the router outside `/api/` cannot be open by accident.
    if class == Class::Other {
        return error_body(StatusCode::NOT_FOUND, "not_found", "no such route");
    }

    // Through the tailnet only what a device does: pair, prove itself, use its session. The control secret and a
    // session of a pairing code belong to this machine.
    if remote
        && (class == Class::ControlPair
            || (class == Class::Exchange && parts.uri.path() == "/auth/exchange"))
    {
        return error_body(
            StatusCode::FORBIDDEN,
            "not_on_tailnet",
            "this route is for the PC only",
        );
    }

    // Pairing without a code is what a phone asks for: not the PC itself and not a tunnel to its loopback.
    if !remote && is_request_path(parts.uri.path()) {
        return error_body(
            StatusCode::FORBIDDEN,
            "tailnet_only",
            "this route is for a phone through the tailnet",
        );
    }

    // 5. A mutation without an Origin is a program client, never a browser.
    if mutation && origin.is_none() && (fetch_site.is_some() || class == Class::Exchange) {
        return error_body(
            StatusCode::FORBIDDEN,
            "origin_required",
            "an Origin is required",
        );
    }

    // 6. Rate limit for mutations, before any credential. Only the body of `ops` tells a write
    // from a dry run, so the route has a coarse limit here for everything sent to it, and its
    // writes are counted again, strictly, once the handler has read the body.
    if mutation {
        // The phone's questions about a pairing are counted by who asks.
        let allowed = if is_request_path(parts.uri.path()) {
            st.request_limit
                .allow(crate::pair_routes::sender(&parts.headers).as_deref())
        } else if st.guard_rules.is_coarse(parts.uri.path()) {
            st.ops_limit.allow()
        } else {
            st.post_limit.allow()
        };
        if !allowed {
            return too_many();
        }
    }

    // 7. The credential the route needs, and who it is (a route below `/api/` reads the `Caller`).
    let mut caller = None;
    let mut confirm_for = None;
    let mut token_for_end: Option<String> = None;
    match class {
        Class::Shell | Class::Hello | Class::Exchange | Class::Other => {}
        Class::ControlPair => {
            let ok = bearer(headers)
                .and_then(|t| Secret::from_hex(&t, TOKEN_BYTES))
                .is_some_and(|t| t.matches(&st.control));
            if !ok {
                return error_body(
                    StatusCode::UNAUTHORIZED,
                    "unauthorized",
                    "credential required",
                );
            }
            // A local program asks for a pairing code: a page is on its way (see `presence`).
            // Not when it asks the hub to end.
            if parts.uri.path() != CONTROL_STOP_PATH
                && let Some(here) = parts.extensions.get::<Arc<crate::presence::Here>>()
            {
                here.presence().expect_somebody();
            }
        }
        Class::Api => {
            let token = bearer(headers);
            let ok = token.as_deref().is_some_and(|t| st.sessions.check(t));
            if !ok {
                return error_body(StatusCode::UNAUTHORIZED, "unauthorized", "session required");
            }
            // Before all that depends on the caller: nobody is at the machine of this hub, for none of them.
            if st.guard_rules.local_off
                && st.guard_rules.local_action_of(parts.uri.path()).is_some()
            {
                return error_body(
                    StatusCode::FORBIDDEN,
                    "local_action_off",
                    "this hub does nothing on the machine it runs on",
                );
            }
            let device = token.as_deref().and_then(|t| st.sessions.device_of(t));
            token_for_end.clone_from(&token);
            if remote && device.is_none() {
                return error_body(
                    StatusCode::FORBIDDEN,
                    "device_required",
                    "through the tailnet only a paired device has a session",
                );
            }
            if let Some(id) = device.as_deref() {
                // A device reaches only what the app released for devices: fail closed.
                let Some(needed) = st.guard_rules.device_level(parts.uri.path()) else {
                    return error_body(
                        StatusCode::FORBIDDEN,
                        "not_for_devices",
                        "this route is not released for devices",
                    );
                };
                // At the level the device has now (the PC may have lowered it since the session began).
                let has = st.devices.as_ref().and_then(|d| d.level_of(id));
                let Some(has) = has else {
                    return error_body(
                        StatusCode::UNAUTHORIZED,
                        "unauthorized",
                        "session required",
                    );
                };
                if has < needed {
                    return error_body(
                        StatusCode::FORBIDDEN,
                        "level_too_low",
                        "this device may not do this; the PC can raise its level",
                    );
                }
                if needed == Level::Trigger {
                    confirm_for = Some(id.to_owned());
                }
            }
            caller = Some(match device {
                Some(id) => Caller::Device(id),
                None => Caller::Pc,
            });
        }
    }

    // 8. A mutation carries JSON
    // (A file is what it is. A form cannot post here all the same: the route needs the bearer token.)
    if mutation && !upload && !is_json_content_type(headers) {
        return error_body(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "bad_content_type",
            "application/json required",
        );
    }

    // 9. A trigger of a device carries the confirmation of this very request, made on the device.
    let body = match confirm_for {
        Some(device) => match confirmed(st, &parts, &device, body).await {
            Ok(body) => body,
            Err(Unconfirmed::TooLarge) => {
                return error_body(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "body too large");
            }
            Err(Unconfirmed::No) => {
                return error_body(
                    StatusCode::FORBIDDEN,
                    "confirm_required",
                    "confirm this on the device",
                );
            }
        },
        None => body,
    };

    let mut parts = parts;
    if let Some(caller) = caller {
        // A session was accepted: on this connection somebody is here (see `presence`).
        if let Some(here) = parts.extensions.get::<Arc<crate::presence::Here>>() {
            match &caller {
                Caller::Device(id) => here.arrive_as_device(id),
                Caller::Pc => here.arrive(),
            }
        }
        parts.extensions.insert(caller);
        if let Some(token) = token_for_end {
            parts.extensions.insert(SessionEnd {
                sessions: Arc::clone(&st.sessions),
                token: token.clone(),
            });
        }
    }
    // A route the app named may take longer (a read that waits for the scan of a large vault); only a GET of it.
    let long = (class == Class::Api && parts.method == Method::GET)
        .then(|| st.guard_rules.long_limit(parts.uri.path()))
        .flatten();
    let limit = long.unwrap_or(st.limits.request_timeout);
    let req = Request::from_parts(parts, body);
    if upload {
        return next.run(req).await;
    }
    match tokio::time::timeout(limit, next.run(req)).await {
        Ok(response) => response,
        Err(_) => error_body(
            StatusCode::REQUEST_TIMEOUT,
            "timeout",
            "the request took too long",
        ),
    }
}

/// Why a trigger is not let through.
enum Unconfirmed {
    /// No confirmation, or one that does not hold for this request.
    No,
    /// The body is over the limit.
    TooLarge,
}

/// Read the body of a trigger (bounded like any body) and check the confirmation header against it; the body is given
/// back for the route.
async fn confirmed<R: Runtime>(
    st: &Core<R>,
    parts: &axum::http::request::Parts,
    device: &str,
    body: Body,
) -> Result<Body, Unconfirmed> {
    use sha2::Digest;
    let refuse = || Unconfirmed::No;
    let header = HeaderName::from_static(CONFIRM_HEADER);
    let Ok(Some(value)) = single(&parts.headers, &header) else {
        return Err(refuse());
    };
    let Some((challenge, signature)) = value.split_once('.') else {
        return Err(refuse());
    };
    let Ok(bytes) = axum::body::to_bytes(body, st.limits.max_body_bytes).await else {
        return Err(Unconfirmed::TooLarge);
    };
    let origin = parts
        .headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let path = parts
        .uri
        .path_and_query()
        .map_or_else(|| parts.uri.path().to_owned(), |p| p.as_str().to_owned());
    let digest: String = sha2::Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let ok = st.devices.as_ref().is_some_and(|d| {
        d.confirm(device, challenge, signature, |c| {
            crate::devices::confirm_message(
                origin,
                device,
                c,
                parts.method.as_str(),
                &path,
                &digest,
            )
        })
    });
    if ok {
        Ok(Body::from(bytes))
    } else {
        Err(refuse())
    }
}

pub fn too_many() -> Response {
    error_body(
        StatusCode::TOO_MANY_REQUESTS,
        "rate_limited",
        "too many requests",
    )
}

/// What the installable page plays when it may record (`with_installable_microphone`): its own recording.
const RECORDED_MEDIA: &str = "'self' blob:";

/// What a page plays when it may (`with_page_playback`, `with_installable_playback`): what it read itself.
const OWN_BLOBS: &str = "blob:";

/// The policy of the page: this origin only, plus the one address an app named for `connect-src`.
#[cfg(test)]
fn shell_policy(connect_src: Option<&str>) -> HeaderValue {
    page_policy(connect_src, None, None)
}

/// The policy of a page; with `worker_policy` the one of the installable page (`with_installable_page`): the same,
/// plus its manifest, its service worker from this origin and the one more Trusted Types policy it names; with
/// `media` also that `media-src` (`RECORDED_MEDIA`, `OWN_BLOBS`); without it the page plays nothing.
fn page_policy(
    connect_src: Option<&str>,
    worker_policy: Option<&str>,
    media: Option<&'static str>,
) -> HeaderValue {
    let connect = match connect_src {
        Some(origin) => format!("'self' {origin}"),
        None => "'self'".to_owned(),
    };
    let (install, trusted) = match worker_policy {
        Some(name) => (
            " manifest-src 'self'; worker-src 'self';",
            format!("svelte-trusted-html {name}"),
        ),
        None => ("", "svelte-trusted-html".to_owned()),
    };
    let media = media.map_or_else(String::new, |sources| format!(" media-src {sources};"));
    // Nothing is allowed that the page does not name. Scripts and styles come from this origin only (no
    // inline), and a sink that takes a string as HTML or script (`innerHTML`, `eval`) is refused unless the
    // one policy of the page made it: Svelte's own, which wraps nothing a task's text could reach (the body
    // is drawn as elements). An image is of this origin, or a `blob:` the page made itself from an answer it read with
    // its session (an image route needs one, which an `<img src>` does not send); a `data:` image is not allowed.
    let policy = format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; \
         img-src 'self' blob:; connect-src {connect};{install}{media} base-uri 'none'; \
         object-src 'none'; frame-ancestors 'none'; form-action 'none'; \
         require-trusted-types-for 'script'; trusted-types {trusted}"
    );
    // The origin and the policy name were checked when the rules were made (plain ASCII), so this cannot fail;
    // the fallback is the strictest policy.
    HeaderValue::from_str(&policy)
        .unwrap_or_else(|_| HeaderValue::from_static("default-src 'none'"))
}

/// The policy of an answer that is no document: nothing runs in it, nothing embeds it.
const NON_DOCUMENT_POLICY: &str = "default-src 'none'; frame-ancestors 'none'; sandbox";

pub fn set_security_headers(response: &mut Response, class: Class, connect_src: Option<&str>) {
    set_page_headers(response, class, connect_src, None, false);
}

/// The headers of every answer; `worker_policy` is set for a path of the installable page only, and `microphone`
/// only there, when the app let that page record (`with_installable_microphone`).
pub fn set_page_headers(
    response: &mut Response,
    class: Class,
    connect_src: Option<&str>,
    worker_policy: Option<&str>,
    microphone: bool,
) {
    page_headers(
        response,
        class,
        connect_src,
        worker_policy,
        microphone,
        false,
        false,
    );
}

/// `set_page_headers`, and the page of the app (never the installable one, which has a `worker_policy`) may use the
/// camera and the microphone with `capture` (`GuardRules::with_page_capture`: the permissions, the policy of the page
/// is the same either way), and either page may play its own blobs with `playback` (`GuardRules::plays` says which of
/// them: the policy, the permissions are the same either way).
fn page_headers(
    response: &mut Response,
    class: Class,
    connect_src: Option<&str>,
    worker_policy: Option<&str>,
    microphone: bool,
    capture: bool,
    playback: bool,
) {
    let microphone = microphone && worker_policy.is_some();
    let capture = capture && worker_policy.is_none();
    let media = if microphone {
        Some(RECORDED_MEDIA)
    } else if playback {
        Some(OWN_BLOBS)
    } else {
        None
    };
    // An error on the path of the page (a wrong method, a missing asset) is no document: it keeps the opener and
    // permissions policy of the page but gets the policy of an answer that runs nothing.
    let document = response.status().is_success();
    let h = response.headers_mut();
    h.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    if class == Class::Shell {
        // Nothing is allowed that the page does not name. Scripts and styles
        // come from this origin only (no inline), and a sink that takes a
        // string as HTML or script (`innerHTML`, `eval`) is refused unless
        // the one policy of the page made it: Svelte's own, which wraps
        // nothing a task's text could reach (the body is drawn as elements).
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            if document {
                page_policy(connect_src, worker_policy, media)
            } else {
                HeaderValue::from_static(NON_DOCUMENT_POLICY)
            },
        );
        h.insert(
            HeaderName::from_static("cross-origin-opener-policy"),
            HeaderValue::from_static("same-origin"),
        );
        h.insert(
            HeaderName::from_static("permissions-policy"),
            HeaderValue::from_static(if capture {
                "camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), \
                 clipboard-read=(), clipboard-write=(self)"
            } else if microphone {
                "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), \
                 clipboard-read=(), clipboard-write=(self)"
            } else {
                "camera=(), microphone=(), geolocation=(), payment=(), usb=(), \
                 clipboard-read=(), clipboard-write=(self)"
            }),
        );
    } else {
        // An answer that is no document (JSON, a stream, an error, a 404): if a browser opens or embeds it
        // directly, nothing may run in it.
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(NON_DOCUMENT_POLICY),
        );
    }
}

#[cfg(test)]
mod tests {
    use crate::*;

    fn connect_of(policy: &HeaderValue) -> String {
        let text = policy.to_str().unwrap();
        text.split(';')
            .map(str::trim)
            .find_map(|d| d.strip_prefix("connect-src "))
            .unwrap()
            .to_owned()
    }

    #[test]
    fn the_page_connects_to_this_origin_only_unless_the_app_names_one_more() {
        assert_eq!(connect_of(&super::shell_policy(None)), "'self'");
        assert_eq!(
            connect_of(&super::shell_policy(Some("https://api.github.com"))),
            "'self' https://api.github.com"
        );
        // Everything else of the policy is the same either way.
        let plain = super::shell_policy(None);
        let wide = super::shell_policy(Some("https://api.github.com"));
        assert_eq!(
            plain.to_str().unwrap().replace("connect-src 'self'", ""),
            wide.to_str()
                .unwrap()
                .replace("connect-src 'self' https://api.github.com", "")
        );
        assert_eq!(rules().connect_src(), None);
        assert_eq!(
            rules()
                .with_connect_src("https://api.github.com")
                .connect_src(),
            Some("https://api.github.com")
        );
    }

    #[test]
    fn only_a_plain_https_host_may_be_named_for_connect_src() {
        for good in [
            "https://api.github.com",
            "https://example.org:8443",
            "https://a-b.c1.example.io",
        ] {
            assert!(super::plain_https_origin(good), "{good}");
        }
        for bad in [
            "",
            "https://",
            "http://api.github.com",
            "https://*.github.com",
            "*",
            "https://api.github.com/",
            "https://api.github.com/x",
            "https://api.github.com?x=1",
            "https://api.github.com#x",
            "https://user@api.github.com",
            "https://api.github.com:0",
            "https://api.github.com:65536",
            "https://api.github.com:",
            "https://api.github.com:80a",
            "https://localhost",
            "https://127.0.0.1",
            "https://1.2.3.4:443",
            "https://[::1]",
            "https://API.github.com",
            "https://api..github.com",
            "https://-api.github.com",
            "https://api.github.com;",
            "https://api.github.com 'unsafe-eval'",
            "https://api.github.com\r\nX: y",
            "data:",
            "'self'",
        ] {
            assert!(!super::plain_https_origin(bad), "{bad:?}");
            assert!(
                std::panic::catch_unwind(|| rules().with_connect_src(bad)).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_loopback_server_may_stand_in_for_the_one_host_and_nothing_else() {
        assert_eq!(
            rules()
                .with_connect_src("https://api.github.com")
                .with_loopback_connect_src(4711)
                .connect_src(),
            Some("http://127.0.0.1:4711")
        );
        let policy = super::shell_policy(Some("http://127.0.0.1:4711"));
        assert!(
            policy
                .to_str()
                .unwrap()
                .contains("connect-src 'self' http://127.0.0.1:4711;"),
            "{policy:?}"
        );
        assert!(std::panic::catch_unwind(|| rules().with_loopback_connect_src(0)).is_err());
    }

    #[test]
    fn an_installable_page_takes_one_plain_prefix_and_one_plain_policy_name() {
        let r = rules().with_installable_page("/m", "tasks-mobile-worker");
        assert_eq!(r.installable_prefix(), Some("/m"));
        for yes in ["/m/", "/m/index.html", "/m/sw.js", "/m/assets/a.js"] {
            assert!(r.is_installable(yes), "{yes}");
            assert!(matches!(classify(yes, &r), Class::Shell), "{yes}");
        }
        for no in ["/m", "/mx/", "/x/m/", "/", "/api/m/"] {
            assert!(!r.is_installable(no), "{no}");
        }
        assert_eq!(
            r.installable_for("/m/sw.js")
                .map(|i| i.worker_policy.as_str()),
            Some("tasks-mobile-worker")
        );
        assert!(r.installable_for("/").is_none());
        // Without the option nothing is installable.
        assert!(!rules().is_installable("/m/"));
        assert!(matches!(classify("/m/", &rules()), Class::Other));

        for bad in [
            "m",
            "/",
            "/M",
            "/m/",
            "/m/x",
            "/a b",
            "/api",
            "/assets",
            "/auth",
            "/-m",
            "/m;",
            "/0123456789012345678901234567890123",
        ] {
            assert!(
                std::panic::catch_unwind(|| rules().with_installable_page(bad, "w")).is_err(),
                "{bad:?}"
            );
        }
        for bad in [
            "",
            "svelte-trusted-html",
            "default",
            "none",
            "Worker",
            "1w",
            "w x",
            "w;",
            "'none'",
            "w*",
        ] {
            assert!(
                std::panic::catch_unwind(|| rules().with_installable_page("/m", bad)).is_err(),
                "{bad:?}"
            );
        }
        assert!(std::panic::catch_unwind(|| rules()
            .with_installable_page("/m", "w")
            .with_installable_page("/n", "v"))
        .is_err());
    }

    #[test]
    fn an_image_is_of_this_origin_or_a_blob_of_the_page_and_never_data() {
        let policy = super::shell_policy(None);
        let img = policy
            .to_str()
            .unwrap()
            .split(';')
            .map(str::trim)
            .find_map(|d| d.strip_prefix("img-src "))
            .unwrap()
            .to_owned();
        assert_eq!(img, "'self' blob:");
    }

    #[test]
    fn the_installable_policy_adds_three_words_and_nothing_else() {
        let plain = super::page_policy(None, None, None);
        let page = super::page_policy(None, Some("w1"), None);
        assert_eq!(
            page.to_str()
                .unwrap()
                .replace(" manifest-src 'self'; worker-src 'self';", "")
                .replace("svelte-trusted-html w1", "svelte-trusted-html"),
            plain.to_str().unwrap()
        );
        assert_eq!(plain, super::shell_policy(None));
    }

    #[test]
    fn a_recording_installable_page_adds_media_from_blobs_and_only_there() {
        let page = super::page_policy(None, Some("w1"), None);
        let media = super::page_policy(None, Some("w1"), Some(super::RECORDED_MEDIA));
        assert_eq!(
            media
                .to_str()
                .unwrap()
                .replace(" media-src 'self' blob:;", ""),
            page.to_str().unwrap()
        );
        assert!(media.to_str().unwrap().contains("media-src 'self' blob:;"));
        // Without the installable page there is nothing to record on: the shell keeps no media.
        let shell = |microphone| {
            let mut response = axum::response::Response::new(axum::body::Body::empty());
            super::set_page_headers(&mut response, Class::Shell, None, None, microphone);
            response.headers()["content-security-policy"].clone()
        };
        assert_eq!(shell(true), shell(false));
    }

    #[test]
    fn page_playback_adds_the_blobs_of_the_page_and_nothing_else() {
        let headers = |worker_policy, microphone, playback| {
            let mut response = axum::response::Response::new(axum::body::Body::empty());
            super::page_headers(
                &mut response,
                Class::Shell,
                None,
                worker_policy,
                microphone,
                false,
                playback,
            );
            response.headers().clone()
        };
        let csp =
            |h: &axum::http::HeaderMap| h["content-security-policy"].to_str().unwrap().to_owned();
        for page in [None, Some("w1")] {
            let (off, on) = (headers(page, false, false), headers(page, false, true));
            assert!(!csp(&off).contains("media-src"));
            assert!(csp(&on).contains(" media-src blob:;"));
            assert_eq!(csp(&on).replace(" media-src blob:;", ""), csp(&off));
            for (name, value) in &off {
                if name != "content-security-policy" {
                    assert_eq!(on.get(name), Some(value), "{name}");
                }
            }
            assert_eq!(on.len(), off.len());
        }
        // A page that records plays its blobs by that switch already.
        assert_eq!(
            headers(Some("w1"), true, true),
            headers(Some("w1"), true, false)
        );
    }

    #[test]
    fn each_playback_switch_reaches_its_own_page_only() {
        let plain = || rules().with_installable_page("/m", "w1");
        let plays = |r: &GuardRules| (r.plays("/"), r.plays("/m/"), r.plays("/m/sw.js"));
        assert_eq!(plays(&plain()), (false, false, false));
        assert_eq!(plays(&plain().with_page_playback()), (true, false, false));
        let phone = plain().with_installable_playback();
        assert_eq!(plays(&phone), (false, true, true));
        assert!(!phone.captures("/") && !phone.captures("/m/"));
        assert!(!phone.installable_for("/m/").unwrap().microphone);
    }

    #[test]
    #[should_panic(expected = "with_installable_page first")]
    fn playback_on_the_installable_page_needs_one() {
        let _ = rules().with_installable_playback();
    }

    fn permissions_of(worker_policy: Option<&str>, microphone: bool) -> String {
        let mut response = axum::response::Response::new(axum::body::Body::empty());
        super::set_page_headers(&mut response, Class::Shell, None, worker_policy, microphone);
        response.headers()["permissions-policy"]
            .to_str()
            .unwrap()
            .to_owned()
    }

    #[test]
    fn the_microphone_is_off_unless_the_installable_page_was_let_record() {
        assert!(permissions_of(None, false).contains("microphone=()"));
        assert!(permissions_of(Some("w1"), false).contains("microphone=()"));
        assert!(permissions_of(None, true).contains("microphone=()"));
        let on = permissions_of(Some("w1"), true);
        assert!(on.contains("microphone=(self)"));
        assert!(on.contains("camera=()"));
    }

    fn headers_of(worker_policy: Option<&str>, capture: bool) -> axum::http::HeaderMap {
        let mut response = axum::response::Response::new(axum::body::Body::empty());
        super::page_headers(
            &mut response,
            Class::Shell,
            None,
            worker_policy,
            false,
            capture,
            false,
        );
        response.headers().clone()
    }

    #[test]
    fn page_capture_changes_camera_and_microphone_of_the_page_and_nothing_else() {
        let off = headers_of(None, false);
        let on = headers_of(None, true);
        let perms =
            |h: &axum::http::HeaderMap| h["permissions-policy"].to_str().unwrap().to_owned();
        assert_eq!(
            perms(&off),
            "camera=(), microphone=(), geolocation=(), payment=(), usb=(), \
             clipboard-read=(), clipboard-write=(self)",
            "without the switch the permissions stay byte for byte"
        );
        assert_eq!(
            perms(&on),
            perms(&off)
                .replace("camera=()", "camera=(self)")
                .replace("microphone=()", "microphone=(self)")
        );
        for (name, value) in &off {
            if name != "permissions-policy" {
                assert_eq!(on.get(name), Some(value), "{name}");
            }
        }
        assert_eq!(on.len(), off.len());
        // The installable page is not the page of the app: the switch does not reach it.
        assert_eq!(headers_of(Some("w1"), true), headers_of(Some("w1"), false));
    }

    #[test]
    fn page_capture_reaches_the_page_only() {
        let plain = rules().with_installable_page("/m", "w1");
        assert!(!plain.captures("/"));
        let on = plain.with_page_capture();
        assert!(on.captures("/") && on.captures("/assets/app.js"));
        assert!(!on.captures("/m/") && !on.captures("/m/sw.js"));
        // An answer of another class carries no permissions, switch or not.
        let mut response = axum::response::Response::new(axum::body::Body::empty());
        super::page_headers(&mut response, Class::Api, None, None, false, true, true);
        assert!(response.headers().get("permissions-policy").is_none());
    }

    #[test]
    #[should_panic(expected = "with_installable_page first")]
    fn the_microphone_needs_an_installable_page() {
        let _ = rules().with_installable_microphone();
    }

    fn rules() -> GuardRules {
        GuardRules::new(
            "/api/rules/hello",
            [
                "/api/rules/apply".to_owned(),
                "/api/rules/preview".to_owned(),
            ],
        )
    }

    #[test]
    fn a_local_action_is_named_once_with_routes_that_need_a_session() {
        let made = |name: &str, paths: &[&str]| {
            let paths: Vec<String> = paths.iter().map(|p| (*p).to_owned()).collect();
            let name = name.to_owned();
            std::panic::catch_unwind(move || rules().with_local_action(&name, paths)).is_ok()
        };
        assert!(made("folder_dialog", &["/api/x/pick", "/api/vaults/add"]));
        for name in ["", "Editor", "1st", "a-b", "a b", &"a".repeat(33)] {
            assert!(!made(name, &["/api/x/open"]), "{name:?}");
        }
        assert!(!made("editor", &[]), "no route");
        // Of a route the guard would not ask a session for, it could not promise the refusal.
        for path in [
            "/x",
            "/api/x/",
            "/auth/exchange",
            CONTROL_STOP_PATH,
            "/api/rules/hello",
        ] {
            assert!(!made("editor", &[path]), "{path:?}");
        }
        let one = || rules().with_local_action("editor", ["/api/x/open".to_owned()]);
        for (name, path) in [("editor", "/api/x/other"), ("shell", "/api/x/open")] {
            let again =
                std::panic::catch_unwind(|| one().with_local_action(name, [path.to_owned()]));
            assert!(again.is_err(), "{name} {path}");
        }
        // The list stays readable when it is off, for the test of an app; what the hub offers is empty.
        let off = rules()
            .without_local_actions()
            .with_local_action("editor", ["/api/x/open".to_owned()]);
        assert_eq!(off.local_action_of("/api/x/open"), Some("editor"));
        assert_eq!(off.local_action_of("/api/x/other"), None);
        assert_eq!(off.local_actions(), Some(Vec::new()));
        assert_eq!(one().local_actions(), Some(vec!["editor"]));
        assert_eq!(rules().local_actions(), None);
    }

    #[test]
    fn only_the_hello_of_the_rules_is_open() {
        let r = rules();
        assert!(matches!(classify("/api/rules/hello", &r), Class::Hello));
        // The hello of another app is one more route that needs a session.
        assert!(matches!(classify("/api/tasks/hello", &r), Class::Api));
    }

    #[test]
    fn what_an_app_names_cannot_open_a_route_outside_api_or_take_one_of_the_core() {
        // The paths an app names are checked when the rules are made: each of these would open a route to
        // anyone (hello needs no session) or shadow a route of the core.
        let bad_hello = [
            "/hello",
            "/",
            "/index.html",
            "/api/",
            "/api",
            "/api/x/",
            "/api//x",
            "/api/../x",
            "/api/x?y=1",
            "/api/x y",
            "/api/control/pair",
            CONTROL_PAIRED_PATH,
            "/api/vaults",
            "/api/vaults/add",
            "/api/vaults/remove",
            "/api/vaults/select",
            "/api/vaults/update",
            "/auth/exchange",
        ];
        for path in bad_hello {
            let made = std::panic::catch_unwind(|| GuardRules::new(path, []));
            assert!(made.is_err(), "hello at {path:?} was accepted");
        }
        for path in ["/ops", "/api/ops/", "/api/../ops", "/assets/x"] {
            let made =
                std::panic::catch_unwind(|| GuardRules::new("/api/ok/hello", [path.to_owned()]));
            assert!(made.is_err(), "coarse path {path:?} was accepted");
        }
        // What the classes make of the paths outside /api/ does not depend on the rules.
        let r = rules();
        assert!(matches!(classify("/ops", &r), Class::Other));
        assert!(matches!(classify("/auth/exchange", &r), Class::Exchange));
        assert!(matches!(
            classify(CONTROL_STOP_PATH, &r),
            Class::ControlPair
        ));
        assert!(matches!(
            classify("/api/control/pair", &r),
            Class::ControlPair
        ));
        assert!(matches!(classify("/assets/app.js", &r), Class::Shell));
    }

    #[test]
    fn plain_routes_below_api_are_accepted() {
        let r = GuardRules::new(
            "/api/my-app_2/hello.v1",
            ["/api/my-app_2/plan_for".to_owned()],
        );
        assert_eq!(r.hello_path(), "/api/my-app_2/hello.v1");
        assert!(r.is_coarse("/api/my-app_2/plan_for"));
    }

    #[test]
    fn an_upload_path_is_a_route_the_app_named() {
        let rules = GuardRules::new("/api/x/hello", Vec::new()).with_upload_path("/api/x/upload");
        assert!(rules.is_upload("/api/x/upload"));
        assert!(!rules.is_upload("/api/x/upload/"));
        assert!(!rules.is_upload("/api/x/other"));
        assert!(!GuardRules::new("/api/x/hello", Vec::new()).is_upload("/api/x/upload"));
    }

    #[test]
    fn a_tailnet_name_may_carry_a_port_but_not_443() {
        let rules = |name: &str| {
            let name = name.to_owned();
            std::panic::catch_unwind(move || {
                GuardRules::new("/api/x/hello", Vec::new())
                    .with_devices("devices.json")
                    .with_tailnet_name(name)
            })
        };
        assert_eq!(
            rules("pc.example.ts.net:8443").unwrap().tailnet_name(),
            Some("pc.example.ts.net:8443")
        );
        assert!(rules("pc.example.ts.net").is_ok());
        for bad in [
            "pc.example.ts.net:443",
            "pc.example.ts.net:0",
            "https://pc.example.ts.net",
        ] {
            assert!(rules(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    #[should_panic(expected = "route of the app")]
    fn the_pairing_route_is_no_upload_path() {
        let _ = GuardRules::new("/api/x/hello", Vec::new()).with_upload_path("/api/control/pair");
    }

    #[test]
    #[should_panic(expected = "plain route")]
    fn an_upload_path_is_below_the_api() {
        let _ = GuardRules::new("/api/x/hello", Vec::new()).with_upload_path("/up");
    }

    #[test]
    fn the_coarse_limit_is_for_the_listed_paths_only() {
        let r = rules();
        assert!(r.is_coarse("/api/rules/apply"));
        assert!(r.is_coarse("/api/rules/preview"));
        assert!(!r.is_coarse("/api/rules/other"));
        assert!(!r.is_coarse("/api/rules/apply/"));
    }
}
