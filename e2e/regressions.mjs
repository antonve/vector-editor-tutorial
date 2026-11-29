// Regression checks for bugs found in review. Usage: node e2e/regressions.mjs [url] [outdir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const [url = 'http://127.0.0.1:8417/', out = './e2e-out'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const log = [];
const check = (name, ok, extra = '') => log.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`);
const ev = (fn, arg) => page.evaluate(fn, arg);
const tick = () => page.waitForTimeout(80);

await page.goto(url);
await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); });
await page.reload(); await tick();
const handle = (kind, i, side, dir) => ev(([kind, i, side, dir]) => {
  const h = handlesOf(selectedShape()).find((h) => h.kind === kind && (i == null || h.i === i) && (!side || h.side === side) && (!dir || (h.dir.x === dir[0] && h.dir.y === dir[1])));
  const r = svg.getBoundingClientRect(), s = toScreen(h.at); return { x: s.x + r.left, y: s.y + r.top };
}, [kind, i, side, dir]);
const drag = async (a, b) => {
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(a.x + (b.x - a.x) * k / 10, a.y + (b.y - a.y) * k / 10);
  await page.mouse.up(); await tick();
};
const nodes = () => ev(() => structuredClone(selectedShape().nodes));

// 1. Scale: anchor stays put and the dragged edge follows the pointer (Opus #1)
let h = await handle('resize', null, null, [0, -1]);
await drag(h, { x: h.x, y: h.y - 200 });
let n = await nodes();
const boxTop = await ev(() => handlesOf(selectedShape()).find((h) => h.kind === 'resize' && h.dir.y === -1 && h.dir.x === 0).at.y);
check('scale: opposite side stays put', Math.abs(n[2].at.y - 150) < 0.01, `bottom y=${n[2].at.y.toFixed(2)}`);
check('scale: handle tracks pointer', Math.abs(boxTop - (-190 - 200)) < 0.5, `top handle y=${boxTop.toFixed(2)}`);
await page.keyboard.press('Control+z'); await tick();

// 2. Compare without variable width shows a uniform stroke (Sol #1)
const a = await handle('width', 0, 'right'), nn = await handle('node', 0);
await drag(a, { x: a.x + (nn.x - a.x) * 0.7, y: a.y + (nn.y - a.y) * 0.7 });
const thinTop = await ev(() => -outline(selectedShape()).left[0].y);
await page.locator('section[data-ch="10"] .compare').click(); await tick();
const uniformTop = await ev(() => -outline(selectedShape()).left[0].y);
const avg = await ev(() => { const ns = selectedShape().nodes; return ns.reduce((s, n) => s + n.width.left, 0) / ns.length; });
check('compare w/o width: uniform outline', Math.abs(uniformTop - (150 + avg)) < 0.01 && thinTop < uniformTop, `thin ${thinTop.toFixed(1)} → ${uniformTop.toFixed(1)}`);
await page.click('#restore'); await tick();

// 2b. Edits made while comparing below chapter 7 still enter history (Sol #1)
await page.locator('section[data-ch="7"] .compare').click(); await tick();
const pastBefore = await ev(() => state.past.length);
h = await handle('node', 1); await drag(h, { x: h.x + 30, y: h.y });
await page.click('#restore'); await tick();
check('edit during compare is undoable', (await ev(() => state.past.length)) === pastBefore + 1);
await page.keyboard.press('Control+z'); await tick();

// 3. Undo pressed mid-drag is ignored (both)
const before = await ev(() => state.past.length);
h = await handle('node', 3);
await page.mouse.move(h.x, h.y); await page.mouse.down(); await page.mouse.move(h.x - 20, h.y);
await page.keyboard.press('Control+z'); await page.keyboard.press('Delete');
await page.mouse.move(h.x - 40, h.y); await page.mouse.up(); await tick();
n = await nodes();
check('undo/delete blocked mid-drag', (await ev(() => state.past.length)) === before + 1 && Math.abs(n[3].at.x - (-190)) < 0.5 && (await ev(() => state.doc.shapes.length)) === 1, `x=${n[3].at.x.toFixed(1)}`);
await page.keyboard.press('Control+z'); await tick();

// 4. A second finger can't hijack a touch drag (both)
const cdp = await ctx.newCDPSession(page);
const p1 = await handle('node', 1), far = { x: p1.x - 400, y: p1.y + 250 };
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });
const pastT = await ev(() => state.past.length);
await touch('touchStart', [[p1.x, p1.y, 1]]);
await touch('touchMove', [[p1.x + 20, p1.y, 1]]);
await touch('touchStart', [[p1.x + 20, p1.y, 1], [far.x, far.y, 2]]);
await touch('touchMove', [[p1.x + 20, p1.y, 1], [far.x + 60, far.y - 60, 2]]);
await touch('touchMove', [[p1.x + 20, p1.y, 1]]);          // CDP: a point missing from the list = lifted, so finger 2 lifts
await touch('touchMove', [[p1.x + 40, p1.y, 1]]);
await touch('touchEnd', []);
await tick();
n = await nodes();
check('second finger ignored', Math.abs(n[1].at.x - 190) < 0.5 && Math.abs(n[1].at.y) < 0.5 && (await ev(() => state.past.length)) === pastT + 1, `node1=(${n[1].at.x.toFixed(1)},${n[1].at.y.toFixed(1)})`);
await page.keyboard.press('Control+z'); await tick();

// 5. Tension: a small drag makes a small change even with unequal handles (Sol #4)
await ev(() => { const s = selectedShape(); s.nodes[0].out = scale(s.nodes[0].out, 1.5); render(); }); await tick();
const mid0 = await ev(() => pointOnCurve(segments(selectedShape())[0], 0.5));
const th = await handle('tension', 0);
const dir = await ev(() => { const r = tensionRail(segments(selectedShape())[0]); return unit(r.rail); });
await drag(th, { x: th.x + dir.x, y: th.y + dir.y });
const mid1 = await ev(() => pointOnCurve(segments(selectedShape())[0], 0.5));
const ratio = await ev(() => { const s = selectedShape(); return lengthOf(s.nodes[0].out) / lengthOf(s.nodes[1].in); });
check('tension: 1px drag moves midpoint ~1px', Math.hypot(mid1.x - mid0.x, mid1.y - mid0.y) < 1.5, `moved ${Math.hypot(mid1.x - mid0.x, mid1.y - mid0.y).toFixed(2)}px`);
check('tension: handle ratio kept', Math.abs(ratio - 1.5) < 0.01, `ratio ${ratio.toFixed(3)}`);

// 6. Preview: nothing grabbable (both)
const docBefore = await ev(() => JSON.stringify(state.doc));
await page.keyboard.press('p'); await tick();
h = await ev(() => { const r = svg.getBoundingClientRect(), s = toScreen(selectedShape().nodes[0].at); return { x: s.x + r.left, y: s.y + r.top }; });
await page.mouse.move(h.x, h.y); await tick();
const hov = await ev(() => state.hover);
await drag(h, { x: h.x + 50, y: h.y + 50 });
check('preview: no hover, drag does not edit', hov === null && docBefore === (await ev(() => JSON.stringify(state.doc))));
await page.keyboard.press('p'); await page.click('#resetView'); await tick();

// 7. Width slider requires a selection; export requires shapes (Sol #3, both)
await page.mouse.click(1350, 450); await tick();               // empty canvas: deselect
check('width slider disabled without selection', await page.isDisabled('#width'));
await ev(() => { state.selected = state.doc.shapes[0].id; render(); }); await tick();
await page.keyboard.press('Delete'); await tick();
check('export disabled for empty doc', await page.isDisabled('#exportBtn'));
await page.keyboard.press('Control+z'); await tick();

// 8. Zoom buttons and clamped wheel zoom (Opus #3, #5)
await page.click('#zoomIn'); await tick();
check('zoom-in button', Math.abs((await ev(() => state.cam.zoom)) - 1.25) < 1e-9);
await page.click('#resetView');
await page.mouse.move(1000, 450); await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await tick();
const z = await ev(() => state.cam.zoom);
check('one wheel notch zooms gently', z > 1.2 && z < 1.4, `z=${z.toFixed(3)}`);
await page.click('#resetView');

// 9. Revisiting chapter 2 shows the de Casteljau construction again (Sol #5)
await page.locator('section[data-ch="2"] .slider').scrollIntoViewIfNeeded();
await ev(() => document.querySelector('section[data-ch="2"] .slider').scrollIntoView({ block: 'center' }));
await page.waitForTimeout(300);
await ev(() => { const r = document.querySelector('section[data-ch="2"] .slider').getBoundingClientRect(); window.scrollBy(0, r.top - innerHeight * 0.65); });
await page.waitForTimeout(300);
check('revisit ch2: construction visible', (await ev(() => state.reading)) === 2 && (await page.locator('#overlay polyline').count()) >= 3, `reading=${await ev(() => state.reading)}`);
await page.screenshot({ path: `${out}/council-revisit-ch2.png` });


// ---- round 2 ----
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
// R2-1: tension can't jump when a handle is out of the clamp range (both)
for (const [label, factor] of [['long handle (tension>1.4)', 250 / (0.5523 * 150)], ['3px handle', 3 / (0.5523 * 150)]]) {
  await ev((fct) => { const s = selectedShape(); s.nodes[0].out = scale(s.nodes[0].out, fct); render(); }, factor); await tick();
  const m0 = await ev(() => pointOnCurve(segments(selectedShape())[0], 0.5));
  const t0 = await handle('tension', 0), d = await ev(() => unit(tensionRail(segments(selectedShape())[0]).rail));
  await drag(t0, { x: t0.x + d.x, y: t0.y + d.y });
  const m1 = await ev(() => pointOnCurve(segments(selectedShape())[0], 0.5));
  const moved = Math.hypot(m1.x - m0.x, m1.y - m0.y);
  check(`tension: no jump with ${label}`, moved < 1.5, `moved ${moved.toFixed(2)}px`);
  await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
}
// R2-3: preview blocks ellipse creation and delete (both)
await page.keyboard.press('e'); await page.keyboard.press('p'); await tick();
await drag({ x: 1250, y: 650 }, { x: 1350, y: 750 });
await page.keyboard.press('Delete'); await tick();
check('preview: no ellipse, no delete', (await ev(() => state.doc.shapes.length)) === 1);
await page.keyboard.press('p'); await page.keyboard.press('v'); await page.click('#resetView'); await tick();
// R2-4: slider shows the average width
const wa = await handle('width', 0, 'right'), na = await handle('node', 0);
await drag(wa, { x: wa.x + (na.x - wa.x) * 0.7, y: wa.y + (na.y - wa.y) * 0.7 });
const shown = +(await page.inputValue('#width')), avgW = await ev(() => selectedShape().nodes.reduce((a, n) => a + n.width.left + n.width.right, 0) / 4);
check('slider shows average width', Math.abs(shown - Math.round(avgW)) <= 1, `shown ${shown} avg ${avgW.toFixed(1)}`);
// R2-2: slider input during a canvas drag is ignored, and one transaction results
const p0 = await ev(() => state.past.length), w0 = await ev(() => JSON.stringify(selectedShape().nodes.map((n) => [n.width.left, n.width.right])));
const nd = await handle('node', 1);
await page.mouse.move(nd.x, nd.y); await page.mouse.down(); await page.mouse.move(nd.x + 20, nd.y);
await ev(() => { const el = document.getElementById('width'); el.value = 10; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
await page.mouse.move(nd.x + 40, nd.y); await page.mouse.up(); await tick();
check('slider ignored mid-drag; one undo step', (await ev(() => state.past.length)) === p0 + 1 && w0 === (await ev(() => JSON.stringify(selectedShape().nodes.map((n) => [n.width.left, n.width.right])))));
// R2 Opus-1: construction shows while the t slider is focused even if another chapter is "being read"
await page.focus('#dcT');
await ev(() => { document.querySelector('section[data-ch="3"]').scrollIntoView(); }); await page.waitForTimeout(300);
await page.keyboard.press('ArrowRight'); await tick();          // user nudges t while chapter 3 is in the reading band
check('dcT focused: construction visible', (await ev(() => state.reading)) !== 2 && (await page.locator('#overlay polyline').count()) >= 3, `reading=${await ev(() => state.reading)}`);

// ---- round 3 ----
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
// R3 Opus: slider dragged out and back to its start value must not lock the canvas
const box = await page.locator('#width').boundingBox();
const thumbX = await ev(() => { const el = document.getElementById('width'); return (el.value - el.min) / (el.max - el.min); });
const tx = box.x + 8 + thumbX * (box.width - 16), ty = box.y + box.height / 2;
await page.mouse.move(tx, ty); await page.mouse.down(); await page.mouse.move(tx + 40, ty, { steps: 5 }); await page.mouse.move(tx, ty, { steps: 5 }); await page.mouse.up(); await tick();
const openTxn = await ev(() => widthBefore);
await page.mouse.click(1350, 820); await tick();                     // empty canvas
check('slider out-and-back: transaction closed, canvas usable', openTxn === null && (await ev(() => state.selected)) === null);
await ev(() => { state.selected = state.doc.shapes[0].id; render(); }); await tick();
// R3 Sol-1: undo is blocked while a slider transaction is open
const nd2 = await handle('node', 1); await drag(nd2, { x: nd2.x + 30, y: nd2.y });
const pastU = await ev(() => state.past.length);
await ev(() => { const el = document.getElementById('width'); el.value = 20; el.dispatchEvent(new Event('input')); document.getElementById('undoBtn').click(); });
check('undo blocked during slider edit', (await ev(() => state.past.length)) === pastU);
await ev(() => dispatchEvent(new PointerEvent('pointerup'))); await tick();
check('slider edit committed on release', (await ev(() => state.past.length)) === pastU + 1);
// R3 Sol-2: preview button ignored mid-drag
const nd3 = await handle('node', 2);
await page.mouse.move(nd3.x, nd3.y); await page.mouse.down(); await page.mouse.move(nd3.x, nd3.y + 20);
await ev(() => document.getElementById('previewBtn').click());
await page.mouse.up(); await tick();
check('preview button ignored mid-drag', (await ev(() => state.preview)) === false);
// R3 Sol-3: slider range grows to show large averages
await ev(() => { for (const n of selectedShape().nodes) n.width.left = n.width.right = 90; render(); }); await tick();
check('slider shows width beyond 140', +(await page.inputValue('#width')) === 180);
// R3 Sol-4: construction hides when the t slider loses focus
await page.focus('#dcT');
await ev(() => { document.querySelector('section[data-ch="5"]').scrollIntoView(); }); await page.waitForTimeout(300);
await page.keyboard.press('ArrowRight'); await tick();
const shownFocused = await page.locator('#overlay polyline').count();
await ev(() => document.getElementById('dcT').blur()); await tick();
check('construction hides on blur', shownFocused >= 3 && (await page.locator('#overlay polyline').count()) === 0);

// ---- round 4 ----
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
// R4 both: Ctrl+Z works right after releasing the Width slider
const wb = await page.locator('#width').boundingBox();
const wf = await ev(() => { const el = document.getElementById('width'); return (el.value - el.min) / (el.max - el.min); });
const wx = wb.x + 8 + wf * (wb.width - 16), wy = wb.y + wb.height / 2;
const w0r4 = await ev(() => selectedShape().nodes[0].width.left);
await page.mouse.move(wx, wy); await page.mouse.down(); await page.mouse.move(wx + 50, wy, { steps: 5 }); await page.mouse.up(); await tick();
const w1r4 = await ev(() => selectedShape().nodes[0].width.left);
await page.keyboard.press('Control+z'); await tick();
check('ctrl+z right after slider', w1r4 !== w0r4 && (await ev(() => selectedShape().nodes[0].width.left)) === w0r4, `${w0r4} → ${w1r4} → ${await ev(() => selectedShape().nodes[0].width.left)}`);
// R4 Sol: a touch tap on the curve shows the chapter-4 probe
await ev(() => { const r = document.querySelector('section[data-ch="4"] pre').getBoundingClientRect(); window.scrollBy(0, r.top - innerHeight * 0.65); });
await page.waitForTimeout(300);
const cp = await ev(() => { const r = svg.getBoundingClientRect(), s = toScreen(V(150 * Math.cos(Math.PI / 6), 150 * Math.sin(Math.PI / 6))); return { x: s.x + r.left, y: s.y + r.top }; });
await page.touchscreen.tap(cp.x, cp.y); await tick();
check('touch tap shows probe', (await ev(() => state.reading)) === 4 && (await ev(() => state.hover?.kind)) === 'curve' && (await page.locator('#overlay text', { hasText: 't = ' }).count()) === 1, `reading=${await ev(() => state.reading)}`);

// ---- round 5 ----
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
// R5 Sol: slider thumb resyncs after Ctrl+Z even while focused
const b5 = await page.locator('#width').boundingBox();
const f5 = await ev(() => { const el = document.getElementById('width'); return (el.value - el.min) / (el.max - el.min); });
const x5 = b5.x + 8 + f5 * (b5.width - 16), y5 = b5.y + b5.height / 2;
const v5 = await page.inputValue('#width');
await page.mouse.move(x5, y5); await page.mouse.down(); await page.mouse.move(x5 + 50, y5, { steps: 5 }); await page.mouse.up(); await tick();
const v5b = await page.inputValue('#width');
await page.keyboard.press('Control+z'); await tick();
check('slider thumb resyncs after undo', v5b !== v5 && (await page.inputValue('#width')) === v5 && (await ev(() => document.activeElement.id)) === 'width', `${v5} → ${v5b} → ${await page.inputValue('#width')}`);
// R5 both: after a touch drag of the shape, the probe sits on the moved curve; undo clears it
await ev(() => { const r = document.querySelector('section[data-ch="4"] pre').getBoundingClientRect(); window.scrollBy(0, r.top - innerHeight * 0.65); });
await page.waitForTimeout(300);
const cdp5 = await ctx.newCDPSession(page);
const t5 = (type, pts) => cdp5.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
const c5 = await ev(() => { const r = svg.getBoundingClientRect(), s = toScreen(V(150 * Math.cos(Math.PI / 6), 150 * Math.sin(Math.PI / 6))); return { x: s.x + r.left, y: s.y + r.top }; });
await t5('touchStart', [[c5.x, c5.y]]);
for (let k = 1; k <= 8; k++) await t5('touchMove', [[c5.x - 10 * k, c5.y + 5 * k]]);
await t5('touchEnd', []); await tick();
const h5 = await ev(() => state.hover && { kind: state.hover.kind, dist: state.hover.dist, live: state.doc.shapes.includes(state.hover.shape), x: state.hover.point.x });
check('touch drag: probe on moved curve', h5?.kind === 'curve' && h5.dist < 1 && h5.live && Math.abs(h5.x - (150 * Math.cos(Math.PI / 6) - 80)) < 1, JSON.stringify(h5));
await page.keyboard.press('Control+z'); await tick();
check('undo clears hover', (await ev(() => state.hover)) === null && (await page.locator('#overlay text', { hasText: 't = ' }).count()) === 0);

// ---- round 6 ----
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
await ev(() => { const r = document.querySelector('section[data-ch="4"] pre').getBoundingClientRect(); window.scrollBy(0, r.top - innerHeight * 0.65); });
await page.waitForTimeout(300);
// R6 Sol: after a mouse drag of the shape, the probe lands on the moved curve
const c6 = await ev(() => { const r = svg.getBoundingClientRect(), s = toScreen(V(150 * Math.cos(Math.PI / 6), 150 * Math.sin(Math.PI / 6))); return { x: s.x + r.left, y: s.y + r.top }; });
await drag(c6, { x: c6.x - 80, y: c6.y + 40 });
const h6 = await ev(() => state.hover && { kind: state.hover.kind, dist: state.hover.dist });
check('mouse drag: probe on moved curve', h6?.kind === 'curve' && h6.dist < 1, JSON.stringify(h6));
// R6 Opus: Delete clears a hover on the deleted shape
await page.keyboard.press('Delete'); await tick();
check('delete clears hover', (await ev(() => state.hover)) === null && (await page.locator('#overlay text', { hasText: 't = ' }).count()) === 0);
await page.keyboard.press('Control+z'); await tick();
// R6 Sol: no horizontal overflow on a phone with every chapter unlocked
const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
await phone.goto(url); await phone.evaluate(() => localStorage.setItem('vector-editor-tutorial:level', '13')); await phone.reload(); await phone.waitForTimeout(300);
const sw = await phone.evaluate(() => document.documentElement.scrollWidth);
check('phone: no horizontal overflow', sw <= 390, `scrollWidth=${sw}`);
await phone.evaluate(() => document.querySelector('section[data-ch="9"]').scrollIntoView());
await phone.waitForTimeout(300);
await phone.screenshot({ path: `${out}/council-phone-ch9.png` });

// ---- round 7 ----
// R7 both: wheel pan refreshes the hover under a still pointer
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
await ev(() => { const r = document.querySelector('section[data-ch="4"] pre').getBoundingClientRect(); window.scrollBy(0, r.top - innerHeight * 0.65); });
await page.waitForTimeout(300);
const c7 = await ev(() => { const r = svg.getBoundingClientRect(), s = toScreen(V(150 * Math.cos(Math.PI / 6), 150 * Math.sin(Math.PI / 6))); return { x: s.x + r.left, y: s.y + r.top }; });
await page.mouse.move(c7.x, c7.y); await tick();
const k7a = await ev(() => state.hover?.kind);
await page.mouse.wheel(0, 120); await tick();
check('wheel pan refreshes hover', k7a === 'curve' && (await ev(() => state.hover?.kind)) !== 'curve', `${k7a} → ${await ev(() => state.hover?.kind)}`);
// R7 Sol: compare banner fits a phone and Restore stays visible
const ph = await browser.newPage({ viewport: { width: 390, height: 844 } });
await ph.goto(url); await ph.evaluate(() => localStorage.setItem('vector-editor-tutorial:level', '13')); await ph.reload(); await ph.waitForTimeout(300);
await ph.locator('section[data-ch="8"] .compare').click(); await ph.waitForTimeout(300);
const bb = await ph.locator('#banner').boundingBox(), rb = await ph.locator('#restore').boundingBox();
check('phone: banner and Restore inside viewport', bb.x >= 0 && bb.x + bb.width <= 390 && rb.x + rb.width <= 390 && rb.y + rb.height <= 0.56 * 844, JSON.stringify({ bb, rb }));
await ph.screenshot({ path: `${out}/council-phone-banner.png` });

// ---- round 8 ----
// R8 Sol: pressing P while hovering a handle clears the hover
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
const hn = await handle('node', 1); await page.mouse.move(hn.x, hn.y); await tick();
const k8 = await ev(() => state.hover?.kind);
await page.keyboard.press('p'); await tick();
check('preview clears hover', k8 === 'node' && (await ev(() => state.hover)) === null && (await page.textContent('#status')).includes('nothing'));
await page.keyboard.press('p'); await tick();
// R8 both: on a phone, Restore stays tappable over an open inspector
const ph8 = await browser.newPage({ viewport: { width: 390, height: 844 } });
await ph8.goto(url); await ph8.evaluate(() => localStorage.setItem('vector-editor-tutorial:level', '13')); await ph8.reload(); await ph8.waitForTimeout(300);
await ph8.click('#inspector summary'); await ph8.waitForTimeout(100);
await ph8.locator('section[data-ch="8"] .compare').click(); await ph8.waitForTimeout(300);
const r8 = await ph8.locator('#restore').boundingBox();
const top8 = await ph8.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [r8.x + r8.width / 2, r8.y + r8.height / 2]);
await ph8.screenshot({ path: `${out}/council-phone-inspector-banner.png` });
await ph8.click('#restore'); await ph8.waitForTimeout(100);
check('phone: Restore tappable over open inspector', top8 === 'restore' && (await ph8.evaluate(() => state.override)) === null, `top=${top8}`);

// ---- round 9 ----
await page.keyboard.press('e'); await page.keyboard.press('p'); await page.mouse.move(1300, 700); await tick();
check('preview cursor is grab, not crosshair', (await ev(() => svg.style.cursor)) === 'grab');
await page.keyboard.press('p'); await page.keyboard.press('v'); await tick();

// ---- round 13: a cancelled drag is undone, not committed ----
await ev(() => { state.selected = state.doc.shapes[0]?.id; render(); }); await tick();
const nc = await handle('node', 1), before13 = await ev(() => JSON.stringify(state.doc)), past13 = await ev(() => state.past.length);
await page.mouse.move(nc.x, nc.y); await page.mouse.down();
await page.mouse.move(nc.x + 15, nc.y); await page.mouse.move(nc.x + 30, nc.y); await tick();
const moved13 = (await ev(() => JSON.stringify(state.doc))) !== before13;
await ev(() => svg.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true })));
await page.mouse.up(); await tick();
check('pointercancel restores the shape, no undo step', moved13 && (await ev(() => JSON.stringify(state.doc))) === before13 && (await ev(() => state.past.length)) === past13);

// ---- round 15: grabbing a handle off-center doesn't make it jump ----
await page.click('#resetView'); await ev(() => { state.selected = state.doc.shapes[0]?.id; render(); }); await tick();
const ho = await handle('out', 0), at0 = await ev(() => { const n = selectedShape().nodes[0]; return add(n.at, n.out); });
await page.mouse.move(ho.x, ho.y + 5); await page.mouse.down(); await page.mouse.move(ho.x + 1, ho.y + 5); await page.mouse.up(); await tick();
const at1 = await ev(() => { const n = selectedShape().nodes[0]; return add(n.at, n.out); });
check('off-center grab: handle moves with the pointer, no jump', Math.abs(at1.x - at0.x - 1) < 0.01 && Math.abs(at1.y - at0.y) < 0.01, JSON.stringify({ dx: at1.x - at0.x, dy: at1.y - at0.y }));

// ---- round 16: wheel during a drag doesn't jump the shape; a handle dragged onto its node keeps the other ----
await page.click('#resetView'); await ev(() => { state.selected = state.doc.shapes[0]?.id; render(); }); await tick();
const nw = await handle('node', 2), nb = await ev(() => selectedShape().nodes[2].at);
await page.mouse.move(nw.x, nw.y); await page.mouse.down(); await page.mouse.move(nw.x + 1, nw.y);
await page.mouse.wheel(0, 100); await page.mouse.move(nw.x + 2, nw.y); await page.mouse.up(); await tick();
const na16 = await ev(() => selectedShape().nodes[2].at);
check('wheel mid-drag: node follows the pointer only', Math.abs(na16.x - nb.x - 2) < 0.01 && Math.abs(na16.y - nb.y) < 0.01, JSON.stringify({ dx: na16.x - nb.x, dy: na16.y - nb.y }));
await page.click('#resetView'); await tick();
// a mouse can't land exactly on the node (handles sit at sub-pixel positions), so call the drag's own function with it
const r16 = await ev(() => { const n = structuredClone(selectedShape().nodes[0]), inLen = lengthOf(n.in); moveHandle(n, 'out', n.at, false); return { inLen, in: lengthOf(n.in), out: lengthOf(n.out) }; });
check('handle onto its node: the other handle keeps its length', r16.out === 0 && Math.abs(r16.in - r16.inLen) < 1e-9, JSON.stringify(r16));

// ---- round 17: a perfectly straight ellipse drag leaves no zero-height shape ----
await page.click('#resetView'); await tick();
const shapes17 = await ev(() => state.doc.shapes.length), past17 = await ev(() => state.past.length);
const e17 = await ev(() => { const r = svg.getBoundingClientRect(), s = toScreen(V(-300, 250)); return { x: s.x + r.left, y: s.y + r.top }; });
await page.mouse.move(1300, 700); await page.keyboard.press('e');
await drag(e17, { x: e17.x + 210, y: e17.y });
check('flat ellipse drag is discarded', (await ev(() => state.doc.shapes.length)) === shapes17 && (await ev(() => state.past.length)) === past17, `shapes ${shapes17} → ${await ev(() => state.doc.shapes.length)}`);
await page.keyboard.press('v');

// ---- progress is remembered: a reload reopens at the furthest unlocked chapter ----
await page.click('#restart'); await tick();
for (let i = 0; i < 5; i++) { await page.click('#next'); await page.waitForTimeout(120); }
await page.reload(); await page.waitForTimeout(400);
const reopened = await ev(() => ({ level: state.level, stored: localStorage.getItem('vector-editor-tutorial:level'), top: Math.round(document.querySelector('section[data-ch="5"]').getBoundingClientRect().top) }));
check('reload keeps progress and opens the latest chapter', reopened.level === 5 && reopened.stored === '5' && Math.abs(reopened.top - 12) <= 4, JSON.stringify(reopened));

// ---- ?chapter=N links: open there (unlocking up to it), and the URL follows the chapter being read ----
const lp = await ctx.newPage();
await lp.goto(url); await lp.evaluate(() => localStorage.clear());
await lp.goto(new URL('?chapter=6', url).href); await lp.waitForTimeout(400);
const l1 = await lp.evaluate(() => ({ level: state.level, top: Math.round(document.querySelector('section[data-ch="6"]').getBoundingClientRect().top), search: location.search }));
await lp.evaluate(() => document.querySelector('section[data-ch="2"]').scrollIntoView({ behavior: 'instant' })); await lp.waitForTimeout(400);
const l2 = await lp.evaluate(() => location.search);
await lp.goto(new URL('?chapter=abc', url).href); await lp.waitForTimeout(300);
const l3 = await lp.evaluate(() => location.search);
check('?chapter link opens and unlocks that chapter; URL tracks reading', l1.level === 6 && Math.abs(l1.top - 12) <= 4 && l1.search === '?chapter=6' && l2 === '?chapter=2' && l3 === '', JSON.stringify({ l1, l2, l3 }));
await lp.close();

// ---- Reset drawing: back to the starting circle, progress kept, one undo step ----
await page.click('#restart'); await ev(() => { localStorage.setItem('vector-editor-tutorial:level', '13'); }); await page.reload(); await tick();
const start = await ev(() => JSON.stringify(state.doc.shapes.map((s) => s.nodes)));
const rn = await handle('node', 1); await drag(rn, { x: rn.x + 60, y: rn.y });
await page.keyboard.press('e'); await drag({ x: 1250, y: 650 }, { x: 1330, y: 720 });
const edited = await ev(() => JSON.stringify(state.doc.shapes.map((s) => s.nodes)));
await ev(() => zoomAt(V(300, 300), 2)); await page.click('#resetDoc'); await tick();
const r = await ev(() => ({ doc: JSON.stringify(state.doc.shapes.map((s) => s.nodes)), level: state.level, zoom: state.cam.zoom, selected: state.selected === state.doc.shapes[0].id }));
await page.keyboard.press('Control+z'); await tick();
const undone = await ev(() => JSON.stringify(state.doc.shapes.map((s) => s.nodes)));
check('Reset drawing restores the circle, keeps progress, undoable', edited !== start && r.doc === start && r.level === 13 && r.zoom === 1 && r.selected && undone === edited, JSON.stringify({ level: r.level, zoom: r.zoom, selected: r.selected, undoOk: undone === edited }));

check('no console errors', errors.length === 0, errors.join(' | '));
fs.writeFileSync(`${out}/council-result.txt`, log.join('\n') + '\n');
console.log(log.join('\n'));
await browser.close();
