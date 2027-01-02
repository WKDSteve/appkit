# Security of the hub

`appkit-hub` is the local web server of an app: it runs on your own machine, and anything on the
machine, and any web page you open in a browser, can try to talk to it. This page says what the
hub does about that, and what it does not. It holds for every app built on it; what an app adds
(its routes, its data) is described by the app.

`<ns>` below is the namespace of the app's routes and `<app>` its name (both from its
`AppIdentity`). The tests named here are in `crates/appkit-testkit/src/security.rs`. They are
written once and run for every app (`security_matrix!`): this repository runs them for `Demo`, a
minimal app, and every app runs them for its own hub.

## What a request has to pass

Every request goes through one guard, in this order. A refusal stops there. An app names paths
(`GuardRules`) and chooses the numbers (`Limits`, `pairing_ttl`); it cannot add, remove or reorder a
step. The numbers on this page are the defaults (`Limits::default()`, a pairing code of 60 s); an app
that changes them says so in its own documentation, and the matrix of `appkit-testkit` runs with the
defaults.

| # | Check | Refusal | Why |
|---|---|---|---|
| 1 | `Host` is exactly `127.0.0.1:PORT`, `localhost:PORT` or `[::1]:PORT` (one header, ASCII) | 403 / 400 | DNS rebinding |
| 2 | `Content-Length` is a number and not over the limit (by default 1 MiB, and 1 KiB for the two pairing routes, which take a few bytes) | 413 / 400 | memory |
| 3 | `Origin`, if sent, is exactly one of the three origins; `Sec-Fetch-Site`, if sent, is `same-origin` or `none` | 403 | cross-site requests |
| 4 | the method is one the route knows (no `OPTIONS`, no CORS) | 405 | no cross-origin access at all |
| 5 | a mutation without `Origin` is a program client: it must carry a credential and must not send `Sec-Fetch-Site` | 403 | a browser always sends `Origin` with a POST |
| 6 | a limit of mutations and of pairing attempts in a window | 429 | guessing |
| 7 | the credential the route needs | 401 | see below |
| 8 | a mutation is `application/json` | 415 | no form posts |

A route an app names with `GuardRules::with_upload_path` takes a file as it is: no limit in row 2, no `application/json` in row 8, and no time limit for the request. Everything else is asked as for any route, a session and the origin first. Such a route has to stream the body to disk and end a transfer that stalls.

What happens on the machine of the hub (a program is started, a dialog opens on its screen, a path of its disk is taken) an app names with `GuardRules::with_local_action("editor", [<its routes>])`. A hub nobody sits at calls `without_local_actions()`: each of those routes then answers `403 local_action_off` to every session, whatever the method, before it runs, and `hello` names none, so the page leaves the buttons out. The refusal is the protection; what the page shows is a courtesy.

A GET route an app names with `GuardRules::with_long_path` keeps every check and gets its own time limit in place of `Limits::request_timeout` (30 s): a read that waits for the scan of a whole vault, whose first scan can take minutes. Only that path and only a GET; every other request is ended at the usual limit.

Around that: the hub binds loopback only and refuses any other address; the number of connections
is limited; a client has a few seconds to send its request head; the request line and headers
together are at most 8 KiB.

Every answer carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`Cache-Control: no-store` and `Cross-Origin-Resource-Policy: same-origin`; the page carries a
restrictive `Content-Security-Policy` whose `connect-src` is `'self'`. A file of a page that the app holds compressed ahead of time (`Pages::encoded`, `gzip` or `br`) is sent so, with `Content-Encoding` and `Vary: Accept-Encoding`, only to a request that accepts the encoding; `no-store` stays on it, and nothing is compressed at run time. An app can widen that by exactly one
host with `GuardRules::with_connect_src("https://host")` (today: hub-desktop, `https://api.github.com`, for the
update badge: a read of public release data without token or cookie). The value is checked when the hub is
made and must be `https://` plus a lower-case host name with a dot and an optional port: no wildcard, no
address, no path, no other scheme (a mistake ends the program). The matrix checks that every page's
`connect-src` is `'self'` and at most one such host, and `the_page_may_connect_to` that the named host is the
one in the header. `GuardRules::with_loopback_connect_src(port)` puts `http://127.0.0.1:<port>` in that host's place:
the fake of a test or a demo on the same machine (hub-desktop takes it only in a debug build told so by a variable,
for the demo machine of its test sheets); nothing off the machine is reachable through it.

