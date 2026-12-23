-- The info button (`.info` of ui-kit/src/base.css) on a touch screen: Chromium with `touch = true` answers
-- `(pointer: coarse)`, and the button then measures at least 44 x 44 px; a finger taps it. Only iOS Safari (zoom of
-- the palette field) and a real thumb stay with a person. The page is the kit's tokens and base rules plus one button.
return {
  id = "appkit.info-knopf-touch",
  title = "Info button: 44 x 44 px on a touch screen",
  task = "appkit/abnahme-runde-appkit-in-der-echten-app-im-browser-und-an",
  engine = "browser",
  touch = true,
  sizes = { { cols = 390, rows = 800 } },
  steps = {
    { open = "TESTS/sheets/fixtures/info-knopf.html" },
    { expect = "matchMedia('(pointer: coarse)').matches", note = "the page runs on a touch screen" },
    {
      measure = "document.getElementById('info').getBoundingClientRect().width",
      name = "info button width",
      unit = "px",
      min = 44,
    },
    {
      measure = "document.getElementById('info').getBoundingClientRect().height",
      name = "info button height",
      unit = "px",
      min = 44,
    },
    { tap = "#info" },
    { expect = "document.getElementById('info').isConnected", note = "the tap hits the button" },
  },
  judge = { "the button reads as a button and sits clear of its neighbours" },
  manual = { "on a real phone (iOS Safari too) the button is easy to hit with a thumb" },
}
