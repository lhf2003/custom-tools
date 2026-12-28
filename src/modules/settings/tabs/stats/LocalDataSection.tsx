import { useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useStatsStore, type DataCategory } from '@/stores/statsStore';
import { useToastStore } from '@/stores/toastStore';
import { fmtBytes, fmtScannedAt } from './format';

/** 分类色：数据编码用，others 兜底落灰阶，内容类各用区分色（CSS 变量随主题切换，见 index.css --cat-*） */
const CATEGORY_COLORS: Record<string, string> = {
  core_db: 'var(--cat-emerald)',
  clipboard: 'var(--cat-sky)',
  notes: 'var(--cat-indigo)',
  companion: 'var(--cat-violet)',
  models: 'var(--cat-blue)',
  icon_cache: 'var(--cat-teal)',
  logs: 'var(--cat-amber)',
  others: 'var(--cat-zinc)',
};

/** 占比条小段最小宽度：占比低于 TINY_PERCENT 的分类按 4px 固定宽渲染，保证可见 */
const MIN_SEGMENT_PX = 4;
const TINY_PERCENT = 0.7;

/**
 * 占比条用单元素 linear-gradient 绘制：多 div 分段在分数像素下各自取整，
 * WebView2 会渲染出段间厚度不一的毛边；渐变硬止点（双位置语法）只画一个元素，
 * 相邻段共享同一边界坐标，高度天然一致。
 * 小段保留 4px 最小宽度（原 minWidth 行为的渐变版）：
 * calc 混算 % 与 px——大段按比例分 (100% - 小段数×4px)，小段每段固定 4px。
 */
