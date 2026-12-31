// The example page of the small parts, built and checked by `../parts.browser.cjs`: what only a browser with a layout
// can measure of them.
import '../../src/tokens.css';
import '../../src/base.css';
import { mount } from 'svelte';
import App from './App.svelte';

mount(App, { target: document.getElementById('app')! });
