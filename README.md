# InkNote

[![CI](https://github.com/benjamintaito/inknote/actions/workflows/ci.yml/badge.svg)](https://github.com/benjamintaito/inknote/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

InkNote is a handwriting note app for Windows laptops and tablets with a pen. You write on A4 pages or on top of an imported PDF, organise pages into notebooks and folders, and everything is stored on your own disk. It is an Electron app written in TypeScript and React.

![A handwritten Calculus page in InkNote: notes on double integrals in black, blue, red and green ink, a highlighted phrase and a sketch of the integration region, with the notebook tree and page thumbnails on the side](docs/images/notebook.png)

*Screenshots use sample notebooks and a sample PDF.*

I built it for my own university notes on an HP Spectre x360. It works with any stylus that reports through the browser Pointer Events API, and with a mouse.

The interface is in Spanish.

## Features

**Writing**

- Five ink tools: ballpoint pen, pencil, fountain pen, highlighter and watercolor brush. Width follows pen pressure.
- Eraser with two modes: remove whole strokes, or cut out only the part you rub. The eraser button on the back of a pen works without switching tools.
- Straight-line mode, with `Shift` to snap to 45° steps.
- Eight colors and four widths. Tool settings are remembered between sessions.
- Undo and redo (50 steps) for strokes, erasing, clearing the page and image edits.
- Palm rejection: finger and palm contacts are ignored while the pen is down and for half a second after it lifts.

**Pages and notebooks**

- Folders, notebooks and pages, with a color and an optional category per notebook.
- Page templates: blank, lined, dotted and grid. Pages are A4 at 300 DPI (2480×3508 px).
- Page thumbnails in a strip under the canvas.
- Autosave three seconds after the last change, with a retry if the save fails, and a final save when the window closes.

**PDF**

- Import a PDF as a notebook, one page per PDF page, and write on it.
- Export a notebook back to PDF. On PDF notebooks the original pages are kept as they are (text stays selectable) and the ink is added on top.

![An imported PDF of class notes annotated with yellow highlighter, a red box and underline, a blue bracket and handwritten margin notes](docs/images/pdf-annotation.png)

**Images**

- Insert an image from a file or paste one from the clipboard.
- Move, resize, rotate, change opacity, lock, and bring to front or send to back.

**Text recognition and search**

- OCR of the ink on the current page with Tesseract, in Spanish and English, running on the device.
- The recognised text is saved, and the search box in the sidebar finds pages by it.

**Navigation**

- Two-finger pan and pinch zoom on touch screens, `Ctrl` + wheel zoom, `Space` + drag to pan.
- Light and dark theme.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` or `Ctrl+Y` | Redo |
| `Ctrl+S` | Save the current page now |
| `Ctrl+E` | Export the notebook as PDF |
| `Ctrl+N` | New notebook |
| `P` | Pen |
| `E` | Eraser |
| `H` | Highlighter |
| `V` | Select (images) |
| `L` | Toggle straight-line mode |
| `Esc` | Back to the pen |
| `Shift` while drawing a line | Snap to 45° |
| `Space` + drag | Pan |
| `Ctrl` + wheel | Zoom |
| `Delete` or `Backspace` | Remove the selected image |

With an image selected, `Shift` while rotating snaps to 15° and `Shift` while resizing frees the aspect ratio.

## Requirements

- To use the app: Windows 10 or 11, 64-bit. A pen is optional.
- To build it: Node.js 20.19 or newer and npm.

There is no published installer yet. See "Building the installer" below.

## Getting started

```bash
git clone https://github.com/benjamintaito/inknote.git
cd inknote
npm ci
npm run dev
```

`npm run dev` starts the app with hot reload for the interface. Changes to the main process restart the app.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Run the app in development mode |
| `npm run build` | Build main, preload and renderer into `out/` |
| `npm run preview` | Run the built app from `out/` |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript, for both the main process and the renderer |
| `npm test` | Unit tests (Vitest) |
| `npm run check` | Lint, typecheck and tests together |
| `npm run package` | Build and create the Windows installer in `dist/` |

## Building the installer

On Windows:

```bash
npm ci
npm run package
```

This produces `dist/InkNote-Setup-<version>.exe` (NSIS, x64). The installer is not code-signed, so Windows SmartScreen shows a warning the first time it runs.

Pushing a tag like `v0.1.0` runs the same build on GitHub Actions and attaches the installer to a draft release.

## Architecture

The code is split the way Electron splits processes:

```
src/
├── main/                 Main process (Node.js)
│   ├── index.ts          Window, lifecycle, navigation and permission lockdown
│   ├── ipc-handlers.ts   One handler per IPC channel, with argument validation
│   ├── validate.ts       Runtime checks for everything the renderer sends
│   ├── db.ts             SQLite (sql.js): schema, migrations, queries, recovery
│   ├── file-manager.ts   Stroke files, thumbnails, imported PDFs and images
│   ├── atomic-write.ts   Write to a temp file, fsync, rename
│   └── dialogs.ts        Native open and save dialogs
├── preload/
│   └── index.ts          Exposes window.electronAPI through contextBridge
├── renderer/src/         React interface
│   ├── components/Canvas/    Ink input and rendering
│   ├── components/PDF/       PDF annotation and export
│   ├── components/Layout/    Toolbar, sidebar, page strip
│   ├── components/Notebook/  New-notebook dialog, page templates
│   ├── hooks/                Canvas state, undo history, shortcuts, PDF loading
│   ├── stores/               Zustand stores: notebooks, tools, app preferences
│   └── utils/ocr.ts          Tesseract worker
└── shared/types.ts       Data types and the typed IPC contract
```

### Process boundary

The renderer runs sandboxed, with context isolation on and Node integration off. The preload script exposes four things: the platform name, an `invoke` function limited to a fixed list of channels, and the two calls of the close handshake.

The main process treats the renderer as untrusted:

- Every handler checks that the message comes from the main frame of the app window, then validates each argument (`validate.ts`).
- Ids are restricted to letters, digits and hyphens before they are used in a path.
- File reads are limited to the app's data directory, checked after resolving `..` and symlinks.
- A PDF can only be imported from a path the user just picked in the native open dialog, and an export can only be written to a path picked in the save dialog.
- New windows, navigation and webviews are blocked, and permission requests are denied except clipboard writes.
- The Content Security Policy allows scripts, workers and connections from the app bundle only. The app makes no network requests.

The channels, with their request and response types, are declared once in `IpcInvokeMap` (`shared/types.ts`) and used by the main process, the preload script and the renderer.

### Ink pipeline

```
pointer events (coalesced, with pointer capture)
  → PenInputHandler     position, pressure, tilt, eraser button
  → PalmRejection       drop touch contacts made while or just after the pen is down
  → StrokeSmoothing     Catmull-Rom interpolation, pressure averaging
  → PressureEngine      pressure → width (linear, smooth or firm curve)
  → StrokeRenderer      Canvas 2D, one style per tool
```

There are two canvases. The stroke being drawn is painted on an overlay canvas, together with a short predicted segment ahead of the pen tip (`PredictiveInk`) to hide input latency. When the pen lifts, the stroke is added to the page canvas underneath, and only that stroke is drawn rather than the whole page.

Points are stored in page coordinates, so strokes are independent of zoom. `viewport.ts` has the conversion between screen and page coordinates.

The undo history (`hooks/undoHistory.ts`) keeps erasing and clearing as before/after snapshots of the stroke list, so undo restores strokes in their original stacking order.

### Storage

Notebook metadata lives in a SQLite database opened with sql.js (SQLite compiled to WebAssembly, so there is no native module to build). sql.js keeps the database in memory, and the app writes the whole file after every change. Stroke data is not in the database: each page has its own gzipped JSON file.

```
%APPDATA%\InkNote\
├── inknote.db                    notebooks, folders, pages, OCR text
├── inknote.db.bak                copy made at each successful start
└── data\notebooks\<notebook-id>\
    ├── pages\page-<page-id>.json.gz     strokes and image placements
    ├── thumbnails\thumb-<page-id>.jpg
    └── assets\                          imported PDFs and inserted images
```

Database and page files are written to a temporary file, flushed and renamed over the old one, so a crash leaves either the old version or the new one. If the database cannot be read at start, it is moved aside and the `.bak` copy is used. A page file that cannot be read is also moved aside, and the app reports the error instead of showing an empty page.

### PDF

pdf.js renders each PDF page to a canvas at 2× scale, and the ink canvases sit on top of it. On export, pdf-lib copies the original pages into a new document and places the ink of each page over it as a PNG image, taking page rotation and crop box into account. Pages that are not from a PDF are exported as an image of the template with the ink.

### OCR

Tesseract.js runs in a web worker inside the app. The worker script, the WebAssembly core and the Spanish and English language data are copied into the app at build time, so recognition needs no download. Before recognition, the strokes are rendered in black on a white bitmap.

## Data and privacy

Everything stays on your computer, in the folder shown above. The app has no account, no sync, no telemetry and no network access. To back up or move your notes, copy that folder while the app is closed.

## Known limitations

- Tesseract is trained on printed text. It reads clear block letters reasonably well and cursive handwriting poorly.
- OCR reads the ink only, not the text of an imported PDF, and runs one page at a time when you press the button.
- Exported ink is an image, not vector paths.
- Pages cannot be reordered from the interface.
- Imported PDFs are drawn at a fixed 2× scale, so they look soft at high zoom.
- Paths to page files, PDFs and images are stored as absolute paths. A notes folder copied to a different Windows user name or drive needs those paths fixed by hand.
- The thumbnail of the page that is open when the app closes is refreshed the next time that page is opened.
- Only Windows is tested and packaged. The installer is unsigned.
- The interface is in Spanish only.

## Roadmap

- Page reordering by drag and drop
- Vector ink in exported PDFs
- Selecting and moving strokes
- Relative paths in the database, so the notes folder can be moved
- An application icon and a signed installer
- English interface

## License

[MIT](LICENSE)
