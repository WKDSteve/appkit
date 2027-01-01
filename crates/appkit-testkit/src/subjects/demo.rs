//! A second app, built on `appkit-hub` alone: it has its own identity, its own namespace and its own
//! routes, and it knows nothing of `tasks-hub`. That the matrix passes for it is the proof that the
//! guard, the pairing and the limits do not depend on the app.

use std::sync::Arc;

use appkit_core::identity::AppIdentity;
use appkit_hub::{
    serve, BoxFuture, Caller, Core, DataClass, GuardRules, HubStatus, Level, Page, Pages,
    RunningServer, Runtime, ServeParts,
};
use axum::routing::{get, post};
use axum::{Extension, Router};

use crate::subject::{StartConfig, Subject};

/// The names of the second app. Another config folder, another `Run` value, another port, another
/// namespace than the tasks hub: nothing here is shared.
pub const IDENTITY: AppIdentity = AppIdentity {
    app: "demo-desktop",
    binary: "demo-hub",
    env_prefix: "DEMO_DESKTOP",
    title: "Demo",
    default_port: 17617,
    route_ns: "demo",
};

/// What the hub of the app keeps for its vault: nothing but the status `hello` reports.
struct DemoRuntime {
    status: HubStatus,
}

impl Runtime for DemoRuntime {
    type Target = ();

    fn status(&self) -> &HubStatus {
        &self.status
    }

    fn stop(&self) {}
}

/// No page: the placeholder of the core is served.
struct NoPages;

impl Pages for NoPages {
    fn page(&self, _request_path: &str) -> Option<Page> {
        None
    }

    fn has_index(&self) -> bool {
        false
    }
}

/// The areas of `classified`: one of each kind a class can be.
pub const CLASSIFIED: [(&str, Option<&str>); 4] = [
    ("open-area", Some("public")),
    ("own-area", Some("internal")),
    ("secret-area", Some("private")),
    ("nobody-said-area", None),
];

/// The routes of the app: two reads and one write, under `/api/demo/`; `classified`, a list of areas cut by the class
/// of each for the caller (what an app does for a device); `pc-only`, a read no device is given.
fn routes(_core: &Arc<Core<DemoRuntime>>) -> Router<Arc<Core<DemoRuntime>>> {
    Router::new()
        .route(&IDENTITY.route("items"), get(|| async { "[]" }))
        .route(&IDENTITY.route("item"), get(|| async { "{}" }))
        .route(&IDENTITY.route("ops"), post(|| async { "{}" }))
        .route(
            &IDENTITY.route("classified"),
            get(|Extension(caller): Extension<Caller>| async move {
                let shown: Vec<&str> = CLASSIFIED
                    .iter()
                    .filter(|(_, class)| caller.may_see(DataClass::parse(*class)))
                    .map(|(name, _)| *name)
                    .collect();
                axum::Json(shown)
            }),
        )
        .route(&IDENTITY.route("pc-only"), get(|| async { "{}" }))
        // Two reads that take their time (`SLOW`): `DemoLong` lets the first take longer than a request may.
        .route(&IDENTITY.route("slow"), get(slow))
        .route(&IDENTITY.route("slow-too"), get(slow))
        // An event stream: one event, then it stays open until the session of the request ends.
        .route(
            &IDENTITY.route("stream"),
            get(
                |Extension(end): Extension<appkit_hub::guard::SessionEnd>| async move {
                    let (tx, rx) = tokio::sync::mpsc::channel(4);
                    tokio::spawn(async move {
                        let _ = tx.send(axum::body::Bytes::from("data: hello\n\n")).await;
                        end.ended().await;
                        // The sender is dropped here: the stream ends.
                    });
                    appkit_hub::streams::sse_response(rx)
                },
            ),
        )
        .route(&IDENTITY.route("status"), post(|| async { "{}" }))
        // A trigger answers with the body it was given, so a test sees what reached the route.
        .route(
            &IDENTITY.route("run"),
            post(|body: String| async move { body }),
        )
}

/// How long the reads `slow` and `slow-too` take.
pub const SLOW: std::time::Duration = std::time::Duration::from_millis(800);

async fn slow() -> &'static str {
    tokio::time::sleep(SLOW).await;
    "{}"
}

/// The hub of the second app, with no engine and no page.
pub struct Demo;

/// The same hub, whose read `slow` may take up to `LONG_LIMIT` (`GuardRules::with_long_path`); `slow-too` may not.
pub struct DemoLong;

/// The limit of `slow` in `DemoLong`.
pub const LONG_LIMIT: std::time::Duration = std::time::Duration::from_secs(20);

/// The same hub, whose page may also fetch from one other `https` host (`GuardRules::with_connect_src`).
pub struct DemoWide;

/// The same hub with a desktop page and an installable page under `/m` (`GuardRules::with_installable_page`).
pub struct DemoInstallable;

