// Browser checks for the overlay, on demo/index.html, which mounts it on an
// in-memory stand-in for the Go service. Run with: npm run test:browser
// It needs playwright-core (a devDependency) and Chrome: set CHROME_PATH, or
// have Chrome at /usr/bin/google-chrome or the macOS default. Without Chrome
// it skips, unless CI is set, when it fails.
//
// The page carries a strict CSP and a stylesheet hostile to the overlay
// (`body > div { display: none !important; font-size: 41px !important }`).
// Any console error, CSP violation, failed request or request off this
// server fails the check it happens in.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const root = fileURLToPath(new URL('../../', import.meta.url)); // frontend/
const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
if (!chrome) {
  console.log('test/browser.mjs: Chrome not found; set CHROME_PATH. Browser checks skipped.');
  process.exit(process.env.CI ? 1 : 0);
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname.includes('..') || !/^\/(annotate|ui)\//.test(pathname) || pathname.includes('/node_modules/')) { res.writeHead(404).end(); return; }
    const data = await readFile(path.join(root, pathname));
    res.setHeader('Content-Type', types[path.extname(pathname)] || 'application/octet-stream');
    res.end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: chrome, headless: true });

async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const problems = [];
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text()}`); });
  page.on('request', r => { if (!r.url().startsWith(origin + '/') && !r.url().startsWith('data:')) problems.push(`network: ${r.url()}`); });
  page.on('requestfailed', r => problems.push(`failed: ${r.url()}`));
  await page.addInitScript(() => {
    window.violations = [];
    document.addEventListener('securitypolicyviolation', e => window.violations.push(`${e.violatedDirective}: ${e.blockedURI || e.sample || ''}`));
  });
  await page.goto(`${origin}/annotate/demo/index.html`);
  await page.waitForFunction(() => window.demoReady === true);
  const close = async () => {
    const v = await page.evaluate(() => window.violations).catch(() => []);
    problems.push(...v.map(x => `csp: ${x}`));
    await context.close();
    assert.deepEqual(problems, [], 'console errors, CSP violations or network');
  };
  return { page, close };
}

// Helpers that reach into the overlay's shadow root.
const shadow = sel => `[data-wk-annotate] ${sel}`;
const hotkey = page => page.keyboard.press('Control+Shift+KeyA');
const centre = async (page, sel) => {
  const box = await page.locator(sel).first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function comment(page, sel, text, { shift = [] } = {}) {
  await hotkey(page);
  for (const extra of shift) {
    const p = await centre(page, extra);
    await page.mouse.move(p.x, p.y);
    await page.keyboard.down('Shift');
    await page.mouse.click(p.x, p.y);
    await page.keyboard.up('Shift');
  }
  const p = await centre(page, sel);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  await page.locator(shadow('.bubble textarea')).fill(text);
  await page.locator(shadow('.bubble textarea')).press('Enter');
  await page.locator(shadow('.bubble')).waitFor({ state: 'detached' });
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

check('mounts under a strict CSP, styled, despite a hostile page stylesheet', async page => {
  const host = await page.evaluate(() => {
    const el = document.querySelector('[data-wk-annotate]');
    const cs = getComputedStyle(el);
    return { display: cs.display, fontSize: cs.fontSize, sheets: el.shadowRoot.adoptedStyleSheets.length };
  });
  assert.equal(host.display, 'block');
  assert.equal(host.fontSize, '13px');
  assert.equal(host.sheets, 1);
  const chip = await page.locator(shadow('.chip')).textContent();
  assert.match(chip, /Comments/);
});

check('the hotkey picks; the hover label shows the source; the page never sees the click', async page => {
  await hotkey(page);
  assert.equal(await page.evaluate(() => window.overlay.isPicking()), true);
  const p = await centre(page, '#save');
  await page.mouse.move(p.x, p.y);
  const tag = await page.locator(shadow('.hi .tag')).textContent();
  assert.match(tag, /button · wk-button · demo\/index\.html:23/);
  await page.mouse.click(p.x, p.y);
  assert.equal(await page.locator('#log').textContent(), '', 'the click or the submit reached the page');
  assert.equal(await page.evaluate(() => window.overlay.isPicking()), false);
  await page.locator(shadow('.bubble textarea')).waitFor();
  assert.equal(await page.evaluate(() => document.querySelector('[data-wk-annotate]').shadowRoot.activeElement?.localName), 'textarea');
});

check('a comment sends the anchor the agent needs and pins the element', async page => {
  await comment(page, '#save', 'Too far from the form  ');
  const [call] = await page.evaluate(() => window.fake.calls);
  const { anchor, body } = call.Open;
  assert.equal(body, 'Too far from the form');
  assert.equal(anchor.window, 'main');
  assert.match(anchor.page.url, /\/annotate\/demo\/index\.html$/);
  assert.equal(anchor.page.title, 'Annotate demo');
  const [t] = anchor.targets;
  assert.equal(t.selector, '#save');
  assert.equal(t.source, 'demo/index.html:23');
  assert.equal(t.tag, 'button');
  assert.equal(t.component, 'wk-button');
  assert.equal(t.text, 'Save');
  assert.ok(t.box.w > 0 && t.box.h > 0);
  const pin = page.locator(shadow('.pin'));
  assert.equal(await pin.count(), 1);
  assert.equal(await pin.textContent(), '1');
  assert.match(await page.locator(shadow('.chip')).textContent(), /1 with agent/);
});

check('↑ picks the parent; redacted text stays on the page', async page => {
  await hotkey(page);
  const p = await centre(page, '.card.private .secret');
  await page.mouse.move(p.x, p.y);
  await page.keyboard.press('ArrowUp');
  assert.match(await page.locator(shadow('.hi .tag')).textContent(), /^article · demo\/Card\.jsx:4/);
  await page.keyboard.press('ArrowDown');
  assert.match(await page.locator(shadow('.hi .tag')).textContent(), /^p · demo\/Card\.jsx:4/);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.locator(shadow('.bubble textarea')).fill('Email should be masked');
  await page.locator(shadow('.bubble textarea')).press('Enter');
  await page.locator(shadow('.bubble')).waitFor({ state: 'detached' });
  const [call] = await page.evaluate(() => window.fake.calls);
  const [t] = call.Open.anchor.targets;
  assert.equal(t.tag, 'article');
  assert.equal(t.redacted, true);
  assert.equal(t.text, '');
  assert.match(t.selector, /article\.card\.private/);
});

check('shift-click puts several elements on one comment', async page => {
  await comment(page, '.card >> nth=1', 'These should line up', { shift: ['.card >> nth=0'] });
  const [call] = await page.evaluate(() => window.fake.calls);
  assert.equal(call.Open.anchor.targets.length, 2);
  assert.deepEqual(call.Open.anchor.targets.map(t => t.text), ['Where the app keeps its files.', 'How the app updates itself.']);
});

check('the agent replies: the pin and the chip say so, the thread shows it, Resolve hides it', async page => {
  await comment(page, '#save', 'Too far from the form');
  await page.evaluate(() => window.fake.agentReply('0001', 'Moved it into the footer in index.html:23.'));
  await page.locator(shadow('.pin.needs-you')).waitFor();
  assert.match(await page.locator(shadow('.chip')).textContent(), /1 needs you/);
  await page.locator(shadow('.pin')).click();
  const bubble = page.locator(shadow('.bubble'));
  assert.match(await bubble.locator('.state').textContent(), /The agent replied/);
  assert.match(await bubble.locator('.comments').textContent(), /You.*Too far from the form.*Agent.*Moved it into the footer/s);
  await bubble.getByRole('button', { name: 'Resolve' }).click();
  await page.waitForFunction(() => window.fake.threads()[0].turn === 'resolved');
  await bubble.locator('.x').first().click();
  assert.equal(await page.locator(shadow('.pin')).count(), 0, 'a resolved pin is hidden');
  assert.match(await page.locator(shadow('.chip')).textContent(), /Comments/);
});

check('a reply in the thread hands it back to the agent and reopens a resolved one', async page => {
  await comment(page, '#save', 'Too far');
  await page.evaluate(() => window.fake.agentReply('0001', 'Done.'));
  await page.locator(shadow('.pin.needs-you')).click();
  const bubble = page.locator(shadow('.bubble'));
  await bubble.getByRole('button', { name: 'Resolve' }).click();
  await page.waitForFunction(() => window.fake.threads()[0].turn === 'resolved');
  await bubble.locator('textarea').fill('Still off by a few pixels');
  await bubble.locator('textarea').press('Enter');
  await page.waitForFunction(() => window.fake.threads()[0].turn === 'agent');
  assert.equal(await bubble.locator('textarea').inputValue(), '');
  assert.match(await bubble.locator('.state').textContent(), /Waiting on the agent/);
});

check('clicking an element that has an open thread opens that thread', async page => {
  await comment(page, '#save', 'First');
  await hotkey(page);
  const p = await centre(page, '#save');
  await page.mouse.click(p.x, p.y);
  await page.locator(shadow('.bubble .comments')).waitFor();
  assert.match(await page.locator(shadow('.bubble h2')).textContent(), /#1/);
  assert.equal((await page.evaluate(() => window.fake.calls)).length, 1);
});

check('pins follow their element when the layout changes', async page => {
  await comment(page, '#save', 'x');
  const before = await page.locator(shadow('.pin')).boundingBox();
  await page.locator('#move').click();
  await page.waitForFunction(x => {
    const pin = document.querySelector('[data-wk-annotate]').shadowRoot.querySelector('.pin');
    return pin && Math.abs(pin.getBoundingClientRect().left - x) > 150;
  }, before.x);
});

check('Esc stops picking; the link and the form are left alone', async page => {
  await hotkey(page);
  const p = await centre(page, '#link');
  await page.mouse.click(p.x, p.y);
  assert.match(page.url(), /demo\/index\.html$/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape'); // closes the composer (it is empty)
  assert.equal(await page.evaluate(() => window.overlay.isPicking()), false);
  assert.equal(await page.locator(shadow('.bubble')).count(), 0);
  await page.locator('#move').click();
  assert.match(await page.locator('#save').getAttribute('class'), /moved/);
});

check('Esc with text typed asks first', async page => {
  await hotkey(page);
  const p = await centre(page, '#save');
  await page.mouse.click(p.x, p.y);
  const text = page.locator(shadow('.bubble textarea'));
  await text.fill('half a thought');
  await text.press('Escape');
  assert.match(await page.locator(shadow('.bubble .note')).textContent(), /Esc again/);
  await text.press('Escape');
  assert.equal(await page.locator(shadow('.bubble')).count(), 0);
});

check('the inbox groups threads by whose turn it is and opens one', async page => {
  await comment(page, '#save', 'one');
  await comment(page, 'h1', 'two');
  await page.evaluate(() => window.fake.agentReply('0002', 'Made it bigger.'));
  await page.locator(shadow('.pin.needs-you')).waitFor();
  await page.locator(shadow('.chip')).click();
  const inbox = page.locator(shadow('.inbox'));
  assert.match(await inbox.textContent(), /Needs you.*Agent: Made it bigger.*With the agent.*one/s);
  await inbox.locator('.row.needs-you').click();
  assert.match(await page.locator(shadow('.bubble h2')).textContent(), /#2/);
  assert.equal(await page.locator(shadow('.inbox')).count(), 0);
});

check('a failed save keeps the text and says why', async page => {
  await page.evaluate(() => { window.overlay.destroy(); });
  await page.evaluate(async () => {
    const { mount } = await import('../src/index.js');
    window.overlay = mount({
      bindings: { Threads: async () => [], Open: async () => { throw new Error('disk full'); }, Reply() {}, Resolve() {}, Reopen() {} },
    });
  });
  await hotkey(page);
  const p = await centre(page, '#save');
  await page.mouse.click(p.x, p.y);
  const text = page.locator(shadow('.bubble textarea'));
  await text.fill('keep me');
  await text.press('Enter');
  await page.locator(shadow('.bubble .note.error')).waitFor();
  assert.match(await page.locator(shadow('.bubble .note')).textContent(), /disk full/);
  assert.equal(await text.inputValue(), 'keep me');
});

check('destroy removes the overlay and gives the page its clicks back', async page => {
  await hotkey(page);
  await page.evaluate(() => window.overlay.destroy());
  assert.equal(await page.locator('[data-wk-annotate]').count(), 0);
  await page.locator('#move').click();
  assert.match(await page.locator('#save').getAttribute('class'), /moved/);
});

let failed = 0;
for (const { name, fn } of checks) {
  const { page, close } = await open();
  try {
    await fn(page);
    await close();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed++;
    console.log(`not ok - ${name}\n  ${String(err.stack || err).split('\n').slice(0, 6).join('\n  ')}`);
    await close().catch(() => {});
  }
}
await browser.close();
server.close();
console.log(failed ? `${failed} of ${checks.length} browser checks failed` : `${checks.length} browser checks passed`);
process.exit(failed ? 1 : 0);
