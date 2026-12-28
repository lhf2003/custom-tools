import { markdownLanguage } from '@codemirror/lang-markdown';

export interface NoteHeading {
  from: number;
  level: number;
  text: string;
}

const hiddenNodes = new Set([
  'HeaderMark', 'EmphasisMark', 'CodeMark', 'StrikethroughMark',
  'LinkMark', 'LinkTitle', 'HTMLTag',
]);

/** Parse the whole note so headings outside CodeMirror's viewport are included. */
export function collectNoteHeadings(content: string): NoteHeading[] {
  const headings: NoteHeading[] = [];
  markdownLanguage.parser.parse(content).iterate({
    enter(node) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') return false;
      const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
      if (!match) return;

      const hidden: { from: number; to: number }[] = [];
      node.node.toTree().iterate({
        enter(child) {
          if (hiddenNodes.has(child.name) ||
              (child.name === 'URL' && ['Link', 'Image'].includes(child.node.parent?.name ?? ''))) {
            hidden.push({ from: node.from + child.from, to: node.from + child.to });
            return false;
          }
        },
      });
      let text = '';
      let position = node.from;
      for (const range of hidden) {
        text += content.slice(position, range.from);
        position = range.to;
      }
      text += content.slice(position, node.to);
      text = text.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, '$1')
        .replace(/\s+/g, ' ').trim();
      headings.push({ from: node.from, level: Number(match[1]), text: text || '未命名标题' });
      return false;
    },
  });
  return headings;
}
