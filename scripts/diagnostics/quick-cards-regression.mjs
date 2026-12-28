/**
 * Production QuickCardsApp with synthetic IPC; no user data or native windows are touched.
 * Start Vite, set FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE, then run:
 * node scripts/diagnostics/quick-cards-regression.mjs
 * Optional: FLOWHUB_UI_TEST_URL, FLOWHUB_UI_TEST_OUTPUT.
 * Screenshots use an explicitly simulated solid native backdrop for legibility.
 * These checks do not verify Windows Acrylic, taskbar behavior or actual sensors.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.FLOWHUB_PLAYWRIGHT_MODULE;
const executablePath = process.env.FLOWHUB_CHROMIUM_EXECUTABLE;
if (!modulePath || !executablePath) throw new Error('Set FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE to existing dependencies.');
const { chromium } = await import(pathToFileURL(path.resolve(modulePath)).href);
const baseUrl = process.env.FLOWHUB_UI_TEST_URL || 'http://127.0.0.1:1420';
const output = path.resolve(process.env.FLOWHUB_UI_TEST_OUTPUT || path.join(os.tmpdir(), 'flowhub-quick-cards-regression'));
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath });
const report = { timestamp: new Date().toISOString(), boundary: 'Synthetic IPC and simulated screenshot backdrop; no native material, taskbar or real sensors verified.', checks: [], errors: [] };

const fixture = `
import {mockIPC,mockWindows} from '/node_modules/@tauri-apps/api/mocks.js';
import {emit} from '/node_modules/@tauri-apps/api/event.js';
mockWindows('quick-cards');
window.__fixture={visible:true,theme:'light',state:'normal',calls:[],motion:{phase:'open',progress:1,target:1,duration_ms:0,revision:1,edge:'bottom',width:Math.min(860,innerWidth),height:Math.min(250,innerHeight),source_width:236,source_height:36,source_icon_x:13.5,source_icon_y:15.5,scale_factor:1,caption:'快速卡片',reduced_motion:false},settings:['cpu','gpu','memory','todo','focus'].map(id=>({id,enabled:true})),memos:[{id:1,content:'检查今天的通话记录',status:'pending'},{id:2,content:'整理本周工作计划',status:'pending'}],focus:{status:'idle',duration_seconds:1500,remaining_seconds:1500,deadline_at:null,updated_at:0}};
const savedSettings=localStorage.getItem('fixture-quick-cards-settings');
if(savedSettings)window.__fixture.settings=JSON.parse(savedSettings);
window.__emit=emit;
mockIPC((cmd,args={})=>{
  const f=window.__fixture;
  f.calls.push({cmd,args});
  switch(cmd){
    case 'get_settings':return {theme:f.theme,panel_alpha:0.72};
    case 'get_quick_cards_settings':return structuredClone(f.settings);
    case 'set_quick_cards_settings':f.settings=structuredClone(args.cards);localStorage.setItem('fixture-quick-cards-settings',JSON.stringify(f.settings));queueMicrotask(()=>emit('quick-cards:settings-changed'));return f.settings;
    case 'get_quick_cards_window_state':return {visible:f.visible};
    case 'get_quick_cards_motion':return structuredClone(f.motion);
    case 'set_quick_cards_reduced_motion':f.motion.reduced_motion=args.reduced;return null;
    case 'get_workbench_window_state':return {visible:true,pinned:false};
    case 'get_resident_status':return {enabled:true,available:true,reason:null,edge:'bottom',density:'full',scale_factor:1,bounds:null,taskbar_bounds:null};
    case 'get_workbench_items':return [];
    case 'get_workbench_note':return {content:'',updated_at:0};
    case 'get_workbench_focus':return structuredClone(f.focus);
    case 'list_memos':return structuredClone(f.memos);
    case 'set_memo_status':f.memos.find(m=>m.id===args.id).status=args.status;queueMicrotask(()=>emit('memo:changed'));return null;
    case 'workbench_focus_action':
      if(args.action==='start'||args.action==='resume'){f.focus.status='running';f.focus.deadline_at=Date.now()/1000+f.focus.remaining_seconds;}
      if(args.action==='pause'){f.focus.remaining_seconds=Math.ceil(f.focus.deadline_at-Date.now()/1000);f.focus.status='paused';f.focus.deadline_at=null;}
      if(args.action==='reset'){f.focus.status='idle';f.focus.deadline_at=null;f.focus.remaining_seconds=1500;}
      queueMicrotask(()=>emit('workbench:focus-changed'));return null;
    case 'get_system_monitor_snapshot':
      if(f.state==='error')throw new Error('测试夹具：采集失败');
      return {sampled_at_ms:Date.now()-(f.state==='stale'?10000:0),collector_status:'running',issues:[],fps:{status:'stopped'},hardware:f.state==='empty'?[]:[
        {id:'cpu',name:'Synthetic CPU',kind:'cpu',load_percent:f.state==='null'?null:42,temperature_c:56,cores:[],sensors:[]},
        {id:'gpu-1',name:'Synthetic integrated GPU',kind:'gpu',load_percent:8,temperature_c:null,cores:[],sensors:[]},
        {id:'gpu-2',name:'Synthetic discrete GPU',kind:'gpu',load_percent:77,temperature_c:64,cores:[],sensors:[]},
        {id:'memory',name:'Synthetic memory',kind:'memory',load_percent:37,temperature_c:null,cores:[],sensors:[{id:'used',label:'Memory Used',value:12,unit:'GiB'},{id:'total',label:'Memory Total',value:32,unit:'GiB'}]}
      ]};
    default:return /^(list_|get_)/.test(cmd)?[]:null;
  }
},{shouldMockEvents:true});
`;

const context = await browser.newContext({ viewport: { width: 860, height: 250 }, colorScheme: 'light' });
await context.addInitScript(() => localStorage.setItem('flowhub-theme-mode', 'light'));
const page = await context.newPage();
page.on('pageerror', (error) => report.errors.push(error.message));
await page.route(`${baseUrl}/quick-cards.html`, async (route) => {
  const response = await route.fetch();
  const html = (await response.text()).replace(/<script type="module" src="(\/src\/[^\"]+)"[^>]*><\/script>/,
    (_, src) => `<script type="module">${fixture}\nawait import(${JSON.stringify(src)});</script>`);
  await route.fulfill({ response, body: html });
});

async function check(name, action) { await action(); report.checks.push(name); }
async function setState(state) { await page.evaluate(async (next) => { window.__fixture.state = next; await window.__emit('system-monitor:update'); }, state); }
async function emitMotion(update) {
  await page.evaluate(async (next) => {
    const motion = { ...window.__fixture.motion, ...next };
    if (motion.revision >= window.__fixture.motion.revision) window.__fixture.motion = motion;
    await window.__emit('quick-cards:motion', motion);
  }, update);
}
async function nextFrames() {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
// A real HWND drives the WebView's client size. Simulate its width-leading path in CSS pixels.
async function setMorphViewport(progress) {
  const { source_width, source_height, width, height } = await page.evaluate(() => window.__fixture.motion);
  await page.setViewportSize({
    width: Math.round(source_width + (width - source_width) * progress),
    height: Math.round(source_height + (height - source_height) * progress ** 2),
  });
  await nextFrames();
}
async function readCounts() {
  return page.evaluate(() => {
    const commands = ['get_settings', 'get_quick_cards_settings', 'get_quick_cards_window_state', 'get_quick_cards_motion', 'get_workbench_focus', 'list_memos', 'get_system_monitor_snapshot'];
    return Object.fromEntries(commands.map(cmd => [cmd, window.__fixture.calls.filter(call => call.cmd === cmd).length]));
  });
}
async function motionSample() {
  return page.locator('.qc-shell').evaluate(shell => {
    const canvas = shell.querySelector('.qc-canvas');
    return {
      phase: shell.dataset.motionPhase,
      revision: Number(shell.dataset.motionRevision),
      progress: Number(shell.dataset.motionProgress),
      inert: canvas.inert,
      ariaHidden: canvas.getAttribute('aria-hidden'),
      pointerEvents: getComputedStyle(canvas).pointerEvents,
      visibility: getComputedStyle(shell).visibility,
      width: canvas.offsetWidth,
      height: canvas.offsetHeight,
      renderedWidth: canvas.getBoundingClientRect().width,
      renderedHeight: canvas.getBoundingClientRect().height,
      fontSize: getComputedStyle(canvas.querySelector('.qc-focus-time')).fontSize,
    };
  });
}
async function iconSample() {
  return page.locator('.qc-shell').evaluate(shell => {
    const icon = shell.querySelector('.qc-motion-icon');
    const anchor = shell.querySelector('.qc-toolbar-icon-anchor');
    const rect = icon.getBoundingClientRect();
    const slot = anchor.getBoundingClientRect();
    const opacity = element => {
      let alpha = 1;
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return 0;
        alpha *= Number(style.opacity);
      }
      return alpha;
    };
    const marks = shell.querySelectorAll('.qc-motion-icon, .qc-capsule-caption .lucide-layout-grid, .qc-toolbar .lucide-layout-grid');
    return {
      x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
      anchorX: slot.x + slot.width / 2, anchorY: slot.y + slot.height / 2,
      width: rect.width, height: rect.height,
      inside: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      visibleMarks: [...marks].filter(mark => opacity(mark) > 0.01).length,
      panes: [...icon.querySelectorAll('rect')].filter(pane => pane.getBBox().width > 0 && pane.getBBox().height > 0 && getComputedStyle(pane).stroke !== 'none').length,
      opacity: opacity(icon),
      captionOpacity: opacity(shell.querySelector('.qc-capsule-caption')),
      cardsOpacity: opacity(shell.querySelector('.qc-canvas')),
    };
  });
}
async function screenshot(name, theme) {
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)));
  });
  const background = await page.addStyleTag({ content: `html { background: ${theme === 'light' ? '#e8ecf0' : '#20252b'} !important; }` });
  await page.screenshot({ path: path.join(output, `${name}.png`) });
  await background.evaluate((element) => element.remove());
}

try {
  await page.goto(`${baseUrl}/quick-cards.html`);
  await page.locator('.qc-card').nth(4).waitFor();
  await check('five cards, actual hardware values and every GPU', async () => {
    assert.equal(await page.locator('.qc-card').count(), 5);
    await page.getByRole('img', { name: 'CPU使用率：42%' }).waitFor();
    assert.deepEqual(await page.locator('.qc-gpu .qc-device-row > strong').allTextContents(), ['8%', '77%']);
    assert.deepEqual(await page.locator('.qc-gpu .qc-device-row > span').allTextContents(), ['Synthetic integrated GPU', 'Synthetic discrete GPU']);
  });
  await check('native content background stays transparent in light theme', async () => {
    const styles = await page.evaluate(() => ['html', 'body', '#root', '.qc-shell'].map(selector => { const style = getComputedStyle(document.querySelector(selector)); return [style.backgroundColor, style.backgroundImage, style.backdropFilter]; }));
    assert.ok(styles.every(([color, image, blur]) => color === 'rgba(0, 0, 0, 0)' && image === 'none' && blur === 'none'));
  });
  await screenshot('light', 'light');
  await check('setting event reorders cards and hides disabled cards', async () => {
    await page.evaluate(async () => { window.__fixture.settings = ['focus', 'memory', 'gpu', 'todo', 'cpu'].map(id => ({ id, enabled: id !== 'gpu' })); await window.__emit('quick-cards:settings-changed'); });
    await page.waitForFunction(() => document.querySelectorAll('.qc-card').length === 4);
    assert.deepEqual(await page.locator('.qc-card').evaluateAll(cards => cards.map(card => card.getAttribute('aria-label'))), ['专注计时', '内存监控', '待办事项', 'CPU监控']);
  });
  await check('all cards disabled presents settings action', async () => {
    await page.evaluate(async () => { window.__fixture.settings.forEach(card => { card.enabled = false; }); await window.__emit('quick-cards:settings-changed'); });
    await page.getByRole('button', { name: '添加卡片' }).waitFor();
    assert.equal(await page.locator('.qc-card').count(), 0);
    await page.getByRole('button', { name: '添加卡片' }).click();
    assert.ok(await page.evaluate(() => window.__fixture.calls.some(call => call.cmd === 'workbench_open_main_view' && call.args.view === 'settings')));
    await page.evaluate(async () => { window.__fixture.settings = ['cpu', 'gpu', 'memory', 'todo', 'focus'].map(id => ({ id, enabled: true })); await window.__emit('quick-cards:settings-changed'); });
    await page.locator('.qc-card').nth(4).waitFor();
  });
  await check('hidden cards stop reading and reopen with one fresh read per domain', async () => {
    const visible = async (value) => {
      await page.evaluate(async next => {
        window.__fixture.visible = next;
        await window.__emit('quick-cards:window-state', { visible: next });
      }, value);
      await nextFrames();
    };
    await visible(false);
    const before = await readCounts();
    await page.evaluate(async () => {
      for (const name of ['workbench:items-changed', 'workbench:focus-changed', 'memo:changed', 'system-monitor:update']) {
        await window.__emit(name);
      }
    });
    await nextFrames();
    assert.deepEqual(await readCounts(), before);
    await visible(true);
    const after = await readCounts();
    for (const name of ['get_quick_cards_settings', 'get_workbench_focus', 'list_memos', 'get_system_monitor_snapshot']) {
      assert.equal(after[name] - before[name], 1, name);
    }
  });
  await check('complete todo refreshes shared state', async () => {
    await page.getByRole('button', { name: '完成待办：检查今天的通话记录' }).click();
    await page.waitForFunction(() => document.querySelector('.qc-count').textContent === '1');
    assert.equal(await page.getByRole('button', { name: '完成待办：检查今天的通话记录' }).count(), 0);
  });
  await check('focus start, pause, resume and reset', async () => {
    await page.getByRole('button', { name: '开始专注', exact: true }).click();
    await page.getByRole('button', { name: '暂停专注', exact: true }).click();
    await page.getByRole('button', { name: '继续专注', exact: true }).click();
    await page.getByRole('button', { name: '暂停专注', exact: true }).waitFor();
    await page.getByRole('button', { name: '重置专注计时', exact: true }).click();
    await page.getByRole('button', { name: '开始专注', exact: true }).waitFor();
    assert.equal(await page.locator('.qc-focus-time').textContent(), '25:00');
  });
  await check('missing samples display an unavailable value, never zero', async () => {
    await setState('null');
    await page.getByRole('img', { name: 'CPU使用率：暂无读数' }).waitFor();
    assert.equal(await page.locator('.qc-cpu .qc-ring strong').textContent(), '—');
  });
  await check('stale samples hide old CPU, GPU and memory values', async () => {
    await setState('stale');
    await page.getByRole('img', { name: '内存使用率：暂无读数' }).waitFor();
    assert.deepEqual(await page.locator('.qc-gpu .qc-device-row > strong').allTextContents(), ['—', '—']);
  });
  await check('collector failure clears displayed readings', async () => {
    await setState('error');
    await page.getByText('监控暂不可用，可打开系统监控重试').waitFor();
    assert.equal(await page.locator('.qc-cpu .qc-ring strong').textContent(), '—');
  });
  await check('no devices gives truthful empty state', async () => {
    await setState('empty');
    await page.getByText('未取得GPU读数').waitFor();
    assert.equal(await page.locator('.qc-gpu .qc-ring strong').textContent(), '—');
    await setState('normal');
    await page.getByRole('img', { name: 'CPU使用率：42%' }).waitFor();
  });
  await check('dark appearance event updates transparent content and readable foreground', async () => {
    await page.evaluate(async () => { window.__fixture.theme = 'dark'; await window.__emit('appearance:changed'); });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.deepEqual(await page.evaluate(() => { const style = getComputedStyle(document.querySelector('.qc-shell')); return [style.backgroundColor, style.backgroundImage, style.color]; }), ['rgba(0, 0, 0, 0)', 'none', 'rgb(244, 244, 245)']);
  });
  await screenshot('dark', 'dark');
  const beforeMotionReads = await readCounts();
  await check('initial motion preference is sent before native readiness', async () => {
    const calls = await page.evaluate(() => window.__fixture.calls.map(call => call.cmd));
    assert.ok(calls.indexOf('set_quick_cards_reduced_motion') >= 0);
    assert.ok(calls.indexOf('set_quick_cards_reduced_motion') < calls.indexOf('quick_cards_ready'));
    assert.ok(calls.indexOf('get_quick_cards_motion') < calls.indexOf('quick_cards_ready'));
  });
  await check('content keeps its final dimensions and font size while the native viewport morphs', async () => {
    const original = await motionSample();
    await setMorphViewport(0);
    await emitMotion({ phase: 'opening', progress: 0, target: 1, duration_ms: 800, revision: 2 });
    for (const progress of [0, 0.35, 0.7, 1]) {
      await setMorphViewport(progress);
      const sample = await motionSample();
      assert.ok(Math.abs(sample.progress - progress) < 0.01, `content progress follows the measured client at ${progress}`);
      assert.equal(sample.width, 860);
      assert.equal(sample.height, 250);
      assert.equal(sample.renderedWidth, 860, 'the content canvas must not be scaled with the HWND');
      assert.equal(sample.renderedHeight, 250);
      assert.equal(sample.fontSize, original.fontSize);
      assert.equal(sample.inert, true, 'moving content stays non-interactive until native reports open');
    }
    await emitMotion({ phase: 'opening', progress: 1, target: 1, duration_ms: 0, revision: 2 });
    await nextFrames();
    assert.equal((await motionSample()).inert, true, 'full opacity alone must not enable moving controls');
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 2 });
    await nextFrames();
    assert.equal((await motionSample()).inert, false);
  });
  await check('a mid-close reversal continues from current progress and ignores the old close completion', async () => {
    await emitMotion({ phase: 'closing', progress: 1, target: 0, duration_ms: 600, revision: 3 });
    await setMorphViewport(0.6);
    const beforeReverse = await motionSample();
    const markBefore = await iconSample();
    assert.ok(Math.abs(beforeReverse.progress - 0.6) < 0.01);
    assert.equal(beforeReverse.inert, true);
    // The new intent can arrive before its next native geometry frame. Its estimate must not move the visible mark.
    await emitMotion({ phase: 'opening', progress: 0.85, target: 1, duration_ms: 400, revision: 4 });
    await nextFrames();
    const reversed = await motionSample();
    const markAfter = await iconSample();
    assert.equal(markBefore.visibleMarks, 1);
    assert.equal(markAfter.visibleMarks, 1);
    assert.ok(Math.hypot(markAfter.x - markBefore.x, markAfter.y - markBefore.y) < 1, 'the shared icon stays at its visible position on reversal');
    assert.equal(markAfter.cardsOpacity, markBefore.cardsOpacity, 'the newer intent estimate must not advance the fade ahead of the visible window');
    assert.equal(reversed.revision, 4);
    assert.ok(Math.abs(reversed.progress - beforeReverse.progress) < 0.01, 'reversing at the same client size must not jump');
    await setMorphViewport(0.7);
    assert.ok(Math.abs((await motionSample()).progress - 0.7) < 0.01);
    await emitMotion({ phase: 'closed', progress: 0, target: 0, duration_ms: 0, revision: 3 });
    await nextFrames();
    const afterOldCompletion = await motionSample();
    assert.equal(afterOldCompletion.revision, 4);
    assert.equal(afterOldCompletion.phase, 'opening');
    assert.equal(afterOldCompletion.visibility, 'visible');
    await setMorphViewport(1);
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 4 });
    await emitMotion({ phase: 'closed', progress: 0, target: 0, duration_ms: 0, revision: 3 });
    await nextFrames();
    assert.equal((await motionSample()).inert, false, 'an old completion must not disable the new open generation');
    await emitMotion({ phase: 'opening', progress: 0.2, target: 1, duration_ms: 400, revision: 4 });
    await nextFrames();
    assert.equal((await motionSample()).phase, 'open', 'a delayed initial read must not replay a completed segment');
  });
  await check('closing and closed cards cannot be focused or activated', async () => {
    const mutationCount = await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'workbench_focus_action').length);
    await emitMotion({ phase: 'closing', progress: 1, target: 0, duration_ms: 500, revision: 5 });
    await nextFrames();
    let sample = await motionSample();
    assert.equal(sample.inert, true);
    assert.equal(sample.ariaHidden, 'true');
    assert.equal(sample.pointerEvents, 'none');
    assert.equal(await page.locator('.qc-focus-toggle').evaluate(button => {
      document.activeElement?.blur();
      button.focus();
      return document.activeElement === button;
    }), false);
    await page.keyboard.press('Enter');
    await assert.rejects(page.locator('.qc-focus-toggle').click({ timeout: 150 }));
    await emitMotion({ phase: 'closed', progress: 0, target: 0, duration_ms: 0, revision: 5 });
    await nextFrames();
    sample = await motionSample();
    assert.equal(sample.phase, 'closed');
    assert.equal(sample.visibility, 'hidden');
    assert.equal(sample.inert, true);
    assert.equal(await page.getByRole('button', { name: '开始专注', exact: true }).count(), 0);
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 4 });
    assert.equal((await motionSample()).phase, 'closed', 'a stale open completion must not reveal a closed generation');
    assert.equal(await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'workbench_focus_action').length), mutationCount);
    // A hidden WebView can still report the previous open dimensions until Windows shows its first source frame.
    await emitMotion({ phase: 'opening', progress: 0, target: 1, duration_ms: 240, revision: 6 });
    await nextFrames();
    assert.equal((await motionSample()).progress, 0, 'first reveal starts at the capsule even if the hidden client still has its old size');
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 6 });
    await nextFrames();
  });
  await check('motion events and animation frames do not repeat business queries', async () => {
    assert.deepEqual(await readCounts(), beforeMotionReads);
  });
  await check('narrow viewport confines horizontal scroll to cards, keyboard reaches final controls', async () => {
    await page.setViewportSize({ width: 360, height: 250 });
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 7, width: 360 });
    await nextFrames();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth && document.querySelector('.qc-cards').scrollWidth > document.querySelector('.qc-cards').clientWidth));
    await page.getByRole('button', { name: '重置专注计时', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => { const rect = document.activeElement.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth; }));
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    assert.notEqual(outline, 'none');
    await screenshot('narrow', 'dark');
  });
  await check('reduced motion notifies native and settles the content without interpolation', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => window.__fixture.calls.some(call => call.cmd === 'set_quick_cards_reduced_motion' && call.args.reduced === true));
    const duration = await page.getByRole('button', { name: '开始专注', exact: true }).evaluate(element => parseFloat(getComputedStyle(element).transitionDuration));
    assert.ok(duration < 0.01);
    await emitMotion({ phase: 'closing', progress: 1, target: 0, duration_ms: 200, revision: 8, reduced_motion: true });
    await nextFrames();
    assert.equal((await motionSample()).progress, 0);
    assert.equal((await motionSample()).inert, true);
    await emitMotion({ phase: 'closed', progress: 0, target: 0, duration_ms: 0, revision: 8 });
    await emitMotion({ phase: 'opening', progress: 0, target: 1, duration_ms: 240, revision: 9 });
    await nextFrames();
    assert.equal((await motionSample()).progress, 1);
    assert.equal((await motionSample()).inert, true);
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 9 });
    await nextFrames();
    assert.equal((await motionSample()).inert, false);
    const preferencesBefore = await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'set_quick_cards_reduced_motion').length);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(previous => {
      const calls = window.__fixture.calls.filter(call => call.cmd === 'set_quick_cards_reduced_motion');
      return calls.length > previous && calls.at(-1).args.reduced === false;
    }, preferencesBefore);
  });
  await check('the morphing capsule reverses on click and ignores input after closing', async () => {
    const readsBefore = await readCounts();
    const caption = page.locator('.qc-capsule-caption');
    const hideBefore = await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'hide_quick_cards').length);
    await page.setViewportSize({ width: 236, height: 36 });
    await emitMotion({ phase: 'opening', progress: 0.05, target: 1, duration_ms: 1000, revision: 10, reduced_motion: false });
    await caption.click();
    await page.waitForFunction(previous => window.__fixture.calls.filter(call => call.cmd === 'hide_quick_cards').length === previous + 1, hideBefore);
    const showBefore = await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'show_quick_cards').length);
    await emitMotion({ phase: 'closing', progress: 0.15, target: 0, duration_ms: 1000, revision: 11 });
    await caption.click();
    await page.waitForFunction(previous => window.__fixture.calls.filter(call => call.cmd === 'show_quick_cards').length === previous + 1, showBefore);
    await emitMotion({ phase: 'closed', progress: 0, target: 0, duration_ms: 0, revision: 11 });
    await nextFrames();
    assert.equal(await caption.isVisible(), false);
    assert.equal(await caption.evaluate(button => {
      document.activeElement?.blur();
      button.focus();
      return document.activeElement === button;
    }), false);
    await page.keyboard.press('Enter');
    await assert.rejects(caption.click({ timeout: 150 }));
    assert.equal(await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'hide_quick_cards').length), hideBefore + 1);
    assert.equal(await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'show_quick_cards').length), showBefore + 1);
    await page.setViewportSize({ width: 360, height: 250 });
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 12 });
    await nextFrames();
    assert.deepEqual(await readCounts(), readsBefore);
  });
  await check('Escape collapses quick cards', async () => {
    const before = await page.evaluate(() => window.__fixture.calls.filter(call => call.cmd === 'hide_quick_cards').length);
    await page.keyboard.press('Escape');
    await page.waitForFunction(previous => window.__fixture.calls.filter(call => call.cmd === 'hide_quick_cards').length > previous, before);
  });
  await check('one visible four-pane icon travels from the capsule through the empty handoff to the toolbar', async () => {
    const readsBefore = await readCounts();
    for (const [index, edge] of ['bottom', 'top'].entries()) {
      const revision = 13 + index;
      await emitMotion({ phase: 'opening', target: 1, progress: 0, duration_ms: 240, revision, edge, width: 860, height: 250 });
      await setMorphViewport(0);
      const start = await iconSample();
      assert.ok(Math.abs(start.x - 13.5) <= 1 && Math.abs(start.y - 15.5) <= 1, 'starts at the native glyph centre in client coordinates');
      for (const progress of [0.15, 0.35, 0.7, 1]) {
        await setMorphViewport(progress);
        const icon = await iconSample();
        assert.equal(icon.visibleMarks, 1, `${edge} edge at ${progress} has exactly one visible mark`);
        assert.equal(icon.panes, 4);
        assert.ok(icon.inside && icon.opacity > 0.99, `mark remains inside the actual client and opaque at ${progress}`);
        assert.equal(icon.width, 15);
        assert.equal(icon.height, 15);
        if (progress === 0.35) {
          assert.ok(icon.captionOpacity < 0.01 && icon.cardsOpacity < 0.01, 'sample the gap between the two content fades');
          assert.ok(Math.hypot(icon.x - start.x, icon.y - start.y) > 1, 'the mark is moving during the handoff');
        }
      }
      await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision });
      await nextFrames();
      const end = await iconSample();
      assert.ok(Math.abs(end.x - end.anchorX) <= 1 && Math.abs(end.y - end.anchorY) <= 1, 'ends within one CSS pixel of the toolbar slot');
      assert.equal(end.visibleMarks, 1);
    }
    assert.deepEqual(await readCounts(), readsBefore);
  });
  await check('narrow and icon-only capsules keep a visible mark across constrained native layouts', async () => {
    await emitMotion({ phase: 'opening', progress: 0, target: 1, duration_ms: 240, revision: 15, edge: 'bottom', source_width: 36, source_height: 32, source_icon_x: 18, source_icon_y: 16, width: 860, height: 250 });
    await setMorphViewport(0);
    const start = await iconSample();
    assert.ok(Math.abs(start.x - 18) <= 1 && Math.abs(start.y - 16) <= 1);
    await setMorphViewport(0.15);
    assert.equal(await page.locator('.qc-capsule-caption span').isVisible(), false, 'icon-only caption must not flash text as the window widens');
    assert.equal((await iconSample()).visibleMarks, 1);
    await emitMotion({ phase: 'opening', progress: 0, target: 1, duration_ms: 240, revision: 16, source_width: 360, source_height: 36, width: 360, height: 250 });
    await setMorphViewport(0.5);
    assert.ok(Math.abs((await motionSample()).progress - 0.5) < 0.01, 'when width cannot change, recover progress from the changing client height');
    const mark = await iconSample();
    assert.ok(mark.inside && mark.opacity > 0.99);
    assert.equal(mark.visibleMarks, 1);
    await setMorphViewport(1);
    await emitMotion({ phase: 'open', progress: 1, target: 1, duration_ms: 0, revision: 16 });
  });
  await check('workbench settings controls save order and visibility across reload', async () => {
    const workbench = await context.newPage();
    workbench.on('pageerror', (error) => report.errors.push(error.message));
    await workbench.setViewportSize({ width: 1040, height: 740 });
    await workbench.route(`${baseUrl}/workbench.html`, async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(/<script type="module" src="(\/src\/[^\"]+)"[^>]*><\/script>/,
        (_, src) => `<script type="module">${fixture.replace("mockWindows('quick-cards')", "mockWindows('workbench')")}\nawait import(${JSON.stringify(src)});</script>`);
      await route.fulfill({ response, body: html });
    });
    await workbench.goto(`${baseUrl}/workbench.html`);
    await workbench.getByRole('button', { name: '入口设置', exact: true }).click();
    await workbench.getByRole('button', { name: '上移GPU', exact: true }).click();
    await workbench.waitForFunction(() => document.querySelector('.qc-settings-name strong').textContent === 'GPU');
    await workbench.getByRole('checkbox', { name: '显示GPU卡片', exact: true }).uncheck();
    await workbench.waitForFunction(() => JSON.parse(localStorage.getItem('fixture-quick-cards-settings'))[0].enabled === false);
    await workbench.reload();
    await workbench.getByRole('button', { name: '入口设置', exact: true }).click();
    await workbench.getByRole('checkbox', { name: '显示GPU卡片', exact: true }).waitFor();
    assert.equal(await workbench.locator('.qc-settings-name strong').first().textContent(), 'GPU');
    assert.equal(await workbench.getByRole('checkbox', { name: '显示GPU卡片', exact: true }).isChecked(), false);
    await page.reload();
    await page.locator('.qc-card').nth(3).waitFor();
    assert.deepEqual(await page.locator('.qc-card').evaluateAll(cards => cards.map(card => card.getAttribute('aria-label'))), ['CPU监控', '内存监控', '待办事项', '专注计时']);
    await workbench.close();
  });
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
} finally {
  await fs.writeFile(path.join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
  console.log(JSON.stringify({ checks: report.checks.length, errors: report.errors, output }));
}
