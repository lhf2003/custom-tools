const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require('node:path').join(__dirname, 'youtube-transcript.js'), 'utf8');
const id = 'ixC-1XZFDtM';
const row = (stamp, caption, shown = true) => ({
  getClientRects: () => shown ? [{}] : [], closest: () => null,
  querySelector: (selector) => ({textContent: /timestamp/i.test(selector) ? stamp : caption}),
});
function fixture({ modern = [], classic = [], videoId = id, staleId, hidePanel = false } = {}) {
  let listener; const page = {getAttribute: () => staleId ?? videoId};
  const panel = {...row('', '', !hidePanel), querySelectorAll: (s) => s.startsWith('transcript-') ? modern : classic};
  vm.runInNewContext(source, {
    URL, getComputedStyle: () => ({visibility: 'visible'}),
    location: {href: 'https://www.youtube.com/watch?v=' + videoId},
    document: {title: 'Fixture', querySelector: () => page, querySelectorAll: () => [panel]},
    chrome: {runtime: {id: 'local-ext', getURL: (p) => 'chrome-extension://local-ext/' + p,
      onMessage: {addListener: (fn) => { listener = fn; }}}},
  });
  return (kind = 'readPodcastTranscript', from = 'podcast-transcript.html?tab=1') => {
    let result;
    listener({kind, videoId: id}, {id: 'local-ext', url: 'chrome-extension://local-ext/' + from}, (r) => { result = JSON.parse(JSON.stringify(r)); });
    return result;
  };
}
test('modern panel returns timestamps and preserves repeated text at different times', () => {
  const response = fixture({modern: [row('00:01','Same'), row('00:01','Same'), row('08:40','Same'), row('17:54','Last')]})();
  assert.equal(response.status, 'ok');
  assert.deepEqual(response.cues, [{startMs: 1000,text: 'Same'}, {startMs: 520000,text: 'Same'}, {startMs: 1074000,text: 'Last'}]);
});
test('classic works, including hour timestamps', () => {
  assert.deepEqual(fixture({classic: [row('1:02:03','Legacy')]})().cues, [{startMs:3723000,text:'Legacy'}]);
});
test('hidden panel and unloaded captions are not mistaken for a transcript', () => {
  assert.equal(fixture({hidePanel:true, modern:[row('0:00','Old text')]})().status, 'panel_empty');
  assert.equal(fixture({modern:[row('0:00','Hidden row',false)]})().status, 'panel_empty');
});
test('malformed or out-of-order cues do not return partial success', () => {
  assert.equal(fixture({modern:[row('0:00','Good'), row('bad','Bad')]})().status, 'unreadable');
  assert.equal(fixture({modern:[row('0:05','First'), row('0:03','Out of order')]})().status, 'unreadable');
});
test('a different video including stale SPA markup is rejected; unrelated messages ignored', () => {
  const other = 'abcdefghijk';
  assert.equal(fixture({videoId:other})().status, 'video_changed');
  assert.equal(fixture({staleId:other})().status, 'video_changed');
  assert.equal(fixture()('other'), undefined);
  assert.equal(fixture()('readPodcastTranscript','popup.html'), undefined);
});
