// A2UI v1.0 渲染验证页（临时）：MemoryHits 来源卡 / Text markdown 子集 / Image 本地路径与安全拦截。
// 纯 vite 环境无 Tauri IPC：invoke 只在点击时触发（本页不点），
// convertFileSrc 是纯字符串转换可跑；asset: 图片加载失败走 onError 降级，正好验证兜底。

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { A2uiSurface } from './modules/chat/a2ui/A2uiSurface';
import { AssistantContent } from './modules/chat/MessageBubbles';

const noop = () => {};

/** MemoryHits 来源卡：browser 文本 / clipboard 图片（本地路径）/ note 三类命中 */
const memoryHitsPayload = JSON.stringify({
  surfaceId: 'memory_hits_1',
  messages: [
    {
      version: 'v1.0',
      createSurface: {
        surfaceId: 'memory_hits_1',
        catalogId: 'basic',
        components: [{ id: 'root', component: 'MemoryHits' }],
        dataModel: {
          hits: [
            {
              id: 1,
              source: 'browser',
              source_ref: null,
              title: 'Rust 异步编程指南',
              url: 'https://example.com/rust-async',
              domain: 'example.com',
              snippet: '介绍 tokio 运行时与 async/await 语法的入门长文，含大量示例……',
              score: 0.84,
              modality: 'text',
              image_path: null,
              created_at: '2026-09-08 21:00:00',
              indexed_at: '2026-09-08 21:05:00',
            },
            {
              id: 2,
              source: 'clipboard',
              source_ref: 'clipboard-42',
              title: '截图：报错堆栈',
              url: null,
              domain: null,
              snippet: '[图片] 屏幕截图',
              score: 0.79,
              modality: 'image',
              image_path: 'D:\\nonexistent\\shot.png',
              created_at: null,
              indexed_at: '2026-09-09 10:00:00',
            },
            {
              id: 3,
              source: 'note',
              source_ref: '陪伴日报/2026-09-01.md',
              title: '2026-09-01 日报',
              url: null,
              domain: null,
              snippet: '今天主要在做记忆检索二期的联调……',
              score: 0.72,
              modality: 'text',
              image_path: null,
              created_at: null,
              indexed_at: '2026-09-09 22:00:00',
            },
          ],
        },
      },
    },
  ],
});

/** v1.0 内联形态：Text markdown 子集 + Image 本地路径 / 危险协议拦截 */
const markdownPayload = JSON.stringify({
  surfaceId: 'md_demo',
  messages: [
    {
      version: 'v1.0',
      createSurface: {
        surfaceId: 'md_demo',
        catalogId: 'basic',
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['t', 'img', 'bad'] },
          {
            id: 't',
            component: 'Text',
            text: '**重点**：命中来源支持 [可点链接](https://example.com) 与 `行内代码`，~~已废弃~~',
            variant: 'body',
          },
          { id: 'img', component: 'Image', url: 'D:\\nonexistent\\pic.png', description: '本地图' },
          { id: 'bad', component: 'Image', url: 'javascript:alert(1)', description: '危险' },
        ],
        dataModel: {},
      },
    },
  ],
});

const chatMarkdown =
  '查到三篇相关文章：[Rust 异步编程指南](https://example.com/rust-async) 最贴合。\n\n![本地截图](D:\\nonexistent\\chat-img.png)';

function App() {
  return (
    <>
      <div data-spike="memory-hits">
        <A2uiSurface payloadJson={memoryHitsPayload} onAction={noop} />
      </div>
      <div data-spike="markdown">
        <A2uiSurface payloadJson={markdownPayload} onAction={noop} />
      </div>
      <div data-spike="chat-md" className="text-sm text-zinc-300">
        <AssistantContent text={chatMarkdown} />
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
