// The part of a dictionary that knows no words: filling the holes of a text, choosing a language, looking a key up,
// and the few functions that every page needs around a dictionary (how long ago, a number, the word of a value). The
// words themselves, and the typed keys, belong to the app; the words of the kit's own components are `kitTexts`.

/** Put the values into the `{name}` holes of a text; a hole that has no value stays as it is (it shows the mistake). */
export function fill(text: string, params: Record<string, string | number> = {}): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

/** The first language the browser asks for that the app has (by its base tag: `de-AT` is `de`), else the fallback. */
export function pickLang<L extends string>(preferred: readonly string[], known: readonly L[], fallback: L): L {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split('-')[0] ?? '';
    const match = known.find((lang) => lang === base);
    if (match !== undefined) return match;
  }
  return fallback;
}

/** The words of one language: key to text. The keys are typed by the app; the kit only looks them up. */
export type Dictionary = Readonly<Record<string, string>>;

/** The text of a key with its holes filled; a key that is not there shows as itself rather than breaking the page. */
export function lookup(dictionary: Dictionary, key: string, params: Record<string, string | number> = {}): string {
  return fill(Object.hasOwn(dictionary, key) ? (dictionary[key] as string) : key, params);
}

/** The keys of the "how long ago" texts, in the order of `ago`. */
export type AgoKey = 'kit.ago.seconds' | 'kit.ago.minutes' | 'kit.ago.hours' | 'kit.ago.days';

