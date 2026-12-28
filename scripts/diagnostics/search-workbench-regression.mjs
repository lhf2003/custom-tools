/**
 * Run against Vite with FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE.
 * Controlled IPC promises, no access to installed applications or user data.
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(pathToFileURL(process.env.FLOWHUB_PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch({ executablePath: process.env.FLOWHUB_CHROMIUM_EXECUTABLE, headless: true });
const baseUrl = process.env.FLOWHUB_UI_TEST_URL || 'http://127.0.0.1:1420';
const errors = [];
let passed = 0;

async function openWindow(label, route) {
  const page = await browser.newPage({ viewport: { width: 1040, height: 720 } });
  page.setDefaultTimeout(25000);
  page.on('pageerror', err => { errors.push(err.message); console.error(err.message); });
  page.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0, 280)); });
  await page.route(baseUrl + route, async request => {
    const response = await request.fetch({ maxRetries: 2 });
    const fixture = [
      "import {mockIPC,mockWindows,mockConvertFileSrc} from '/node_modules/@tauri-apps/api/mocks.js';",
      "import {emit} from '/node_modules/@tauri-apps/api/event.js';",
      "mockWindows(" + JSON.stringify(label) + "); mockConvertFileSrc('windows');",
      "window.__TAURI__={}; window.emitTest=emit;",
      "window.test={visible:true, calls:[], hold:{}, note:'初始内容', failSave:false};",
      "mockIPC(" + mockCommand.toString() + ",{shouldMockEvents:true});",
    ].join('\n');
    const body = (await response.text()).replace(/<script type="module" src="(\/src\/[^"]+)"[^>]*><\/script>/,
      (_, src) => '<script type="module">' + fixture + '\nawait import(' + JSON.stringify(src) + ');</script>');
    await request.fulfill({ response, body });
  });
  await page.goto(baseUrl + route, { timeout: 90000 });
  return page;
}

async function mockCommand(cmd, args = {}) {
  const f = window.test;
  f.calls.push({ cmd, args });
  if (f.hold[cmd] === true) await new Promise(resolve => { f.hold[cmd] = resolve; });
  switch (cmd) {
    case 'plugin:app|version': return '0.4.1';
    case 'plugin:window|is_maximized': return false;
    case 'scan_plugins':
    case 'sync_plugin_shortcuts': return [];
    case 'get_memory_status': return { enabled: false };
    case 'get_settings': return { theme: 'light', panel_alpha: 0.72, launcher_view: 'grid', companion_enabled: false, auto_update: false };
    case 'get_setting': return args.key === 'guide.onboarding_completed' ? '1' : null;
    case 'check_version_changelog': return { is_new_version: false, unread_changelogs: [] };
    case 'plugin:window|scale_factor': return 1;
    case 'plugin:window|inner_size': return { width: 900, height: 600 };
    case 'plugin:window|is_visible': return true;
    case 'get_resident_status': return { enabled: true, available: true, edge: 'bottom', density: 'full' };
    case 'search_apps': return [{ name: 'app-' + args.query, path: 'mock://' + args.query }];
    case 'memory_search': return [{ id: 1, source: 'web', url: 'https://example.org/' }];
    case 'get_workbench_window_state': return { visible: f.visible, pinned: false };
    case 'get_workbench_focus': return { status: 'idle', duration_seconds: 1500, remaining_seconds: 1500, deadline_at: null };
    case 'get_workbench_note': return { content: f.note, updated_at: 1 };
    case 'workbench_save_note':
      if (f.failSave) throw new Error('模拟保存失败');
      f.note = args.content;
      return { content: f.note, updated_at: 2 };
    default: return /^(get_|list_)/.test(cmd) ? [] : null;
  }
}

async function check(name, run) {
  await run();
  console.log('PASS', name);
  passed++;
}
const frame = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const hold = (page, cmd) => page.evaluate(c => { window.test.hold[c] = true; }, cmd);
const pending = (page, cmd) => page.waitForFunction(c => typeof window.test.hold[c] === 'function', cmd);
const release = async (page, cmd) => {
  await page.evaluate(c => { window.test.hold[c](); delete window.test.hold[c]; }, cmd);
  await frame(page);
};
const calls = (page, cmd) => page.evaluate(c => window.test.calls.filter(call => call.cmd === c).map(call => call.args), cmd);
const emit = async (page, event) => {
  await page.evaluate(name => window.emitTest(name), event);
  await frame(page);
};

try {
  const main = await openWindow('main', '/');
  const input = main.getByRole('combobox');
  await input.waitFor({ timeout: 45000 });
  const memory = main.getByRole('option').filter({ hasText: '记忆检索' });
  await check('recent apps stay idle until the next window show', async () => {
    await main.getByText('app-', { exact: true }).waitFor();
    const initial = (await calls(main, 'get_recent_apps')).length;
    await frame(main);
    assert.ok(initial <= 2, 'only the initial mount and React StrictMode replay may load recent apps');
    assert.equal((await calls(main, 'get_recent_apps')).length, initial);
    await emit(main, 'window:shown');
    assert.equal((await calls(main, 'get_recent_apps')).length, initial + 1);
  });
  await check('a late memory result cannot enter a one-character query', async () => {
    await hold(main, 'memory_search');
    await input.fill('qzold');
    await pending(main, 'memory_search');
    await input.fill('z');
    await release(main, 'memory_search');
    await main.getByText('app-z', { exact: true }).waitFor();
    assert.equal(await memory.count(), 0);
  });
  await check('a current hit disappears immediately on input change', async () => {
    await input.fill('qzhit');
    await memory.waitFor();
    await input.fill('记 测试备忘');
    await memory.waitFor({ state: 'detached' });
    await main.waitForTimeout(350);
    assert.equal((await calls(main, 'search_apps')).some(a => a.query.includes('备忘')), false);
    assert.equal((await calls(main, 'memory_search')).some(a => a.query.includes('备忘')), false);
  });
  await check('editing after Enter cancels the outstanding launch', async () => {
    await hold(main, 'search_apps');
    await input.fill('qzstale');
    await input.press('Enter');
    await pending(main, 'search_apps');
    await input.fill('qzother');
    await release(main, 'search_apps');
    await main.getByText('app-qzother', { exact: true }).waitFor();
    assert.deepEqual(await calls(main, 'launch_app'), []);
  });
  await check('repeated Enter reuses the in-flight query and launches only once', async () => {
    await hold(main, 'search_apps');
    await input.fill('qznew');
    await pending(main, 'search_apps');
    await input.press('Enter');
    await input.press('Enter');
    await release(main, 'search_apps');
    await main.waitForFunction(() => window.test.calls.some(c => c.cmd === 'launch_app'));
    assert.deepEqual((await calls(main, 'launch_app')).map(a => a.path), ['mock://qznew']);
    assert.equal((await calls(main, 'search_apps')).filter(a => a.query === 'qznew').length, 1);
  });
  await main.close();

  const wb = await openWindow('workbench', '/workbench.html');
  const note = wb.locator('.wb-note textarea');
  await wb.waitForFunction(() => document.querySelector('.wb-note textarea')?.value === '初始内容');
  const reads = () => wb.evaluate(() => window.test.calls.map(call => call.cmd)
    .filter(cmd => ['get_workbench_focus', 'get_workbench_items', 'get_workbench_note', 'get_clipboard_history', 'get_frequent_files', 'list_memos'].includes(cmd)));
  await check('rapid edits during save persist the final draft without refetching', async () => {
    const before = await reads();
    assert.ok(!before.includes('get_clipboard_history') && !before.includes('get_frequent_files'));
    await hold(wb, 'workbench_save_note');
    await note.fill('第一版');
    await pending(wb, 'workbench_save_note');
    await note.fill('最终版');
    await release(wb, 'workbench_save_note');
    await wb.waitForFunction(() => window.test.note === '最终版');
    assert.equal(await note.inputValue(), '最终版');
    assert.deepEqual(await reads(), before);
  });
  await check('a failed save keeps the draft and can be retried', async () => {
    await wb.evaluate(() => { window.test.failSave = true; });
    await note.fill('重试后保留');
    const retry = wb.getByRole('button', { name: '重试保存' });
    await retry.waitFor();
    assert.equal(await note.inputValue(), '重试后保留');
    await wb.evaluate(() => { window.test.failSave = false; });
    await retry.click();
    await wb.waitForFunction(() => window.test.note === '重试后保留');
  });
  await check('changes refresh only the relevant domain and active tab', async () => {
    const before = (await reads()).length;
    await emit(wb, 'workbench:focus-changed');
    await emit(wb, 'workbench:items-changed');
    await wb.locator('#wb-tab-clipboard').click();
    await frame(wb);
    await emit(wb, 'workbench:items-changed');
    assert.deepEqual((await reads()).slice(before), ['get_workbench_focus', 'get_workbench_items', 'get_clipboard_history']);
  });
  await check('a hidden window skips events then reloads the visible domains once', async () => {
    await wb.evaluate(() => { window.test.visible = false; });
    await emit(wb, 'workbench:window-state');
    const before = await reads();
    for (const name of ['workbench:items-changed', 'workbench:focus-changed', 'clipboard-updated', 'memo:changed']) await emit(wb, name);
    assert.deepEqual(await reads(), before);
    await wb.evaluate(() => { window.test.visible = true; });
    await emit(wb, 'workbench:window-state');
    assert.deepEqual((await reads()).slice(before.length).sort(), ['get_clipboard_history', 'get_workbench_focus', 'get_workbench_note', 'list_memos']);
    assert.equal(await note.inputValue(), '重试后保留');
  });
  assert.deepEqual(errors, []);
  console.log('Passed', passed, 'checks');
} finally {
  await browser.close();
}
