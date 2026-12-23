# Pixel Desk

A small pixel art editor for a tablet with a pencil. It runs in the browser, works offline, and syncs with a private GitHub repo.

Open https://www.rasmusostlund.com/pixel-desk/ in Safari, tap Share, then Add to Home Screen, and open it from there.

- Hard-edged brush and eraser, fill, colour picker, select and move, mirror, layers, frames with onion layers and a looping preview.
- Shades of the current colour, and any other sprite as a transparent reference under the drawing.
- The pencil draws; one finger moves the canvas, two fingers zoom. Two-finger tap undoes, three-finger tap redoes.
- Drawings are stored on the device. Sync talks only to GitHub's API, with a token that you enter in Settings and that stays on the device.

## Code

Plain HTML, CSS and JavaScript modules, no build step. `js/core.js` has the pixel operations, `js/png.js` a PNG reader and writer, `js/store.js` the on-device storage, `js/sync.js` the GitHub sync, `js/editor.js` the drawing screen and `js/app.js` the gallery.

Raise `VERSION` in `sw.js` with every release, and list new files there. Tests: `node --test tests/`. Local run: `python3 -m http.server`.
