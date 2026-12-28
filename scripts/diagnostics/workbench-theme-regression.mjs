/**
 * Production workbench theme regression with synthetic Tauri IPC.
 * Start Vite first, then set FLOWHUB_PLAYWRIGHT_MODULE to playwright/index.mjs
 * and FLOWHUB_CHROMIUM_EXECUTABLE to an existing Chromium executable.
 * Run: node scripts/diagnostics/workbench-theme-regression.mjs [red|green]
 * Optional: FLOWHUB_UI_TEST_URL, FLOWHUB_UI_TEST_OUTPUT.
 * No real settings, microphone, clipboard, files, or native windows are accessed.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.FLOWHUB_PLAYWRIGHT_MODULE;
const executablePath = process.env.FLOWHUB_CHROMIUM_EXECUTABLE;
if (!modulePath || !executablePath) {
  throw new Error('Set FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE to existing local dependencies.');
}
const { chromium } = await import(pathToFileURL(path.resolve(modulePath)).href);
const baseUrl = process.env.FLOWHUB_UI_TEST_URL || 'http://127.0.0.1:1420';
const phase = process.argv[2] || 'green';
const output = path.resolve(process.env.FLOWHUB_UI_TEST_OUTPUT || path.join(os.tmpdir(), 'flowhub-workbench-theme', phase));
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath });
const report = {
  phase,
  timestamp: new Date().toISOString(),
  boundary: 'Production WorkbenchApp with synthetic IPC/settings. Theme behavior and transparent content-layer contract only; native Mica rendering is not verified.',
  checks: [],
  errors: [],
};

function fixture(mode) {
  return `
import {mockIPC,mockWindows,mockConvertFileSrc} from '/node_modules/@tauri-apps/api/mocks.js';
mockWindows('workbench'); mockConvertFileSrc('windows');
window.__themeFixtureMode=${JSON.stringify(mode)};
mockIPC((cmd,args={})=>{
  switch(cmd){
    case 'get_setting': return args.key==='theme'?window.__themeFixtureMode:null;
    case 'get_settings': return {theme:window.__themeFixtureMode,panel_alpha:0.72};
    case 'get_workbench_items':return [];
    case 'get_workbench_note':return {content:'主题回归测试',updated_at:0};
    case 'get_workbench_focus':return {status:'idle',duration_seconds:1500,remaining_seconds:1500,deadline_at:null,updated_at:0};
    case 'get_workbench_window_state':return {visible:true,pinned:false};
    case 'get_resident_status':return {enabled:true,available:true,reason:null,edge:'bottom',density:'full',scale_factor:1,bounds:null,taskbar_bounds:null};
    default: if(/^(list_|get_)/.test(cmd))return [];return null;
  }
},{shouldMockEvents:true});
window.__TAURI__={};
`;
}

async function createWorkbench(mode, systemTheme = 'light', cachedMode = mode) {
  const context = await browser.newContext({ viewport: { width: 1040, height: 720 }, colorScheme: systemTheme });
  await context.addInitScript((mode) => {
    if (mode === null) localStorage.removeItem('flowhub-theme-mode');
    else localStorage.setItem('flowhub-theme-mode', mode);
  }, cachedMode);
  const page = await context.newPage();
  page.on('pageerror', (error) => report.errors.push(error.message));
  await page.route(`${baseUrl}/workbench.html`, async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      /<script type="module" src="(\/src\/[^\"]+)"[^>]*><\/script>/,
      (_, src) => `<script type="module">${fixture(mode)}\nawait import(${JSON.stringify(src)});</script>`,
    );
    await route.fulfill({ response, body: html });
  });
  await page.goto(`${baseUrl}/workbench.html`);
  await page.locator('.wb-shelf.wb-surface').waitFor();
  return { context, page };
}

async function checkTheme(page, label, expectedTheme, expectedFamily) {
  const sample = () => page.evaluate(() => {
    const surface = document.querySelector('.wb-shelf.wb-surface');
    const style = getComputedStyle(surface);
    const shell = getComputedStyle(document.querySelector('.wb-shell'));
    const alpha = color => Number(color.match(/[\d.]+/g)?.[3] ?? 1);
    const transparentRoots = ['html', 'body', '#root'].every(selector => {
      const s = getComputedStyle(document.querySelector(selector));
      return alpha(s.backgroundColor) === 0 && s.backgroundImage === 'none';
    });
    const rgba = style.backgroundColor.match(/[\d.]+/g)?.map(Number) || [];
    // Chromium serializes color-mix as color(srgb r g b / a), with 0..1 channels.
    const divisor = style.backgroundColor.startsWith('color(srgb ') ? 1 : 255;
    const rgb = rgba.slice(0, 3).map(c => c / divisor).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    const textRgb = (style.color.match(/[\d.]+/g) || []).slice(0, 3).map(Number).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return {
      theme: document.documentElement.dataset.theme || null,
      family: document.documentElement.dataset.themeFamily || null,
      surface: style.backgroundColor,
      foreground: style.color,
      foregroundLuminance: textRgb[0] * .2126 + textRgb[1] * .7152 + textRgb[2] * .0722,
      alpha: rgba[3] ?? 1,
      luminance: rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722,
      shell: { background: shell.backgroundColor, image: shell.backgroundImage, alpha: alpha(shell.backgroundColor) },
      transparentRoots,
      colorScheme: style.colorScheme,
      overflow: document.documentElement.scrollWidth > innerWidth || document.querySelector('.wb-shell').scrollWidth > innerWidth,
    };
  });
  let value = await sample();
  const deadline = Date.now() + 1500;
  const matches = v => {
    if (v.theme !== expectedTheme || v.family !== expectedFamily || v.colorScheme !== expectedFamily || v.overflow || !v.transparentRoots) return false;
    if (!(expectedFamily === 'dark' ? v.foregroundLuminance > .35 : v.foregroundLuminance < .18)) return false;
    if (expectedTheme === 'orange-sea') return v.shell.image.includes('gradient') && v.alpha >= .8 && v.luminance < .18;
    // White at 5% is a light tint over native dark Mica, not an opaque white card.
    const expectedAlpha = expectedFamily === 'dark' ? .05 : .5;
    return v.shell.alpha === 0 && v.shell.image === 'none' && v.luminance > .95 && v.alpha > 0 && v.alpha <= .55 && Math.abs(v.alpha - expectedAlpha) < .01;
  };
  while (!matches(value) && Date.now() < deadline) {
    await page.waitForTimeout(50);
    value = await sample();
  }
  await page.waitForTimeout(180);
  value = await sample();
  const passed = matches(value);
  report.checks.push({ label, expectedTheme, expectedFamily, passed, ...value });
  await page.screenshot({ path: path.join(output, `${label}.png`) });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${label}: ${JSON.stringify(value)}`);
}

try {
  const modes = phase === 'red' ? ['dark'] : ['dark', 'light', 'orange-sea'];
  for (const mode of modes) {
    const { context, page } = await createWorkbench(mode);
    await checkTheme(page, `startup-${mode}`, mode, mode === 'light' ? 'light' : 'dark');
    await context.close();
  }
  if (phase !== 'red') {
    for (const cachedMode of ['light', null]) {
      const stale = await createWorkbench('dark', 'light', cachedMode);
      await checkTheme(stale.page, `saved-dark-cache-${cachedMode || 'absent'}`, 'dark', 'dark');
      await stale.context.close();
    }
    const { context, page } = await createWorkbench('dark');
    const settingsWindow = await context.newPage();
    await settingsWindow.goto(`${baseUrl}/theme-bootstrap.js`);
    for (const mode of ['light', 'orange-sea', 'dark']) {
      // A real second same-origin document produces the native browser storage event.
      await settingsWindow.evaluate(mode => localStorage.setItem('flowhub-theme-mode', mode), mode);
      await checkTheme(page, `storage-${mode}`, mode, mode === 'light' ? 'light' : 'dark');
    }
    for (const mode of ['light', 'orange-sea']) {
      await page.evaluate(async mode => {
        window.__themeFixtureMode = mode;
        const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
        await emit('appearance:changed');
      }, mode);
      await checkTheme(page, `backend-event-${mode}`, mode, mode === 'light' ? 'light' : 'dark');
    }
    await context.close();
    const system = await createWorkbench('system', 'dark');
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
  }
} catch (error) {
  report.errors.push(error.stack || String(error));
} finally {
  await browser.close();
  report.passed = report.errors.length === 0 && report.checks.length > 0 && report.checks.every(check => check.passed);
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, passed: report.passed, checks: report.checks.length, errors: report.errors }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
