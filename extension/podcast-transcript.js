const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tab'));
const videoId = params.get('v');
const valid = Number.isSafeInteger(tabId) && tabId > 0 && /^[\w-]{11}$/.test(videoId || '');
const checkbox = document.getElementById('englishTrack');
const button = document.getElementById('read');
const status = document.getElementById('status');
const rows = document.getElementById('cues');
const fmt = (ms) => {
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  return (h ? h + ':' : '') + String(Math.floor(sec / 60) % 60).padStart(2, '0') + ':'
    + String(sec % 60).padStart(2, '0');
};
checkbox.disabled = !valid;
if (!valid) status.textContent = '请从 YouTube 视频页打开扩展，再点击「字幕复习」。';
checkbox.addEventListener('change', () => { button.disabled = !checkbox.checked; });
button.addEventListener('click', async () => {
  button.disabled = true;
  checkbox.disabled = true;
  rows.replaceChildren();
  status.textContent = '读取中…';
  try {
    const result = await chrome.tabs.sendMessage(tabId, { kind: 'readPodcastTranscript', videoId }, { frameId: 0 });
    if (result?.status === 'panel_empty') {
      status.textContent = '没有读到转录稿。请在原视频打开转录稿，等字幕出现后重试；如果没有英文转录稿，本次不能读取。';
      return;
    }
    if (result?.status === 'video_changed') {
      status.textContent = '原标签页已切换视频，请从目标视频重新打开字幕复习。';
      return;
    }
    if (result?.status !== 'ok' || result.videoId !== videoId || !result.cues?.length) {
      status.textContent = '未能完整解析当前面板的字幕行，未展示残缺内容。';
      return;
    }
    const list = document.createDocumentFragment();
    for (const { startMs, text } of result.cues) {
      const row = document.createElement('li');
      const stamp = document.createElement('a');
      const url = new URL('https://www.youtube.com/watch');
      url.searchParams.set('v', videoId);
      url.searchParams.set('t', Math.floor(startMs / 1000) + 's');
      stamp.href = url.href;
      stamp.target = '_blank';
      stamp.rel = 'noreferrer';
      stamp.textContent = fmt(startMs);
      const caption = document.createElement('span');
      caption.className = 'cue';
      caption.textContent = text;
      row.append(stamp, caption);
      list.append(row);
    }
    rows.replaceChildren(list);
    status.textContent = result.title + ' · ' + result.cues.length + ' 条 · '
      + fmt(result.cues[0].startMs) + ' 至 ' + fmt(result.cues.at(-1).startMs)
      + '（以 YouTube 转录稿面板已加载内容为准）';
  } catch {
    status.textContent = '无法连接原视频页。请确认该标签页还开着，重载扩展后需刷新视频页。';
  } finally {
    checkbox.disabled = false;
    button.disabled = !checkbox.checked;
  }
});
