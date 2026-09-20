import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  DragOverlay,
  defaultDropAnimationSideEffects,
  type DragStartEvent,
  type DragOverEvent,
  type DragEndEvent,
  type DropAnimation,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, ChevronRight, ChevronDown, Folder, FileText } from 'lucide-react';
import { Tooltip } from '@/components/Tooltip';
import { THEME } from '@/constants/theme';
import type { NoteItemData } from '../types';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { MenuIcons } from './menuIcons';

interface TreeItemProps {
  item: NoteItemData;
  selectedId: string | null;
  expandedFolders: Set<string>;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  level: number;
  tabIndex: number;
  registerRef: (path: string, el: HTMLButtonElement | null) => void;
  onFocusItem: (path: string) => void;
}

function SortableTreeItem({
  item,
  selectedId,
  expandedFolders,
  onSelect,
  onToggle,
  level,
  tabIndex,
  registerRef,
  onFocusItem,
  onContextMenu,
}: TreeItemProps & { onContextMenu: (e: React.MouseEvent, item: NoteItemData) => void }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({
    id: item.path,
    data: {
      type: item.is_folder ? 'folder' : 'file',
      item,
    },
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const isExpanded = expandedFolders.has(item.path);
  const isSelected = selectedId === item.path;
  // 拖拽悬停反馈：文件夹成为投放目标时描边高亮（文件不标，避免与排序预览混淆）
  const isDropTarget = isOver && item.is_folder && !isDragging;

  return (
    <div
      ref={setNodeRef}
      style={style}
      role="treeitem"
      aria-level={level + 1}
      aria-selected={isSelected}
      {...(item.is_folder ? { 'aria-expanded': isExpanded } : {})}
    >
      <div
        className="group flex items-center gap-1 py-0.5 rounded text-sm transition-all duration-200"
        style={{
          paddingLeft: `${level * 12}px`,
          backgroundColor: isSelected || isDropTarget ? THEME.BG_HOVER : 'transparent',
          color: isSelected ? THEME.TEXT_PRIMARY : THEME.TEXT_TERTIARY,
          boxShadow: isDropTarget ? `inset 0 0 0 1.5px ${THEME.SELECTED}` : undefined,
        }}
        onContextMenu={(e) => onContextMenu(e, item)}
        onMouseEnter={(e) => {
          if (!isSelected && !isDropTarget) {
            e.currentTarget.style.backgroundColor = THEME.BG_HOVER;
            e.currentTarget.style.color = THEME.TEXT_SECONDARY;
          }
        }}
        onMouseLeave={(e) => {
          if (!isSelected && !isDropTarget) {
            e.currentTarget.style.backgroundColor = 'transparent';
            e.currentTarget.style.color = THEME.TEXT_TERTIARY;
          }
        }}
      >
        {/* Drag Handle */}
        <Tooltip content="拖拽移动" placement="right">
          <button
            {...attributes}
            {...listeners}
            className="cursor-grab active:cursor-grabbing py-0.5 px-0.5 rounded inline-flex items-center touch-none"
            style={{ color: THEME.TEXT_DISABLED }}
            aria-label={`拖拽移动 ${item.name.replace(/\.md$/, '')}`}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = THEME.BG_HOVER;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <GripVertical size={14} />
          </button>
        </Tooltip>

        {/* Content Area */}
        <button
          type="button"
          ref={(el) => registerRef(item.path, el)}
          data-tree-path={item.path}
          tabIndex={tabIndex}
          onFocus={() => onFocusItem(item.path)}
          onClick={() => (item.is_folder ? onToggle(item.path) : onSelect(item.path))}
          className="flex items-center gap-0.5 flex-1 min-w-0 cursor-pointer rounded text-left focus-visible:bg-white/5"
        >
          {item.is_folder ? (
            <span className="w-4 shrink-0" style={{ color: THEME.TEXT_PLACEHOLDER }}>
              {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </span>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <span className="truncate">{item.is_folder ? item.name : item.name.replace(/\.md$/, '')}</span>
        </button>
      </div>

    </div>
  );
}

interface FlattenedItem {
  id: string;
  item: NoteItemData;
  level: number;
  parentPath: string;
  /** 空目录展开时的占位投放行（不可拖、不参与排序/键盘导航） */
  isPlaceholder?: boolean;
}

/** 空目录展开时的占位投放行：给拖拽一个明确的「放入此目录」目标 */
function EmptyFolderDropZone({
  id,
  level,
  folderPath,
}: {
  id: string;
  level: number;
  folderPath: string;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: { type: 'empty-folder', folderPath },
  });

  return (
    <div
      ref={setNodeRef}
      className="flex items-center gap-1 py-0.5 rounded text-xs italic select-none transition-colors duration-150"
      style={{
        paddingLeft: `${level * 12 + 20}px`,
        color: isOver ? THEME.TEXT_SECONDARY : THEME.TEXT_DISABLED,
        backgroundColor: isOver ? THEME.BG_HOVER : 'transparent',
        boxShadow: isOver ? `inset 0 0 0 1.5px ${THEME.SELECTED}` : undefined,
      }}
      aria-hidden="true"
    >
      空文件夹，拖到这里放入
    </div>
  );
}

interface SortableNoteTreeProps {
  items: NoteItemData[];
  selectedId: string | null;
  expandedFolders: Set<string>;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onCreate: (parent: string) => void;
  onRename: (item: NoteItemData) => void;
  onDelete: (item: NoteItemData) => void;
  onMove: (sourcePath: string, targetFolder: string) => Promise<void>;
  onReorder: (parentPath: string, itemNames: string[]) => Promise<void>;
  onRevealInExplorer?: (item: NoteItemData) => void;
}

export function SortableNoteTree({
  items,
  selectedId,
  expandedFolders,
  onSelect,
  onToggle,
  onCreate,
  onRename,
  onDelete,
  onMove,
  onReorder,
  onRevealInExplorer,
}: SortableNoteTreeProps) {
  const [activeId, setActiveId] = useState<string | null>(null);

  // Roving tabindex keyboard navigation state
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  const registerRef = useCallback((path: string, el: HTMLButtonElement | null) => {
    if (el) {
      itemRefs.current.set(path, el);
    } else {
      itemRefs.current.delete(path);
    }
  }, []);
  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    visible: boolean;
    position: { x: number; y: number };
    targetItem: NoteItemData | null;
  }>({
    visible: false,
    position: { x: 0, y: 0 },
    targetItem: null,
  });

  // Handle item right-click
  const handleItemContextMenu = useCallback(
    (e: React.MouseEvent, item: NoteItemData) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        visible: true,
        position: { x: e.clientX, y: e.clientY },
        targetItem: item,
      });
    },
    []
  );

  // Close context menu
  const closeContextMenu = useCallback(() => {
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, []);

  // Build context menu items for a tree item
  const getItemContextMenuItems = useCallback(
    (item: NoteItemData): MenuItem[] => {
      const items: MenuItem[] = [];

      // Add "New Note" for folders
      if (item.is_folder) {
        items.push({
          id: 'new-note',
          label: '新建笔记',
          icon: MenuIcons.newNote,
          onClick: () => onCreate(item.path),
        });
        items.push({
          id: 'new-folder',
          label: '新建文件夹',
          icon: MenuIcons.newFolder,
          onClick: () => onCreate(item.path),
        });
        items.push({
          id: 'separator-1',
          label: '',
          separator: true,
          onClick: () => {},
        });
      }

      items.push({
        id: 'rename',
        label: '重命名',
        icon: MenuIcons.rename,
        onClick: () => onRename(item),
      });

      items.push({
        id: 'delete',
        label: '删除',
        icon: MenuIcons.delete,
        danger: true,
        onClick: () => onDelete(item),
      });

      if (onRevealInExplorer) {
        items.push({
          id: 'reveal',
          label: '打开文件所在位置',
          icon: MenuIcons.openLocation,
          onClick: () => onRevealInExplorer(item),
        });
      }

      return items;
    },
    [onCreate, onRename, onDelete, onRevealInExplorer]
  );

  // Flatten tree for sortable context
  const flattenTree = useCallback((
    treeItems: NoteItemData[],
    level = 0,
    parentPath = ''
  ): FlattenedItem[] => {
    const result: FlattenedItem[] = [];

    for (const item of treeItems) {
      result.push({
        id: item.path,
        item,
        level,
        parentPath,
      });

      // Only include children if folder is expanded
      if (item.is_folder && expandedFolders.has(item.path)) {
        if (item.children && item.children.length > 0) {
          result.push(...flattenTree(item.children, level + 1, item.path));
        } else {
          // 空目录展开时插入占位投放行：它的「内部」本无可命中目标，
          // 没有此行，拖到目录下方只会命中下一个兄弟项（顶层排序或进错目录）
          result.push({
            id: `${item.path}/__empty__`,
            item,
            level: level + 1,
            parentPath: item.path,
            isPlaceholder: true,
          });
        }
      }
    }

    return result;
  }, [expandedFolders]);

  const flattenedItems = useMemo(() => flattenTree(items), [flattenTree, items]);
  // 占位投放行不参与排序与键盘导航
  const treeItems = useMemo(() => flattenedItems.filter((i) => !i.isPlaceholder), [flattenedItems]);
  const itemIds = useMemo(() => treeItems.map((i) => i.id), [treeItems]);

  // Keep the roving focus target valid as the visible list changes
  useEffect(() => {
    if (treeItems.length === 0) {
      setFocusPath(null);
      return;
    }
    if (!focusPath || !treeItems.some((f) => f.id === focusPath)) {
      const preferred =
        selectedId && treeItems.some((f) => f.id === selectedId)
          ? selectedId
          : treeItems[0].id;
      setFocusPath(preferred);
    }
  }, [treeItems, focusPath, selectedId]);

  // WAI-ARIA treeview keyboard navigation
  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-tree-path]');
      if (!target) return;
      const path = target.dataset.treePath;
      if (!path) return;
      const index = treeItems.findIndex((f) => f.id === path);
      if (index === -1) return;
      const current = treeItems[index];

      const moveFocus = (nextIndex: number) => {
        const next = treeItems[nextIndex];
        if (!next) return;
        setFocusPath(next.id);
        itemRefs.current.get(next.id)?.focus();
      };

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          moveFocus(index + 1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          moveFocus(index - 1);
          break;
        case 'Home':
          e.preventDefault();
          moveFocus(0);
          break;
        case 'End':
          e.preventDefault();
          moveFocus(treeItems.length - 1);
          break;
        case 'ArrowRight':
          if (current.item.is_folder) {
            e.preventDefault();
            if (!expandedFolders.has(current.id)) {
              onToggle(current.id);
            } else {
              moveFocus(index + 1);
            }
          }
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (current.item.is_folder && expandedFolders.has(current.id)) {
            onToggle(current.id);
          } else if (current.parentPath) {
            setFocusPath(current.parentPath);
            itemRefs.current.get(current.parentPath)?.focus();
          }
          break;
      }
    },
    [treeItems, expandedFolders, onToggle]
  );

  // Build parent map for quick lookup
  const parentMap = useMemo(() => {
    const map = new Map<string, string>();

    function buildMap(treeItems: NoteItemData[], parentPath = '') {
      for (const item of treeItems) {
        map.set(item.path, parentPath);
        if (item.children) {
          buildMap(item.children, item.path);
        }
      }
    }

    buildMap(items);
    return map;
  }, [items]);

  // Find item by path
  const findItem = useCallback((path: string, treeItems: NoteItemData[]): NoteItemData | null => {
    for (const item of treeItems) {
      if (item.path === path) return item;
      if (item.children) {
        const found = findItem(path, item.children);
        if (found) return found;
      }
    }
    return null;
  }, []);

  // Get siblings at the same level
  const getSiblings = useCallback((path: string): NoteItemData[] => {
    const parentPath = parentMap.get(path) || '';

    if (!parentPath) {
      return items;
    }

    const parent = findItem(parentPath, items);
    return parent?.children || [];
  }, [items, parentMap, findItem]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // 悬停自动展开的计时器：必须随 over 变化清理，
  // 否则拖拽「路过」折叠文件夹也会排队触发 toggle，展开/折叠抖动
  const expandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandTargetRef = useRef<string | null>(null);

  const clearExpandTimer = useCallback(() => {
    if (expandTimerRef.current) {
      clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
    expandTargetRef.current = null;
  }, []);

  // 组件卸载时兜底清理
  useEffect(() => clearExpandTimer, [clearExpandTimer]);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    clearExpandTimer();
    setActiveId(event.active.id as string);
  }, [clearExpandTimer]);

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const { active, over } = event;

    const overId = over ? (over.id as string) : null;
    const activeId = active.id as string;
    const overItem = overId && overId !== activeId ? findItem(overId, items) : null;

    // 仅「持续悬停在同一个折叠文件夹上」才计时展开；目标一旦变化立即重置
    if (overItem?.is_folder && !expandedFolders.has(overItem.path)) {
      if (expandTargetRef.current !== overItem.path) {
        clearExpandTimer();
        expandTargetRef.current = overItem.path;
        expandTimerRef.current = setTimeout(() => {
          expandTimerRef.current = null;
          expandTargetRef.current = null;
          onToggle(overItem.path);
        }, 500);
      }
    } else {
      clearExpandTimer();
    }
  }, [items, findItem, expandedFolders, onToggle, clearExpandTimer]);

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    const { active, over } = event;

    setActiveId(null);
    clearExpandTimer();

    if (!over) return;

    const activeId = active.id as string;
    const overId = over.id as string;

    if (activeId === overId) return;

    const activeItem = findItem(activeId, items);

    if (!activeItem) return;

    const activeParent = parentMap.get(activeId) || '';

    // Case 0: 空目录的占位投放行 —— 直接归入该目录
    const overData = over.data.current as { type?: string; folderPath?: string } | undefined;
    if (overData?.type === 'empty-folder' && overData.folderPath) {
      const folderPath = overData.folderPath;
      // 已在该目录 / 拖进自己或自己的后代，均为无操作
      if (folderPath === activeParent || folderPath === activeId || folderPath.startsWith(`${activeId}/`)) return;

      try {
        await onMove(activeId, folderPath);
      } catch (err) {
        console.error('Failed to move item:', err);
      }
      return;
    }

    const overItem = findItem(overId, items);

    if (!overItem) return;

    const overParent = parentMap.get(overId) || '';

    // Case 1: Dropping on a folder - move into that folder
    if (overItem.is_folder) {
      // Don't allow dropping a folder into itself or its descendants
      // （前缀必须带路径分隔符，否则「dir」会误拒「dir2」）
      if (overId.startsWith(`${activeId}/`)) return;
      // 已在该目录中：无操作（否则后端报同名冲突）
      if (overId === activeParent) return;

      try {
        await onMove(activeId, overId);
        // Auto-expand the target folder
        if (!expandedFolders.has(overId)) {
          onToggle(overId);
        }
      } catch (err) {
        console.error('Failed to move item:', err);
      }
      return;
    }

    // Case 2: Reordering within the same parent
    if (activeParent === overParent) {
      const siblings = getSiblings(activeId);
      const oldIndex = siblings.findIndex((i) => i.path === activeId);
      const newIndex = siblings.findIndex((i) => i.path === overId);

      if (oldIndex !== -1 && newIndex !== -1) {
        const newOrder = arrayMove(siblings, oldIndex, newIndex);
        try {
          await onReorder(activeParent, newOrder.map((i) => i.name));
        } catch (err) {
          console.error('Failed to reorder:', err);
        }
      }
    } else {
      // Case 3: Moving to a different parent (drop on file, move to that file's parent)
      try {
        await onMove(activeId, overParent);
      } catch (err) {
        console.error('Failed to move item:', err);
      }
    }
  }, [items, findItem, parentMap, getSiblings, expandedFolders, onMove, onReorder, onToggle, clearExpandTimer]);

  const dropAnimation: DropAnimation = {
    sideEffects: defaultDropAnimationSideEffects({
      styles: {
        active: {
          opacity: '0.5',
        },
      },
    }),
  };

  const activeItem = activeId ? findItem(activeId, items) : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
        <div className="space-y-0.5" role="tree" aria-label="笔记列表" onKeyDown={handleTreeKeyDown}>
          {flattenedItems.map((entry) =>
            entry.isPlaceholder ? (
              <EmptyFolderDropZone
                key={entry.id}
                id={entry.id}
                level={entry.level}
                folderPath={entry.parentPath}
              />
            ) : (
              <SortableTreeItem
                key={entry.item.path}
                item={entry.item}
                selectedId={selectedId}
                expandedFolders={expandedFolders}
                onSelect={onSelect}
                onToggle={onToggle}
                level={entry.level}
                tabIndex={focusPath === entry.item.path ? 0 : -1}
                registerRef={registerRef}
                onFocusItem={setFocusPath}
                onContextMenu={handleItemContextMenu}
              />
            )
          )}
        </div>
      </SortableContext>

      <DragOverlay dropAnimation={dropAnimation}>
        {activeItem ? (
          <div
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-sm shadow-lg"
            style={{ backgroundColor: THEME.BG_PRESSED, color: THEME.TEXT_PRIMARY }}
          >
            <span style={{ color: THEME.TEXT_TERTIARY }}>
              <GripVertical size={14} />
            </span>
            <span style={{ color: THEME.TEXT_TERTIARY }}>
              {activeItem.is_folder ? <Folder size={16} /> : <FileText size={16} />}
            </span>
            <span>{activeItem.name}</span>
          </div>
        ) : null}
      </DragOverlay>

      {/* Item Context Menu */}
      {contextMenu.visible && contextMenu.targetItem && (
        <ContextMenu
          items={getItemContextMenuItems(contextMenu.targetItem)}
          position={contextMenu.position}
          onClose={closeContextMenu}
        />
      )}
    </DndContext>
  );
}
