/**
 * Production launcher/settings content-layer contract, using synthetic Tauri IPC.
 * Start Vite and set FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE.
 * Run: node scripts/diagnostics/main-material-regression.mjs
 * Optional: FLOWHUB_UI_TEST_URL, FLOWHUB_UI_TEST_OUTPUT.
 * Browser checks do not establish native Acrylic rendering.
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
const output = path.resolve(process.env.FLOWHUB_UI_TEST_OUTPUT || path.join(os.tmpdir(), 'flowhub-native-material-content', 'green-main'));
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath });
const report = { timestamp: new Date().toISOString(), boundary: 'Production launcher/settings with isolated synthetic IPC; only content transparency, theme and rendered-content checks, not native Acrylic proof.', checks: [], errors: [] };

function fixture(mode) {
  return `
import {mockIPC,mockWindows,mockConvertFileSrc} from '/node_modules/@tauri-apps/api/mocks.js';
mockWindows('main');mockConvertFileSrc('windows');
mockIPC((cmd,args={})=>{switch(cmd){
case 'plugin:app|version':return '0.4.0';
case 'get_settings':return {theme:${JSON.stringify(mode)},panel_alpha:.90,launcher_view:'grid',hide_on_blur:true,always_on_top:false,auto_update:false,companion_enabled:false,companion_paused:false,clipboard_keep_days:30,clipboard_auto_paste:true,system_proxy_enabled:false,llm_base_url:'',llm_api_key:'',llm_model:'',llm_thinking_mode:false,shell_permission_mode:'confirm_all'};
case 'get_setting':return args.key==='theme'?${JSON.stringify(mode)}:args.key==='guide.onboarding_completed'?'1':null;
case 'get_recent_apps':return [{name:'测试记事本',path:'fixture://notepad',icon:null,pinyin_initials:'csjsb'}];
case 'get_resident_status':return {enabled:true,available:true,reason:null,edge:'bottom',density:'full',scale_factor:1,bounds:null,taskbar_bounds:null};
case 'check_version_changelog':return {is_new_version:false,current_version:'0.4.0',changelog:null,unread_changelogs:[]};
case 'scan_plugins':case 'sync_plugin_shortcuts':return [];
case 'plugin:window|scale_factor':return 1;
case 'plugin:window|inner_size':return {width:900,height:600};
case 'plugin:window|is_maximized':return false;
case 'plugin:window|is_visible':return true;
case 'get_memory_status':return {enabled:false};
default:if(/^(list_|get_|search_)/.test(cmd))return [];return null;
}},{shouldMockEvents:true});window.__TAURI__={};
`;
}

try {
  for (const mode of ['dark', 'light', 'orange-sea']) {
    const context = await browser.newContext({ viewport: { width: 900, height: 600 }, colorScheme: mode === 'light' ? 'light' : 'dark' });
    await context.addInitScript(mode => localStorage.setItem('flowhub-theme-mode', mode), mode);
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.route(`${baseUrl}/`, async route => {
      const response = await route.fetch();
      const html = (await response.text()).replace(/<script type="module" src="(\/src\/[^\"]+)"[^>]*><\/script>/,
        (_, src) => `<script type="module">${fixture(mode)}\nawait import(${JSON.stringify(src)});</script>`);
      await route.fulfill({ response, body: html });
    });
    await page.goto(baseUrl);
    await page.getByRole('combobox').waitFor();
    for (const view of ['launcher', 'settings']) {
      if (view === 'settings') await page.evaluate(async () => { const { useAppStore } = await import('/src/stores/appStore.ts'); useAppStore.getState().setActiveView('settings'); });
      await page.waitForTimeout(300);
      const value = await page.evaluate(() => {
        const visible = el => { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
        const style = el => { const s = getComputedStyle(el); return { background: s.backgroundColor, image: s.backgroundImage, alpha: Number(s.backgroundColor.match(/[\d.]+/g)?.[3] ?? 1), foreground: s.color, scheme: s.colorScheme }; };
        return {
          theme: document.documentElement.dataset.theme,
          family: document.documentElement.dataset.themeFamily,
          roots: ['html', 'body', '#root'].map(selector => style(document.querySelector(selector))),
          panels: [...document.querySelectorAll('.panel-glass')].filter(visible).map(style),
          visibleButtons: [...document.querySelectorAll('button')].filter(visible).length,
          hasCombobox: [...document.querySelectorAll('[role="combobox"]')].some(visible),
          hasSettings: document.body.innerText.includes('设置'),
          visibleTextLength: document.body.innerText.trim().length,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      const expectedFamily = mode === 'light' ? 'light' : 'dark';
      const passed = value.theme === mode && value.family === expectedFamily && !value.overflow && value.visibleButtons >= 3 && value.visibleTextLength > 20 &&
        (view === 'launcher' ? value.hasCombobox : value.hasSettings) && value.roots.every(s => s.alpha === 0 && s.image === 'none') && value.panels.length > 0 &&
        value.panels.every(s => s.scheme === expectedFamily && (mode === 'orange-sea' ? s.image.includes('gradient') : s.alpha === 0 && s.image === 'none'));
      report.checks.push({ label: `${mode}-${view}`, passed, ...value });
      await page.screenshot({ path: path.join(output, `${mode}-${view}.png`) });
      console.log(`${passed ? 'PASS' : 'FAIL'} ${mode}-${view}: ${JSON.stringify(value)}`);
    }
    await context.close();
  }
} catch (error) { report.errors.push(error.stack || String(error)); }
finally {
  await browser.close();
  report.passed = report.errors.length === 0 && report.checks.length === 6 && report.checks.every(check => check.passed);
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, passed: report.passed, checks: report.checks.length, errors: report.errors }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
