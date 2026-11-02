import { useState, useEffect, useRef, useId } from 'react';
import { NativePopup } from '@/components/NativePopup';
import { ChevronDown, Search, X } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectGroup {
  /** 分组标题（如提供商名）；为空则选项直出不带分组头 */
  label?: string;
  options: SelectOption[];
}

interface CustomSelectProps {
  id?: string;
  ariaLabel?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  icon?: React.ReactNode;
  /** 平铺选项（与 groups 二选一；options 优先） */
  options?: SelectOption[];
  /** 分组选项（如模型按提供商分组） */
  groups?: SelectGroup[];
  /** 选项超过 8 个自动开启搜索（如百炼等模型大户），可显式覆盖 */
  searchable?: boolean;
  /** 原生菜单宽度（CSS 像素），省略时与触发按钮同宽。 */
  menuWidth?: number;
}

/**
 * 设置页通用下拉框：键盘全可达（↑↓/Enter/Esc）、选项多时自动带搜索、
 * 空间不足自动上翻。菜单由独立原生 Acrylic 弹窗承载，按屏幕工作区定位。
 * 交互色用 Action Blue（DESIGN.md 操作色），选中态文字用 Indigo Light。
 */
export function CustomSelect({
  id,
  ariaLabel,
  value,
  onChange,
  placeholder = '请选择',
  disabled = false,
  className = '',
  icon,
  options,
  groups,
  searchable,
  menuWidth,
}: CustomSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  // 统一成分组结构，渲染与键盘导航共用一份扁平淡出索引
  const normalizedGroups: SelectGroup[] =
    options !== undefined ? [{ options }] : (groups ?? []);
  const allOptions = normalizedGroups.flatMap((g) => g.options);
  const totalCount = allOptions.length;
  const isSearchable = searchable ?? totalCount > 8;
  const query = searchQuery.trim().toLowerCase();

  const matches = (opt: SelectOption) =>
    !query ||
    opt.label.toLowerCase().includes(query) ||
    opt.value.toLowerCase().includes(query);
  const filteredGroups: SelectGroup[] = normalizedGroups
    .map((g) => ({ ...g, options: g.options.filter(matches) }))
    .filter((g) => g.options.length > 0);
  const filteredOptions = filteredGroups.flatMap((g) => g.options);

  const selectedOption = allOptions.find((opt) => opt.value === value);

  // 打开时初始化：清空搜索、高亮当前选中项。放在打开动作里而不是 effect 里——
  // options 每次渲染都是新数组引用，依赖它的 effect 会反复把高亮重置回选中项
  const openSelect = () => {
    setSearchQuery('');
    const selectedIndex = allOptions.findIndex((opt) => opt.value === value);
    setHighlightedIndex(selectedIndex >= 0 && !allOptions[selectedIndex].disabled ? selectedIndex : allOptions.findIndex((opt) => !opt.disabled));
    setIsOpen(true);
  };

  const firstEnabledIndex = filteredOptions.findIndex((opt) => !opt.disabled);
  // Search changes reset the active option; keyboard movement does not.
  useEffect(() => { setHighlightedIndex(firstEnabledIndex); }, [query, firstEnabledIndex]);

  // 高亮来源标记：仅键盘导航允许 scrollIntoView。鼠标 hover 不滚动——否则展开后
  // 入场动画（translateY 4px）期间 hover、或 hover 到边缘半遮选项时，列表会被顶动几 px
  const keyboardNavRef = useRef(false);

  // 键盘导航时保证高亮项滚入可视区
  useEffect(() => {
    if (!isOpen || highlightedIndex < 0 || !keyboardNavRef.current) return;
    listRef.current
      ?.querySelector(`[data-option-index="${highlightedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex, isOpen]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled || e.nativeEvent.isComposing) return;
    // 焦点在搜索框时：字母/空格留给输入框，这里只处理导航与确认键
    const typingInSearch = (e.target as HTMLElement).tagName === 'INPUT';

    switch (e.key) {
      case 'Enter':
        e.preventDefault();
        if (isOpen && highlightedIndex >= 0 && filteredOptions[highlightedIndex] && !filteredOptions[highlightedIndex].disabled) {
          onChange(filteredOptions[highlightedIndex].value);
          setIsOpen(false);
          triggerRef.current?.focus();
        } else if (!typingInSearch) {
          if (isOpen) setIsOpen(false);
          else {
            keyboardNavRef.current = true;
            openSelect();
          }
        }
        break;
      case ' ':
        if (typingInSearch) break;
        e.preventDefault();
        if (isOpen && highlightedIndex >= 0 && filteredOptions[highlightedIndex] && !filteredOptions[highlightedIndex].disabled) {
          onChange(filteredOptions[highlightedIndex].value);
          setIsOpen(false);
          triggerRef.current?.focus();
        } else {
          if (isOpen) setIsOpen(false);
          else {
            keyboardNavRef.current = true;
            openSelect();
          }
        }
        break;
      case 'Escape':
        setIsOpen(false);
        if (typingInSearch) triggerRef.current?.focus();
        break;
      case 'ArrowDown':
        e.preventDefault();
        keyboardNavRef.current = true;
        if (!isOpen) {
          openSelect();
        } else {
          setHighlightedIndex((prev) => {
            const next = filteredOptions.findIndex((opt, index) => index > prev && !opt.disabled);
            return next >= 0 ? next : prev;
          });
        }
        break;
      case 'ArrowUp':
        e.preventDefault();
        keyboardNavRef.current = true;
        if (!isOpen) {
          openSelect();
        } else {
          setHighlightedIndex((prev) => {
            for (let i = prev - 1; i >= 0; i--) if (!filteredOptions[i].disabled) return i;
            return prev;
          });
        }
        break;
    }
  };

  // 渲染分组：分组头 + 选项，选项索引沿用全局扁平淡出序号
  let optionIndex = -1;
  const renderOption = (option: SelectOption) => {
    optionIndex += 1;
    const index = optionIndex;
    const isSelected = value === option.value;
    const isHighlighted = highlightedIndex === index && !option.disabled;
    return (
      <button
        key={option.value}
        type="button"
        id={`${listboxId}-opt-${index}`}
        role="option"
        aria-selected={isSelected}
        data-option-index={index}
        onClick={() => {
          onChange(option.value);
          setIsOpen(false);
        }}
        disabled={option.disabled}
        onMouseEnter={() => {
          // 鼠标接管高亮：清除键盘标记（含方向键到底/顶后残留的 stale 标记），本次不滚动
          keyboardNavRef.current = false;
          setHighlightedIndex(index);
        }}
        // 入场 stagger：前 7 项依次延迟 18ms，总时长控制在设计词表 300ms 内；
        // 仅打开时挂载动画类——关闭走菜单整体的淡出，选项不各自重播
        style={{ animationDelay: `${Math.min(index, 6) * 18}ms` }}
        className={`
          w-full px-3 py-2 text-left text-sm rounded-lg transition-colors duration-150 ease-out
          ${isOpen ? 'animate-option-in motion-reduce:animate-none' : ''}
          ${option.disabled
            ? 'text-app-text-disabled cursor-not-allowed'
            : isSelected
              ? 'text-app-brand-primary-light hover:bg-app-bg-hover cursor-pointer'
              : 'text-app-text-secondary hover:text-app-text-primary hover:bg-app-bg-hover cursor-pointer'
          }
          ${isSelected ? 'bg-app-bg-active' : ''}
          ${isHighlighted ? 'bg-app-bg-hover' : ''}
        `}
      >
        <span className="truncate">{option.label}</span>
      </button>
    );
  };

  return (
    <div
      ref={containerRef}
      className={`relative ${className}`}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        id={id}
        aria-label={ariaLabel}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => {
          if (disabled) return;
          if (isOpen) setIsOpen(false);
          else openSelect();
        }}
        disabled={disabled}
        className={`
          w-full min-h-8 flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm
          border transition-colors duration-150
          ${disabled
            ? 'bg-app-bg-tertiary/50 border-app-border-subtle text-app-text-disabled cursor-not-allowed'
            : 'bg-app-bg-hover border-app-border text-app-text-primary hover:border-app-border-emphasis hover:bg-app-bg-active cursor-pointer'
          }
          ${isOpen ? 'border-app-border-emphasis' : ''}
        `}
      >
        {icon && <span className="text-app-text-tertiary">{icon}</span>}
        <span className={`flex-1 text-left truncate ${!selectedOption ? 'text-app-text-placeholder' : ''}`}>
          {selectedOption?.label || placeholder}
        </span>
        <ChevronDown
          size={14}
          className={`text-app-text-tertiary motion-safe:transition-transform motion-safe:duration-150 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <NativePopup anchorRef={triggerRef}
          width={menuWidth ?? triggerRef.current?.getBoundingClientRect().width ?? 240}
          keyboard="custom" label={placeholder} onClose={() => setIsOpen(false)}>
        <div className="py-1">
          {isOpen && isSearchable && (
            <div className="px-2 pb-1.5 mb-1 border-b border-white/10 animate-option-in motion-reduce:animate-none">
              <div className="flex items-center gap-1.5 px-1 py-0.5">
                <Search size={14} className="text-app-text-tertiary flex-shrink-0" />
                <input
                  ref={searchInputRef}
                  data-popup-autofocus
                            aria-activedescendant={highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="输入以筛选…"
                  className="flex-1 min-w-0 bg-transparent text-app-text-primary text-sm px-1 py-0.5 outline-none placeholder:text-app-text-placeholder"
                />
                {query && (
                  <button
                    onClick={() => setSearchQuery('')}
                    tabIndex={-1}
                    className="text-app-text-tertiary hover:text-app-text-primary transition-colors flex-shrink-0 cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
          )}
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            tabIndex={-1}
            data-popup-autofocus={isSearchable ? undefined : true}
            aria-activedescendant={highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined}
            style={{ maxHeight: 240 }}
            // pb-1 吸收选项入场动画的 4px 下沉位移（transform 计入可滚动溢出）——
            // 短菜单没有这 4px 余量时，动画期间会瞬时撑出滚动条、结束后又消失（滚轮闪现）
            className="overflow-y-auto overscroll-contain px-1.5 pb-1 scrollbar-thin scrollbar-thumb-zinc-600 scrollbar-track-transparent"
          >
            {filteredOptions.length === 0 ? (
              <div className={`px-3 py-2 text-app-text-placeholder text-sm text-center ${isOpen ? 'animate-option-in motion-reduce:animate-none' : ''}`}>
                {query ? '无匹配结果' : '暂无选项'}
              </div>
            ) : (
              filteredGroups.map((group, gi) => {
                // 分组头与其后第一个选项同一拍入场（此处 optionIndex 还是上一组最后一项）
                const headerDelay = Math.min(optionIndex + 1, 6) * 18;
                return (
                  <div key={group.label ?? gi} role={group.label ? 'group' : undefined} aria-label={group.label}>
                    {group.label && (
                      <div
                        className={`px-3 pt-1.5 pb-0.5 text-xs text-app-text-tertiary ${isOpen ? 'animate-option-in motion-reduce:animate-none' : ''}`}
                        style={{ animationDelay: `${headerDelay}ms` }}
                      >
                        {group.label}
                      </div>
                    )}
                    {group.options.map(renderOption)}
                  </div>
                );
              })
            )}
          </div>
        </div>
        </NativePopup>
      )}
    </div>
  );
}
