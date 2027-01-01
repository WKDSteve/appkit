// The browsers of the scripts beside this file. Chromium is the Chrome of the system, as in the browser tests of the
// apps, so nothing is downloaded; CHANNEL names another one (`msedge`), and `CHANNEL=` takes the one Playwright brings.
// Firefox and WebKit are the builds of Playwright: where they are not installed, launching them fails.
'use strict';

const playwright = require('playwright-core');

const channel = process.env.CHANNEL ?? 'chrome';

exports.launch = (name, options = {}) =>
  playwright[name].launch(name === 'chromium' && channel ? { channel, ...options } : options);
