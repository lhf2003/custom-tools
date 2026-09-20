import { getCurrentWindow } from '@tauri-apps/api/window';

/** @tauri-apps/api 的 startResizeDragging 方向参数（window.d.ts 内部类型未导出，此处复刻） */
type ResizeDirection =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';

interface ResizeHandlesProps {
  /** 用户开始手动拖拽尺寸（用于暂停内容自适应，直至下一次翻译重置） */
  onResizeStart: () => void;
}

interface HandleSpec {
  dir: ResizeDirection;
  className: string;
}

/**
 * 无边框浮窗的八向 resize 热区：边 6px / 角 12px。
 * 窗口透明无原生边框，只能经 startResizeDragging 进入 OS 模态拖拽。
 * 边热区内缩 12px 避开四角（角热区优先）；右侧 6px 不碰译文滚动条
 * （滚动条在 px-3 内边距里，距窗口右缘 12px）。
 */
const HANDLES: HandleSpec[] = [
  { dir: 'North', className: 'top-0 left-3 right-3 h-1.5 cursor-n-resize' },
  { dir: 'South', className: 'bottom-0 left-3 right-3 h-1.5 cursor-s-resize' },
  { dir: 'West', className: 'left-0 top-3 bottom-3 w-1.5 cursor-w-resize' },
  { dir: 'East', className: 'right-0 top-3 bottom-3 w-1.5 cursor-e-resize' },
  { dir: 'NorthWest', className: 'top-0 left-0 size-3 cursor-nw-resize' },
  { dir: 'NorthEast', className: 'top-0 right-0 size-3 cursor-ne-resize' },
  { dir: 'SouthWest', className: 'bottom-0 left-0 size-3 cursor-sw-resize' },
  { dir: 'SouthEast', className: 'bottom-0 right-0 size-3 cursor-se-resize' },
];

export function ResizeHandles({ onResizeStart }: ResizeHandlesProps) {
  return (
    <>
      {HANDLES.map(({ dir, className }) => (
        <div
          key={dir}
          aria-hidden
          className={`absolute z-30 ${className}`}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            onResizeStart();
            getCurrentWindow()
              .startResizeDragging(dir)
              .catch((err: unknown) =>
                console.error('Failed to start resize dragging:', err),
              );
          }}
        />
      ))}
    </>
  );
}
