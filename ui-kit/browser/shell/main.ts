// The example page of the shell, built and checked by `../shell.browser.cjs`: an app with four areas, two of them real
// (a list with a side bar and a panel for the chosen entry; a document that starts with its panel open and has no side
// bar), and every surface filled.
import '../../src/tokens.css';
import '../../src/base.css';
import './example.css';
import { mount } from 'svelte';
import { installTooltips } from '../../src/tooltip';
import { ShellState } from '../../src/shellState.svelte';
import App from './App.svelte';

const shell = new ShellState('example.shell', localStorage);
(window as unknown as { shell: ShellState }).shell = shell;
installTooltips(document, window, { regionLabel: () => 'Hint' });
mount(App, { target: document.getElementById('app')!, props: { shell } });
