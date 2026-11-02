import { runNativePopupAction } from '@/utils/nativePopup';
import { NativePopup } from '@/components/NativePopup';

export interface MenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  separator?: boolean;
}

interface ContextMenuProps {
  items: MenuItem[];
  position: { x: number; y: number };
  onClose: () => void;
}

export function ContextMenu({ items, position, onClose }: ContextMenuProps) {
  const handleItemClick = (item: MenuItem) => {
    item.onClick();
    onClose();
  };

  return (
    <NativePopup point={position} width={200} onClose={onClose}>
      <div className="p-1.5" role="menu">
      {items.map((item, index) => (
        <div key={item.id}>
          {item.separator && index > 0 && (
            <div className="my-1.5 border-t border-app-border-subtle" />
          )}
          <button
            role="menuitem"
            onClick={(e) => { void runNativePopupAction(e.currentTarget, () => handleItemClick(item)); }}
            className={`w-full px-3 py-2 flex items-center gap-2.5 rounded-lg text-sm transition-colors duration-150 ease-out ${
              item.danger
                ? 'text-app-status-error hover:bg-app-status-error/10'
                : 'text-app-text-secondary hover:bg-app-bg-hover hover:text-app-text-primary'
            }`}
          >
            {item.icon && <span className="shrink-0">{item.icon}</span>}
            <span>{item.label}</span>
          </button>
        </div>
      ))}
      </div>
    </NativePopup>
  );
}
