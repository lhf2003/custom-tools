import type { EditorState, Extension, Range } from '@codemirror/state';
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { TablePreview } from './tablePreview';

/**
 * 即时渲染装饰插件（v1 克制范围）：
 * - 任务列表 checkbox：光标不在标记上时替换为真实复选框，点击回写 [ ]/[x]
 * - 分隔线：光标不在该行时替换为通栏横线
 * - 引用块：行装饰（左侧竖条 + 纱层底），光标在内也保持（不抢编辑）
 * - 一/二级标题：行装饰底部分隔线（字号字重由 HighlightStyle 负责）
 * - 行内代码：chip 装饰（粉底色），反引号由 HighlightStyle 淡显
 * - 加粗/斜体/删除线：光标不在强调区间时隐藏首尾标记（** * ~~），
 *   字形样式由 HighlightStyle 承担
 * - 无序列表：光标不在该列表项时行首 - 替换为圆点（有序列表数字保留淡显）
 * - 表格：阅读时按 GFM 展示，移入光标或选中文字时恢复 Markdown。
 */

class TaskCheckboxWidget extends WidgetType {
  readonly checked: boolean;
  readonly from: number;
  readonly to: number;

  constructor(checked: boolean, from: number, to: number) {
    super();
    this.checked = checked;
    this.from = from;
    this.to = to;
  }

  override eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.from === this.from && other.to === this.to;
  }

  override toDOM(view: EditorView): HTMLElement {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'cm-task-checkbox';
    checkbox.checked = this.checked;
    checkbox.setAttribute('aria-label', this.checked ? '标记为未完成' : '标记为完成');
    // 点击复选框不抢编辑器焦点，直接回写源文本
    checkbox.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    checkbox.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: this.checked ? '[ ]' : '[x]' },
        userEvent: 'input',
      });
    });
    return checkbox;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

class HorizontalRuleWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const div = document.createElement('div');
    div.className = 'cm-hr-widget';
    return div;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

class ListBulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-list-bullet';
    span.textContent = '•';
    return span;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function buildLiveDecorations(state: EditorState, focused: boolean): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const doc = state.doc;
  const selectionIntersects = (from: number, to: number): boolean =>
    state.selection.ranges.some((r) => r.from <= to && r.to >= from);

  syntaxTree(state).iterate({
    enter(node) {
      switch (node.name) {
        case 'Table': {
          // Include indentation and the first quote marker. Subsequent rows
          // already contain their markers, so GFM offsets stay in sync.
          const start = doc.lineAt(node.from).from;
          const from = /^[> \t]*$/.test(state.sliceDoc(start, node.from)) ? start : node.from;
          // An unopened document has an implicit cursor at 0. This must not
          // hide the preview when the very first block is a table.
          const editing = state.selection.ranges.some(r =>
            (focused || !r.empty) && r.from <= node.to && r.to >= from,
          );
          if (!editing) {
            ranges.push(Decoration.replace({
              widget: new TablePreview(from, state.sliceDoc(from, node.to)),
              block: true,
            }).range(from, node.to));
          }
          // Do not decorate individual Markdown tokens inside the table.
          return false;
        }
        case 'TaskMarker': {
          if (selectionIntersects(node.from, node.to)) return false;
          const checked = /[xX]/.test(state.sliceDoc(node.from, node.to));
          ranges.push(
            Decoration.replace({
              widget: new TaskCheckboxWidget(checked, node.from, node.to),
            }).range(node.from, node.to),
          );
          return false;
        }
        case 'HorizontalRule': {
          if (selectionIntersects(node.from, node.to)) return false;
          ranges.push(
            Decoration.replace({ widget: new HorizontalRuleWidget(), block: true }).range(
              node.from,
              node.to,
            ),
          );
          return false;
        }
        case 'Blockquote': {
          const firstLine = doc.lineAt(node.from);
          const lastLine = doc.lineAt(node.to);
          for (let n = firstLine.number; n <= lastLine.number; n++) {
            const line = doc.line(n);
            ranges.push(Decoration.line({ class: 'cm-quote-line' }).range(line.from));
          }
          return true; // 继续下降，引用内的行内格式照常装饰
        }
        case 'ATXHeading1':
        case 'ATXHeading2':
        case 'ATXHeading3':
        case 'ATXHeading4':
        case 'ATXHeading5':
        case 'ATXHeading6': {
          const line = doc.lineAt(node.from);
          // 一/二级标题行底部分隔线（字号字重由 HighlightStyle 负责）
          if (node.name === 'ATXHeading1' || node.name === 'ATXHeading2') {
            const level = node.name === 'ATXHeading1' ? '1' : '2';
            ranges.push(Decoration.line({ class: `cm-heading-line-${level}` }).range(line.from));
          }
          // 光标不在标题行时隐藏 # 标记（连同标记后一个空格），进入行即恢复源码
          if (!selectionIntersects(node.from, node.to)) {
            const mark = node.node.getChild('HeaderMark');
            if (mark) {
              ranges.push(
                Decoration.replace({}).range(mark.from, Math.min(mark.to + 1, node.to)),
              );
            }
          }
          return true;
        }
        case 'StrongEmphasis':
        case 'Emphasis':
        case 'Strikethrough': {
          // 光标不在强调区间时隐藏首尾标记（** * ~~），字形样式由 HighlightStyle 承担。
          // return true 继续下降：嵌套强调（***x***）的内层标记与行内代码照常处理
          if (selectionIntersects(node.from, node.to)) return true;
          const markName = node.name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
          for (const mark of node.node.getChildren(markName)) {
            ranges.push(Decoration.replace({}).range(mark.from, mark.to));
          }
          return true;
        }
        case 'ListMark': {
          // 仅无序列表：光标不在该列表项时行首 - 替换为圆点。
          // 有序列表数字是内容的一部分（第几项），保留淡显不隐藏。
          const item = node.node.parent;
          if (!item || item.parent?.name !== 'BulletList') return true;
          if (selectionIntersects(item.from, item.to)) return false;
          ranges.push(
            Decoration.replace({ widget: new ListBulletWidget() }).range(node.from, node.to),
          );
          return false;
        }
        case 'InlineCode': {
          ranges.push(Decoration.mark({ class: 'cm-inlinecode-chip' }).range(node.from, node.to));
          return false;
        }
        default:
          return true;
      }
    },
  });

  return Decoration.set(ranges, true);
}

/**
 * 即时渲染装饰 StateField（块级装饰禁止走 ViewPlugin，同 codeBlockPlugin）。
 */
const focusChanged = StateEffect.define<boolean>();
const livePreviewField = StateField.define<{ focused: boolean; decorations: DecorationSet }>({
  create: (state) => ({ focused: false, decorations: buildLiveDecorations(state, false) }),
  update: (value, tr) => {
    let focused = value.focused;
    for (const effect of tr.effects) {
      if (effect.is(focusChanged)) focused = effect.value;
    }
    if (
      focused !== value.focused ||
      tr.docChanged ||
      tr.selection ||
      syntaxTree(tr.state) !== syntaxTree(tr.startState)
    ) {
      return { focused, decorations: buildLiveDecorations(tr.state, focused) };
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field, value => value.decorations),
});

export const livePreviewPlugin: Extension = [
  EditorView.focusChangeEffect.of((_, focused) => focusChanged.of(focused)),
  livePreviewField,
];
