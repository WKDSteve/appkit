// The words of the shell of an app (`Shell.svelte`), on their own: an app without the shell does not carry them.
import type { Dictionary } from './i18n';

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
  },
} as const satisfies Record<string, Dictionary>;

/** The key of a word of the shell. */
export type ShellKey = keyof (typeof shellTexts)['en'];
