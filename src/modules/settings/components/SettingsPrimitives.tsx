/**
 * 设置页布局原语：SettingGroup / SettingRow / Toggle
 * Fluent 分组表面使用语义底色，行间 hairline 分隔；
 * 设置行无 hover 铺底（整行不可点，交互在右侧控件）。
 * 容器用相对纱层而非不透明 tier 色：卡片与玻璃面板的明度差恒定，
 * 背景透明度滑杆任意档位、任意主题（含未来新主题）下层次都不会倒挂。
 * 页面无顶部大标题：组标题承担说明职责。
 */

import { useId } from 'react';

interface SettingGroupProps {
  title: string;
  /** 组标题行右侧操作区（ghost 小按钮，如「恢复默认」「AI 生成」） */
  actions?: React.ReactNode;
  children: React.ReactNode;
}

/** 设置分组：组标题、单层语义表面和行间分隔线。 */
export function SettingGroup({ title, actions, children }: SettingGroupProps) {
  return (
    <section className="mb-6 last:mb-0">
      <div className="flex items-center justify-between gap-2 px-3 mb-2">
        <h3 className="ui-section-title">{title}</h3>
        {actions}
      </div>
      <div className="rounded-lg bg-app-bg-hover divide-y divide-app-border-subtle">
        {children}
      </div>
    </section>
  );
}

interface SettingRowProps {
  title: string;
  /** 支持富文本（如状态色警告文案） */
  description?: React.ReactNode;
  children?: React.ReactNode;
}

/** 行式设置项：行间由 SettingGroup 的 hairline 分隔，行本身无 hover 底色 */
export function SettingRow({ title, description, children }: SettingRowProps) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={description ? descriptionId : undefined}
      className="flex min-h-16 items-center gap-4 px-3 py-3"
    >
      <div className="min-w-0 flex-1">
        <p id={labelId} className="text-app-text-primary text-sm font-medium">{title}</p>
        {description && (
          <p id={descriptionId} className="text-app-text-tertiary text-xs mt-0.5 leading-relaxed">{description}</p>
        )}
      </div>
      {children && <div className="flex-shrink-0 flex items-center gap-2">{children}</div>}
    </div>
  );
}

interface ToggleProps {
  /** 必须描述控制的设置，开关状态由 aria-checked 表达。 */
  label: string;
  enabled?: boolean;
  onToggle?: (enabled: boolean) => void;
  /** 点击事件拦截，常用于阻止外层可折叠区域误触发 */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** 禁用态：不响应点击，视觉降低存在感（如未选模型时的思考开关） */
  disabled?: boolean;
  /** mini 尺寸：卡片行等紧凑场景（默认 normal 与设置行同规格） */
  size?: 'normal' | 'mini';
}

export function Toggle({
  label,
  enabled = false,
  onToggle,
  onClick,
  disabled = false,
  size = 'normal',
}: ToggleProps) {
  const mini = size === 'mini';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        onClick?.(e);
        onToggle?.(!enabled);
      }}
      className={`relative shrink-0 rounded-full transition-colors duration-150 ${
        mini ? 'w-8 h-[18px]' : 'w-10 h-[22px]'
      } ${disabled ? 'cursor-not-allowed opacity-30' : 'cursor-pointer'} ${
        enabled
          ? 'bg-app-status-info hover:bg-app-status-info-deep'
          : 'bg-app-bg-pressed hover:brightness-110'
      }`}
    >
      <span
        className={`absolute rounded-full bg-white motion-safe:transition-transform motion-safe:duration-150 ${
          mini
            ? 'top-[2px] left-0 w-[14px] h-[14px]'
            : 'top-[3px] left-0 w-4 h-4'
        } ${mini ? (enabled ? 'translate-x-[16px]' : 'translate-x-[2px]') : enabled ? 'translate-x-[21px]' : 'translate-x-[3px]'}`}
      />
    </button>
  );
}
