# appkit-ui

The parts of the browser page that every app of appkit shares, as Svelte 5 and TypeScript source: an app's
bundler (Vite with the Svelte plugin) compiles them, there is no build here.

| What | File |
|---|---|
| The design tokens in ten groups: surfaces, text, lines and accent (`--line`, `--accent-soft`, `--focus`), meaning colours, the colours of areas (`--area-1` to `--area-8`: the band beside the name of an area, such as a group of lists, never without the name; at least 3:1 on both surfaces in both themes, next ones apart for red-green blindness too, checked by `tokens.test.ts`; the app picks one per area, a palette leaves them as they are), depth and marks (`--shadow`, `--shadow-sm`, `--backdrop`, `--mark`), shape, type (`--font-size`, `--line-height`), the palette of an app (`--accent-hover`, `--secondary`, `--tertiary`, `--chart-1` to `--chart-6`, `--accent-50` to `--accent-900`; see "The palette of an app"), the theme (`light-dark()` follows the system, `data-theme` on the root overrides it), the base rules, and the check `tools/check-color-literals.py` (which every app runs over its own page too): no hex colour or colour function where the CSS of a page states a colour, outside the tokens; scripts, `.ts` and `.svg` files and named colours are not looked at. `--border` is an alias of `--line` while the pages move | `tokens.css` |
| The base rules that come with them: box model, page, focus ring, headings, the hint popup, the info button, `.sr-only`, reduced motion | `base.css` |
| The menu bar of an application (a row of menus with the keys of the ARIA pattern, sections with a heading and a line, submenus one level deep, shortcuts on the right, Alt+letter mnemonics, type-ahead) | `MenuBar.svelte`, `menu.ts` |
| The tabs of views of a menu bar: the groups as data of the app (view ids, what a view needs, how a group shows: a section with a heading, a submenu or flat). A view not offered is left out, a submenu shows from two offered views on, with one the view stands plain, with none the group is missing; `usable` greys a view instead. `viewMenu` says what is offered, `viewMenuItems` makes the radios and submenus of the menu bar, `groupsOfTab` and `isViewOfGroups` answer for a tab | `viewTabMenu.ts` |
| The command palette (Ctrl+K): the box, the list and the keys in `Palette.svelte`; the loose matching, the frecency (what was chosen before comes first) and the list of actions and entries (tasks, rules) as plain functions in `palette.ts`. The page builds the list, runs the choice and keeps the frecency, so the component knows neither `App` nor a data contract | `Palette.svelte`, `palette.ts` |
| The conflict center: the changes the engine refused because the file moved on, kept in one place; for each what was wanted next to what is there now, and the actions the app offers (try again, look, let go). The person chooses how it is shown, every conflict in a list (the default) or one at a time with a count of the rest; the app stores that choice (`parseConflictMode`). The kit writes and merges nothing | `ConflictCenter.svelte`, `conflicts.ts` |
| The one-line message of a page with the way back (an error is announced as an alert, the rest in the status region); the page keeps the message and its timer | `Toast.svelte`, `toast.ts` |
| A choice of any number of values, with a search when the list is long (it finds an option by its label, its value or its `title`, so an alias in `title` is found) and an optional `hint` on its button (described to a screen reader through the hint popup, and not shown while the choice is open). An optional `note` says at the top of the popup how the chosen values combine; an optional `match` adds an "any of them / all of them" switch for a field a record can hold several values of. While the popup is open the button keeps the width it had when it opened, so a label that names the choice ("Areas: 2") does not move the row and the popup under the pointer. While something is chosen, an x inside the button takes the whole choice away in one click without opening the popup (named by `clearLabel`, `kit.select.clear`; Delete or Backspace on the closed button do the same); without a choice there is no x and no empty spot. An optional `defaults` names the choice as delivered (the tiles a page shows until someone picks others): then "Reset", the x and Delete or Backspace set it instead of the empty choice, and the x shows only while the choice differs from it (the order does not count) | `MultiSelect.svelte` |
| A choice of one value that can be taken away in one click: the select of the browser with an x inside its border while a value other than `empty` is chosen (a click, or Delete or Backspace on the select, calls `onclear`; the focus goes back to the select). The options are the app's (`children`), every other attribute goes to the select | `ClearSelect.svelte` |
| The "what does this mean" button beside a label | `Info.svelte` |
| "Affects": the places in code a task names, as the engine resolved them and the hub answered them (`CodePlace`: `place`, `repo`, `path`, `name`, `docmap` = `found`, `stale` or `no_map`, `github`, `github_file`, `open`). A section with its heading; per repo, in the order the task names them first, a group with the repo chip and its link to GitHub; under it the places as path and `#name`, the docmap button where the hub can open the place (it only calls the app's `onopen`, the kit opens nothing itself), a focusable mark with a hint for a place the map no longer names (and, when the app gives words for it, for a repo without a map), and the file on GitHub. Every text comes from the app (`labels`); links go to `https://github.com/` only (`repoHref`, `fileHref`), in a new tab without the referrer; paths and repo names say `translate="no"` and show a hidden character; the rows wrap on a narrow screen. The `data-code-*` attributes are for the tests of the app | `CodePlaces.svelte` |
| The context menu (right click, the context key, Shift+F10): the menu belongs to the target under the pointer, not to the page. An element declares what it is (`use:contextTarget={{ kind: 'task', id }}`), an app registers providers per kind (`registry.provide('tile', (target, env) => [...])`), and the menu is what the providers of every target around the pointer say, the innermost first (tile, view, tab): an entry with an `id` of an inner provider wins over the same `id` further out, `{ kind: 'hide', id }` takes an outer entry away, the whole selection is handed on when the target is part of it. Entries are the `MenuItem`s of the menu bar. The browser's own menu stays where nobody offers anything and in text fields; Up, Down, Home, End, Enter, Escape (the focus goes back), a click beside, a scroll that moves the target and a resize | `contextmenu.ts`, `ContextMenu.svelte` |
| The checks that every app's page tests run on their own components: `fieldsWithoutHint(source, file)` names each input, textarea and select (or `MultiSelect`, `PickField`, `PickList` without `hint`) that has no hint on it or around it; `unprotected(source)` names each `code`, `pre`, `kbd`, id and shortcut without `translate`. The app reads its components with `import.meta.glob` and expects an empty list. The rule behind the first: the hint sits on the field or on the `<label>` around it, never on a sibling (`<label data-hint="…"><span>Due</span><input></label>`, not `<span data-hint="…">` beside the field): the popup looks for the closest `[data-hint]` around the element with the focus, so a hint on a sibling shows on hover but never on focus. Not seen by the check, so left to the review: a field of a `{#snippet}` is judged where the snippet is written, not where `{@render}` draws it, and any element around a field with `data-hint` counts, however far up, even when its text explains something else | `checks/formHints.ts`, `checks/translate.ts` |
| Signing out: `signOut(logout, forget)` asks the hub to end the session (POST), then always runs `forget`, also when the hub does not answer; what `forget` clears (token, state, caches) is the app's | `signout.ts` |
| The sign-out button of the bar: the rule `.sign-out` of `base.css` (the colours of the tokens in both themes, at least 24 px, 44 px under `pointer: coarse`) on a button that runs the app's `onsignout` and stays disabled until it is done, so a second press sends no second POST. A page without Svelte puts the class on its own `<button>` | `SignOutButton.svelte`, `base.css` |
| Forms that can be sent incomplete and dialogs that do not lose typed text: `focusFirstInvalid(root)` (the focus goes to the first `aria-invalid` field), `FieldError` (the text beside the field; the field points to it with `aria-describedby`), `leaveGuard` (an action: `closedby="none"` and a question of the app before Escape drops typed text), `LeaveAsk` (the question, words through props, `kit.leave.*` of `kitTexts` has them), `warnBeforeUnload` (the browser's question before the tab is left) | `formErrors.ts`, `FieldError.svelte`, `leaveGuard.ts`, `LeaveAsk.svelte`, `unsaved.ts` |
| The groups of a view: items laid in groups by a field, as columns side by side, as a list of sections that fold, or as a matrix of two fields (a count per cell, a button that opens it). Nothing in it knows a field or an item: the values of a grouping come from the engine (a document such as `tasks.groupings`), the value an item has is read by the app (`groupsOf(items, grouping, valuesOf)`), and a drop is handed to the app (`ondrop(id, from, to, copy)`, `ondropcell`), which turns it into its own operation. The mouse drags the item (Ctrl copies), a finger or a pen drags it by its grip (`createGrip`, `placeAt`, `farEnough`); the keys to the next group or cell are `neighbourGroup` and `neighbourCell` | `groups.ts`, `pointerDrag.ts`, `Groups.svelte`, `GroupMatrix.svelte` |
| A dialog that closes when the mouse is pressed and released on the backdrop beside it (`use:closeOnBackdrop` on a `<dialog>` opened with `showModal()`; `closeable` can keep one open that holds a draft); the command palette, the documentation window and the conflict center use it. Where the browser knows `closedby` (Chrome/Edge 134, Firefox 141) the action sets `closedby="any"` and the browser does it; with `closeable`, and in other browsers, its own listeners do. `node ui-kit/browser/backdrop.browser.cjs` shows both ways in Chromium (needs Playwright) | `backdrop.ts` |
| The name of the app at the left end of the bar: a button with a quiet hover effect (a line under it, the accent, a little more letter spacing, none of the movement for reduced motion) when the app gives it a click, plain text without | `Brand.svelte` |
| The documentation inside an app: `searchDocs` over the documents (every word, the title weighs more), `helpItems` for the Help menu (the section Documentation with the search and one entry per document, the section Project with the repository and the license; only https links), the window `DocsDialog.svelte` (search, list, the chosen document as Markdown) and `AboutLinks.svelte` (the repository with the mark of GitHub, the license). The app brings the documents, bundled with the page | `docs.ts`, `DocsDialog.svelte`, `AboutLinks.svelte` |
| A recording played over the page from a second somebody pointed at (`VideoFloat.svelte`): a dialog that does not block the page, movable with `floatingIn`, a sheet at the lower edge of a narrow window. It lists the chapters, marks the running one (a bar, a heavier weight and a sign, and `aria-current`) and says it to a screen reader, and hands the running second to the app for a link (`oninsertstamp`) or a chapter (`onchapterhere`); it reads and writes no file. Keys: Space, the arrows (5 s, with Shift 30 s), Home, End, Page Up and Page Down for the chapters, Escape; a key is taken once (it never reaches the video, whose own controls would seek as well) and no key typed in it reaches the shortcuts of the page. `video-time.ts`: a place as text and back (`stampText`, `stampSeconds`), a link with a media fragment as a place (`recordingPlace`, `stampLink`: `[05:12](assets/videos/x.webm#t=312)`, only white space and brackets of the path written encoded, so a name stays readable; null for a name the reader would not take back), the chapters of a `.chapters.vtt` with what could not be taken (`readChapters`; a second chapter at the same second is named and left out), `playerAction`, and the words (`videoFloatLabels` over `kit.video.*`). `video-source.ts`: `sourceHolder()` keeps the one blob address of a player, gives it back when the player closes or turns to another recording, ends a read under way and refuses a recording over `MAX_PLAY_BYTES` as soon as the read names such a size or has brought that much. A place asked a second time while the player is open: `leadTo(seconds)` of the component. The reader knows such a link: with `parseMarkdown(…, { recordings: true })` a link to a recording below `assets/` (`safeRecordingPlace`: the rules of an image path, the kinds of file a player plays) is a `recording` with file and second, and `Blocks`/`Inlines` draw it as a button that calls `onrecording(file, start)`; without the option or the handler it stays its words. Checked in real browsers by `browser/videofloat.browser.cjs`. | `VideoFloat.svelte`, `video-time.ts`, `video-source.ts` |
| "Versions": what an app is made of, the same in every app. The app itself (version, commit as a link, build number, day, channel and release with the link to its page; a build that came from no release says so and names no tag, and is called local only when it knows no commit either), what it is built with (the kit), every engine with the commit that answers beside the one the lock file pins (`pinMatch`: the same, not the same, or not to be said when one of them is no commit), and where it runs (desktop, web, phone; the system). `Copy as text` gives all of it for a report (`versionsText`: full commits, one line per value, no value that names a path of the machine). The panel asks nobody: the app fills `Versions` from its lock files and the `version.json` of its build at build time and from its hub and engine at run time. The words: `versionsLabels` over the `kit.versions.*` keys of `kitTexts` | `versions.ts`, `VersionsPanel.svelte` |
| A markdown reader that draws text as elements, never as an HTML string. An image is its description; with `parseMarkdown(text, { assets: true })` and an `images` source on `Blocks` (`ImageSource`: the app's `blob:` URL of a path, its word for a missing file, optionally `open` to see it larger) a file below `assets/` of the text's own folder (`png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`; `safeAssetPath`) is drawn as `<img>`: never a URL, `data:`, an absolute path or `..`, and only a `blob:` address is drawn (`drawableImageUrl`), so an SVG is a picture and runs nothing. With `background(url)` on the source the app names the addresses (an SVG, bytes of no raster kind) that are drawn only as the background of a `role="img"` with the description (`Picture.svelte`, also for the app's own pictures): an `<img>` the browser offers to open on its own, and a `blob:` SVG opened there is a document in the app's origin that runs its scripts (neither the page's CSP nor the route's headers reach it); no browser offers a background to be opened or dragged. References of the app: with `parseMarkdown(text, { refs })` the app is asked for each code span, each word of a text or a code span (whole words, parted at blanks and at `,` `;` `=`, without the signs of the sentence around them; a code span is also asked whole) and each link address (as a person reads it: percent escapes decoded, `Übersicht.md`, `a b.md`) (`refs(raw, 'code' \| 'text' \| 'link')` → `{ kind, href }` or `null`); a hit becomes a `ref` node, drawn by `Blocks`/`Inlines` as a link `<a href="#…" data-ref-kind>` to the app's own route (only a fragment is taken, `safeRefHref`: no way out of the app; nothing inside a link is asked). A plain click goes to `onref(ref, event)` and does not navigate; a click with a modifier, a middle click and "open in a new tab" are the browser's, on the same route | `markdown.ts`, `markdown-links.ts`, `Blocks.svelte`, `Inlines.svelte`, `Picture.svelte` |
| A formatting toolbar over a Markdown text field (a `textarea`): bold, italic, heading, list, numbered list, checklist, inline code, a block of code, a link and a quote, each putting Markdown around the selection or before the touched lines, and the same format again taking it away (`formatMarkdown(text, start, end, format)` gives one change: a range, what replaces it, the selection after). Italic is written as `*x*` (an existing `_x_` is taken away too), inline code as a CommonMark code span whose fence is longer than any run of backticks inside. `applyToField` makes the change through the browser's editing command, so Ctrl+Z takes it back like typing, and falls back to `setRangeText` and an `input` event. `MarkdownToolbar` takes the field (`target`), the words of the page (`labels`), `disabled` and `keys` (Ctrl/Cmd+B, I, K in the field, named in `aria-keyshortcuts`; a handled key does not reach the page's own shortcuts); one tab stop, the arrow keys, Home and End walk the buttons. The field stays text; the reader above shows it | `markdownEdit.ts`, `MarkdownToolbar.svelte` |
| A toolbar by keyboard, for a bar whose controls are written out in the markup: `use:rovingToolbar` on the element with `role="toolbar"` makes it one stop for Tab, and Left, Right (going round), Home and End walk its buttons and choices. A control that is switched off or hidden is passed over; the stop is the control the person was on last, and moves to the first one that is on when that control is switched off. The action finds the controls itself and watches the bar, so one that is added or removed needs no bookkeeping. On a choice (`select`) Up and Down still change the value. `toolbarMove(count, at, key)` is the reckoning alone | `rovingToolbar.ts` |
| A text onto the clipboard in one of three formats, the same as `:Markdown copy html\|plain\|raw` of markdown.nvim: `html` rich text (HTML beside the Markdown as plain text, so a paste into a ticket, a mail or a chat keeps links, lists and tables), `plain` the Markdown with every link written out (`[text](url)` as `text (url)`, the url alone when the text is empty or the url itself, images alike, `<url>` without brackets, fenced code untouched; `plainLinks`), `raw` as it is. `copyPayload(text, format)` gives the text and the HTML; `markdownHtml` builds the HTML from the reader's tree (escaped, only addresses `safeHref` takes), for the clipboard only, never for the page. It reads a text over `MAX_SOURCE` (256 KB) too (`unlimited`: the page's limit is for drawing; 1 MB took 0.8 s in node under load), so a long report keeps its paragraphs, lists and links. `writeCopy(clipboard, payload)` writes one `ClipboardItem` with `text/html` and `text/plain` where the browser has it, else the text (`text`), and says `copied`, `text` or `failed`. It loads the parser: import it when a copy is asked for. The choice and its words are the app's | `copy.ts` |
| One explanation popup for every element with `data-hint` (hover, focus, Escape). The first focus a dialog gets while the mouse was the last hand (no key since the last press) shows none, only its description for a screen reader, so the first Escape reaches the dialog; a dialog opened by a key shows it, and every later focus, in that dialog too, shows it as before | `tooltip.ts` |
| The hub client every app extends (`class Hub extends HubClient`): the session as a bearer token and nothing else (no cookie, no cache, no referrer), a late refusal of an old token ignored, the refusal as `ApiError`, the pairing code traded for a token, `hello`, `snapshot` with its tag, `rescan`, and `postJson`/`post` for the calls of the app. The app names where its routes live (`/api/tasks`) and adds its own calls | `client.ts` |
| What an app that keeps a copy in the browser shares: `cacheableClass` (only `public` and `internal`, fail closed) and an IndexedDB store behind `CacheStore` (every failure is a miss). What is kept, and how a copy is cut, is the app's | `cache.ts` |
| The time-zone reckoning of meetings (one copy for tasks-desktop and tasks-mobile): a wall time of a zone in the time of the machine and back with `Intl.DateTimeFormat` (`Temporal` is not yet widely available), across both changes of summer time; a skipped time reads later, a repeated one as the earlier (`compatible`); `wallMinutes`, `wallTime`, `knownZone`, `instantOf`, `localWall`, `zoneWall`, `zoneName`. A zone the browser does not know is not reckoned. The meeting type of an app stays in the app | `zones.ts` |
| The device key of a page a phone installs (the hub side is `devices.rs` of appkit-hub, `GuardRules::with_devices`): `pairDevice` makes a non-extractable ECDSA P-256 key with WebCrypto and pairs it once with a code, `deviceLogin` signs a challenge of the hub on every start for a fresh session (no code again), and a device the hub refuses (revoked) is forgotten so the page pairs again; `indexedDbDeviceStore` keeps the id and the key pair in IndexedDB. `device-login.golden.json` holds examples of what is signed (with a made-up key), for a client elsewhere to be tested against | `device.ts`, `device-login.golden.json` |
| The storage tab of a phone app that keeps a folder or a repository itself (appkit-web/working-copy over appkit-web/github): before anything is loaded the setup (pick a folder; or Sign in to GitHub, which opens GitHub's prefilled page for a token, the token field with where the token stays and a link to revoke it, the repository and its branch); then where the copy comes from and how old it is, the changes, the commit message the app proposes, Commit and push (off with `canSend={false}` for an app that only reads), Get from GitHub (with `actions.versions(path)`, which gives the version read and the phone's, a tap on a change shows its lines against that version: `+` and `−` and a word for a screen reader, unchanged runs folded, a new or deleted file whole, and its own sentence when the version read is neither kept nor loadable; `diffLines` and `foldSame` of `linediff.ts`), the conflicts with Keep mine or Keep GitHub's for each file (nothing is sent before), the token and when it runs out, and Disconnect and delete behind a native modal dialog. The panel keeps no data: the app hands in the state and the actions (`RepoActions`) and updates the state when one resolved. A failure is one state with its next step (`repoProblem`, `problemStep`: no network and Try again, the rate limit with its time, a token that ran out or may not do it and New token, a branch that moved and Get from GitHub, conflicts, a full storage, not found). The words: `repoPanelLabels` over the `kit.repo.*` keys of `kitTexts` (`repoTexts` alone; an app without this tab spreads `coreTexts` and its page does not carry them) | `RepoPanel.svelte`, `repo.ts`, `linediff.ts` |
| The choice of a repository on GitHub in a modal window: who is signed in, their repositories (private ones and those of organisations too) with a search over name and description, one tab stop and the arrow keys, and a field for an address, which also works while nobody is signed in. The picker asks the app (`GithubSource`): `account()`, and `choose(repo, step, signal)`, which ends with `done`, with a clone that is there already (the picker then asks: use it, or clone again) or with `cancelled`; while it works the picker says so and can stop it. For a page with a hub `githubHubSource` is that source: it starts the choice at the routes of the app over `appkit_hub::github` (`github_account`, `github_choose`, `github_job`, `github_stop`) and asks for its end. A failure is one word with its sentence (`githubProblem`: the words of the hub's `github::Problem` and of appkit-web/github; `refused` carries the app's own reason). `parseRepoAddress` takes `https://github.com/<account>/<repo>` or `<account>/<repo>` and nothing else, held to the hub's answers by `schemas/repo-address.cases.json`. A phone app hands in its own way to sign in (the snippet `signIn`). The words: `githubPickerLabels` over the `kit.github.*` keys of `kitTexts` (`githubTexts` alone) | `GithubPicker.svelte`, `github.ts` |
| The check that the shell of every app is the same one: `collectShell` reads, in a browser, the styles the browser works out for the page, the menu bar, an open menu and the palette; `diffShell` compares them with `shell.golden.json` (light and dark), one line per property that differs. Styles, not pixels, so the fonts of a machine do not matter. An app runs it in its browser tests; the golden file is changed only on purpose, in the kit | `shell-check.ts`, `shell.golden.json` |
| What every page has the same way: `Preferences` (the language, the theme and whether single keys are shortcuts, read back from the profile and kept in it, a damaged or blocked profile giving the defaults) and `StreamSession` (the connection to the hub: the event stream read again after a break, a little later each time up to half a minute, until the page stops, the session is gone or the hub refuses it with a 401). What a page does with a message and with the loss of the session, and how it starts and trades a pairing code, is the app's | `session.svelte.ts` |
| A server-sent-event reader over `fetch` (a bearer header, a backoff) | `sse.ts` |
| The pairing code in the URL fragment, taken out of the address bar (`keepRoute`: the place of the page stays) | `pair.ts` |
| The page of a phone app (a Tauri shell with `appkit-mobile`, see `docs/MOBILE.md`): `ipcFetch(bridge)` turns the bridge to the shell into a `fetch`, so the app's `HubClient` works unchanged; only a route of the page's own origin crosses, an `Authorization` of the page is dropped (the session is the shell's), and a refusal of the shell comes back as `LinkError` with one word (`unreachable`, `unpaired`, `other_hub`, ...). `Way`, `WAY_ABILITIES` and `nextStep` say what the page shows about the connection | `mobile.ts` |
| The queue of a phone's writes (`WriteQueue`): sent one at a time in order, a change only with `if_match`; a conflict keeps the hub's words and current version and is never sent again, a write whose answer was lost is `unknown` and never sent again by itself, one cut off by the end of the app is `unknown` after the start; what is read back from storage is checked item by item | `queue.ts` |
| Back and Forward: each place is an entry of the tab's history, the state in `history.state`; with `address` the place is also in the fragment, so a reload, a copied address and a link in a new tab open it (`placeOf` at the start), a place typed into the address is gone to, and `record(..., { replace: true })` changes the place without a step for Back (a filter) | `nav.ts` |
| The place of a page as parameters of the fragment (`#view=board&task=a%2Fb`), never the path (the hub serves `/` alone, the web variant is a file): `readRoute`, `routeHash`, `routeHref` for a link's `href`. A menu item with `href` is a link (`<a>`): its context menu and Shift+click open it in a new tab, a plain click stays in the page | `route.ts`, `menu.ts` |
| The session for a new tab: a tab without a token asks the open tabs of the page on a `BroadcastChannel` (`askForSession`), one whose event stream is open answers (`shareSession`); no answer in 400 ms offers a pairing as usual, and an answer that comes later still counts (`onLate`; the next question on the same channel, or `signal`, ends that wait, so asking on each focus keeps one listener). SECURITY.md says what limits it | `handoff.ts` |
| Characters that hide or reverse text, made visible | `text.ts` |
| A file shown by its kind, and the colours of its text as data: `fileKind(name)` (picture, markdown, table, text, PDF, HTML, office, archive, other) and `languageForPath(path)`; `highlight(text, lang)` cuts every line into runs `{ text, cls? }` (the texts of a line's runs are the line; classes `string`, `number`, `literal`, `key`, `keyword`, `comment`, `punct`, `time`, `error`, `warn`, `info`, each with its token `--tok-<class>` and a rule `.tok-<class>` in `base.css`). Small tokenizers of its own, no library and no HTML string: JSON (with comments, JSON lines), CSV, TSV, YAML, TOML, INI, Lua and log lines (times, levels); another language, more than 512 kB or 20 000 lines gives runs without a class. `CodeView` draws the runs (line numbers from CSS, not copied with the text), `CsvTable` a CSV or TSV as a table with a switch to the raw text (`parseDelimited`, at most 5000 rows, 100 columns and 100 000 cells), `FileView` picks by the kind: the module reads no file, the app hands over the text (its first 512 kB, `truncated`) or a URL (`safeFileUrl`: http(s), `blob:`, a picture's `data:`); PDF and HTML only as a link into a new tab. The reader colours a fence when the app passes `highlight` to `Blocks` (without it nothing changes). The words: `fileViewLabels` over the `kit.file.*` keys of `kitTexts` | `files.ts`, `highlight.ts`, `CodeView.svelte`, `CsvTable.svelte`, `FileView.svelte` |
| The keyboard as data: `keymap.json` says which key is which command (Ctrl or Cmd and K for the palette, `j`/`k`, Enter, Escape, `/`, a chord that starts with `g`); `resolveKey` turns a key press into a command by name, without a DOM. An app adds the targets of its chord with `withChord` and acts on the command | `keymap.json`, `keymap.ts` |
| An emoji chosen by its name: `EmojiPicker.svelte` (a modal window with a search over the names and keywords, a choice of a group, the emojis as buttons with their name, moved between by the arrow keys, eight to a row); it writes nothing, a choice goes to `onpick`. `loadEmojis(lang)` loads the names in English or German with `import()` when the picker opens (about 150 to 160 kB a language, never in the start of a page, never from the network at run time), `searchEmojis` finds by the beginnings of words. The words: `emojiPickerLabels` over the `kit.emoji.*` keys of `kitTexts`. The data come from [emojibase-data](https://emojibase.dev) (MIT, Miles Johnson; from Unicode CLDR), packed into `src/emoji-data/` by `node tools/emoji-data.mjs` (their licenses: `THIRD_PARTY_NOTICES.md`, which a page that bundles the picker carries with it) (only what the picker uses, a third of the size; `src/emoji.test.ts` holds that the files are its output; run it after raising the exact devDependency `emojibase-data`) | `emoji.ts`, `EmojiPicker.svelte` |
| Filling the holes of a text, choosing a language, looking a key up, `ago`, `formatNumber`, `labelOf`/`hintOf` (the word and the explanation of a value, a new value shows as itself); the words belong to the app, except `kitTexts`, those of the kit's own components under the prefix `kit.` | `i18n.ts` |

## Using it

An app depends on the folder of a tag of this repository:

```
pnpm add "git+https://github.com/WKDSteve/appkit.git#vX.Y.Z&path:ui-kit"
```

`pnpm-lock.yaml` then pins the commit. In the page:

```ts
import 'appkit-ui/tokens.css';
import 'appkit-ui/base.css';
import MenuBar, { type Menu } from 'appkit-ui/MenuBar.svelte';
import { installTooltips, tooltip } from 'appkit-ui/tooltip';
```

A page that draws no areas, no file text and no `base.css` (a phone page that counts every byte of its start) loads
`appkit-ui/tokens-core.css` instead of `tokens.css`: the same tokens without `--area-*` and `--tok-*`, about 1.5 kB
less of minified CSS. Never both.

Take what is large from its own path, never from the root (`appkit-ui`): a bundler keeps a module that the root
reaches whenever it cannot prove the module free of side effects, used or not. The markdown parser
(`parseMarkdown`, markdown-it, about 100 kB) is therefore only `appkit-ui/markdown`; the root offers the light
checks of a link or an image address (`safeHref`, `hostOf`, `safeAssetPath`) without it, and
`src/rootImport.bundle.test.ts` holds that a root import leaves the parser out. The same for the highlighter: it
is only `appkit-ui/highlight` (and the components that draw a file); an app loads it with `import()` when it shows a
file, and hands `highlight` to the reader then. A root import with `Blocks` leaves it out (the same test). The emojis
are only `appkit-ui/emoji` and `appkit-ui/EmojiPicker.svelte`, and their data come with `import()` when the picker opens.

### The palette of an app

The tokens are blue. An app takes the colours of its icon by loading its palette after `tokens.css` and before
`base.css`:

```ts
import 'appkit-ui/tokens.css';
import './palette.css';
import 'appkit-ui/base.css';
```

`palette.css` is generated, never written by hand: `node palettes.mjs install` (the tool of the app icons, kept
outside this repository) writes it into the repository of each app, and `node palettes.mjs check` names a copy that differs. It sets the
colours of the tokens (surfaces, text, `--line`, `--accent`, `--accent-text`, `--focus`, the meaning colours stay
those of the kit) and those of group 3b: `--accent-hover` (the fill of an accent button under the pointer),
`--secondary`, `--tertiary`, `--chart-1` to `--chart-6` and the scale `--accent-50` to `--accent-900`. Without a
palette these have the values of the blue of the kit. The check of an app names the palette as a second file that may
hold colours: `python tools/check-color-literals.py --root ui/src --tokens ui/src/palette.css`.

The check of the shell (`shell.golden.json`) holds the colours of the kit. An app with a palette passes what the palette
does to them, so a colour of a token is met by the colour the palette gives that token, and type, line and shape are
compared as before:

```ts
import { diffShell, paletteRecolor } from 'appkit-ui/shell-check';
import tokensCss from 'appkit-ui/tokens.css?raw';
import paletteCss from '../src/palette.css?raw';

const recolor = paletteRecolor(tokensCss, paletteCss);
expect(diffShell(scheme, seen, golden[scheme], recolor[scheme])).toEqual([]);
```

In a Playwright test, which is no Vite, read the two files from the disk instead (`readFileSync`).

The kit has almost no words: `installTooltips` takes the name of its region from the app (`regionLabel`), the components
take every label as a prop, and `i18n.ts` only fills holes and picks a language.

A menu is a list of items; `{ kind: 'section', label }` starts a group with a heading (a line is drawn before it),
`{ kind: 'separator' }` is a line of its own, and an action, radio or check item may carry `shortcut: 'Ctrl+N'`. The
shortcut is shown on the right and announced (`aria-keyshortcuts`); the app binds the key itself. A sequence of keys (`g p`: press g, then p) is `keys: 'g p'` on the same kinds of item: it is shown on the right too (before the `shortcut`, if there is one), but it is no `aria-keyshortcuts` (that attribute reads a space as "or", so it cannot say a sequence) and it is hidden from a screen reader (`aria-hidden`); name the sequence in the item's `hint`, which a screen reader gets as the item's description. Not translated, like a `shortcut`. A menu may carry a `hint`, which the hint popup shows on its
trigger in the bar (not while the menu is open: the popup would lie over its first items). An action, radio or check item may carry a `hint` too: it shows on hover and focus of the item (a disabled item gets no pointer events from the browser, so its hint shows on focus only). It stands beside the open menu, level with its item (right, else left, else below or above the whole menu), so it covers no item one walks through; only when the menu fills the window it lies on it, on top. A menu with
`mnemonic: 'p'` opens on Alt+P and shows the letter underlined. Inside an open menu the arrow keys, Home and End walk
the items, a letter goes to the next item that starts with it, Left and Right change the menu, Escape closes. On a
title of the closed bar a letter is left to the page (where the focus sits after a choice, the page's one-letter
shortcuts keep working); while a menu is open it goes to the next title that starts with it. An action
or radio item that shows something may carry `onopennew`: a middle click, Ctrl+click or Ctrl+Enter (Cmd on a Mac) calls
it instead of `onselect`, the way a link opens in a new tab; without it these act as a plain choice.
Alt+letter is left alone while a modal dialog is open or when another handler took the key; on a Mac, where Option+letter
writes another character, the physical key counts. Changed since the first version of the menu: `MenuItem` has a
member more (`section`), so an exhaustive `switch` over `kind` needs a case for it, and a separator at the start or the
end of a list, or two in a row, is no longer drawn.

`{ kind: 'submenu', label, items, hint?, disabled? }` opens a list of its own, one level deep (a submenu inside it is
shown flat: a heading with its label, then its items; `subItems`). It follows the ARIA menu pattern: the item is a
`menuitem` with `aria-haspopup="menu"` and `aria-expanded`, the list a `menu` named by the label. Right, Enter or Space
open it and go to its first item; Up, Down, Home, End and a letter walk it; Left or Escape close it and go back to its
item, a second Escape closes the menu; Right on one of its items goes on to the next menu of the bar. The pointer opens
it after resting 150 ms on the item, and a move toward the list over a neighbouring item keeps it open for a moment;
a click opens it at once. It opens beside the menu on the right, on the left where the right has no room; in a window
narrower than 410 px it folds open inside the menu instead (indented, `▾`). Its items are items like any other (`href`,
`onopennew`, `hint`, `shortcut`, `keys`). When one of its `radio` items is checked, the item shows the dot and its name says
which: `labels.submenuCurrent` of the bar, with the holes `{label}` and `{current}` (default `{label}, {current}`; for
German `{label}, aktuell: {current}`). A menu of the bar that stands for a part of the page (a tab of views) may
carry `current`, the name of what it shows now: its title then shows the dot too and is named with the same words
(`Lernpläne, aktuell: Lernpfade`); the popup keeps the plain name. The app sets it; a checked radio item alone (a
theme) is no current part. A submenu without an item that can be chosen is disabled. The context menu opens
no submenu: it shows one flat (`flatItems`). `MenuItem` has a member more (`submenu`), so an exhaustive `switch` over
`kind` needs a case for it. `node ui-kit/browser/menubar.browser.cjs` builds an example page and checks it in Chromium,
light and dark, with and without the Popover API: beside, on the left, the pointer's way, folded, and axe (needs
Playwright and `@axe-core/playwright`, for instance `NODE_PATH` set to the `node_modules` of an app's ui).

The items may change while their menu is open (`onopen` reads them again). An item keeps its button, the focus and its
open submenu when others come or go around it. It is known again by its `id`, without one by its kind and label: give an
`id` to an item whose text changes (`Show 3 tasks`) and to items of the same name. The heading of a section works the
same way, and an item that moves to another section is another item. When the item with the focus goes, the focus goes to
the item of its submenu or the title of its menu, never to a neighbour. The button stays the same, its place on the
screen does not: a row that comes above pushes the others down under the pointer. Show a row from the start (an `info`
that says it is loading) when its answer may come late. The context menu takes its entries once, when it opens.

A hint is the text of the app, from its dictionary. Set it as `data-hint` (optionally `data-hint-title`, and
`data-hint-delay` in milliseconds), or with the action, which sets exactly these:

```svelte
<button use:tooltip={t('save.hint')}>Save</button>
<span tabindex="0" use:tooltip={{ text: t('live.hint'), title: t('live.title'), delay: 600 }}>live</span>
```

The element must be reachable by keyboard (a button, a link, or `tabindex="0"`): the popup shows on hover after the
pause, at once on focus and at once on a tap (touch; a tap elsewhere takes it away). When the action updates the text
the open popup follows, and when the element goes away the popup goes with it. It stays while the pointer is on it, and goes with Escape, on scrolling and when the pointer
or the focus leaves. A press inside it keeps it open (its text can be selected and copied) until a press outside or
Escape. When it had to lie on a control it lets the pointer through, so the control under it is reached; and when the
pointer moves to another element with a hint, the popup of the one it left goes at once.

A field of a form explains itself the same way: put the hint on the `<label>` around the field (not on a sibling of
it), so that the focus in the field finds it. A field one types into or picks from (`ENTRY_FIELD`: a text or date
input, a `select`, a `textarea`) shows the popup on focus only when Tab brought the focus there (since v0.65.0). A
field the page focuses (the first field of a dialog, `autofocus`) is only described: the popup would cover the
dialog, and the first Escape would close the popup instead of the dialog. The pointer resting on it still shows the
popup, which goes with the pointer. Every focused field is described by its hint (`aria-describedby` on the field
itself, to a hidden node `hint-desc`, `DESC_ID`), also when the hint sits on its label (since v0.65.1). A checkbox or a
radio button behaves as a button.

To work on the kit and an app at once, point the app at the checkout (`pnpm add link:../path/to/appkit/ui-kit`) and
put the tag back before committing.

## Apps that rebuild kit behaviour by hand

Two apps cannot take this package: docmap-desktop (plain JavaScript, no bundler) and the dashboard of ai-desktop (HTML
served by a C++ program). They rebuild some of its behaviour in their own code. When the kit changes one of these, look
at the copy too, or the apps drift apart:

| Behaviour of the kit | Rebuilt in |
|---|---|
| An x in a choice (`MultiSelect` `clearLabel`, `ClearSelect`): one click, or Delete/Backspace, takes the choice away | ai-desktop `dashboard/index.html` (`#usage-provider-clear`) |
| A click beside an open dialog closes it, as Escape does (`cancel`, then `close`) | docmap-desktop `src/lib/backdrop.js` |

The design tokens are not rebuilt: docmap-desktop loads a pinned copy of `tokens.css` (`appkit-tokens.css`, checked by
its `tools/check-appkit-tokens.py`).

## Checks

```
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm lint:css
pnpm lint:legacy   # no legacy web pattern beyond lint/legacy-scan.baseline.json
```

`pnpm lint:css` checks every CSS feature of the kit, in its files and in the `<style>` of each component, against
Baseline widely available, the target of the repository (Biome's `useBaseline`, `biome.jsonc`). Code inside `@supports`
is not checked; that is where a newer feature goes, with the fallback outside it. `lint/baseline.test.mjs` keeps the
target equal to `.mwgrc`, the two exceptions next to their fallback (`-webkit-user-select` before `user-select`, a font
list after `ui-monospace`) and shows that the rule finds a feature outside the target.
