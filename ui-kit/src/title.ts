// The title of a page that works on one vault or folder: "<App> - <folder>". Two tabs of the same app on two vaults
// are told apart in the tab strip, the window switcher and the history of the browser.

import { markHidden } from './text';

/** The longest folder name a title carries: a tab shows far less, and a name can be up to 255 characters. */
const MAX_NAME = 80;

/**
 * The name of a vault or folder as a title shows it: the last part of a path (`/` or `\`), or the name as it is. Empty
 * without one. A name from the disk is text of someone else, so characters that hide or reorder it are made visible.
 */
export function folderLabel(place: string | null | undefined): string {
  const parts = (place ?? '').split(/[\\/]/).map((part) => part.trim());
  const last = parts.findLast((part) => part !== '') ?? '';
  // By code point: a cut through a surrogate pair would leave half a character.
  const chars = [...last];
  return markHidden(chars.length > MAX_NAME ? `${chars.slice(0, MAX_NAME - 1).join('')}…` : last);
}

/** `document.title` of an app: its name alone, or with the vault or folder it has open. */
export function pageTitle(app: string, place?: string | null): string {
  const name = folderLabel(place);
  return name === '' ? app : `${app} - ${name}`;
}