function buildBarGradient(categories: DataCategory[], totalBytes: number): string {
  const visible = categories.filter((c) => c.bytes > 0);
  if (visible.length === 0 || totalBytes === 0) return '';
  const colorOf = (c: DataCategory) => CATEGORY_COLORS[c.key] ?? CATEGORY_COLORS.others;
  if (visible.length === 1) return `linear-gradient(90deg, ${colorOf(visible[0])} 0 100%)`;

  const tiny = visible.map((c) => (c.bytes / totalBytes) * 100 < TINY_PERCENT);
  const tinyCount = tiny.filter(Boolean).length;
  const largeBytes = visible.reduce((s, c, i) => (tiny[i] ? s : s + c.bytes), 0);
  // 全小（实践中不可能：占比总和 100%）或全大时退化为纯按比例
  const enforceMin = tinyCount > 0 && largeBytes > 0;

  /** 已走大段占比 frac + 已走小段数 → 渐变位置（enforceMin 时） */
  const posAt = (frac: number, tinies: number): string => {
    if (frac === 0 && tinies === 0) return '0%';
    return `calc((100% - ${tinyCount * MIN_SEGMENT_PX}px) * ${frac.toFixed(6)} + ${tinies * MIN_SEGMENT_PX}px)`;
  };

  const stops: string[] = [];
  let cumLarge = 0;
  let cumTotal = 0;
  let tinies = 0;
  visible.forEach((c, i) => {
    const start = enforceMin
      ? posAt(cumLarge / largeBytes, tinies)
      : `${((cumTotal / totalBytes) * 100).toFixed(4)}%`;
    if (enforceMin) {
      if (tiny[i]) tinies += 1;
      else cumLarge += c.bytes;
    }
    cumTotal += c.bytes;
    const end =
      i === visible.length - 1
        ? '100%'
        : enforceMin
          ? posAt(cumLarge / largeBytes, tinies)
          : `${((cumTotal / totalBytes) * 100).toFixed(4)}%`;
    stops.push(`${colorOf(c)} ${start} ${end}`);
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

function CategoryRow({ category }: { category: DataCategory }) {
  const cleanupCategory = useStatsStore((s) => s.cleanupCategory);
  const addToast = useToastStore((s) => s.addToast);
  const [confirming, setConfirming] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const color = CATEGORY_COLORS[category.key] ?? CATEGORY_COLORS.others;
  const counts = category.dir_count > 0
    ? `${category.file_count} 个文件 · ${category.dir_count} 个目录`
    : `${category.file_count} 个文件`;

  const handleCleanup = async () => {
    setCleaning(true);
    try {
      const freed = await cleanupCategory(category.key as 'logs' | 'icon_cache');
      addToast({
        type: 'success',
        title: `${category.label}已清理`,
        message: freed > 0 ? `释放 ${fmtBytes(freed)}` : '没有可清理的文件',
      });
    } catch (err) {
      addToast({ type: 'error', title: '清理失败', message: String(err) });
    } finally {
      setCleaning(false);
      setConfirming(false);
    }
  };

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span
        className="w-2 h-2 rounded-full flex-shrink-0"
        style={{ backgroundColor: color }}
      />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-white/90">{category.label}</div>
        <div className="text-xs text-white/40 mt-0.5 truncate">
          {category.description} · {counts}
        </div>
      </div>
      <span className="text-sm font-semibold text-white/80 tabular-nums flex-shrink-0">
        {fmtBytes(category.bytes)}
      </span>
      {category.cleanable && (
        <div className="flex-shrink-0 w-20 flex justify-end">
          {confirming ? (
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleCleanup}
                disabled={cleaning}
                className="px-2 py-1 rounded-md text-xs bg-red-500/20 text-red-300 border border-red-500/30 hover:bg-red-500/30 transition-colors cursor-pointer disabled:opacity-50"
              >
                {cleaning ? '清理中' : '确认'}
              </button>
              <button
                onClick={() => setConfirming(false)}
                disabled={cleaning}
                className="px-2 py-1 rounded-md text-xs text-white/50 hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirming(true)}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-xs text-white/40 hover:text-white/80 hover:bg-white/10 transition-colors cursor-pointer"
            >
              <Trash2 size={12} />
              清理
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function LocalDataSection() {
  const { localStats, localStatsLoading, loadLocalDataStats } = useStatsStore();

  const visibleCategories = localStats?.categories.filter((c) => c.bytes > 0) ?? [];

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="text-sm font-medium text-white/90">本地数据空间</h3>
          <p className="text-xs text-white/40 mt-0.5">
            FlowHub 在这台设备上的总占用与分类构成
          </p>
        </div>
        <button
          onClick={loadLocalDataStats}
          disabled={localStatsLoading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-white/50 hover:text-white/90 hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw size={12} className={localStatsLoading ? 'animate-spin' : ''} />
          重新统计
        </button>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/[0.02] overflow-hidden">
        {!localStats ? (
          <div className="px-4 py-8 text-center text-xs text-white/30">
            {localStatsLoading ? '正在统计磁盘占用…' : '统计数据不可用'}
          </div>
        ) : (
          <>
            {/* 总量 + 分类条 */}
            <div className="px-4 pt-4 pb-3 border-b border-white/5">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <div className="text-xs text-white/40 mb-1">已使用</div>
                  <div className="text-lg font-semibold text-white/90 tabular-nums">
                    {fmtBytes(localStats.total_bytes)}
                  </div>
                </div>
                <div className="text-right text-xs text-white/40 space-y-0.5">
                  {localStats.disk_free_bytes !== null && (
                    <div>磁盘可用 {fmtBytes(localStats.disk_free_bytes)}</div>
                  )}
                  <div>统计于 {fmtScannedAt(localStats.scanned_at)}</div>
                </div>
              </div>

              {visibleCategories.length > 0 && (
                <>
                  <div
                    className="h-2 rounded-full mt-3 bg-white/5"
                    style={{
                      backgroundImage: buildBarGradient(
                        localStats.categories,
                        localStats.total_bytes,
                      ),
                    }}
                  />
                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
                    {visibleCategories.map((c) => (
                      <span key={c.key} className="flex items-center gap-1.5 text-xs text-white/50">
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: CATEGORY_COLORS[c.key] ?? CATEGORY_COLORS.others }}
                        />
                        {c.label}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* 分类明细 */}
            <div className="divide-y divide-white/5">
              {localStats.categories.map((c) => (
                <CategoryRow key={c.key} category={c} />
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
