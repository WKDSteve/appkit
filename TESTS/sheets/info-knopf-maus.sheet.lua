-- The info button (`.info` of ui-kit/src/base.css) with a mouse: `(pointer: fine)`, at least 24 x 24 px, and not the
-- 44 px of a finger. The counterpart of info-knopf-touch.
return {
  id = "appkit.info-knopf-maus",
  title = "Info button: 24 x 24 px with a mouse",
  task = "appkit/abnahme-runde-appkit-in-der-echten-app-im-browser-und-an",
  engine = "browser",
  sizes = { { cols = 1000, rows = 700 } },
  steps = {
    { open = "TESTS/sheets/fixtures/info-knopf.html" },
    { expect = "matchMedia('(pointer: fine)').matches", note = "a mouse, no touch screen" },
    {
      measure = "document.getElementById('info').getBoundingClientRect().width",
      name = "info button width",
      unit = "px",
      min = 24,
      max = 43,
    },
    {
      measure = "document.getElementById('info').getBoundingClientRect().height",
      name = "info button height",
      unit = "px",
      min = 24,
      max = 43,
    },
  },
}
