/**
 * Start Vite, set FLOWHUB_PLAYWRIGHT_MODULE and FLOWHUB_CHROMIUM_EXECUTABLE,
 * then run node scripts/diagnostics/notes-regression.mjs.
 * Real MarkdownView / CodeMirror, synthetic tree actions and in-memory Tauri IPC.
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(pathToFileURL(process.env.FLOWHUB_PLAYWRIGHT_MODULE).href);
const url = process.env.FLOWHUB_UI_TEST_URL || 'http://127.0.0.1:1420';
const browser = await chromium.launch({ executablePath: process.env.FLOWHUB_CHROMIUM_EXECUTABLE });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.setDefaultTimeout(5000);
await page.clock.install();

function fixture(mockIPC, mockWindows) {
  mockWindows('main');
  localStorage.setItem('markdown:lastSelectedNote', 'A.md');
  const files = window.files = { 'A.md': 'AAA', 'B.md': 'BBB', 'dir/C.md': 'CCC' };
  window.writes = [];
  mockIPC(async (cmd, args = {}) => {
    const r = args.request;
    switch (cmd) {
      case 'get_note_tree':
        return Object.keys(files).map(path => ({ path, name: path, id: path, is_folder: false }));
      case 'read_note':
        if (args.path === window.delayRead) await new Promise(resolve => { window.finishRead = resolve; });
        if (!(args.path in files)) throw Error('missing note');
        return { path: args.path, name: args.path.split('/').pop().slice(0, -3), content: files[args.path] };
      case 'save_note':
        window.writes.push({ ...r });
        if (window.delaySave) {
          window.delaySave = false;
          await new Promise(resolve => { window.finishSave = resolve; });
        }
        if (window.failSave) throw Error('write failed');
        files[r.path] = r.content;
        return;
      case 'format_note_content':
        return new Promise(resolve => { window.finishFormat = () => resolve(args.content + ' formatted'); });
      case 'delete_note':
        for (const path in files) {
          if (path === args.path || path.startsWith(args.path + '/')) delete files[path];
        }
        return;
      case 'rename_note':
      case 'move_note': {
        const source = r.source_path ?? r.old_path;
        const target = cmd === 'move_note'
          ? r.target_folder + '/' + source.split('/').pop()
          : source.slice(0, source.lastIndexOf('/') + 1) + r.new_name;
        for (const path of Object.keys(files)) {
          if (path === source || path.startsWith(source + '/')) {
            files[target + path.slice(source.length)] = files[path];
            delete files[path];
          }
        }
        return target.replaceAll('/', '\\');
      }
    }
  }, { shouldMockEvents: true });
}

await page.route(/\/src\/App\.tsx(\?.*)?$/, route => route.fulfill({
  contentType: 'text/javascript',
  body: `import {mockIPC, mockWindows} from '/node_modules/@tauri-apps/api/mocks.js';
    import React from '/node_modules/.vite/deps/react.js';
    (${fixture})(mockIPC, mockWindows);
    const {MarkdownView} = await import('/src/modules/markdown/MarkdownView.tsx');
    export default function App() {
      const [visible, setVisible] = React.useState(true);
      window.showNotes = setVisible;
      return visible ? React.createElement(MarkdownView) : null;
    }`,
}));
await page.route(/\/SortableNoteTree\.tsx(\?.*)?$/, route => route.fulfill({
  contentType: 'text/javascript',
  body: 'export function SortableNoteTree(props) { window.tree = props; return null; }',
}));

const doc = () => page.evaluate(() => window.__cmView.state.doc.toString());
const select = async (path, value) => {
  await page.evaluate(path => window.tree.onSelect(path), path);
  await page.waitForFunction(value => window.__cmView?.state.doc.toString() === value, value);
};
const edit = () => page.evaluate(() => {
  const view = window.__cmView;
  view.dispatch({ changes: { from: view.state.doc.length, insert: '!' } });
});
const undo = async () => {
  await page.locator('.cm-content').focus();
  await page.keyboard.press('Control+z');
};
const format = () => page.getByRole('button', { name: 'AI 排版', exact: true }).click();
const finishFormat = () => page.evaluate(() => window.finishFormat());
const openMarkdown = async source => {
  await page.evaluate(text => { window.files['example.md'] = text; }, source);
  await select('example.md', source);
};
const table = page.locator('.cm-content table');
const move = (path = 'A.md') => page.evaluate(path => window.tree.onMove(path, 'dest'), path);
const settle = async () => {
  await page.clock.fastForward(1300);
  return page.evaluate(() => window.files);
};
let failed = 0;
async function check(name, run) {
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.tree && window.__cmView?.state.doc.toString() === 'AAA');
    await run();
    assert.deepEqual(errors, []);
    console.log('PASS', name);
  } catch (error) {
    failed++;
    console.error('FAIL', name, error.message, errors);
  } finally {
    errors.length = 0;
  }
}

try {
  await check('GFM table renders nine rows, edits the clicked cell and round-trips unchanged', async () => {
    const source = ['# 示例', '', '| Skill | 能做什么 |', '|---|---|',
      ...Array.from({ length: 9 }, (_, i) => '| `skill-' + i + '` | 说明 ' + i + ' |')].join('\n');
    await openMarkdown(source);
    await table.waitFor();
    assert.equal(await table.locator('th').count(), 2);
    assert.equal(await table.locator('tbody tr').count(), 9);
    assert.equal(await table.locator('code').first().textContent(), 'skill-0');
    await table.getByText('说明 3').click();
    await table.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.__cmView.state.selection.main.head), source.indexOf('说明 3'));
    await page.keyboard.insertText('新增');
    assert.equal(await doc(), source.replace('说明 3', '新增说明 3'));
    await undo();
    await page.keyboard.press('Control+Home');
    await table.waitFor();
    assert.equal(await doc(), source);
    await settle();
    assert.deepEqual(await page.evaluate(() => window.writes), []);
  });
  await check('table at offset zero, alignment, escapes, empty cells and inline formatting', async () => {
    const source = '左 | 中 | 右\n:---|:---:|---:\n**粗体** | | a\\|b\n1 | *斜体* | ~~删除~~';
    await openMarkdown(source);
    await table.waitFor();
    assert.deepEqual(await table.locator('th').evaluateAll(cells => cells.map(c => getComputedStyle(c).textAlign)),
      ['left', 'center', 'right']);
    assert.deepEqual(await table.locator('td').allTextContents(), ['粗体', '', 'a|b', '1', '斜体', '删除']);
    assert.equal(await table.locator('strong,em,del').count(), 3);
    await table.locator('td').nth(1).click();
    await table.waitFor({ state: 'detached' });
    await page.locator('.cm-content').blur();
    await table.waitFor();
    assert.equal(await doc(), source);
  });
  await check('fenced code and malformed rows stay literal, preview loads no external content', async () => {
    const source = ['# 标题', '', '```md', '| a | b |', '|---|---|', '```', '',
      '| x | y |', '|---|', '', '| a | b |', '|---|---|',
      '| ![图片](https://example.invalid/test) | <img src=x onerror=alert(1)> |'].join('\n');
    await openMarkdown(source);
    await table.waitFor();
    assert.equal(await table.count(), 1);
    assert.equal(await table.locator('img,script,iframe').count(), 0);
    assert.equal(await doc(), source);
  });
  await check('quoted table offsets and multiple independent tables', async () => {
    const source = '> | A | B |\n> |---|---|\n> | 左 | 右 |\n\nC | D\n---|---\n3 | 4';
    await openMarkdown(source);
    await table.nth(1).waitFor();
    await table.first().getByText('右').click();
    await page.waitForFunction(() => document.querySelectorAll('.cm-content table').length === 1);
    assert.equal(await page.evaluate(() => window.__cmView.state.selection.main.head), source.indexOf('右'));
    assert.equal(await table.locator('th').first().textContent(), 'C');
    assert.equal(await doc(), source);
  });
  await check('inserting a table keeps surrounding text out of its rows', async () => {
    await page.evaluate(() => {
      window.__cmView.focus();
      window.__cmView.dispatch({ selection: { anchor: 1 } });
    });
    await page.getByRole('button', { name: '表格', exact: true }).click();
    const inserted = await doc();
    assert.ok(inserted.startsWith('A\n\n| 列1'));
    assert.ok(inserted.endsWith('|\n\nAA'));
    await page.keyboard.press('Control+End');
    await table.waitFor();
    assert.equal(await table.locator('th').count(), 3);
    assert.equal(await table.locator('tbody tr').count(), 1);
    await undo();
    assert.equal(await doc(), 'AAA');
  });
  await check('wide tables scroll locally and Enter switches to source', async () => {
    const headings = Array.from({ length: 16 }, (_, i) => '列' + i);
    const source = ['# 表格', '', headings.join('|'), headings.map(() => '---').join('|'), headings.join('|')].join('\n');
    await openMarkdown(source);
    const preview = page.locator('.cm-table-preview');
    await preview.waitFor();
    assert.equal(await preview.evaluate(el => {
      const editor = el.closest('.cm-scroller');
      return el.scrollWidth > el.clientWidth && editor.scrollWidth <= editor.clientWidth + 1;
    }), true);
    await preview.press('Enter');
    await table.waitFor({ state: 'detached' });
    assert.equal(await doc(), source);
  });
  await check('undo never crosses documents', async () => {
    await select('B.md', 'BBB');
    await undo();
    assert.equal((await settle())['B.md'], 'BBB');
    assert.equal(await doc(), 'BBB');
    assert.deepEqual(await page.evaluate(() => window.writes), []);
  });
  await check('late format cannot replace another note', async () => {
    await format();
    await select('B.md', 'BBB');
    await finishFormat();
    assert.equal((await settle())['B.md'], 'BBB');
    assert.equal(await doc(), 'BBB');
  });
  await check('undo cancels a pending save on switch', async () => {
    await edit();
    await undo();
    assert.equal(await doc(), 'AAA');
    await select('B.md', 'BBB');
    assert.equal((await settle())['A.md'], 'AAA');
    assert.deepEqual(await page.evaluate(() => window.writes), []);
  });
  await check('deleting a dirty note cannot recreate it', async () => {
    await edit();
    await page.evaluate(() => window.tree.onDelete(window.tree.items.find(i => i.path === 'A.md')));
    await page.getByRole('button', { name: '删除', exact: true }).click();
    assert.equal('A.md' in await settle(), false);
    assert.equal(await page.evaluate(() => window.tree.selectedId), null);
  });
  await check('moving a dirty note retains only the new path', async () => {
    await edit();
    await move();
    const files = await settle();
    assert.equal(files['dest/A.md'], 'AAA!');
    assert.equal('A.md' in files, false);
    assert.equal(await page.evaluate(() => window.tree.selectedId), 'dest/A.md');
  });
  await check('late format after editing the same note', async () => {
    await format();
    await edit();
    await finishFormat();
    assert.equal((await settle())['A.md'], 'AAA!');
  });
  await check('format and restore only apply to the same revision', async () => {
    await format();
    await finishFormat();
    const restore = page.getByRole('button', { name: '恢复原文' });
    await restore.click();
    assert.equal(await doc(), 'AAA');
    await format();
    await finishFormat();
    await restore.waitFor();
    await select('B.md', 'BBB');
    assert.equal(await restore.count(), 0);
  });
  await check('undo during an in-flight save persists the final text', async () => {
    await page.evaluate(() => { window.delaySave = true; });
    await edit();
    await settle();
    await undo();
    await page.evaluate(() => window.finishSave());
    await select('B.md', 'BBB');
    assert.equal((await settle())['A.md'], 'AAA');
  });
  await check('moving parent follows the active child', async () => {
    await select('dir/C.md', 'CCC');
    await edit();
    await move('dir');
    const files = await settle();
    assert.equal(files['dest/dir/C.md'], 'CCC!');
    assert.equal('dir/C.md' in files, false);
    assert.equal(await page.evaluate(() => window.tree.selectedId), 'dest/dir/C.md');
  });
  await check('rename while dirty', async () => {
    await edit();
    await page.getByRole('button', { name: '重命名笔记' }).click();
    const title = page.getByRole('textbox', { name: '重命名笔记' });
    await title.fill('new');
    await title.press('Enter');
    const files = await settle();
    assert.equal(files['new.md'], 'AAA!');
    assert.equal('A.md' in files, false);
  });
  await check('move stops on save failure, retry retains draft', async () => {
    await page.evaluate(() => { window.failSave = true; });
    await edit();
    await move();
    assert.equal(await doc(), 'AAA!');
    assert.equal('dest/A.md' in await settle(), false);
    await page.evaluate(() => { window.failSave = false; });
    await page.clock.fastForward(3100);
    assert.equal((await settle())['A.md'], 'AAA!');
  });
  await check('late read cannot replace a newer selection', async () => {
    await page.evaluate(() => { window.delayRead = 'B.md'; window.tree.onSelect('B.md'); });
    await page.waitForFunction(() => !!window.finishRead);
    await select('dir/C.md', 'CCC');
    await page.evaluate(() => window.finishRead());
    await settle();
    assert.equal(await doc(), 'CCC');
  });
  await check('returning to A does not revalidate a stale AI response', async () => {
    await format();
    await select('B.md', 'BBB');
    await select('A.md', 'AAA');
    await finishFormat();
    assert.equal((await settle())['A.md'], 'AAA');
    assert.equal(await doc(), 'AAA');
  });
  await check('move waits for an outstanding write and the newest edit', async () => {
    await page.evaluate(() => { window.delaySave = true; });
    await edit();
    await settle();
    await edit();
    await page.evaluate(() => { window.moveDone = window.tree.onMove('A.md', 'dest'); });
    assert.equal(await page.evaluate(() => 'dest/A.md' in window.files), false);
    await page.evaluate(() => { window.finishSave(); return window.moveDone; });
    const files = await settle();
    assert.equal(files['dest/A.md'], 'AAA!!');
    assert.equal('A.md' in files, false);
    assert.equal(await doc(), 'AAA!!');
  });
  await check('unmount cannot flush previously undone text', async () => {
    await edit();
    await undo();
    await page.evaluate(() => window.showNotes(false));
    await page.locator('.cm-content').waitFor({ state: 'detached' });
    await page.evaluate(() => window.showNotes(true));
    await page.locator('.cm-content').waitFor();
    assert.equal((await settle())['A.md'], 'AAA');
    assert.deepEqual(await page.evaluate(() => window.writes), []);
  });
  await check('reopening during a write preserves the latest draft', async () => {
    await page.evaluate(() => { window.delaySave = true; });
    await edit();
    await page.evaluate(() => window.showNotes(false));
    await page.waitForFunction(() => !!window.finishSave);
    await page.evaluate(() => window.showNotes(true));
    await page.locator('.cm-content').waitFor();
    assert.equal(await doc(), 'AAA!');
    await edit();
    await page.evaluate(() => window.finishSave());
    assert.equal((await settle())['A.md'], 'AAA!!');
  });
  await check('undo after a failed save cancels the retry', async () => {
    await page.evaluate(() => { window.failSave = true; });
    await edit();
    await settle();
    await page.getByText('保存失败', { exact: true }).waitFor();
    await page.evaluate(() => { window.failSave = false; });
    await undo();
    await select('B.md', 'BBB');
    await page.clock.fastForward(12000);
    assert.equal((await settle())['A.md'], 'AAA');
    assert.equal(await page.evaluate(() => window.writes.length), 1);
  });
  await check('failed save keeps the current draft until retry succeeds', async () => {
    await page.evaluate(() => { window.failSave = true; });
    await edit();
    await page.evaluate(() => window.tree.onSelect('B.md'));
    await page.getByText('保存失败', { exact: true }).waitFor();
    assert.equal(await doc(), 'AAA!');
    assert.equal(await page.evaluate(() => window.tree.selectedId), 'A.md');
    await page.evaluate(() => { window.failSave = false; });
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await select('B.md', 'BBB');
    assert.equal((await settle())['A.md'], 'AAA!');
  });
  await check('deleting the active parent leaves no pending child saves', async () => {
    await select('dir/C.md', 'CCC');
    await edit();
    await page.evaluate(() => window.tree.onDelete({
      id: 'dir', name: 'dir', path: 'dir', is_folder: true, children: [window.tree.items[2]],
    }));
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await page.clock.fastForward(12000);
    assert.equal('dir/C.md' in await settle(), false);
    assert.equal(await page.evaluate(() => window.tree.selectedId), null);
  });
  assert.equal(failed, 0, failed + ' regression(s) failed');
} finally {
  await browser.close();
}
