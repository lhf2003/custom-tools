import { useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowDown, ArrowUp, Cpu, ListTodo, MemoryStick, Monitor, Timer } from 'lucide-react';
import { useNativeQuery } from '@/hooks/useNativeQuery';
import type { QuickCardId, QuickCardsSettings as CardSettings } from './types';
import './quick-cards-settings.css';

const CATALOG = {
  cpu: { label: 'CPU', description: '处理器占用', icon: Cpu },
  gpu: { label: 'GPU', description: '逐张显示显卡占用', icon: Monitor },
  memory: { label: '内存', description: '内存使用率', icon: MemoryStick },
  todo: { label: '待办', description: '待处理事项与快捷完成', icon: ListTodo },
  focus: { label: '专注', description: '倒计时与启停', icon: Timer },
} as const;

export function QuickCardsSettings() {
  const query = useNativeQuery<CardSettings>('get_quick_cards_settings', {}, 'quick-cards:settings-changed');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);

  async function save(cards: CardSettings, message: string) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await invoke('set_quick_cards_settings', { cards });
      await query.refresh();
      setNotice(message);
    } catch (reason) {
      setError(String(reason));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function move(id: QuickCardId, direction: -1 | 1) {
    if (!query.data) return;
    const cards = [...query.data];
    const index = cards.findIndex((card) => card.id === id);
    const destination = index + direction;
    if (destination < 0 || destination >= cards.length) return;
    [cards[index], cards[destination]] = [cards[destination], cards[index]];
    void save(cards, `${CATALOG[id].label}已移至第 ${destination + 1} 位`);
  }

  return <div className="qc-settings" aria-busy={saving}>
    <p className="qc-settings-description">悬停任务栏小条展开卡片。按列表顺序排列，关闭的卡片不显示。</p>
    {(error || query.error) && <p className="qc-settings-error" role="alert">{error || query.error}<button type="button" onClick={() => { setError(null); void query.refresh(); }}>重新读取</button></p>}
    {!query.data && query.loading && <p role="status">正在读取卡片设置…</p>}
    <ol className="qc-settings-list">
      {query.data?.map((card, index) => {
        const { label, description, icon: Icon } = CATALOG[card.id];
        return <li key={card.id}>
          <Icon size={17} aria-hidden="true" />
          <span className="qc-settings-name"><strong>{label}</strong><small>{description}</small></span>
          <span className="qc-settings-order">{index + 1}</span>
          <button type="button" className="qc-settings-arrow" aria-label={`上移${label}`} disabled={saving || index === 0} onClick={() => move(card.id, -1)}><ArrowUp size={15} /></button>
          <button type="button" className="qc-settings-arrow" aria-label={`下移${label}`} disabled={saving || index === query.data!.length - 1} onClick={() => move(card.id, 1)}><ArrowDown size={15} /></button>
          <label className="qc-settings-toggle" htmlFor={`qc-toggle-${card.id}`}><input id={`qc-toggle-${card.id}`} type="checkbox" aria-label={`显示${label}卡片`} checked={card.enabled} disabled={saving} onChange={(event) => {
            const enabled = event.target.checked;
            void save(query.data!.map((item) => item.id === card.id ? { ...item, enabled } : item), `${label}卡片已${enabled ? '显示' : '隐藏'}`);
          }} /><span>{card.enabled ? '显示' : '隐藏'}</span></label>
        </li>;
      })}
    </ol>
    <span className="qc-settings-announcement" role="status">{notice}</span>
  </div>;
}
