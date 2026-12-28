// The example page of the panel "Machines", built and checked by `../pool.browser.cjs`. The address says the language
// (`?lang=de`) and what the route answers (`?say=stale|empty|strange`, the last with words nobody knows), else the example document of the kit.

import '../../src/tokens.css';
import '../../src/base.css';
import './example.css';
import { mount } from 'svelte';
import PoolPanel from '../../src/PoolPanel.svelte';
import { coreTexts, lookup } from '../../src/i18n';
import golden from '../../src/pool.golden.json';
import { poolTexts, type PoolText } from '../../src/pool';

const params = new URLSearchParams(location.search);
const lang = params.get('lang') === 'de' ? 'de' : 'en';
document.documentElement.lang = lang;
const words = { ...coreTexts[lang], ...poolTexts[lang] };
const t: PoolText = (key, values) => lookup(words, key, values);

/** What the panel asked, for the check. */
const asked: boolean[] = [];
const say = params.get('say');
const load = async (refresh: boolean): Promise<unknown> => {
  asked.push(refresh);
  if (say === 'empty') return { ...golden, status: 'empty', machines: [], landings: undefined };
  if (say === 'strange') {
    const [one, ...others] = golden.machines;
    return { ...golden, status: 'daydream', machines: [{ ...one, state: 'dreaming' }, ...others] };
  }
  return say === 'stale' ? { ...golden, status: 'timeout', stale: true } : golden;
};

const target = document.querySelector('#panel');
if (target) mount(PoolPanel, { target, props: { load, t, lang } });
Object.assign(window, { asked });