An app may have one second page that a browser can install (a PWA for a phone), below a prefix of its own:
`GuardRules::with_installable_page("/m", "tasks-mobile-worker")` (today: tasks-desktop, for tasks-mobile). `/m/` and
every path below it are shells: no credential, `GET` only, served by the app's `Pages` by their full path, and a
path the app does not serve is 404 (never the placeholder page). Their policy is the page's plus
`manifest-src 'self'` and `worker-src 'self'`, and `trusted-types` allows one more policy, the named one, next to
Svelte's: registering a service worker is a script-URL sink under `require-trusted-types-for 'script'`, and the page
uses that policy to turn exactly the worker's address into a script URL. Every other path keeps the policy above,
word for word. The prefix is one plain part (`/` + lower-case letters, digits, `-`, not `/api`, `/assets`, `/auth`)
and the name a plain one (not Svelte's, `default` or `none`), checked when the hub is made; a mistake ends the
program. `the_installable_page_has_its_own_policy_and_nothing_more` holds an app to this.

Every page says `microphone=()` in its `Permissions-Policy`. An app may let its installable page, and only that page,
record from the microphone (a voice note): `GuardRules::with_installable_microphone()` (today: tasks-desktop, for
tasks-mobile). Below the prefix the permissions then say `microphone=(self)`, and the policy adds
`media-src 'self' blob:`, so the page can play back the recording it made before it sends it; nothing else differs.
The browser still asks the person, and the desktop page and every other answer keep the microphone off and play
nothing (`the_installable_page_may_record_and_nothing_else`).

Every page says `camera=()` too. An app may let its own page (`/` and its files, never the installable one) use the
camera and the microphone, for a photo or a video the person takes as an attachment: `GuardRules::with_page_capture()`
(today: tasks-desktop). The permissions of that page then say `camera=(self), microphone=(self)`; they are a ceiling,
not a grant: the browser still asks the person before it hands out either device, for this origin, and the person can
take the answer back in the browser. The policy of the page stays word for word (the preview is a stream set on the
element, so no `media-src` is needed), the installable page keeps its own permissions, answers of `hello` and of the
routes of data carry no permissions at all, and an app that does not call the switch keeps both off, byte for byte
(`the_page_may_capture`, with and without the switch). Each subject of the matrix says whether its app sets the switch
(`Subject::page_may_capture`, default `false`), and `security_matrix!` holds the page to exactly that
(`the_page_captures_as_the_subject_says`): an app that sets it by mistake is red.

The same ceiling holds for every host the hub takes (decided 2026-11-18): the loopback names on the PC and, for an app
with `with_tailnet_name`, the shell served through `https://<pc>.<tailnet>.ts.net` to a phone or another device of the
tailnet. The camera and the microphone are not limited to loopback there. What protects them is the browser of each
device: it asks its own person, for that origin, before it hands out the camera or the microphone of that device, and
an answer given on one device is not one of another (the PC's browser asks for `127.0.0.1`, the phone's for the
tailnet name). A device that reaches the shell through the tailnet still needs a session of a paired device for every
route of data. The matrix asks the page through the tailnet name too when the subject names one
(`Subject::tailnet_name`; `DemoDevices::capturing()` and `a_page_that_was_let_capture_may_capture_through_the_tailnet_too`).

A page plays no video and no sound: without a `media-src` in its policy, `default-src 'none'` holds. An app may let its
own page (never the installable one) play what the page read itself: `GuardRules::with_page_playback()`. Its policy then
adds `media-src blob:` and nothing else. An address of the hub stays no source: a `<video src>` sends no session, and a
key in the address would be written into logs and histories. So the page reads the file with its session, like an image,
and hands the bytes to the player. The matrix holds each app to what its subject says (`Subject::page_may_play`, default
`false`; `the_page_plays_as_the_subject_says`).

The installable page has a switch of its own for the same: `GuardRules::with_installable_playback()` adds
`media-src blob:` below its prefix and nothing else, so a phone page plays a video it loaded with its session while its
microphone stays off. Neither switch reaches the other page. The subject says it with `Subject::installable_may_play`
(default `false`), and `the_installable_page_has_its_own_policy_and_nothing_more` holds the page to that.

The installable page is opened by other apps too: a share target, a link in a mail, a launcher. The browser then sends
`Sec-Fetch-Site: cross-site`, which step 3 refuses everywhere else. Below the installable prefix, and only for the page
itself (`GET`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`), that is let through: the page is static and
needs no credential, and what it loads and asks afterwards comes from this origin and passes step 3 as usual. A fetch,
a script or a route of data from elsewhere is still refused, and so is the desktop page
(`another_app_may_open_the_installable_page_and_nothing_else`).

Routes are classified by their raw path. Everything under `/api/` needs a session unless it is on
the short list below, so a route an app adds is closed until it is opened on purpose; a path with
percent escapes or a trailing slash is not the list's path and needs a session too. A path outside
`/api/` that is not the page is answered "not found" by the guard itself.

## Credentials

| Credential | What it is | What it allows |
|---|---|---|
| none | | the page, `GET /api/<ns>/hello` (name, version, instance id, whether the engine is ready, a short problem code; no data, no path) |
| pairing code | 128 bits, one use, 60 s by default | `POST /auth/exchange` for a session token |
| session token | 256 bits, new at every pairing, in the memory of the hub only, a limited number open; it ends when the person signs out (`POST /api/session/logout`), when the hub restarts, and when its device is revoked, and an open event stream of the session ends with it (`SessionEnd` in the request of a route, read next to the closed sender); there is no idle or maximum time (loopback, one user, memory only: decided 2026-11-21) | the routes of the app |
| device key | ECDSA P-256, made by the page with WebCrypto, non-extractable; the hub keeps the public key in `devices.json` | `POST /auth/device/session`: a session for a signed challenge (only an app that calls `with_devices`) |
| control secret | 256 bits, in `control.secret` | `POST /api/control/pair`: mint a pairing code (good for 60 s, on request up to 5 minutes, always once); `/api/control/paired`: whether a device paired with a code, and its name; `/api/control/devices` and `/api/control/devices/revoke`: list and revoke devices; `/api/control/pair-requests`, `…/pair-approve`, `…/pair-deny`, `…/pair-resume`: the pairing a phone asks for without a code ([docs/MOBILE.md](docs/MOBILE.md)); `POST /api/control/stop`: ask the hub to end itself (`<program> stop`). Nothing else. |

Comparisons are constant time and look at every stored entry. Secrets come from the operating
system's random source and never print themselves. The answer for an unknown, a spent and an
expired code is the same.

### How a browser gets a session

1. A program of the app (`<program> open`) reads `hub.json` and `control.secret` from the config
   folder, checks that the program on the port is this hub (same instance id) before it sends the
   secret anywhere, and asks for a pairing code.
2. It prints `http://127.0.0.1:PORT/#pair=<code>`. The code is in the URL *fragment*: a browser
   does not send it to the server or in a `Referer`.
3. The page takes the code out of the fragment, calls `/auth/exchange` and keeps the token in
   memory.

A pairing code is never handed out by an open endpoint. The only way to get one is to be a program
that can read `control.secret`.

### A device that keeps its pairing

A session lives in the memory of the hub and of one page, so a phone that closes the app, or a hub that restarts, would
need a new pairing code each time. An app that calls `GuardRules::with_devices(<settings>/devices.json)` lets a device
pair once instead (`appkit-hub/src/devices.rs`, `appkit-ui/device`):

1. Pairing: the page makes an ECDSA P-256 key pair that WebCrypto keeps non-extractable (a script of the page can sign
   with it, nobody can read or copy it) and sends `POST /auth/device/pair` with the one-time code, a name and the public
   key. The name and the key are checked before the code is spent. The hub writes the device (a random id, the name,
   the public key, when it was paired and last used) to `devices.json` (to a file beside it first, then in place) and
   answers with the id and a first session. The page keeps the id and the key pair in IndexedDB of its origin.
2. Every start: `POST /auth/device/challenge` with the id gives 32 random bytes, good once for 60 s and for that
   device; every id gets one, so the answer does not tell which devices exist. The page signs
   `appkit-device-login/1`, the origin, the id and the challenge, and `POST /auth/device/session` checks the signature
   against the kept key. The origin is the request's, which step 3 has checked: a signature made for a page elsewhere
   opens nothing here. An unknown device, a wrong signature and a spent or old challenge get the same answer.
3. The PC lists and revokes devices with the control secret (`/api/control/devices`, `/api/control/devices/revoke`); a
   revoked device is gone from the file and its open sessions end at once. A session, the phone's own included, cannot
   list or revoke.

All three device routes are classified like `/auth/exchange`: no session, an Origin required, the same limit of
attempts. `devices.json` holds public keys, names and times, no secret; a file that cannot be read stops the start, so
the hub never half forgets whom it trusts. At most 16 devices. The sessions a device opens are tagged with its id, so
that an app can later give each device its own rights.

The file also holds a random id of the hub, made once (a list of an older hub gets one when it is opened, written at
once). The pairing and every challenge name it, and a phone signs nothing for a hub that names another
(`appkit-mobile`): a new hub on the same name or port gets no signature, the phone pairs again.

### A phone through the tailnet or a tunnel

The hub binds loopback only, also for phones. A phone reaches it one of two ways, both ending on the PC
([docs/MOBILE.md](docs/MOBILE.md)):

- **Tailscale Serve** forwards `https://<pc>.<tailnet>.ts.net` to the loopback port. An app that calls
  `GuardRules::with_tailnet_name("<pc>.<tailnet>.ts.net")` (it needs `with_devices`) takes that `Host`, exactly, and the
  origin `https://<pc>.<tailnet>.ts.net`. A request with that host is held to what a device does: the routes of the
  control secret and `/auth/exchange` (a session for a pairing code) are refused (`not_on_tailnet`), and a route below
  `/api/` needs a session of a paired device (`device_required`); a session of a code, made on the PC, does not count
  there. `tailscale funnel` (public) is never the way: a request that carries `Tailscale-Funnel-Request` gets
  `403 funnel_refused` on every route, before any credential. Two hubs of one PC each take a port of Serve: the one on
  443 names `<pc>.<tailnet>.ts.net`, the other `<pc>.<tailnet>.ts.net:<port>` (`tailscale serve --https=<port>`),
  and its `Host` and origin carry that port, exactly; `:443` is no name (a browser leaves the default port out).
- **An SSH tunnel** from an SSH client on the phone to the same loopback port on the PC (`-L <port>:127.0.0.1:<port>`):
  the hub sees a loopback host, as from the PC itself; the SSH client checks the host key of the PC.

A device reaches only the routes the app released for it (`GuardRules::with_device_route`); every other route below
`/api/` answers it `403 not_for_devices` before it runs, whatever the method, the core's `/api/vaults*` among them.
Every route below `/api/` can read who asks (`Caller`, set by the guard) and gives a device only data of the classes
`public` and `internal` (`appkit-core/src/classes.rs`): no class, or one not known, is `unclassified` and stays on the
PC like `private`.

Each device has a level (`read`, `create`, `change`, `trigger`; a new one gets `create`, or the app's default, never
`trigger`). Each released route names the level it needs, and the guard compares it on every request with the level
the device has now, so a level the PC lowers (`/api/control/devices/level`, control secret) holds for an open session
at once (`403 level_too_low`). A route of the level `trigger` also needs, per request, a signature of the device's
second key (paired as `confirm_key`, kept by the phone behind its biometrics or lock) over
`appkit-device-confirm/1`, the origin, the device, a fresh challenge, the method with the path and query, and the
SHA-256 of the body; the guard reads the body (within the body limit), checks it, and hands the same bytes to the route.
Missing, wrong, spent, or from a device without that key: `403 confirm_required`. A session of the PC is no device and
is held to none of this.

A page installed on a phone (`appkit-ui/device`, a PWA) makes its confirmation key at pairing too, non-extractable in
WebCrypto, and signs a trigger only after the person tapped to confirm it on the page (`confirmHeader`). A page has
no key bound to biometrics or the lock: its confirmation keeps a stolen session token from triggering anything and
makes each trigger one deliberate, single-use request for exactly that method, path and body, but it does not prove
a person was there; a script running in the page's origin could sign as well as the page. Where that matters, the
app's native shell (`appkit-mobile`, the key behind the biometrics) is the way. A page paired before it had a
confirmation key cannot trigger (`NoConfirmKey`) until it pairs again.

Web Push (`GuardRules::with_push`, `appkit-hub/src/push.rs`): the VAPID key is made once in the settings folder
(`push-key.json`, readable by the person only; one an older version made is taken back at the next start); a file there that is not a key stops the start rather than make a new one. Only a device subscribes
(`/api/push/*`, level `read`), and only with an endpoint the hub may post to: `https`, a public host name, port 443, no
address, no `localhost` and no name of the local network or the tailnet, at most 1 KiB, so a device cannot point the
hub at the PC or the local network. A notice holds the kind of event and at most the id of an entry of a class released
for devices, encrypted for the device (RFC 8291); the VAPID token names the push service's origin and no person. A
revoked device's subscription is forgotten; one the push service calls gone (404, 410) too.

The phone app's shell (`appkit-mobile`) only builds those two kinds of address (an HTTPS tailnet name, or the phone's
own `127.0.0.1`), follows no redirect, uses no proxy of the system, reads every answer under a time and a byte limit,
keeps the session in memory and sends only routes of its own app.

### A new tab of the page

A place of the page (a view, an open item) can stand in the fragment of the address
(`appkit-ui/route`, `appkit-ui/nav`), so that it opens in a new tab, again after a reload, and from a
copied address. It is in the fragment for the same reason the pairing code is: a browser does not send
it to the hub or in a `Referer`. It does end up in the browser's history, with the name of the item it
names; an app puts into a route only what a new tab needs to find the place (an id, the name of a
view), never the content of an item. The pairing code is never part of a route: `takePairingCode`
with `keepRoute` takes the code out and leaves only the place.

The token is kept per tab. A tab the browser opened itself from a link (its context menu, a middle
click the page did not take) starts without one. Instead of a new pairing code it asks the open tabs
of the page on a `BroadcastChannel` (`appkit-ui/handoff`), and one that has a session answers with its
token; the new tab shares that session (no new session is opened, and the limit of the hub is not
touched by tabs). What limits this:

* A broadcast channel reaches only pages of the same origin (`http://127.0.0.1:PORT`) in the same
  browser profile. A script of that origin owns the session anyway (see below).
* A tab answers only while its event stream is open. The hub is then up and holds the port, so the
  page that asks was served by that hub and not by another program that took the port after the hub
  stopped (see below, another process of the same user).
* The question carries 128 random bits and an answer counts only for it; an answer whose token is not
  printable ASCII of the length of a token is not taken. Without an answer in 400 ms the new tab offers
  to pair the way a first tab does. A later answer to the same question still counts, with the same
  checks (on a busy machine an open tab can take seconds): the tab then takes the session, unless it
  has paired by then.
* A tab that shares a session shares its limits too: the live connections of a session are counted
  across all its tabs.

### The control secret file

`<config>/<app>/control.secret` is the one thing that lets a local program ask for access. It is
protected by the rights of your account:

* Unix: mode `0600`, set when the file is created and again afterwards.
* Windows: the file is created with a protected access list whose only entry gives the current user
  full control (through the security API of the system, no `icacls.exe`). The inherited list of the
  folder is not trusted. If the rights cannot be set, the hub does not start.

`hub.json` (app, port, process id, version, instance id) holds no secret. A program believes it only
when the app is its own and the program on the port answers with the same instance id, so a stale
file, or the file of another app, never makes it send the secret anywhere or stop a process.

### Secrets of an app in the keyring

A password an app keeps for a service of its own (the SMTP account of a hub, the link of a calendar) goes into the
keyring of the system through `appkit-keyring`, never into a settings file: the Credential Manager on Windows (a
generic credential named `appkit/<app>/<account>`, kept on this PC only, it does not roam with a domain profile), the
login keychain on macOS (service `appkit/<app>`). Other systems get the error "not supported"; there is no fallback to
a file.

* A secret is stored, replaced, deleted, and read **for use** only (`Secret::expose_for_use`, to log in with it). It
  never shows itself (`Debug` says `<redacted>`, no `Display`, no `Serialize`) and its memory is wiped on drop. A page
  learns whether a password is set (`is_set`), never the password: no route answers with it.
* An error is one fixed sentence: never the secret, the account (often a user name or an address), the app or a host,
  and no `source`. The store's own error, which may name the entry or carry the bytes of an unreadable secret, is
  dropped (the bytes are wiped).
* `keyring-core` names the service and the account at the level `debug` of the `log` crate. No app of the family
  installs a logger for `log` today; one that does keeps the target `keyring_core` and its stores below `debug`.
* The tests use `MemoryStore`. One test touches the real keyring, and only with `--ignored` and
  `APPKIT_KEYRING_LIVE=1`, with an account of its own that it deletes again; CI never runs it.
* On Windows every program of your account can read a generic credential of your account (macOS asks when a program
  other than the one that stored it reads it). The keyring protects the secret on disk and from other accounts, not
  from a program you run yourself.

### A secret of the page on a phone

A phone app whose page asks `api.github.com` itself keeps the token sealed (`appkit-mobile::secret`,
[docs/MOBILE.md](docs/MOBILE.md)): AES-256-GCM with a key of the Android Keystore that cannot be exported, one key per secret.
On the phone lies the sealed text only, in the private folder of the app, bound to its name; no log and no error holds it.

- **Who may read it:** only the commands the app itself registers for it, each for one fixed name. Neither
  `appkit-mobile` nor the plugin gives the page a command, so an app that adds none has no way to it.
- **What it does not stop:** while the page works with the token, it lies in the memory of the page, and a script of
  the page could ask the same command. What keeps foreign script out is the policy of the page (`script-src 'self'`,
  Trusted Types), and what a stolen token is worth is limited by its rights: one repository, at most 90 days. The key asks for no biometrics,
  so whoever has the unlocked phone and the app has the token's use.
- A copy of the app's files without the phone opens nothing. Forgetting removes the key too, so an older copy of
  the file does not open on the phone either.

### A write left in a repository

A wish (`appkit_core::wish`, [docs/MOBILE.md](docs/MOBILE.md)) comes from a place that proves nothing: whoever has a token
of the repository can put files there, remove them and bring old ones back.

- **Who it is of** says only the signature with the login key of the device, which covers the device, the id, the time
  and the body; with the place checked against the first two, a wish cannot be changed, given to another device or
  brought back under another id. A device that was revoked is refused from then on, also for what it signed before.
- **What the app has to do itself**: ask its rules for the level and the area as for a request, and keep the ids it has
  carried out where the token does not reach (`DeviceStore::wish` cannot know them). Without that a wish that was
  carried out can be brought back for 30 days.
- **What it does not stop:** with the token a wish can be removed before the hub saw it, or a result be forged that the
  phone then shows. The data of the hub are not reached by either.

### A repository of GitHub

`github` lets a person choose a repository as the folder of an app. The token stays where it is:

- **The hub never holds it.** It asks through `gh api`, and `gh` signs the request with the login the person gave it; a
  clone of a private repository gets its login from `gh auth git-credential`, which `git` asks itself. No call prints a
  token, so none can reach an answer, an argument, an address or the log. What `gh` and `git` say on stderr becomes one
  word (`Problem`) and goes no further.
- **An address is taken apart and built again.** Only `https://github.com/<account>/<repo>` and `<account>/<repo>` pass,
  each part from a short set of characters: no other host, no port, no name or password, no option, no `ext::`.
  `git` may speak `https` only (`GIT_ALLOW_PROTOCOL`), so a person whose settings turn `https` addresses into `ssh`
  (`url.<base>.insteadOf`) is told only that the clone did not work. No shell of the hub is involved. `git` runs the
  credential helper as a command line; it holds nothing but the path of `gh` and fixed words.
- **A clone overwrites nothing.** It goes into the folder a person chose in the dialog of the system, into a new folder
  beside what is there, and gets its name at the end; with something of that name it is refused. What fails, is refused
  by the app or is given up is removed, and only that. A hub that is ended by force in the middle can leave a folder
  `.<repo>.cloning-<n>` behind.
- **Nothing of the repository runs**: no hooks, no template, no submodules, no file watcher. Filters of the person's own
  settings (Git LFS) do run, as in a clone by hand. What the files are worth is the app's to check.
- `git` and `gh` ask nobody anything: no prompt, no window to sign in.
- **A sign-in starts with a click, and the hub reads only its code** (`SignIns`, route `github_sign_in`). It runs
  `gh auth login --web --hostname github.com --git-protocol https --skip-ssh-key` with an empty stdin; nothing of a
  request reaches the command. Of what `gh` says the hub reads the one-time code, in the form `XXXX-XXXX` of capital
  letters and digits; a line of another form is not shown. The page puts it beside the address of GitHub that is fixed
  in the page, so no program can send the person elsewhere. The token goes from GitHub to `gh`, which keeps it where a
  sign-in in a terminal does, with the rights `gh` asks for; the hub and the page never see it. What `gh` keeps serves
  every program of the person, not only the app.
- **A choice is no long request.** A clone and an open folder dialog take longer than the guard lets a request run, and
  its limit stays. `Choices` runs the choice in the hub under a random name the page asks for (`github_job`, at most
  15 seconds each). There is one at a time; it ends, and its clone goes, when it is stopped, when another one starts
  and when nobody has asked for it for a minute.

An app keeps its routes for this from paired devices: they start programs and write on the computer of the hub.

A web variant without a hub can show a repository too (`appkit-web/github-folder`), read only. Then the page itself holds
the token the person typed, in its memory, and asks GitHub. Its policy opens `connect-src` for `https://api.github.com`
and nothing else (`withGithub`, refused by the packer unless the app says `github`). That the page asks nothing before
the person wants it is held by its code and its browser test, not by the policy, and the app says so to the person.

## What an engine process gets

An engine (a Neovim script the app names) runs with an empty environment plus a short list: `PATH`,
`PATHEXT`, `REPOS_DIR`, `SystemRoot`, `windir`, `TEMP`, `TMP`, `TMPDIR`, `HOME`, `USERPROFILE`, the folders
of the user's state, data and cache (`XDG_STATE_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `LOCALAPPDATA`: where Neovim's
`stdpath()` lie, so the engine reads the state the runs of the hub write; `XDG_CONFIG_HOME` stays out), and the
switches the hub sets from its own settings (the vault and the extra areas, under the names of the
app's dialect, and `LIB_NVIM_DIR`). Besides them an app may pass on variables by name (`Env::pass`: a
variable its engine reads, such as the rules-vault of tasks.nvim; the app's own list, which a person may change in
its settings): only names of letters, digits and `_`, at most 32, with the value the hub's environment has, and only
to an engine (a probe of Neovim gets none). A name that is not set is not passed, and never one that changes how Neovim,
its Lua or git start (`NVIM*`, `VIM*`, `MYVIMRC`, `EXINIT`, `LIB_NVIM_*`, `GIT_*`, `XDG_*`, `LUA_*`) nor one with the
prefix of the app's own switches (`TASKS_` for tasks.nvim): those come from the settings alone. A settings page says
whether such a variable is set, never its value; a person with a session can learn that much about any name. The request goes in on stdin as printable ASCII; nothing a person
typed is put on a command line.

