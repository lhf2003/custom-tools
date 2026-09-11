import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { buildExtensions } from '@/modules/markdown/editor/extensions';
import '@/index.css';
import '@/modules/markdown/styles/editor.css';

// 即时渲染验证场景：加粗/斜体/删除线标记隐藏、无序列表圆点、多行代码块选区溢出
const doc = [
  '## 标题语法对照',
  '',
  '**用户余额：RCC308**，需要先根据 *用户手机号* 调用RCC305查询出 ~~conNo~~ conNo',
  '',
  '- 无序列表项一',
  '- 无序列表项二',
  '  - 嵌套子项',
  '',
  '1. 有序列表项一',
  '2. 有序列表项二',
  '',
  '```shell',
  "curl --location 'https://ai-app-uat.crcgas.com/apis/knowledge/consInfo/compQueryPage' \\",
  "--header 'Content-Type: application/json' \\",
  "--header 'Cookie: 7cc0ed9d-3397-4ccd-b250-5fd43b544fc2' \\",
  "--data '{",
  '  "dutyId": "E544AD3C1A37D9327DE1D169FBCAF482",',
  '  "consNo": "1008495738"',
  "}'",
  '```',
  '',
].join('\n');

const view = new EditorView({
  state: EditorState.create({
    doc,
    extensions: buildExtensions({ onDocChange: () => {} }),
  }),
  parent: document.getElementById('editor')!,
});

(window as unknown as { __cmView: EditorView }).__cmView = view;
