// Walkthrough of every chapter. Usage: node e2e/walkthrough.mjs [url] [outdir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const [url = 'http://127.0.0.1:8417/', out = './e2e-out'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const log = [];
const check = (name, ok, extra = '') => { log.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });

await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
const level = () => page.evaluate(() => state.level);
const next = async () => { await page.click('#next'); await page.waitForTimeout(150); };
const toPage = (p) => page.evaluate((p) => { const r = svg.getBoundingClientRect(); const s = toScreen(p); return { x: s.x + r.left, y: s.y + r.top }; }, p);
const handle = (kind, i, side, dir) => page.evaluate(([kind, i, side, dir]) => {
  const h = handlesOf(selectedShape()).find((h) => h.kind === kind && (i == null || h.i === i) && (!side || h.side === side) && (!dir || (h.dir.x === dir[0] && h.dir.y === dir[1])));
  const r = svg.getBoundingClientRect(), s = toScreen(h.at); return { x: s.x + r.left, y: s.y + r.top };
}, [kind, i, side, dir]);
const drag = async (a, b, mods = []) => {
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(a.x + (b.x - a.x) * k / 10, a.y + (b.y - a.y) * k / 10);
  await page.mouse.up();
  for (const m of mods) await page.keyboard.up(m);
  await page.waitForTimeout(80);
};
const doc = () => page.evaluate(() => JSON.parse(JSON.stringify(state.doc)));

check('starts at chapter 0', (await level()) === 0);
check('empty-canvas message', (await page.locator('svg text.empty').count()) === 1);
await shot('00-empty');

await next(); check('ch1 renders path', (await page.locator('#content path').count()) === 1);
await next(); await page.fill('#dcT', '0.6'); await page.dispatchEvent('#dcT', 'input');
await page.waitForTimeout(100);
check('ch2 de Casteljau drawn', (await page.locator('#overlay polyline').count()) >= 3); await shot('02-bezier');

await next(); // viewport
const c = await toPage({ x: 0, y: 0 });
await page.mouse.move(c.x + 200, c.y + 100);
await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control');
await page.waitForTimeout(100);
const z = await page.evaluate(() => state.cam.zoom);
check('ctrl+wheel zooms', z > 1.3, `z=${z.toFixed(2)}`);
await page.click('#resetView');

await next(); // hit testing
const onCurve = await toPage({ x: 150 * Math.SQRT1_2, y: -150 * Math.SQRT1_2 });
await page.mouse.move(onCurve.x, onCurve.y); await page.waitForTimeout(100);
const hk = await page.evaluate(() => state.hover?.kind);
check('hover finds curve', hk === 'curve', hk);
await shot('04-probe');

await next(); // drag
const before = await doc();
await drag(await handle('out', 0), { x: (await handle('out', 0)).x + 40, y: (await handle('out', 0)).y - 30 });
const after = await doc();
const n0 = after.shapes[0].nodes[0];
const collinear = Math.abs(n0.out.x * n0.in.y - n0.out.y * n0.in.x) < 1e-6 && (n0.out.x * n0.in.x + n0.out.y * n0.in.y) < 0;
check('handle drag changed doc', JSON.stringify(before) !== JSON.stringify(after));
check('smooth node stays collinear', collinear);

await next(); // create
await page.focus('#dcT'); await page.mouse.click(c.x + 300, c.y - 250); await page.keyboard.press('e');
const e0 = await toPage({ x: 200, y: 150 }), e1 = await toPage({ x: 320, y: 250 });
await drag(e0, e1);
check('ellipse created', (await doc()).shapes.length === 2);
check('tool back to edit', (await page.evaluate(() => state.tool)) === 'edit');
await page.keyboard.press('Delete');
check('delete removes shape', (await doc()).shapes.length === 1);

await next(); // undo
await page.click('#restart'); for (let i = 0; i < 7; i++) await next();
const snap = JSON.stringify(await doc());
const nd = await handle('node', 1);
await drag(nd, { x: nd.x + 60, y: nd.y });
check('one drag = one undo step', (await page.evaluate(() => state.past.length)) === 1);
await page.keyboard.press('Control+z');
check('undo restores', JSON.stringify(await doc()) === snap);
await page.keyboard.press('Control+Shift+z');
check('redo reapplies', JSON.stringify(await doc()) !== snap);
await page.keyboard.press('Control+z');
const sel = await handle('node', 1); await page.mouse.click(sel.x, sel.y);
check('click without change adds no step', (await page.evaluate(() => state.past.length)) === 0);

await next(); await next(); await next(); // transform, stroke, width
// the clip's move: thin the top and bottom
for (const i of [0, 2]) {
  const a = await handle('width', i, 'right'), nn = await handle('node', i);
  await drag(a, { x: a.x + (nn.x - a.x) * 0.7, y: a.y + (nn.y - a.y) * 0.7 });
}
const w = (await doc()).shapes[0].nodes;
check('top/bottom width thinned', w[0].width.left < 20 && w[2].width.left < 20 && w[1].width.left === 30, `top ${w[0].width.left.toFixed(1)}|${w[0].width.right.toFixed(1)}`);
const sh = await handle('resize', null, null, [0, 1]);
await drag(sh, { x: sh.x, y: sh.y + 140 });
const n = (await doc()).shapes[0].nodes;
check('resize scales vertically only', Math.abs(n[1].at.x - 150) < 0.01 && n[2].at.y - n[0].at.y > 360, `h=${(n[2].at.y - n[0].at.y).toFixed(1)}`);
await shot('10-width');

await next(); // tension
for (let i = 0; i < 4; i++) {
  const t = await handle('tension', i), corner = await page.evaluate((i) => { const P = tensionCorner(segments(selectedShape())[i]); const r = svg.getBoundingClientRect(), s = toScreen(P); return { x: s.x + r.left, y: s.y + r.top }; }, i);
  await drag(t, { x: t.x + (corner.x - t.x) * 0.35, y: t.y + (corner.y - t.y) * 0.35 });
}
const ten = await page.evaluate(() => segments(selectedShape()).map(tensionOf));
check('tension increased', ten.every((t) => t > 0.65), ten.map((t) => t.toFixed(2)).join(','));
const tt = await handle('tension', 0); await page.mouse.move(tt.x, tt.y); await page.waitForTimeout(80);
await shot('11-tension');

await next(); // preview & export
await page.keyboard.press('p'); await page.waitForTimeout(100);
check('preview hides chrome', (await page.locator('#overlay *').count()) === 0);
await shot('12-preview');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportBtn')]);
const svgText = fs.readFileSync(await dl.path(), 'utf8');
fs.writeFileSync(`${out}/outline.svg`, svgText);
check('export is svg with path', svgText.startsWith('<svg') && svgText.includes('<path d="M'));
await page.keyboard.press('p');

await next(); // map
await page.locator('section[data-ch="9"] .compare').click();
check('compare lowers level', (await page.evaluate(() => state.override)) === 8 && !(await page.isHidden('#banner')));
await shot('13-compare-no-stroke');
await page.click('#restore');

const mob = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mob.goto(url); await mob.waitForTimeout(300);
await mob.screenshot({ path: `${out}/mobile.png` });

check('no console errors', errors.length === 0, errors.join(' | '));
fs.writeFileSync(`${out}/result.txt`, log.join('\n') + '\n');
console.log(log.join('\n'));
await browser.close();
