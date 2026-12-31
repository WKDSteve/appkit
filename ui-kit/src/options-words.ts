// The words of the options (`OptionsFloat.svelte`), on their own: an app that has the options and not the shell carries
// these few and not all of `shellTexts`, which holds them too.
import type { Dictionary } from './i18n';

/** To spread into the dictionaries of an app that has the options without the shell. */
export const optionsTexts = {
  en: {
    'kit.options.close': 'Close the options',
    'kit.options.move': 'Move the options',
    'kit.options.move_hint': 'Drag, or use the arrow keys; with Shift they change the size, Home puts it back',
  },
  de: {
    'kit.options.close': 'Optionen schließen',
    'kit.options.move': 'Optionen verschieben',
    'kit.options.move_hint': 'Ziehen oder Pfeiltasten; mit Umschalt ändern sie die Größe, Pos1 setzt zurück',
  },
} as const satisfies Record<string, Dictionary>;

/** The key of a word of the options. */
export type OptionsKey = keyof (typeof optionsTexts)['en'];