/// The same, whose installable page may record from the microphone (`GuardRules::with_installable_microphone`).
pub struct DemoInstallableRecording;

/// The same as `DemoInstallable`, whose installable page may play its own blobs
/// (`GuardRules::with_installable_playback`).
pub struct DemoInstallablePlaying;

/// The same as `DemoInstallableRecording`, whose desktop page may also use the camera and the microphone
/// (`GuardRules::with_page_capture`).
pub struct DemoCapturing;

/// The same as `DemoInstallable`, whose desktop page may play its own blobs (`GuardRules::with_page_playback`).
pub struct DemoPlaying;

/// The same app on a machine nobody sits at: its local actions (`run`, and a vault by its path) are named and off
/// (`GuardRules::without_local_actions`).
pub struct DemoServer;

/// The prefix and the worker policy `DemoInstallable` names.
pub const INSTALLABLE_PREFIX: &str = "/m";
pub const INSTALLABLE_WORKER_POLICY: &str = "demo-worker";

/// A desktop page at `/` and an installable one at `/m/`, with its worker and manifest.
struct TwoPages;

impl Pages for TwoPages {
    fn page(&self, request_path: &str) -> Option<Page> {
        let (bytes, content_type): (&'static [u8], &'static str) = match request_path {
            "/" | "/index.html" => (
                b"<!doctype html><title>desk</title>",
                "text/html; charset=utf-8",
            ),
            "/m/" => (
                b"<!doctype html><title>phone</title>",
                "text/html; charset=utf-8",
            ),
            "/m/sw.js" => (
                b"self.addEventListener('fetch', () => {});",
                "text/javascript; charset=utf-8",
            ),
            "/m/manifest.webmanifest" => (b"{}", "application/manifest+json"),
            _ => return None,
        };
        Some(Page {
            bytes: axum::body::Bytes::from_static(bytes),
            content_type,
        })
    }

    fn has_index(&self) -> bool {
        true
    }

    fn encoded(&self, request_path: &str, encoding: &str) -> Option<axum::body::Bytes> {
        // The worker has a compressed version (any bytes: the hub sends them as they are).
        match (request_path, encoding) {
            ("/m/sw.js", "gzip") => Some(axum::body::Bytes::from_static(b"gzip-of-sw")),
            _ => None,
        }
    }
}

/// The host `DemoWide` names.
pub const WIDE_ORIGIN: &str = "https://api.example.org";

/// The name of the machine in the tailnet of `DemoDevices` (`GuardRules::with_tailnet_name`).
pub const TAILNET_NAME: &str = "pc.example.ts.net";

fn rules() -> GuardRules {
    GuardRules::new(IDENTITY.route("hello"), [IDENTITY.route("ops")])
}

fn start_with(
    cfg: StartConfig,
    guard_rules: GuardRules,
) -> BoxFuture<'static, std::io::Result<RunningServer>> {
    start_with_pages(cfg, guard_rules, Arc::new(NoPages))
}

fn start_with_pages(
    cfg: StartConfig,
    guard_rules: GuardRules,
    ui: Arc<dyn Pages>,
) -> BoxFuture<'static, std::io::Result<RunningServer>> {
    Box::pin(async move {
        serve(
            ServeParts {
                addr: cfg.addr,
                limits: cfg.limits,
                clock: cfg.clock,
                pairing_ttl: cfg.pairing_ttl,
                control_secret: cfg.control_secret,
                instance: cfg.instance,
                app: IDENTITY.app,
                version: "0.0.0",
                build_id: None,
                guard_rules,
                ui,
                runtime: DemoRuntime { status: cfg.status },
                build: Arc::new(|()| DemoRuntime {
                    status: HubStatus {
                        engine_ready: false,
                        problem: None,
                        capabilities: Vec::new(),
                    },
                }),
                vaults: None,
            },
            routes,
        )
        .await
    })
}

impl Subject for Demo {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with(cfg, rules())
    }

    fn has_stream(&self) -> bool {
        true
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}

impl Subject for DemoLong {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with(
            cfg,
            rules().with_long_path(IDENTITY.route("slow"), LONG_LIMIT),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}

impl Subject for DemoWide {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with(cfg, rules().with_connect_src(WIDE_ORIGIN))
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}

/// The hub with an installable page and paired devices (`GuardRules::with_devices`), reached also through the
/// tailnet as [`TAILNET_NAME`], its list of devices in a folder of
/// its own that is removed when the value is dropped.
pub struct DemoDevices {
    dir: appkit_scratch::Scratch,
    push: Arc<appkit_hub::push::Push>,
    sent: Arc<SentPushes>,
    capture: bool,
}

/// The push requests a hub made, kept instead of sent (a stand-in for the push services).
#[derive(Default)]
pub struct SentPushes {
    requests: std::sync::Mutex<Vec<appkit_hub::push::PushRequest>>,
}

impl SentPushes {
    /// What was sent so far.
    #[must_use]
    pub fn taken(&self) -> Vec<appkit_hub::push::PushRequest> {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

impl appkit_hub::push::PushTransport for SentPushes {
    fn send(&self, request: appkit_hub::push::PushRequest) -> BoxFuture<'_, Option<u16>> {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(request);
        Box::pin(async { Some(201) })
    }
}

impl DemoDevices {
    /// A new folder for the list of devices and the push of the hub (a scratch folder, removed when the value is
    /// dropped, also after a failed test).
    ///
    /// # Panics
    ///
    /// When the folder cannot be written.
    #[must_use]
    pub fn new() -> Self {
        let dir = appkit_scratch::Scratch::new("testkit-devices");
        let sent = Arc::new(SentPushes::default());
        let push = Arc::new(
            appkit_hub::push::Push::open(&dir, sent.clone()).expect("the push of the demo hub"),
        );
        Self {
            dir,
            push,
            sent,
            capture: false,
        }
    }

