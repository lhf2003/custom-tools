import { WidgetType, type EditorView } from '@codemirror/view';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Match the exporter's GFM semantics. Only inert formatting is allowed inside
// the editor. Images show their alt text without making a network request.
const allowedElements = [
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'strong', 'em', 'del', 'code', 'img',
];
const components: Components = {
  th: ({ node, style, children }) => (
    <th scope="col" style={style} data-offset={node?.position?.start.offset}>{children}</th>
  ),
  td: ({ node, style, children }) => (
    <td style={style} data-offset={node?.position?.start.offset}>{children}</td>
  ),
  img: ({ alt }) => <>{alt}</>,
};

export class TablePreview extends WidgetType {
  private readonly from: number;
  private readonly source: string;

  constructor(from: number, source: string) {
    super();
    this.from = from;
    this.source = source;
  }

  override eq(other: TablePreview) {
    return this.from === other.from && this.source === other.source;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-table-preview';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'group');
    wrapper.setAttribute('aria-label', 'Markdown 表格，按回车编辑');
    wrapper.title = '点击单元格编辑 Markdown';

    // Keep this in toDOM: moving the cursor elsewhere reuses the existing
    // widget instead of parsing every table again. No raw HTML plugin.
    wrapper.innerHTML = renderToStaticMarkup(
      <Markdown remarkPlugins={[remarkGfm]} components={components}
        allowedElements={allowedElements} unwrapDisallowed>
        {this.source}
      </Markdown>,
    );
    if (!wrapper.querySelector('table')) wrapper.textContent = this.source;

    const edit = (cell: HTMLTableCellElement | null) => {
      // GFM offsets point to the leading pipe, including for an empty cell.
      const offset = Number(cell?.dataset.offset ?? 0);
      const prefix = this.source.slice(offset).match(/^\|?[ \t]*/)?.[0].length ?? 0;
      view.dispatch({ selection: { anchor: this.from + offset + prefix }, scrollIntoView: true });
      view.focus();
    };
    wrapper.addEventListener('mousedown', event => {
      if (event.button === 0) event.preventDefault();
    });
    wrapper.addEventListener('click', event => {
      if (event.target instanceof Element) {
        const cell = event.target.closest<HTMLTableCellElement>('th,td');
        if (cell) edit(cell);
      }
    });
    wrapper.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        edit(null);
      }
    });
    return wrapper;
  }

  override ignoreEvent() {
    return true;
  }
}
