// The example page of the shell, built and checked by `../shell.browser.cjs`: an app with four areas, two of them real
// (a list with a side bar and a panel for the chosen entry; a document that starts with its panel open and has no side
// bar), and every surface filled.
import '../../src/tokens.css';
import '../../src/base.css';
import './example.css';
import { mount } from 'svelte';
import { installTooltips } from '../../src/tooltip';
import { PinnedTabs } from '../../src/pinnedTabs.svelte';
import { ShellState } from '../../src/shellState.svelte';
import App from './App.svelte';
import Phone from './Phone.svelte';

const shell = new ShellState('example.shell', localStorage);
(window as unknown as { shell: ShellState }).shell = shell;
installTooltips(document, window, { regionLabel: () => 'Hint' });
const target = document.getElementById('app')!;
if (location.search === '?phone') mount(Phone, { target });
else mount(App, { target, props: { shell, pinned: new PinnedTabs('example.tabs', localStorage) } });