    /// The same, whose page may use the camera and the microphone (`GuardRules::with_page_capture`), on the PC and
    /// through the tailnet alike.
    ///
    /// # Panics
    ///
    /// When the folder cannot be written.
    #[must_use]
    pub fn capturing() -> Self {
        Self {
            capture: true,
            ..Self::new()
        }
    }

    /// The push of the hub: a test tells devices with it (`Push::notify`).
    #[must_use]
    pub fn push(&self) -> &Arc<appkit_hub::push::Push> {
        &self.push
    }

    /// The push requests the hub made.
    #[must_use]
    pub fn sent(&self) -> &SentPushes {
        &self.sent
    }

    /// The file the hub keeps its devices in.
    #[must_use]
    pub fn file(&self) -> std::path::PathBuf {
        self.dir.join("devices.json")
    }
}

impl Default for DemoDevices {
    fn default() -> Self {
        Self::new()
    }
}

impl Subject for DemoDevices {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        let rules = rules()
            .with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY)
            .with_devices(self.file());
        let rules = if self.capture {
            rules.with_page_capture()
        } else {
            rules
        };
        start_with_pages(
            cfg,
            rules
                .with_tailnet_name(TAILNET_NAME)
                .with_device_route(IDENTITY.route("items"), Level::Read)
                .with_device_route(IDENTITY.route("item"), Level::Read)
                .with_device_route(IDENTITY.route("ops"), Level::Create)
                .with_device_route(IDENTITY.route("classified"), Level::Read)
                .with_device_route(IDENTITY.route("status"), Level::Change)
                .with_device_route(IDENTITY.route("run"), Level::Trigger)
                .with_push(Arc::clone(&self.push)),
            Arc::new(TwoPages),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }

    fn page_may_capture(&self) -> bool {
        self.capture
    }

    fn tailnet_name(&self) -> Option<&'static str> {
        Some(TAILNET_NAME)
    }
}

/// The page of `DemoEmbedded`: `page/` of this crate, embedded by its build script as an app embeds its built page.
#[must_use]
pub fn example_page() -> appkit_hub::pages::UiFiles {
    appkit_hub::embedded_pages!()
}

/// `Demo` with a page that is part of the program, for the desktop and for a phone.
pub struct DemoEmbedded;

impl Subject for DemoEmbedded {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with_pages(
            cfg,
            rules().with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY),
            Arc::new(example_page()),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}

impl Subject for DemoInstallable {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with_pages(
            cfg,
            rules().with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY),
            Arc::new(TwoPages),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}

impl Subject for DemoServer {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with(
            cfg,
            rules()
                .with_local_action("run", [IDENTITY.route("run")])
                .with_local_action("add_vault", ["/api/vaults/add".to_owned()])
                .without_local_actions(),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}

impl Subject for DemoCapturing {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with_pages(
            cfg,
            rules()
                .with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY)
                .with_installable_microphone()
                .with_page_capture(),
            Arc::new(TwoPages),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }

    fn page_may_capture(&self) -> bool {
        true
    }
}

impl Subject for DemoPlaying {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with_pages(
            cfg,
            rules()
                .with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY)
                .with_page_playback(),
            Arc::new(TwoPages),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }

    fn page_may_play(&self) -> bool {
        true
    }
}

impl Subject for DemoInstallablePlaying {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with_pages(
            cfg,
            rules()
                .with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY)
                .with_installable_playback(),
            Arc::new(TwoPages),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }

    fn installable_may_play(&self) -> bool {
        true
    }
}

impl Subject for DemoInstallableRecording {
    fn identity(&self) -> &'static AppIdentity {
        &IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        start_with_pages(
            cfg,
            rules()
                .with_installable_page(INSTALLABLE_PREFIX, INSTALLABLE_WORKER_POLICY)
                .with_installable_microphone(),
            Arc::new(TwoPages),
        )
    }

    fn data_routes(&self) -> Vec<&'static str> {
        vec!["items", "item", "ops"]
    }
}
