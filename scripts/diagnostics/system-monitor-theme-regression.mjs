/**
 * Production system-monitor theme regression with synthetic Tauri IPC.
 * Start Vite, then set FLOWHUB_PLAYWRIGHT_MODULE to playwright/index.mjs and
 * FLOWHUB_CHROMIUM_EXECUTABLE to an existing Chromium executable.
 * Run: node scripts/diagnostics/system-monitor-theme-regression.mjs [red|green]
 * Optional: FLOWHUB_UI_TEST_URL, FLOWHUB_UI_TEST_OUTPUT.
 * No native hardware, settings, processes, or user data are accessed.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.FLOWHUB_PLAYWRIGHT_MODULE;
const executablePath = process.env.FLOWHUB_CHROMIUM_EXECUTABLE;
if (!modulePath || !executablePath) throw new Error('Set FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE to existing local dependencies.');
const { chromium } = await import(pathToFileURL(path.resolve(modulePath)).href);
const baseUrl = process.env.FLOWHUB_UI_TEST_URL || 'http://127.0.0.1:1420';
const phase = process.argv[2] || 'green';
const output = path.resolve(process.env.FLOWHUB_UI_TEST_OUTPUT || path.join(os.tmpdir(), 'flowhub-system-monitor-theme', phase));
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath });
const report = { phase, timestamp: new Date().toISOString(), boundary: 'Production SystemMonitorApp with synthetic IPC/settings. Theme behavior and transparent content-layer contract only; native Acrylic rendering and actual sensor collection are not verified.', checks: [], errors: [] };

function fixture(mode, compact, state) {
  return `
import {mockIPC,mockWindows,mockConvertFileSrc} from '/node_modules/@tauri-apps/api/mocks.js';
mockWindows('system-monitor'); mockConvertFileSrc('windows');
window.__themeFixtureMode=${JSON.stringify(mode)};
window.__monitorFixtureState=${JSON.stringify(state)};
window.__monitorWindow={compact:${compact},pinned:false,click_through:false,dock:'free'};
mockIPC((cmd,args={})=>{
  switch(cmd){
    case 'get_setting':return args.key==='theme'?window.__themeFixtureMode:null;
    case 'get_settings':return {theme:window.__themeFixtureMode,panel_alpha:0.72};
    case 'get_system_monitor_window_state':return window.__monitorWindow;
    case 'set_system_monitor_window':window.__monitorWindow={...window.__monitorWindow,...(args.update||args)};return window.__monitorWindow;
    case 'get_system_monitor_snapshot':
      if(window.__monitorFixtureState==='error')throw new Error('测试夹具：硬件采集暂不可用');
      return {sampled_at_ms:Date.now(),collector_status:window.__monitorFixtureState==='empty'?'stopped':'running',issues:[],fps:{status:'stopped',process_id:null,process_name:null,fps:null,frame_time_ms:null,message:null},hardware:window.__monitorFixtureState==='empty'?[]:[
        {id:'fixture-cpu',name:'Synthetic CPU · 8 cores',kind:'cpu',load_percent:42,temperature_c:56,cores:[25,43,67,52,31,46,27,45],sensors:[{id:'fixture-power',label:'CPU Package',value:45,unit:'W'}]},
        {id:'fixture-memory',name:'Synthetic Memory · 32 GB',kind:'memory',load_percent:37,temperature_c:null,cores:[],sensors:[{id:'fixture-memory-used',label:'Memory Used',value:12,unit:'GB'}]}
      ]};
    default:if(/^(list_|get_)/.test(cmd))return [];return null;
  }
},{shouldMockEvents:true});
window.__TAURI__={};
`;
}

async function createMonitor(mode, { compact = false, systemTheme = 'light', cachedMode = mode, state = 'normal' } = {}) {
  const context = await browser.newContext({ viewport: compact ? { width: 360, height: 250 } : { width: 420, height: 820 }, colorScheme: systemTheme });
  await context.addInitScript(mode => {
    if (mode === null) localStorage.removeItem('flowhub-theme-mode');
    else localStorage.setItem('flowhub-theme-mode', mode);
  }, cachedMode);
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.route(`${baseUrl}/system-monitor.html`, async route => {
    const response = await route.fetch();
    const html = (await response.text()).replace(/<script type="module" src="(\/src\/[^\"]+)"[^>]*><\/script>/,
      (_, src) => `<script type="module">${fixture(mode, compact, state)}\nawait import(${JSON.stringify(src)});</script>`);
    await route.fulfill({ response, body: html });
  });
  await page.goto(`${baseUrl}/system-monitor.html`);
  await page.locator(compact ? '.sm-shell.is-compact' : state === 'normal' ? '.sm-hardware' : state === 'error' ? '.sm-error' : '.sm-empty').first().waitFor();
  return { context, page };
}

function colorMetrics(value) {
  const channels = value.match(/[\d.]+/g)?.map(Number) || [];
  const divisor = value.startsWith('color(srgb ') ? 1 : 255;
  const rgb = channels.slice(0, 3).map(c => c / divisor).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return { alpha: channels[3] ?? 1, luminance: rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 };
}

async function checkTheme(page, label, expectedTheme, expectedFamily, expectedState = 'normal') {
  const sample = async () => {
    const value = await page.evaluate(() => {
      const styles = {};
      for (const [name, selector] of Object.entries({ html: 'html', body: 'body', root: '#root', panel: '.sm-shell', card: '.sm-hardware', input: '#sm-process-id', select: '#sm-dock-edge', error: '.sm-error', empty: '.sm-empty strong', metric: '.sm-compact-metric .sm-metric' })) {
        const el = document.querySelector(selector);
        if (el) { const s = getComputedStyle(el); styles[name] = { background: s.backgroundColor, image: s.backgroundImage, foreground: s.color, colorScheme: s.colorScheme }; }
      }
      return { theme: document.documentElement.dataset.theme || null, family: document.documentElement.dataset.themeFamily || null, compact: document.querySelector('.sm-shell').classList.contains('is-compact'), overflow: document.documentElement.scrollWidth > innerWidth || document.querySelector('.sm-shell').scrollWidth > innerWidth, styles };
    });
    for (const style of Object.values(value.styles)) {
      const stops = style.image.match(/(?:rgba?|color)\([^)]*\)/g) || [];
      const base = colorMetrics(style.background);
      style.backgroundMetrics = base.alpha > 0 ? base : colorMetrics(stops.at(-1) || style.background);
      style.foregroundMetrics = colorMetrics(style.foreground);
    }
    return value;
  };
  const matches = value => {
    if (value.theme !== expectedTheme || value.family !== expectedFamily || value.overflow) return false;
    if (!['html', 'body', 'root'].every(name => value.styles[name]?.backgroundMetrics.alpha === 0 && value.styles[name]?.image === 'none')) return false;
    const panel = value.styles.panel;
    const card = value.styles.card;
    if (expectedTheme === 'orange-sea') {
      if (!panel.image.includes('gradient') || panel.backgroundMetrics.luminance >= .18) return false;
      if (card && !(card.backgroundMetrics.alpha >= .8 && card.backgroundMetrics.luminance < .18)) return false;
    } else {
      if (panel.backgroundMetrics.alpha !== 0 || panel.image !== 'none') return false;
      const expectedAlpha = expectedFamily === 'dark' ? .05 : .5;
      if (card && !(card.backgroundMetrics.luminance > .95 && card.backgroundMetrics.alpha > 0 && card.backgroundMetrics.alpha <= .55 && Math.abs(card.backgroundMetrics.alpha - expectedAlpha) < .01)) return false;
    }
    // Inputs and error feedback remain readable local surfaces, never full-window overlays.
    const surfaces = value.compact ? [] : ['input', ...(expectedState === 'error' ? ['error'] : [])];
    if (!surfaces.every(name => {
      const metrics = value.styles[name]?.backgroundMetrics;
      return metrics && metrics.alpha > .05 && (expectedFamily === 'dark' ? metrics.luminance < .18 : metrics.luminance > .5);
    })) return false;
    const text = value.styles[value.compact ? 'metric' : expectedState === 'empty' ? 'empty' : 'panel']?.foregroundMetrics;
    if (!text || !(expectedFamily === 'dark' ? text.luminance > .35 : text.luminance < .18)) return false;
    if (expectedState === 'error') {
      const error = value.styles.error;
      if (!error) return false;
      const levels = [error.backgroundMetrics.luminance, error.foregroundMetrics.luminance].sort((a, b) => b - a);
      error.contrast = (levels[0] + .05) / (levels[1] + .05);
      if (error.contrast < 4.5) return false;
    }
    if (expectedState === 'empty' && !value.styles.empty) return false;
    return value.compact || value.styles.select?.colorScheme === expectedFamily;
  };
  let value = await sample();
  const deadline = Date.now() + 1800;
  while (!matches(value) && Date.now() < deadline) { await page.waitForTimeout(50); value = await sample(); }
  // Controls transition for 150 ms; archive their final computed colors.
  await page.waitForTimeout(180);
  value = await sample();
  const passed = matches(value);
  report.checks.push({ label, expectedTheme, expectedFamily, expectedState, passed, ...value });
  await page.screenshot({ path: path.join(output, `${label}.png`) });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${label}: ${JSON.stringify(value)}`);
}

try {
  for (const mode of phase === 'red' ? ['dark'] : ['dark', 'light', 'orange-sea']) {
    for (const compact of [false, true]) {
      const test = await createMonitor(mode, { compact });
      await checkTheme(test.page, `startup-${compact ? 'compact' : 'regular'}-${mode}`, mode, mode === 'light' ? 'light' : 'dark');
      await test.context.close();
    }
  }
  if (phase !== 'red') {
    const stale = await createMonitor('dark', { cachedMode: 'light' });
    await checkTheme(stale.page, 'saved-dark-cache-light', 'dark', 'dark');
    await stale.context.close();
    const { context, page } = await createMonitor('dark');
    const settings = await context.newPage();
    await settings.goto(`${baseUrl}/theme-bootstrap.js`);
    for (const mode of ['light', 'orange-sea', 'dark']) {
      await settings.evaluate(mode => localStorage.setItem('flowhub-theme-mode', mode), mode);
      await checkTheme(page, `storage-${mode}`, mode, mode === 'light' ? 'light' : 'dark');
    }
    for (const mode of ['light', 'orange-sea']) {
      await page.evaluate(async mode => { window.__themeFixtureMode = mode; const { emit } = await import('/node_modules/@tauri-apps/api/event.js'); await emit('appearance:changed'); }, mode);
      await checkTheme(page, `backend-event-${mode}`, mode, mode === 'light' ? 'light' : 'dark');
    }
    await page.getByRole('button', { name: '切换紧凑悬浮', exact: true }).click();
    await page.locator('.is-compact').waitFor();
    await page.setViewportSize({ width: 360, height: 250 });
    await checkTheme(page, 'switch-to-compact-orange-sea', 'orange-sea', 'dark');
    await settings.evaluate(() => localStorage.setItem('flowhub-theme-mode', 'light'));
    await checkTheme(page, 'compact-storage-light', 'light', 'light');
    await context.close();
    const system = await createMonitor('system', { systemTheme: 'dark' });
    await checkTheme(system.page, 'system-start-dark', 'dark', 'dark');
    await system.page.emulateMedia({ colorScheme: 'light' });
    await checkTheme(system.page, 'system-switch-light', 'light', 'light');
    await system.page.emulateMedia({ colorScheme: 'dark' });
    await checkTheme(system.page, 'system-switch-dark', 'dark', 'dark');
    const systemSettings = await system.context.newPage();
    await systemSettings.goto(`${baseUrl}/theme-bootstrap.js`);
    await systemSettings.evaluate(() => localStorage.setItem('flowhub-theme-mode', 'light'));
    await checkTheme(system.page, 'system-to-fixed-light', 'light', 'light');
    await system.page.emulateMedia({ colorScheme: 'light' });
    await system.page.emulateMedia({ colorScheme: 'dark' });
    await checkTheme(system.page, 'fixed-light-ignores-os-dark', 'light', 'light');
    await systemSettings.evaluate(() => localStorage.setItem('flowhub-theme-mode', 'orange-sea'));
    await checkTheme(system.page, 'fixed-orange-sea', 'orange-sea', 'dark');
    await system.page.emulateMedia({ colorScheme: 'light' });
    await checkTheme(system.page, 'fixed-orange-ignores-os-light', 'orange-sea', 'dark');
    await system.context.close();
    for (const mode of ['dark', 'light', 'orange-sea']) {
      for (const state of ['empty', 'error']) {
        const test = await createMonitor(mode, { state });
        await checkTheme(test.page, `${state}-${mode}`, mode, mode === 'light' ? 'light' : 'dark', state);
        await test.context.close();
      }
    }
  }
} catch (error) { report.errors.push(error.stack || String(error)); }
finally {
  await browser.close();
  report.passed = report.errors.length === 0 && report.checks.length > 0 && report.checks.every(check => check.passed);
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, passed: report.passed, checks: report.checks.length, errors: report.errors }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