A persistent engine process answers questions as lines (`<id>\t<method>\t<params>`, answered by
`<id>\t<document>`) with the same environment, request and limits. A read that loses its host is
asked again by a process of its own; a write that was sent and not answered is an unknown outcome,
never asked again; a question that does not come back in time is answered with a timeout, the host is
kept and its late answer, known by its id, is thrown away (the questions after it wait behind it within
their own time, never in a second process beside it), and a host whose late answer has not come 15
minutes after the question is ended; a host is replaced when
the code of the engine changed; the answer of a question is checked against its id. An app may offer a
switch that turns the host off.

## What this does not protect against

* **Another process of the same user.** It can read `control.secret`, or bind the port while the hub
  is not running. The hub cannot tell that process from the app's own program. Mitigations: the
  secret is only sent to a process that reports the instance id of `hub.json`, tokens are per run,
  and the port is fixed so the origin is stable.
* **A local program that wants to be a nuisance.** The limits protect the hub, not its availability:
  a program on the machine can use up the budget of pairing attempts or of mutations for a while.
  It gains no access by that.
* **An administrator**, who can take ownership of the file.
* **The terminal and the browser history.** The pairing link ends up in the terminal that printed
  it and in the browser's history. That is why the code is single use and lives 60 s (by default).
* **A page script in the app's own origin.** A script in the page would own the session. The policy
  above is the answer; what the app bundles is its own responsibility.

