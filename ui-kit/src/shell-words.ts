// The words of the shell of an app (`Shell.svelte`, `TabStrip.svelte`, `OptionsFloat.svelte`), on their own: an app
// without the shell does not carry them.
import type { Dictionary } from './i18n';
import { optionsTexts } from './options-words';

/** To spread into the dictionaries of an app that has the shell (`{ ...coreTexts.en, ...shellTexts.en, ... }`). */
export const shellTexts = {
  en: {
    'kit.shell.skip': 'Skip to the content',
    'kit.shell.bar': 'Header',
    'kit.shell.rail': 'Areas',
    'kit.shell.tabs': 'Views',
    'kit.shell.main': 'Content',
    'kit.shell.status': 'Status',
    'kit.shell.rail_icons': 'Icons only',
    'kit.shell.rail_names': 'Show names',
    'kit.shell.open': 'Open: {name}',
    'kit.shell.close': 'Close: {name}',
    'kit.shell.size': 'Width: {name}',
    'kit.shell.narrower': 'Narrower: {name}',
    'kit.shell.wider': 'Wider: {name}',
    'kit.tabs.more': 'All tabs',
    'kit.tabs.pin': 'Pin as a tab: {name}',
    'kit.tabs.close': 'Close tab: {name}',
    'kit.tabs.left': 'Move left: {name}',
    'kit.tabs.right': 'Move right: {name}',
    'kit.tabs.moved': '{name}: tab {at} of {of}',
    'kit.tabs.closed': 'Closed: {name}',
    'kit.tabs.gone': 'no longer there',
    'kit.tabs.gone_text': '{name} is no longer there. It was deleted, moved or renamed.',
    'kit.tabs.gone_close': 'Close this tab',
    'kit.bottom.more': 'More',
    'kit.levels.back': 'Back to: {name}',
    ...optionsTexts.en,
  },
  de: {
    'kit.shell.skip': 'Zum Inhalt springen',
    'kit.shell.bar': 'Kopfleiste',
    'kit.shell.rail': 'Gebiete',
    'kit.shell.tabs': 'Ansichten',
    'kit.shell.main': 'Inhalt',
    'kit.shell.status': 'Status',
    'kit.shell.rail_icons': 'Nur Icons',
    'kit.shell.rail_names': 'Namen zeigen',
    'kit.shell.open': '{name} öffnen',
    'kit.shell.close': '{name} schließen',
    'kit.shell.size': 'Breite: {name}',
    'kit.shell.narrower': 'Schmaler: {name}',
    'kit.shell.wider': 'Breiter: {name}',
    'kit.tabs.more': 'Alle Reiter',
    'kit.tabs.pin': 'Als Reiter anheften: {name}',
    'kit.tabs.close': 'Reiter schließen: {name}',
    'kit.tabs.left': 'Nach links: {name}',
    'kit.tabs.right': 'Nach rechts: {name}',
    'kit.tabs.moved': '{name}: Reiter {at} von {of}',
    'kit.tabs.closed': 'Geschlossen: {name}',
    'kit.tabs.gone': 'nicht mehr da',
    'kit.tabs.gone_text': '{name} gibt es nicht mehr. Es wurde gelöscht, verschoben oder umbenannt.',
    'kit.tabs.gone_close': 'Diesen Reiter schließen',
    'kit.bottom.more': 'Mehr',
    'kit.levels.back': 'Zurück zu: {name}',
    ...optionsTexts.de,
  },
} as const satisfies Record<string, Dictionary>;

/** The key of a word of the shell. */
export type ShellKey = keyof (typeof shellTexts)['en'];
