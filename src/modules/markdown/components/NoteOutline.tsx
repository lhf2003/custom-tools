import type { NoteHeading } from '../editor/outline';

interface NoteOutlineProps {
  headings: NoteHeading[];
  activeFrom: number | null;
  onNavigate: (heading: NoteHeading) => void;
}

export function NoteOutline({ headings, activeFrom, onNavigate }: NoteOutlineProps) {
  const baseLevel = Math.min(...headings.map((heading) => heading.level));
  return (
    <nav className="cm-note-outline" aria-label="笔记目录">
      <div className="cm-note-outline-title">目录</div>
      {headings.length === 0 ? (
        <p className="cm-note-outline-empty">暂无标题<br />添加标题后将在这里显示</p>
      ) : (
        <ol className="cm-note-outline-list">
          {headings.map((heading) => (
            <li key={heading.from}>
              <button
                type="button"
                className="cm-note-outline-item"
                style={{ paddingLeft: 12 + (heading.level - baseLevel) * 12 }}
                aria-current={activeFrom === heading.from ? 'location' : undefined}
                title={heading.text}
                onClick={() => onNavigate(heading)}
              >
                {heading.text}
              </button>
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
}