## Dependencies

* `Cargo.lock` is committed and every build uses `--locked`.
* `deny.toml` allows a short list of licenses, crates.io only, no git sources, no wildcard versions,
  and no crate of an app (the kit must never depend on one); `cargo audit` and `cargo deny check` run
  in CI.
* A version that is younger than seven days is not taken (`tools/check-lock-age.py`, also run in CI).
  A `429` or `503` of crates.io is waited out (its `Retry-After`, at most 120 s, else 10 to 60 s, about four
  minutes in all) and asked again; only then exit 2 (not checked). Publication dates never change and are kept in
  `--cache`, else `$LOCK_AGE_CACHE`, else on a runner `$RUNNER_WORKSPACE/lock-age-cache.json` (the repository's
  folder beside the checkout, which actions/checkout cleans), else `target/lock-age-cache.json` of the workspace
  (not `~/.cache`: there
  every job of every repository on a self-hosted runner could enter an old date for a young version), so a run asks
  only for versions it has not seen. A cached date without a time zone is asked again.
* The keyring (`appkit-keyring`) takes `keyring-core` and one store per system (`windows-native-keyring-store`
  without `search`, `apple-native-keyring-store` with `keychain`), not the crate `keyring` itself: since 4.0 that is
  only a wrapper and a CLI that brings every store of every system. No store for Linux (Secret Service would bring the
  whole `zbus` tree) until an app needs it.
* `unsafe` is denied in the whole workspace. One module allows it: `appkit-core/src/handles.rs`
  (Windows only, `windows-sys`, the version tokio already brings) clears the inherit flag of the
  standard handles before a hub is started, so the hub does not hold a pipe of its caller. The
  stable standard library cannot start a program without handing on every inheritable handle.
  This replaced the script host (`wscript.exe`) for `start`, which an endpoint protection stops
  when an unsigned program starts it.

## Reporting

This is a personal project. Open an issue without details, or mail the maintainer.