/** "5 min", "2 h": how long ago, in the unit that fits. `text` looks a kit key up in the app's dictionary. */
export function ago(text: (key: AgoKey, params: { n: number }) => string, milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 90) return text('kit.ago.seconds', { n: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return text('kit.ago.minutes', { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return text('kit.ago.hours', { n: hours });
  return text('kit.ago.days', { n: Math.round(hours / 24) });
}

/** A number the way the language writes it, with two decimals at most. */
export function formatNumber(lang: string, value: number): string {
  return new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(value);
}

/**
 * The short explanation of a value or a label (`hint.state.freed`), or '' when there is none: the hint is an
 * addition, and a word this version does not know has no explanation yet.
 */
export function hintOf(dictionary: Dictionary, prefix: string, value: string | undefined): string {
  if (value === undefined) return '';
  const key = `${prefix}.${value}`;
  return Object.hasOwn(dictionary, key) ? lookup(dictionary, key) : '';
}

/**
 * The word for a value the engine named (`status.doing`, `state.ready`). A value this version does not know shows as
 * it is: the contract may grow a new word, and the page must not break on it.
 */
export function labelOf(dictionary: Dictionary, prefix: string, value: string | undefined): string {
  if (value === undefined) return '?';
  const key = `${prefix}.${value}`;
  return Object.hasOwn(dictionary, key) ? lookup(dictionary, key) : value;
}

/**
 * The words of the kit's own components, under the prefix `kit.`, without those of the storage tab (`repoTexts`) and
 * of the choice of a repository (`githubTexts`):
 * for an app that shows no `RepoPanel` to spread into its dictionaries (`{ ...coreTexts.en, ...appTexts }`), so that
 * its page does not carry them.
 */
export const coreTexts = {
  en: {
    'kit.ago.seconds': '{n} s',
    'kit.ago.minutes': '{n} min',
    'kit.ago.hours': '{n} h',
    'kit.ago.days': '{n} d',
    'kit.undo': 'Undo',
    'kit.dismiss': 'Close',
    'kit.palette.title': 'Command palette',
    'kit.palette.label': 'Find an action',
    'kit.palette.placeholder': 'Type an action ...',
    'kit.palette.none': 'Nothing matches',
    'kit.palette.action': 'Action',
    'kit.docs.title': 'Documentation',
    'kit.docs.label': 'Search the documentation',
    'kit.docs.placeholder': 'Search ...',
    'kit.docs.none': 'Nothing found',
    'kit.docs.list': 'Documents',
    'kit.help.docs': 'Documentation',
    'kit.help.docs_search': 'Search the documentation ...',
    'kit.help.project': 'Project',
    'kit.help.repo': 'GitHub repository',
    'kit.help.license': 'License: {name}',
    'kit.versions.title': 'Versions',
    'kit.versions.app': 'App',
    'kit.versions.version': 'Version',
    'kit.versions.commit': 'Commit',
    'kit.versions.build_number': 'Build number',
    'kit.versions.date': 'Built on',
    'kit.versions.channel': 'Channel',
    'kit.versions.release': 'Release',
    'kit.versions.local_build': 'local build, from no release',
    'kit.versions.no_release': 'from no release',
    'kit.versions.built_with': 'Built with',
    'kit.versions.engines': 'Engine',
    'kit.versions.running': 'Running',
    'kit.versions.pinned': 'Pinned',
    'kit.versions.runtime': 'Runs in',
    'kit.versions.not_running': 'no engine answers',
    'kit.versions.same': 'The engine that answers is the one this build was tested with.',
    'kit.versions.differs': 'The engine that answers is not the one this build was tested with.',
    'kit.versions.environment': 'Environment',
    'kit.versions.variant': 'Variant',
    'kit.versions.desktop': 'Desktop app',
    'kit.versions.web': 'Web page, without a program behind it',
    'kit.versions.mobile': 'Phone app',
    'kit.versions.system': 'System',
    'kit.versions.unknown': 'unknown',
    'kit.versions.copy': 'Copy as text',
    'kit.versions.copied': 'Copied',
    'kit.versions.copy_failed': 'Could not copy',
    'kit.help.hint.docs_search': 'Searches all the documents at once',
    'kit.help.hint.doc': 'Opens this document',
    'kit.help.hint.repo': 'Opens the source and the issues on GitHub in the browser',
    'kit.help.hint.license': 'Opens the license text in the browser',
    'kit.select.clear': 'Remove the selection {label}',
    'kit.leave.confirm': 'Discard what you entered?',
    'kit.leave.discard': 'Discard',
    'kit.leave.keep': 'Keep editing',
    'kit.video.close': 'Close the player',
    'kit.video.chapters': 'Chapters',
    'kit.video.noChapters': 'This recording has no chapters yet.',
    'kit.video.insertStamp': 'Insert time',
    'kit.video.insertStampHint': 'Writes a link to this second of the recording where you were typing.',
    'kit.video.chapterHere': 'Chapter here',
    'kit.video.chapterHereHint': 'A new chapter of the recording begins at this second.',
    'kit.video.loading': 'Reading the recording',
    'kit.video.loadingPercent': 'Reading the recording: {percent} %',
    'kit.video.position': 'Position',
    'kit.video.nowChapter': 'Chapter: {title}',
    'kit.emoji.title': 'Choose an emoji',
    'kit.emoji.search': 'Search by name',
    'kit.emoji.group': 'Group',
    'kit.emoji.list': 'Emojis',
    'kit.emoji.close': 'Close',
    'kit.emoji.loading': 'Loading the emojis ...',
    'kit.emoji.failed': 'The emojis could not be loaded.',
    'kit.emoji.none': 'No emoji has this name.',
    'kit.emoji.count': 'Shown: {n}',
    'kit.emoji.more': 'The first {n} hits; type more to narrow them.',
    'kit.file.loading': 'Loading ...',
    'kit.file.truncated': 'Only the first {size} of the file are shown.',
    'kit.file.open_tab': 'Open {name} in a new tab',
    'kit.file.hint.open_tab': 'Opens the file in a new tab of the browser, outside this page',
    'kit.file.reveal': 'Show in folder',
    'kit.file.hint.reveal': 'Shows the file in the folder on this computer',
    'kit.file.no_preview': 'This kind of file is not shown here.',
    'kit.file.raw': 'Raw text',
    'kit.file.table': 'Table',
    'kit.file.hint.table': 'Switches between the table and the text of the file as it is',
    'kit.file.more_rows': 'Only the first {n} rows are shown.',
    'kit.file.more_columns': 'Only the first {n} columns are shown.',
  },
  de: {
    'kit.ago.seconds': '{n} s',
    'kit.ago.minutes': '{n} min',
    'kit.ago.hours': '{n} Std',
    'kit.ago.days': '{n} Tg.',
    'kit.undo': 'Rückgängig',
    'kit.dismiss': 'Schließen',
    'kit.palette.title': 'Befehlspalette',
    'kit.palette.label': 'Aktion finden',
    'kit.palette.placeholder': 'Aktion eintippen ...',
    'kit.palette.none': 'Nichts passt',
    'kit.palette.action': 'Aktion',
    'kit.docs.title': 'Dokumentation',
    'kit.docs.label': 'In der Dokumentation suchen',
    'kit.docs.placeholder': 'Suchen ...',
    'kit.docs.none': 'Nichts gefunden',
    'kit.docs.list': 'Dokumente',
    'kit.help.docs': 'Dokumentation',
    'kit.help.docs_search': 'In der Dokumentation suchen ...',
    'kit.help.project': 'Projekt',
    'kit.help.repo': 'GitHub-Repository',
    'kit.help.license': 'Lizenz: {name}',
    'kit.versions.title': 'Versionen',
    'kit.versions.app': 'App',
    'kit.versions.version': 'Version',
    'kit.versions.commit': 'Commit',
    'kit.versions.build_number': 'Build-Nummer',
    'kit.versions.date': 'Gebaut am',
    'kit.versions.channel': 'Kanal',
    'kit.versions.release': 'Release',
    'kit.versions.local_build': 'lokaler Build, aus keinem Release',
    'kit.versions.no_release': 'aus keinem Release',
    'kit.versions.built_with': 'Gebaut mit',
    'kit.versions.engines': 'Engine',
    'kit.versions.running': 'Läuft',
    'kit.versions.pinned': 'Gepinnt',
    'kit.versions.runtime': 'Läuft in',
    'kit.versions.not_running': 'keine Engine antwortet',
    'kit.versions.same': 'Die Engine, die antwortet, ist die, mit der dieser Build getestet wurde.',
    'kit.versions.differs': 'Die Engine, die antwortet, ist nicht die, mit der dieser Build getestet wurde.',
    'kit.versions.environment': 'Umgebung',
    'kit.versions.variant': 'Variante',
    'kit.versions.desktop': 'Desktop-App',
    'kit.versions.web': 'Webseite, ohne Programm dahinter',
    'kit.versions.mobile': 'Handy-App',
    'kit.versions.system': 'System',
    'kit.versions.unknown': 'unbekannt',
    'kit.versions.copy': 'Als Text kopieren',
    'kit.versions.copied': 'Kopiert',
    'kit.versions.copy_failed': 'Kopieren ging nicht',
    'kit.help.hint.docs_search': 'Durchsucht alle Dokumente auf einmal',
    'kit.help.hint.doc': 'Öffnet dieses Dokument',
    'kit.help.hint.repo': 'Öffnet den Quelltext und die Issues auf GitHub im Browser',
    'kit.help.hint.license': 'Öffnet den Lizenztext im Browser',
    'kit.select.clear': 'Auswahl {label} entfernen',
    'kit.leave.confirm': 'Eingaben verwerfen?',
    'kit.leave.discard': 'Verwerfen',
    'kit.leave.keep': 'Weiter bearbeiten',
    'kit.video.close': 'Player schließen',
    'kit.video.chapters': 'Kapitel',
    'kit.video.noChapters': 'Diese Aufnahme hat noch keine Kapitel.',
    'kit.video.insertStamp': 'Zeitmarke einfügen',
    'kit.video.insertStampHint': 'Schreibt einen Link auf diese Sekunde der Aufnahme an die Stelle, an der du geschrieben hast.',
    'kit.video.chapterHere': 'Kapitel hier',
    'kit.video.chapterHereHint': 'An dieser Sekunde beginnt ein neues Kapitel der Aufnahme.',
    'kit.video.loading': 'Aufnahme wird gelesen',
    'kit.video.loadingPercent': 'Aufnahme wird gelesen: {percent} %',
    'kit.video.position': 'Stelle',
    'kit.video.nowChapter': 'Kapitel: {title}',
    'kit.emoji.title': 'Emoji wählen',
    'kit.emoji.search': 'Nach Namen suchen',
    'kit.emoji.group': 'Gruppe',
    'kit.emoji.list': 'Emojis',
    'kit.emoji.close': 'Schließen',
    'kit.emoji.loading': 'Die Emojis werden geladen ...',
    'kit.emoji.failed': 'Die Emojis ließen sich nicht laden.',
    'kit.emoji.none': 'Kein Emoji heißt so.',
    'kit.emoji.count': 'Angezeigt: {n}',
    'kit.emoji.more': 'Die ersten {n} Treffer; weiter tippen grenzt sie ein.',
    'kit.file.loading': 'Lädt ...',
    'kit.file.truncated': 'Nur die ersten {size} der Datei werden gezeigt.',
    'kit.file.open_tab': '{name} in neuem Tab öffnen',
    'kit.file.hint.open_tab': 'Öffnet die Datei in einem neuen Tab des Browsers, außerhalb dieser Seite',
    'kit.file.reveal': 'Im Ordner zeigen',
    'kit.file.hint.reveal': 'Zeigt die Datei im Ordner auf diesem Rechner',
    'kit.file.no_preview': 'Diese Art von Datei wird hier nicht gezeigt.',
    'kit.file.raw': 'Rohtext',
    'kit.file.table': 'Tabelle',
    'kit.file.hint.table': 'Wechselt zwischen der Tabelle und dem Text der Datei, wie er ist',
    'kit.file.more_rows': 'Nur die ersten {n} Zeilen werden gezeigt.',
    'kit.file.more_columns': 'Nur die ersten {n} Spalten werden gezeigt.',
  },
} as const satisfies Record<string, Dictionary>;

/** The words of the storage tab of a phone app (`RepoPanel.svelte`, the `kit.repo.*` keys). */
export const repoTexts = {
  en: {
    'kit.repo.title': 'Storage',
    'kit.repo.source_github': '{repo} @ {branch}',
    'kit.repo.source_folder': 'Only on this phone: {name}',
    'kit.repo.read_at': 'As of {time}',
    'kit.repo.setup_intro': 'Keep a folder or a repository on this phone and work with it without a computer.',
    'kit.repo.pick_folder': 'Pick a folder',
    'kit.repo.from_github': 'Load from GitHub',
    'kit.repo.sign_in': 'Sign in to GitHub',
    'kit.repo.hint.sign_in': 'Opens GitHub with a token for this app filled in: pick the repository, create it, copy it',
    'kit.repo.token': 'Token',
    'kit.repo.token_where':
      'The token stays on this phone, encrypted, and goes only to GitHub. You can revoke it on GitHub at any time.',
    'kit.repo.revoke': 'Revoke tokens on GitHub',
    'kit.repo.show_token': 'Show the token',
    'kit.repo.save_token': 'Use this token',
    'kit.repo.token_of': 'Token of {login}',
    'kit.repo.token_ends': 'runs out on {date}',
    'kit.repo.token_ends_soon': 'runs out in {n} days, on {date}',
    'kit.repo.token_ended': 'ran out on {date}',
    'kit.repo.token_no_end': 'does not run out',
    'kit.repo.renew': 'New token',
    'kit.repo.repo': 'Repository',
    'kit.repo.branch': 'Branch',
    'kit.repo.load': 'Load',
    'kit.repo.no_repos': 'This token sees no repository. Give it access to one on GitHub.',
    'kit.repo.read_only': 'The token may only read this repository: changes cannot be sent.',
    'kit.repo.changes': 'Changes',
    'kit.repo.no_changes': 'Nothing changed on this phone.',
    'kit.repo.added': 'new',
    'kit.repo.modified': 'changed',
    'kit.repo.deleted': 'deleted',
    'kit.repo.diff_of': 'Changes of {path}',
    'kit.repo.diff_added': 'added:',
    'kit.repo.diff_removed': 'removed:',
    'kit.repo.diff_skipped': '{n} unchanged lines',
    'kit.repo.diff_more': '{n} more rows are not shown.',
    'kit.repo.diff_loading': 'Loading the changes ...',
    'kit.repo.diff_offline': 'The version read is not on this phone and cannot be loaded now.',
    'kit.repo.diff_binary': 'This file is not text.',
    'kit.repo.diff_endings': 'Only the line endings differ.',
    'kit.repo.diff_empty': 'The file is empty.',
    'kit.repo.message': 'Commit message',
    'kit.repo.send': 'Commit and push',
    'kit.repo.sent': 'Sent as {sha}.',
    'kit.repo.pull': 'Get from GitHub',
    'kit.repo.pulled': 'Took {n} files from GitHub.',
    'kit.repo.up_to_date': 'Up to date with GitHub.',
    'kit.repo.conflicts': 'Conflicts',
    'kit.repo.conflicts_intro': 'Changed here and on GitHub. Choose for each file; nothing is sent before.',
    'kit.repo.keep_mine': 'Keep mine',
    'kit.repo.keep_theirs': "Keep GitHub's",
    'kit.repo.export_folder': 'Write to a folder',
    'kit.repo.exported': 'Written to the folder.',
    'kit.repo.forget': 'Disconnect and delete',
    'kit.repo.forget_title': 'Disconnect?',
    'kit.repo.forget_body': 'This deletes the copy and the token on this phone. What is on GitHub stays.',
    'kit.repo.forget_body_folder':
      'This deletes the copy on this phone. The folder you picked stays as it was: write the copy to it first to keep your changes.',
    'kit.repo.forget_unsent': '{n} changes were not sent and will be lost.',
    'kit.repo.forget_confirm': 'Delete',
    'kit.repo.cancel': 'Cancel',
    'kit.repo.busy': 'Working ...',
    'kit.repo.retry': 'Try again',
    'kit.repo.offline': 'No network. Your changes stay on the phone; try again when you are online.',
    'kit.repo.rate_limited': "GitHub's limit is reached. Try again after {time}.",
    'kit.repo.rate_limited_later': "GitHub's limit is reached. Try again later.",
    'kit.repo.token_expired': 'The token ran out or was revoked. Make a new one.',
    'kit.repo.token_forbidden': 'The token may not do this. Make one that may read and write the contents of this repository.',
    'kit.repo.head_moved': 'GitHub has a newer state. Get it first, then send.',
    'kit.repo.must_settle': 'Settle the conflicts first.',
    'kit.repo.full': 'The storage of the phone is full. Free some space, then try again.',
    'kit.repo.not_found': 'Not found: the repository or the branch is gone, or the token cannot see it.',
    'kit.repo.failed': 'That did not work: {message}',
  },
  de: {
    'kit.repo.title': 'Ablage',
    'kit.repo.source_github': '{repo} @ {branch}',
    'kit.repo.source_folder': 'Nur am Handy: {name}',
    'kit.repo.read_at': 'Stand {time}',
    'kit.repo.setup_intro': 'Einen Ordner oder ein Repository am Handy halten und ohne Rechner damit arbeiten.',
    'kit.repo.pick_folder': 'Ordner wählen',
    'kit.repo.from_github': 'Von GitHub laden',
    'kit.repo.sign_in': 'Bei GitHub anmelden',
    'kit.repo.hint.sign_in': 'Öffnet GitHub mit einem vorausgefüllten Token für diese App: Repository wählen, erzeugen, kopieren',
    'kit.repo.token': 'Token',
    'kit.repo.token_where':
      'Das Token bleibt verschlüsselt auf diesem Handy und geht nur an GitHub. Du kannst es jederzeit bei GitHub widerrufen.',
    'kit.repo.revoke': 'Tokens bei GitHub widerrufen',
    'kit.repo.show_token': 'Token zeigen',
    'kit.repo.save_token': 'Dieses Token verwenden',
    'kit.repo.token_of': 'Token von {login}',
    'kit.repo.token_ends': 'läuft ab am {date}',
    'kit.repo.token_ends_soon': 'läuft in {n} Tagen ab, am {date}',
    'kit.repo.token_ended': 'ist am {date} abgelaufen',
    'kit.repo.token_no_end': 'läuft nicht ab',
    'kit.repo.renew': 'Neues Token',
    'kit.repo.repo': 'Repository',
    'kit.repo.branch': 'Branch',
    'kit.repo.load': 'Laden',
    'kit.repo.no_repos': 'Dieses Token sieht kein Repository. Gib ihm bei GitHub Zugriff auf eines.',
    'kit.repo.read_only': 'Das Token darf dieses Repository nur lesen: Änderungen können nicht gesendet werden.',
    'kit.repo.changes': 'Änderungen',
    'kit.repo.no_changes': 'Am Handy ist nichts geändert.',
    'kit.repo.added': 'neu',
    'kit.repo.modified': 'geändert',
    'kit.repo.deleted': 'gelöscht',
    'kit.repo.diff_of': 'Änderungen an {path}',
    'kit.repo.diff_added': 'hinzu:',
    'kit.repo.diff_removed': 'weg:',
    'kit.repo.diff_skipped': '{n} unveränderte Zeilen',
    'kit.repo.diff_more': '{n} weitere Zeilen werden nicht gezeigt.',
    'kit.repo.diff_loading': 'Lade die Änderungen ...',
    'kit.repo.diff_offline': 'Die gelesene Fassung ist nicht auf dem Handy und lässt sich gerade nicht laden.',
    'kit.repo.diff_binary': 'Diese Datei ist kein Text.',
    'kit.repo.diff_endings': 'Nur die Zeilenenden unterscheiden sich.',
    'kit.repo.diff_empty': 'Die Datei ist leer.',
    'kit.repo.message': 'Commit-Text',
    'kit.repo.send': 'Commit und Push',
    'kit.repo.sent': 'Gesendet als {sha}.',
    'kit.repo.pull': 'Von GitHub holen',
    'kit.repo.pulled': '{n} Dateien von GitHub übernommen.',
    'kit.repo.up_to_date': 'Auf dem Stand von GitHub.',
    'kit.repo.conflicts': 'Konflikte',
    'kit.repo.conflicts_intro': 'Hier und auf GitHub geändert. Wähle je Datei; vorher wird nichts gesendet.',
    'kit.repo.keep_mine': 'Meine behalten',
    'kit.repo.keep_theirs': 'Die von GitHub behalten',
    'kit.repo.export_folder': 'In einen Ordner schreiben',
    'kit.repo.exported': 'In den Ordner geschrieben.',
    'kit.repo.forget': 'Trennen und löschen',
    'kit.repo.forget_title': 'Trennen?',
    'kit.repo.forget_body': 'Das löscht die Kopie und das Token auf diesem Handy. Was auf GitHub liegt, bleibt.',
    'kit.repo.forget_body_folder':
      'Das löscht die Kopie auf diesem Handy. Der gewählte Ordner bleibt, wie er war: erst die Kopie hineinschreiben, um deine Änderungen zu behalten.',
    'kit.repo.forget_unsent': '{n} Änderungen sind nicht gesendet und gehen verloren.',
    'kit.repo.forget_confirm': 'Löschen',
    'kit.repo.cancel': 'Abbrechen',
    'kit.repo.busy': 'Läuft ...',
    'kit.repo.retry': 'Nochmal versuchen',
    'kit.repo.offline': 'Kein Netz. Deine Änderungen bleiben am Handy; versuch es wieder, wenn du online bist.',
    'kit.repo.rate_limited': 'Die Grenze von GitHub ist erreicht. Wieder ab {time}.',
    'kit.repo.rate_limited_later': 'Die Grenze von GitHub ist erreicht. Versuch es später wieder.',
    'kit.repo.token_expired': 'Das Token ist abgelaufen oder widerrufen. Mach ein neues.',
    'kit.repo.token_forbidden': 'Das Token darf das nicht. Mach eines, das die Inhalte dieses Repositorys lesen und schreiben darf.',
    'kit.repo.head_moved': 'GitHub hat einen neueren Stand. Erst holen, dann senden.',
    'kit.repo.must_settle': 'Erst die Konflikte entscheiden.',
    'kit.repo.full': 'Der Speicher des Handys ist voll. Platz schaffen, dann nochmal versuchen.',
    'kit.repo.not_found': 'Nicht gefunden: Repository oder Branch ist weg, oder das Token sieht es nicht.',
    'kit.repo.failed': 'Das ging nicht: {message}',
  },
} as const satisfies Record<string, Dictionary>;

/** The words of the choice of a GitHub repository (`GithubPicker.svelte`, the `kit.github.*` keys). */
export const githubTexts = {
  en: {
    'kit.github.title': 'Repository on GitHub',
    'kit.github.close': 'Close',
    'kit.github.account': 'Signed in as {login}',
    'kit.github.loading': 'Asking GitHub ...',
    'kit.github.search': 'Search repositories',
    'kit.github.list': 'Repositories',
    'kit.github.private': 'private',
    'kit.github.changed': 'changed {date}',
    'kit.github.count': 'Shown: {n}',
    'kit.github.more': 'The first {n} of {all}; typing on narrows them down.',
    'kit.github.none': 'No repository matches.',
    'kit.github.empty': 'This account has no repository.',
    'kit.github.list_ends': 'GitHub has more; those open by their address.',
    'kit.github.address': 'Or an address',
    'kit.github.address_hint': 'https://github.com/account/repository, or just account/repository',
    'kit.github.address_wrong': 'Only a repository on github.com works here: https://github.com/account/repository',
    'kit.github.open': 'Open',
    'kit.github.retry': 'Try again',
    'kit.github.working':
      '{repo} is being fetched. If a window asks for a folder, choose one. A large repository takes a few minutes.',
    'kit.github.stop': 'Stop',
    'kit.github.existing': '{repo} is already on this computer: {where}',
    'kit.github.use_existing': 'Use it',
    'kit.github.clone_anew': 'Clone again into another folder',
    'kit.github.back': 'Back',
    'kit.github.problem.no_gh':
      'The program gh (GitHub CLI) is not on this computer, so your repositories cannot be listed. An address works without it.',
    'kit.github.problem.signed_out':
      'Nobody is signed in to GitHub. Run "gh auth login" in a terminal, then try again. A public repository opens by its address.',
    'kit.github.problem.offline': 'GitHub cannot be reached. Check the network and try again.',
    'kit.github.problem.rate_limited': 'GitHub was asked too often. Try again in an hour at most.',
    'kit.github.problem.no_git': 'The program git is not on this computer; without it nothing can be cloned.',
    'kit.github.problem.not_found': '{repo} does not exist, or you may not see it.',
    'kit.github.problem.taken': 'That folder already holds something called {name}. Nothing was changed; choose another folder.',
    'kit.github.problem.folder': 'That folder cannot be used. Choose another one on this computer.',
    'kit.github.problem.name': 'This computer cannot have a folder called {name}.',
    'kit.github.problem.refused': '{repo} was not taken: {reason}',
    'kit.github.problem.failed': 'That did not work. Try again.',
  },
  de: {
    'kit.github.title': 'Repository auf GitHub',
    'kit.github.close': 'Schließen',
    'kit.github.account': 'Angemeldet als {login}',
    'kit.github.loading': 'GitHub wird gefragt ...',
    'kit.github.search': 'Repositorys suchen',
    'kit.github.list': 'Repositorys',
    'kit.github.private': 'privat',
    'kit.github.changed': 'geändert {date}',
    'kit.github.count': 'Angezeigt: {n}',
    'kit.github.more': 'Die ersten {n} von {all}; weiter tippen grenzt sie ein.',
    'kit.github.none': 'Kein Repository passt.',
    'kit.github.empty': 'Dieses Konto hat kein Repository.',
    'kit.github.list_ends': 'GitHub hat noch mehr; die öffnest du über ihre Adresse.',
    'kit.github.address': 'Oder eine Adresse',
    'kit.github.address_hint': 'https://github.com/konto/repository oder nur konto/repository',
    'kit.github.address_wrong': 'Hier geht nur ein Repository auf github.com: https://github.com/konto/repository',
    'kit.github.open': 'Öffnen',
    'kit.github.retry': 'Nochmal versuchen',
    'kit.github.working':
      '{repo} wird geholt. Fragt ein Fenster nach einem Ordner, wähle einen. Ein großes Repository braucht ein paar Minuten.',
    'kit.github.stop': 'Abbrechen',
    'kit.github.existing': '{repo} liegt schon auf diesem Rechner: {where}',
    'kit.github.use_existing': 'Dieses nehmen',
    'kit.github.clone_anew': 'Neu in einen anderen Ordner klonen',
    'kit.github.back': 'Zurück',
    'kit.github.problem.no_gh':
      'Das Programm gh (GitHub CLI) ist nicht auf diesem Rechner, darum lassen sich deine Repositorys nicht auflisten. Eine Adresse geht auch ohne.',
    'kit.github.problem.signed_out':
      'Niemand ist bei GitHub angemeldet. Gib "gh auth login" in einem Terminal ein und versuch es dann nochmal. Ein öffentliches Repository öffnest du über seine Adresse.',
    'kit.github.problem.offline': 'GitHub ist nicht erreichbar. Prüfe das Netz und versuch es nochmal.',
    'kit.github.problem.rate_limited': 'GitHub wurde zu oft gefragt. Versuch es spätestens in einer Stunde wieder.',
    'kit.github.problem.no_git': 'Das Programm git ist nicht auf diesem Rechner; ohne git lässt sich nichts klonen.',
    'kit.github.problem.not_found': '{repo} gibt es nicht, oder du darfst es nicht sehen.',
    'kit.github.problem.taken':
      'In diesem Ordner liegt schon etwas namens {name}. Nichts wurde geändert; wähle einen anderen Ordner.',
    'kit.github.problem.folder': 'Dieser Ordner geht nicht. Wähle einen anderen auf diesem Rechner.',
    'kit.github.problem.name': 'Ein Ordner kann auf diesem Rechner nicht {name} heißen.',
    'kit.github.problem.refused': '{repo} wurde nicht genommen: {reason}',
    'kit.github.problem.failed': 'Das ging nicht. Versuch es nochmal.',
  },
} as const satisfies Record<string, Dictionary>;

/**
 * The words of the kit's own components, under the prefix `kit.`, for an app to spread into its dictionaries
 * (`{ ...kitTexts.en, ...appTexts }`): `coreTexts`, `repoTexts` and `githubTexts` together. An app that words a text differently puts
 * its own after.
 */
export const kitTexts = /* @__PURE__ */ allTexts();

// A call marked pure, not an object with spreads: a bundler keeps a spread (it may run a getter), and with it all
// parts in the page of an app that reads `coreTexts` alone.
function allTexts() {
  return {
    en: { ...coreTexts.en, ...repoTexts.en, ...githubTexts.en },
    de: { ...coreTexts.de, ...repoTexts.de, ...githubTexts.de },
  } as const satisfies Record<string, Dictionary>;
}

/** The key of a kit text. */
export type KitKey = keyof (typeof kitTexts)['en'];
