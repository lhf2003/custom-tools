// Synthetic data only. Loaded by native-popup-regression.mjs through an intercepted Vite page.
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import '../../src/index.css';
import { ActionMenu } from '../../src/components/ActionMenu';
import { GlobalContextMenu } from '../../src/components/GlobalContextMenu';
import { CustomSelect } from '../../src/modules/settings/components/CustomSelect';
import { DateRangePicker } from '../../src/modules/settings/components/DateRangePicker';
import { ContextMenu } from '../../src/modules/markdown/components/ContextMenu';
import { TargetLangMenu } from '../../src/modules/translate/toast/TargetLangMenu';
import { SessionHistoryPanel } from '../../src/modules/chat/history/SessionHistoryPanel';
import { ModelSelector } from '../../src/modules/chat/ModelSelector';
import { useLlmProviderStore } from '../../src/stores/llmProviderStore';
import { useToastStore } from '../../src/stores/toastStore';

const windows = new Map<string, Window>();
const nativeOpen = window.open.bind(window);
window.open = (url, target, features) => {
  const child = nativeOpen(url, target, features);
  if (child) windows.set(target!, child);
  return child;
};
mockWindows('main');
mockIPC(async (cmd, args: any = {}) => {
  if (cmd === 'native_popup_wait') {
    if ((window as any).__popupDelay) await new Promise(resolve => setTimeout(resolve, (window as any).__popupDelay));
    if ((window as any).__popupFail) { (window as any).__popupFail = false; throw new Error('Expected native creation failure'); }
  }
  if (cmd === 'native_popup_layout') return { width: args.layout.width, height: args.layout.height };
  if (cmd === 'native_popup_close') {
    await emit('native-popup:closed', { id: args.id, pointer: null });
    windows.get(args.id)?.close(); windows.delete(args.id);
  }
  if (cmd === 'read_clipboard_text') return 'inserted';
  return null;
}, { shouldMockEvents: true });
window.addEventListener('fixture:outside', (event) => {
  for (const [id, child] of windows) { void emit('native-popup:closed', { id, pointer: (event as CustomEvent).detail ?? null }); child.close(); }
  windows.clear();
});
useLlmProviderStore.setState({
  providers: [{ id: 1, label: 'Test provider', is_active: true, provider_type: 'openai' } as any],
  models: { 1: [{ id: 1, model_id: 'a', name: 'Model A', is_active: true }, { id: 2, model_id: 'b', name: 'Model B', is_active: true }] as any },
  sceneConfigs: { chat: { provider_id: 1, model_id: 'a', thinking_mode: false, reasoning_effort: 'medium' } } as any,
  setSceneModel: async (_scene, provider_id, model_id, thinking_mode, reasoning_effort) => {
    useLlmProviderStore.setState({ sceneConfigs: { chat: { provider_id, model_id, thinking_mode, reasoning_effort } } as any });
  },
});
function Fixture() {
  const toasts = useToastStore(s => s.toasts);
  const [count, setCount] = useState(0);
  const [select, setSelect] = useState('a');
  const [lang, setLang] = useState('英语');
  const [context, setContext] = useState(false);
  const [history, setHistory] = useState(false);
  const [range, setRange] = useState({ preset: 'today', since: 1793577600, until: 1793664000, followNow: false });
  const historyRef = useRef<HTMLButtonElement>(null);
  return <div className="p-5 space-y-4" style={{ width: 700 }}>
    <output data-testid="errors">{toasts.map(t => t.title).join(',')}</output>
    <ActionMenu label="操作菜单" items={[
      { id: 'disabled', label: 'Disabled', disabled: true, onClick: () => setCount(999) },
      { id: 'one', label: 'Action One', onClick: () => setCount(c => c + 1) },
      { id: 'two', label: 'Action Two', onClick: () => setCount(c => c + 2) },
    ]} />
    <output data-testid="count">{count}</output>
    <CustomSelect placeholder="选择条目" value={select} onChange={setSelect} searchable groups={[
      { label: 'Group', options: [{ value: 'a', label: 'Alpha' }, { value: 'disabled', label: 'Disabled option', disabled: true }, { value: 'b', label: 'Beta two' }] },
    ]} />
    <output data-testid="select">{select}</output>
    <DateRangePicker {...range} onApply={(value) => setRange(value as typeof range)} />
    <output data-testid="range">{range.preset}</output>
    <button onClick={() => setContext(true)}>笔记右键</button>
    {context && <ContextMenu position={{ x: 300, y: 200 }} onClose={() => setContext(false)} items={[{ id: 'note', label: 'Note action', onClick: () => setCount(c => c + 3) }]} />}
    <TargetLangMenu value={lang} onChange={setLang} />
    <button ref={historyRef} onClick={() => setHistory(!history)}>历史记录</button>
    {history && <SessionHistoryPanel loading={false} sessions={[{ id: 10, preview: 'Session A', updated_at: '2026-11-02', created_at: '2026-11-02' } as any, { id: 20, preview: 'Session B', updated_at: '2026-11-02', created_at: '2026-11-02' } as any]} currentSessionId={10} anchorRef={historyRef} onClose={() => setHistory(false)} onSwitch={(id) => { setCount(id); setHistory(false); }} onDelete={() => {}} />}
    <ModelSelector />
    <input aria-label="编辑目标" defaultValue="abcdef" />
    <GlobalContextMenu fallbackItems={[{ id: 'fallback', label: 'Fallback', onClick: () => setCount(100) }]} />
  </div>;
}
document.documentElement.dataset.theme = 'dark';
document.documentElement.dataset.themeFamily = 'dark';
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
