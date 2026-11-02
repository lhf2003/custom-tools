import { useRef, useState } from 'react';
import { NativePopup } from '@/components/NativePopup';
import { ChevronDown } from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import { TARGET_LANG_OPTIONS } from '../constants';

interface TargetLangMenuProps {
  value: string;
  onChange: (lang: string) => void;
}

/**
 * 浮窗标题栏的目标语言切换：触发器沿用原「译成XX」标签尺寸（浮窗 10px 字号体系），
 * 菜单由独立原生 Acrylic 窗口承载，选择后恢复翻译窗口焦点。
 */
export function TargetLangMenu({ value, onChange }: TargetLangMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Tooltip content="切换目标语言" wrapperClassName="shrink-0">
        <button
          ref={triggerRef}
          onClick={() => setIsOpen(!isOpen)}
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium text-app-text-tertiary bg-app-bg-elevated hover:text-app-text-primary transition-colors cursor-pointer"
        >
          译成{value}
          <ChevronDown
            size={9}
            className={`transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </Tooltip>
      {isOpen && (
        <NativePopup anchorRef={triggerRef} align="right" width={112} label="目标语言" onClose={() => setIsOpen(false)}>
          <div className="p-1">
            {TARGET_LANG_OPTIONS.map((lang) => {
              const selected = lang === value;
              return (
                <button
                  key={lang}
                  onClick={() => {
                    onChange(lang);
                    setIsOpen(false);
                  }}
                  className={`w-full px-3 py-1.5 text-left text-xs rounded-lg transition-colors duration-150 cursor-pointer ${
                    selected
                      ? 'text-app-brand-primary-light bg-white/5'
                      : 'text-app-text-secondary hover:text-app-text-primary hover:bg-app-bg-hover'
                  }`}
                >
                  {lang}
                </button>
              );
            })}
          </div>
        </NativePopup>
      )}
    </>
  );
}
