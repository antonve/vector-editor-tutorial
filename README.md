# How a vector editor works

**Read it here: https://antonve.github.io/vector-editor-tutorial/**

An interactive guide for people who have never looked inside a vector editor. Each chapter explains one idea (the document as data, Bézier curves, the camera, hit testing, gestures, undo, transforms, stroke expansion, variable width, derived controls, preview and export) and switches that feature on in a live editor beside the text. By the end you can draw a circle, square it off, stretch it, and thin its stroke into the "0" of a serif typeface.

`index.html` is the whole site: one file, no runtime dependencies. GitHub Pages serves it straight from `main`, so pushing a rebuilt `index.html` updates the live site. The guide remembers how far you've got (in `localStorage`) and reopens at the latest chapter you unlocked. The address bar always names the chapter you're reading (`?chapter=5`), so you can link straight to one, for example [chapter 3, the camera](https://antonve.github.io/vector-editor-tutorial/?chapter=3); opening such a link unlocks the guide up to that chapter.

## How it's built

- `src/editor.ts` is the editor, in TypeScript.
- `src/page.html` is the guide's text and layout.
- `build.mjs` type-checks the editor (strict), compiles it into the page, and fills every `<pre data-src="name …">` with the syntax-highlighted source of those declarations. The code shown in the guide is the code that runs.

```sh
npm install
npm run build      # writes index.html
```

## Testing

End-to-end checks drive the real page in headless Chromium (mouse, keyboard, multi-touch, phone viewport). Each writes a PASS/FAIL list and screenshots to `e2e-out/`.

```sh
npx playwright-core install chromium   # once
npm run serve &                        # serves the page on http://127.0.0.1:8417/
npm test
```

- `e2e/walkthrough.mjs` walks through every chapter.
- `e2e/regressions.mjs` covers bugs found in review; each check failed before its fix.
