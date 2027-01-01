# The phone apps of the families

Each app family (testing, tasks, ...) has a phone app of its own. What they all need between the phone and the hub on
the PC is here, once: the way to the data, pairing, the rights of a device, the data classes and push. The rules are
the ruleset `mobile` of the maintainer's rules (`MOB-*`, `MSEC-*`, `AND-*`); this page says how the kit meets them.

## The ways to the data

| Way | What it is | Read | Create, change | Trigger | Push | Offline |
|---|---|---|---|---|---|---|
| Tailscale Serve | `https://<pc>.<tailnet>.ts.net`; `tailscale serve` forwards it to the loopback port of the hub | yes | yes | with a confirmation on the phone | yes | the kept copy |
| SSH tunnel | an SSH client on the phone forwards `127.0.0.1:<port>` to the same port on the PC | yes | yes | with a confirmation on the phone | no (the tunnel is down when the app is) | the kept copy |
| Vault on the phone | a folder cloned with Git on the phone (an export of the app), read by the app | yes | no | no | no | always |
| Folder or repo on the phone (planned) | a folder chosen on the phone, or a GitHub repository the app loads itself, kept in the app's own storage; the app commits and pushes it over the GitHub API | yes, released areas only | yes, through the app's engine | no | no | always |

- The hub stays on loopback in every way: no LAN address, no port forward on the router, no Funnel.
- Tailscale Serve gives a real certificate for the tailnet name, so the phone speaks HTTPS. The name is in public
  Certificate Transparency logs: give the PC a neutral name.
- Two hubs on one PC: one on Serve's 443 (`<pc>.<tailnet>.ts.net`), the other on another HTTPS port
  (`tailscale serve --bg --https=8443 http://127.0.0.1:<its port>`), named with it: `<pc>.<tailnet>.ts.net:8443` as
  its tailnet name, in its pairing link and on the phone. Never `:443` (a browser leaves the default port out).
- The SSH tunnel is plain HTTP to the phone's own loopback, carried by SSH; the SSH client checks the host key. Use the
  hub's own port on both ends: the guard takes `127.0.0.1:<its port>` as the host.
- A cloned vault is read only. The hub is not involved, so the data classes are the clone's: a vault (or an export)
  with private parts is never cloned onto a phone, and the app refuses one that says it holds any.
- Folder or repo on the phone is planned as a way; the kit already has its parts: `appkit-web/github` (the transport over
  `api.github.com`, the only GitHub host that sends CORS headers), `appkit-web/working-copy` (the copy in the Origin
  Private File System, its changes, a pull that never overwrites) and a panel in `appkit-ui`. The phone writes its own
  repository there (`createCommitOnBranch` with the head it read, so only a fast-forward, signed by GitHub); that is no
  trigger, and the hub never pushes anything for the phone. The token is a fine-grained one for that repository only,
  at most 90 days, kept in IndexedDB encrypted with a non-extractable WebCrypto key (an installed page) or sealed by the
  shell ("A secret of the page"), never in a URL or
  `localStorage`, and deleted when the phone disconnects.

## Behind one interface

A phone app is a Tauri app. Its page never speaks to the hub itself:

```
page (Svelte)  --ipcFetch-->  shell (Rust, appkit-mobile)  --HTTPS or tunnel-->  hub (appkit-hub, loopback)
```

- `appkit-mobile` (Rust): `way` (the ways and the pairing link), `link` (pairing, the device login, every request
  with a time limit and a byte limit; the session in memory; only routes of the app), `state` (the kept pairing,
  versioned, written atomically, removed wholly on unpairing), `secret` (see "A secret of the page"), `update` (see "Updating the app").
