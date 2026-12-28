// Explicit, local read from YouTube's open transcript panel; not the memory sampler.
(() => {
  const modern = 'transcript-segment-view-model';
  const classic = 'ytd-transcript-segment-renderer';
  const panels = 'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"], ytd-engagement-panel-section-list-renderer[target-id="PAmodern_transcript_view"], ytd-transcript-renderer';
  const timestamp = (value) => {
    const match = /^(?:(\d+):)?(\d{1,3}):([0-5]\d)$/.exec(value.trim());
    if (!match || (match[1] && Number(match[2]) > 59)) return null;
    return (Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000;
  };
  const visible = (node) => node.getClientRects().length > 0
    && getComputedStyle(node).visibility === 'visible'
    && !node.closest('[hidden], [aria-hidden="true"], [visibility="ENGAGEMENT_PANEL_VISIBILITY_HIDDEN"]');

  function read(expected) {
    const url = new URL(location.href);
    const page = document.querySelector('ytd-watch-flexy[video-id]');
    if (url.pathname !== '/watch' || url.searchParams.get('v') !== expected
      || (page && page.getAttribute('video-id') !== expected)) {
      return { status: 'video_changed' };
    }
    const sources = [...document.querySelectorAll(panels)].filter(visible);
    let hadRows = false;
    for (const panel of sources) {
      const rows = [...panel.querySelectorAll(modern)].filter(visible);
      const isModern = rows.length > 0;
      if (!isModern) rows.push(...[...panel.querySelectorAll(classic)].filter(visible));
      if (!rows.length) continue;
      hadRows = true;
      const cues = [];
      const seen = new Set();
      let invalid = false;
      for (const row of rows) {
        const stamp = row.querySelector(isModern ? '.ytwTranscriptSegmentViewModelTimestamp' : '.segment-timestamp');
        const caption = row.querySelector(isModern ? 'span[role="text"]' : '.segment-text');
        const text = caption?.textContent?.trim();
        const startMs = stamp ? timestamp(stamp.textContent ?? '') : null;
        if (!text || startMs === null || (cues.length && startMs < cues.at(-1).startMs)) {
          invalid = true;
          break;
        }
        const key = JSON.stringify([startMs, text]);
        if (!seen.has(key)) {
          seen.add(key);
          cues.push({ startMs, text });
        }
      }
      if (!invalid && cues.length) {
        return { status: 'ok', videoId: expected, title: document.title, cues };
      }
    }
    return { status: hadRows ? 'unreadable' : 'panel_empty' };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.kind !== 'readPodcastTranscript'
      || sender.id !== chrome.runtime.id
      || sender.url?.split('?')[0] !== chrome.runtime.getURL('podcast-transcript.html')) return;
    if (typeof message.videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(message.videoId)) {
      respond({ status: 'video_changed' });
      return;
    }
    respond(read(message.videoId));
  });
})();