- `tauri-plugin-appkit` (`mobile-plugin/`, Rust and Kotlin, a Cargo project of its own): the Android side. The device
  keys in the Android Keystore (a login key, and a trigger key that signs only after the biometrics or the screen lock,
  bound by a `CryptoObject`), the QR code of a pairing (ZXing: no network, no analytics, unlike ML Kit; it reads
  dark on light and light on dark alike, since a dark terminal shows the hub's code inverted), the
  folder of a cloned vault (Storage Access Framework, read only, bounded), and UnifiedPush (the endpoint of a distributor
  app, a notice with the words the app gave, never the content of a message). The page reaches none of it: the shell
  calls it from Rust. `Platform::clipboard_text` is what a "paste" button beside "scan" calls (text only, at most
  512 characters, only on the tap, never logged). Screen protection: `ScreenProtection.apply(this)` in the `onCreate` of the app's
  activity, before `super.onCreate`, and `Platform::screen_protection` / `set_screen_protection` behind a switch in the
  app's settings. On unless switched off, also when the choice cannot be read; a change acts at once.
- `appkit-ui/mobile` (TypeScript): `ipcFetch(bridge)` makes a `fetch` out of the bridge to the shell, so the client of
  the app (`HubClient` and what extends it) works unchanged; `Way`, `WAY_ABILITIES` and `nextStep` for what the page
  shows about the connection.
- `appkit-ui/queue` (TypeScript): the queue of writes made offline, each with `if_match`; a conflict keeps the hub's
  current version beside the item and is never sent again; a write whose answer was lost is never sent again by itself.

## A secret of the page

A page that asks `api.github.com` itself (`appkit-web/github`) holds a token while it runs. Where it rests is the
shell's: `appkit-mobile::secret::SecretFile` keeps it sealed with AES-256-GCM, by a key of the Android Keystore that cannot be
exported (`Platform::seal_secret`, `open_secret`, `forget_secret`). The app puts the two together and offers its page
commands of its own; neither crate has one.

```rust
struct Keystore(AppHandle);
impl Sealer for Keystore {
    fn seal(&self, name: &str, plain: &[u8]) -> Result<Vec<u8>, SealError> {
        self.0.state::<Platform<Wry>>().seal_secret(name, plain).map_err(word)
    }
    // open and forget alike
}
fn word(why: Refused) -> SealError {
    if why.0 == "gone" { SealError::Gone } else { SealError::Failed }
}
```

- Three commands, each for one fixed name: keep the token (`save`), give it to the page for its requests (`load`), forget
  it (`forget`, also on unpairing). The page never names the secret or a file.
- `load` answers `None` for a token that cannot be opened any more (restored on another phone, changed file) and has
  removed it then: the page shows its form for the token once, not an error at every start. An error means "not now":
  the token is still there.
- Never write the token to a log or into an error, and keep it out of `localStorage`. The file belongs into the private folder
  of the app that its manifest leaves out of backups.
- Tests and a desktop preview use `SoftwareSealer` (feature `software-signer`).

Not checked on a phone yet: that a token kept there is read back after the app and the phone were started anew.

## A write without the hub

A phone that cannot reach its hub can leave a write as a file in a repository both can reach (the mirror repository of
the app). The kit has what both sides must agree on; fetching and pushing the repository, and carrying the write out, are
the app's.

- **The phone** makes the file with `appkit_mobile::wish::wish`: `inbox/<device>/<id>.json` (`appkit-wish/1`), with the id
  the queue gave the write, what the page would have sent, and the time, signed with the login key of the phone. At most
  64 KiB. The file is always a new one; "it is there already" means it was sent before.
- **The hub** checks it with `DeviceStore::wish(path, bytes, now)`: the device it names is paired now, the signature is
  that device's, the file lies at its own place and is at most 30 days old. The answer has the level the device has
  now. Whether the write may be done is asked as for a request of that device (level, area, `if_match`).
- **Once only**: the hub keeps the ids it has carried out for at least 30 days, in its own settings and not in the
  repository, and writes what came of each to `results/<device>/<id>.json`.
- **The page** shows it as `sent` (`appkit-ui/queue`, `SendOutcome` `sent`), not as done; `answered(id, ...)` takes the
  result: done, a conflict with the hub's current version, or refused.

## Data classes, fail closed

The hub cuts, never the phone:

- A route reaches a device only when the app released it: `GuardRules::with_device_route(path, level)`. Every other route
  below `/api/` answers a device `403 not_for_devices` before it runs, the core's choice of vault among them. An app
  that releases nothing gives a device nothing.
- A released route reads who asks (`Caller::Pc` or `Caller::Device(id)`, set by the guard) and gives a device only data
  of the classes `public` and `internal` (`DataClass`, `Caller::may_see`). An area without a class, or with one the
  code does not know, is `unclassified` and stays on the PC like `private`. What is made of several things has the
  highest class of them (`classes::highest`).
- The phone keeps only what the hub sent it (`appkit-mobile::cache`), so its copy holds no private data either; a
  device the hub does not take any more forgets its copy.
- A vault cloned on the phone has no hub in front of it. The phone reads only an export the engine wrote in its export
  form (the data classes asked, private and unclassified left out); a raw vault, or an export that does not say its
  classes were asked, is refused. Never clone a vault with private parts onto a phone.
- The planned way "folder or repo on the phone" takes a raw vault, but releases before it loads: an area not released
  `public`/`internal` (by the paired hub, else an `areas.json`, else one by one in the app) is never fetched or
  written to the phone, not only hidden; without a release nothing is loaded. A repository that is private as a whole
  (a company vault) is refused.

## Rights of a device

Each device has a level, which the hub checks on every request:

| Level | May |
|---|---|
| `read` | read what is released for devices |
| `create` | also create (a new entry, an answer); the default of a new device |
| `change` | also change (a status, a field) |
| `trigger` | also start something on the PC, each time confirmed on the phone |

- The app names the level of each route it releases: `GuardRules::with_device_route(path, Level::Read)`. A device below
  it gets `403 level_too_low`. An app may raise the default of a new device to `change`
  (`with_device_default_level`); `trigger` is never a default.
- The PC sets the level of a device (`/api/control/devices/level` with the control secret, the command line below);
  an open session follows at once.
- A trigger carries the confirmation of that very request: a second key of the phone, kept behind its biometrics or
  its lock (Android Keystore with user authentication), signs the method, the path with its query and the
  SHA-256 of the body with a fresh challenge of the hub (`x-device-confirm: <challenge>.<signature>`). Without it, with
  a wrong or spent one, or from a phone paired without that key: `403 confirm_required`. The phone shows the prompt
  before it signs; cancelling sends nothing (`appkit-mobile`: `Link::trigger`).
- A page installed on the phone (a PWA, `appkit-ui/device`) has such a key too, made at pairing and non-extractable,
  but not behind the biometrics: it signs only after the person tapped to confirm on the page (`confirmHeader`), which
  keeps a stolen session token from triggering, not a script of the page itself (SECURITY.md). A page paired before
  it had the key pairs again to trigger (`canConfirm` tells it).
- Never from a phone, at any level, because no app releases a route for it: trusting a commit of somebody else
  (`testing ci trust`), pushing, deleting for good, any command of the person's choice. Each app's tests prove that its
  released routes hold none of these.

## Updating the app

A package that is not in a store updates itself from its own release. The kit has the decisions
(`appkit-mobile::update`, no network, no platform), the loading (`appkit-mobile::release`) and the Android side
(`tauri-plugin-appkit`); the page is the app's. Nothing installs by itself: `Platform::install` is called for a tap of
the person, and Android asks again.

- The release holds the package, a record beside it (`android.json`: schema, commit, file name, checksum, size, digest
  of the signing certificate, version code) and a list in the format of `sha256sum` that names both.
- `Offer::read` takes the record and the list as untrusted text; `Offer::against` says whether it is newer. Newer means a
  higher version code. A record without one is "no version number", never 0.
- `Download` counts and hashes the bytes as they come in and stops at the first one too many.
- `Source::look` and `Source::load` fetch them. The requests carry no token, cookie or id. GitHub answers a download with a
  redirect; it is followed only over HTTPS and only to the hosts in `release::HOSTS`, at most three times. The package is
  written beside its place and gets its name when size and checksum fit; dropping the future stops it and removes
  the half file. The reasons (`Failed::word`) tell no way (`offline`) from a release that is not right.
- `Offer::accepts` compares what Android reads from the downloaded file with the installed app: the same application id,
  the same signing key, the version the record named, and newer. Anything else is thrown away with a reason
  (`Refused::word`).

- `Platform::installed` and `Platform::package_at` give the facts of a package. A file is taken only from the private
  folders of the app, so no other app can change it after the check.
- `Platform::may_install` and `Platform::ask_to_install`: the one-time permission "install unknown apps". Say what for before
  the page of the system opens. The app asks for `android.permission.REQUEST_INSTALL_PACKAGES` in its own manifest;
  the plugin does not, since an app from a store must not have it.
- `Platform::install` hands the file to the installer. When an app updates itself, Android ends it; its data stays.

The order in the shell: `look`, `against`, the tap, `load`, `package_at`, `accepts`, `install`. The file is removed when
`accepts` refuses it.

Not checked on a phone yet: the permission page, the question of the installer, and that the data stays.

Android 9 is said to give no signature for a package file in many cases (not tested). `accepts` then refuses the update
with `other_key`: the app stays as it is, nothing wrong is installed, and the person installs the package by hand.

The signing key is what makes a package trustworthy. The checksum comes from the same release, so it finds a broken
download, not a forged one.

## Push

The hub sends Web Push itself (`appkit-hub::push`, RFC 8030, 8291, 8292): no Firebase project, no account at any push
provider.

- The hub makes a VAPID key once and keeps it in its settings folder (`push-key.json`, never in a repository). A device
  subscribes with its public half (`GET /api/push/key`) for kinds of events (`POST /api/push/subscribe` with the
  endpoint, its `p256dh` key, its `auth` secret and the kinds; `POST /api/push/unsubscribe`). Only a device does; a
  session of the PC gets `403 device_required`. Revoking a device forgets its subscription.
- The hub posts only to an `https` endpoint on a public host name: no address, no `localhost`, no name of the local
  network or the tailnet, no other port than 443 (it would otherwise post to whatever a device names).
- A notice carries the kind of event and at most the id of an entry whose class is released for devices
  (`Push::notify(kind, Some((id, class)), urgent)`): `{"kind":"ci_red","id":"lib.nvim"}` or `{"kind":"ci_red","id":null}`.
  The phone fetches the rest over its paired way. The text is encrypted for the device (aes128gcm), but the
  push service is somebody else's server all the same.
- Where the endpoint comes from: a browser's `PushManager` in an installed page (Android Chrome; iOS only for a page on
  the home screen), or, for a Tauri app on Android (whose WebView has no Web Push), a UnifiedPush distributor app on the
  phone (for example Sunup, which uses Mozilla's push service, or ntfy). Both speak this format. Without either, there is
  no push, and the app says so once.
- `Push::changes()` moves when a device subscribed or was forgotten. An app that tells only what is new (it remembers what
  it saw at the last look) looks once then: otherwise its first look is the one of the next change, and what that change
  brings passes for old.
- An app turns on the sending with the feature `push-net` of `appkit-hub` and `GuardRules::with_push`.

## On the PC: the command line

An app's hub offers (with `appkit-hub::phone`):

```
<program> phone pair [--tailnet <pc>.<tailnet>.ts.net]   a one-time pairing link and its QR code (60 s)
                  [--valid=<1-5>]                        minutes instead, for carrying the link over by hand
<program> phone list                                     the paired devices: id, name, level, confirmation key
<program> phone level <id> read|create|change|trigger    set the level of a device
<program> phone revoke <id>                              forget a device; its sessions end at once
```

Without `--tailnet` the link names the loopback port, for a phone behind an SSH tunnel.

The QR code is shown twice (`appkit-hub::phone`): in the terminal, black on white by escape sequences whatever the
theme (`qr_terminal`; a pipe or a file gets the plain half blocks), and as a picture on a page of its own
(`show_qr`: `pair-qr.html` in the settings folder of the app, for the person only, opened with the program the system
shows a page with). The picture is the one to scan when the terminal's font leaves gaps between the lines. The page
runs no script and loads nothing, hides the code when it is over, and the command removes the file then (`forget_qr`);
it is the one file the hub ever opens, by its fixed name (`browser::open_own_page`). `present_pairing` is both together for
a `phone pair` command: it opens the window only when its output is a terminal, waits until the code is over and
removes the page. `present_pairing_until_paired` ends as soon as a phone paired with the code and names it
(`Paired: <name>`); it asks the hub once a second (`POST /api/control/paired`, control secret).

## Pairing

The PC shows a pairing link, as a QR code or as text:

```
https://<pc>.<tailnet>.ts.net/#appkit-pair=1&app=<namespace>&code=<32 hex digits>
http://127.0.0.1:<port>/#appkit-pair=1&app=<namespace>&code=<32 hex digits>
```

The code is good once, for 60 s (a command may ask for up to 5 minutes, see `--valid`), and stands in the fragment (no server sees it). The phone checks that the hub there is
of its app (`hello`), sends its public key (and the public key that confirms triggers) with the code, and keeps the
device id and the id of the hub. Both `hello` and every challenge name the protocol between phone app and hub: `"protocol":
{"version": n, "oldest": m}` (`appkit_hub::access::PHONE_PROTOCOL`, `PHONE_PROTOCOL_OLDEST`). An app older than `oldest`
gets `LinkError::AppTooOld` and shows "update needed"; a hub older than the app's `PROTOCOL_OLDEST_HUB` gives
`HubTooOld`. Either is found before a key is sent or anything is signed. A hub that names no protocol speaks version 1. The keys are the platform's (Android Keystore) and never leave the phone. Every start
of the app signs a challenge of the hub; a hub that names another id gets no signature.

## Pairing without a code

For a phone that cannot scan the PC's screen. It asks, the PC decides:

1. The person taps "ask for pairing" on the phone (it knows the tailnet name). The phone commits to its name, keys and a
   random value (`POST /auth/device/request {commit}` → `{request, hub, r_hub}`), then shows them
   (`…/request/reveal`). Both sides compute a six-digit number (`appkit_core::pair_compare`; the examples are
   `ui-kit/src/pair-compare.golden.json`), and the phone shows it.
2. On the PC the page or `<program> phone pending` lists the request with its name and time, without the number. The
   person types the number the phone shows (`phone::approve_request`); three wrong ones close the request. After the
   right one the PC says plainly "Accepted: <number>", after a wrong one "Not accepted".
3. The phone asks `…/request/status {request}` until the answer is there; the first question after an approval adds the
   device. It keeps the pairing only once its person has answered "Did your PC accept this number?" with yes,
   and replaces an earlier pairing only then.

If the person at the phone says no although the request was approved, the device is in the list on the PC all the same
and is revoked there.

The three routes answer through the tailnet name only (not on the PC's loopback, not through an SSH tunnel), need an
`Origin` and a JSON body, and are counted apart from the other POSTs. At most three requests wait, one per sender (the
address Serve names; a new one takes the place of its open one), five minutes each, in memory only. A sender whose
requests were denied three times in ten minutes gets none for ten; the PC can lift that, and pairing by code is not
touched. A request that came through Funnel is refused like every other.

What is left: a device of the own tailnet that can also pass itself off as the hub to the phone has to hit the number
the phone shows with a request of its own. Per pairing attempt that is at most about 8 in 100,000 (three open requests
plus 15 new ones a minute over five minutes); `ALL_ASKS` (`pair_requests.rs`) is the figure to turn.

## Losing a phone

1. On the PC: revoke the device (the list of devices of the app's hub); its sessions end at once.
2. In the Tailscale admin console: remove the phone from the tailnet.
3. What was on the phone: the kept copy of data classes released for phones only, no secret that opens anything
   without the phone's lock.
