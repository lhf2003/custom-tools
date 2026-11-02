// Standalone preview of the approved taskbar capsule motion.
(() => {
  const scene = document.querySelector('.scene');
  const capsule = document.querySelector('.capsule');
  const popup = document.querySelector('.popup');
  const content = document.querySelector('.popup-content');
  const caption = document.querySelector('.morph-caption');
  const relay = document.querySelector('.relay');
  const closeButton = document.querySelector('.close');
  const slow = document.querySelector('#slow');
  const reduce = document.querySelector('#reduce');
  const reverseButton = document.querySelector('#reverse');
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
  const mix = (from, to, amount) => from + (to - from) * amount;
  const smooth = (amount) => amount * amount * (3 - 2 * amount);
  const fade = (value, start, end) => smooth(clamp((value - start) / (end - start)));
  const playbackTimers = new Set();
  let phase = 'closed';
  let targetOpen = false;
  let awaitingHoverConfirmation = false;
  let allowReturn = false;
  let waitForExit = false;
  let progress = 0;
  let geometry;
  let timeline = null;
  let frame = 0;
  let hoverTimer = 0;
  let leaveTimer = 0;

  function measure() {
    const sceneBounds = scene.getBoundingClientRect();
    const source = capsule.getBoundingClientRect();
    const sourceIcon = capsule.querySelector('.grid-icon').getBoundingClientRect();
    const sourceX = source.left - sceneBounds.left - scene.clientLeft;
    const sourceY = source.top - sceneBounds.top - scene.clientTop;
    const width = Math.min(860, scene.clientWidth - 24);
    const height = 250;
    const inset = popup.clientLeft;
    const finalClient = { width: width - 2 * inset, height: height - 2 * inset };
    content.style.width = finalClient.width + 'px';
    content.style.height = finalClient.height + 'px';
    const canvas = content.getBoundingClientRect();
    const slot = content.querySelector('.toolbar-slot').getBoundingClientRect();
    geometry = {
      source: { x: sourceX, y: sourceY, width: source.width, height: source.height },
      destination: {
        x: clamp(sourceX + (source.width - width) / 2, 12, scene.clientWidth - width - 12),
        y: scene.clientHeight - scene.querySelector('.taskbar').offsetHeight - 12 - height,
        width, height,
      },
      sourceIcon: {
        x: sourceIcon.left + sourceIcon.width / 2 - source.left - inset,
        y: sourceIcon.top + sourceIcon.height / 2 - source.top - inset,
      },
      toolbarIcon: {
        x: slot.left + slot.width / 2 - canvas.left,
        y: slot.top + slot.height / 2 - canvas.top,
      },
      finalClient, inset,
    };
    paint();
  }

  function iconCenter(source, anchor, extent) {
    const margin = Math.min(extent / 2, 8.5);
    return mix(clamp(source, margin, extent - margin), clamp(anchor, margin, extent - margin), progress);
  }

  function paint() {
    const { source, destination, sourceIcon, toolbarIcon, finalClient, inset } = geometry;
    const vertical = progress ** 2;
    const width = mix(source.width, destination.width, progress);
    const height = mix(source.height, destination.height, vertical);
    popup.style.left = mix(source.x, destination.x, progress) + 'px';
    popup.style.top = mix(source.y, destination.y, vertical) + 'px';
    popup.style.width = width + 'px';
    popup.style.height = height + 'px';
    popup.style.borderRadius = mix(16, 9, progress) + 'px';
    content.style.opacity = fade(progress, .45, .9);
    caption.style.opacity = 1 - fade(progress, 0, .25);
    const clientWidth = width - 2 * inset;
    const clientHeight = height - 2 * inset;
    const x = iconCenter(sourceIcon.x, (clientWidth - finalClient.width) / 2 + toolbarIcon.x, clientWidth);
    const y = iconCenter(sourceIcon.y, clientHeight - finalClient.height + toolbarIcon.y, clientHeight);
    relay.style.transform = 'translate(' + (x - 7.5) + 'px, ' + (y - 7.5) + 'px)';
    scene.dataset.progress = progress.toFixed(4);
  }

  // Velocity is progress per millisecond of playback time (before the slow-motion multiplier).
  function makeTimeline(previous, destination, now) {
    const base = destination === 1 ? 240 : 200;
    const from = previous.position;
    const distance = destination - from;
    const rate = slow.checked ? 3 : 1;
    const velocity = previous.velocity * rate;
    const redirecting = !previous.finished;
    let brake = 0;
    if (redirecting && velocity * distance < 0) {
      const room = velocity > 0 ? 1 - from : from;
      brake = Math.min(24, 2 * Math.min(.02, room, Math.abs(distance)) / Math.abs(velocity));
    }
    const turn = clamp(from + velocity * brake / 2);
    const travel = destination - turn;
    let duration = Math.min(base - brake, base * Math.abs(travel));
    let slope = 0;
    if (redirecting && brake === 0 && velocity * travel > 0) {
      duration = Math.min(duration, 3 * travel / velocity);
      slope = velocity * duration / travel;
    }
    return { now, from, velocity, brake, turn, travel, duration, slope, destination, rate, redirecting };
  }

  function sample(now) {
    if (!timeline) return { position: progress, velocity: 0, finished: true };
    const segment = timeline;
    const elapsed = Math.max(0, (now - segment.now) / segment.rate);
    if (elapsed < segment.brake) {
      const time = elapsed / segment.brake;
      return {
        position: clamp(segment.from + segment.velocity * elapsed * (1 - time / 2)),
        velocity: segment.velocity * (1 - time) / segment.rate,
        finished: false,
      };
    }
    if (elapsed >= segment.brake + segment.duration) {
      return { position: segment.destination, velocity: 0, finished: true };
    }
    const t = (elapsed - segment.brake) / segment.duration;
    const remaining = 1 - t;
    const eased = segment.redirecting
      ? smooth(t) + segment.slope * t * remaining ** 2
      : 1 - remaining ** 3;
    const derivative = segment.redirecting
      ? 6 * t * remaining + segment.slope * remaining * (1 - 3 * t)
      : 3 * remaining ** 2;
    return {
      position: clamp(segment.turn + segment.travel * eased),
      velocity: segment.travel * derivative / (segment.duration * segment.rate),
      finished: false,
    };
  }

  function setPhase(next) {
    phase = next;
    scene.dataset.phase = phase;
    const moving = phase === 'opening' || phase === 'closing';
    const returnFocus = popup.contains(document.activeElement);
    popup.inert = phase === 'closed';
    popup.style.visibility = popup.inert ? 'hidden' : 'visible';
    popup.setAttribute('aria-hidden', String(popup.inert));
    content.inert = phase !== 'open';
    content.setAttribute('aria-hidden', String(content.inert));
    caption.disabled = !moving;
    caption.setAttribute('aria-label', targetOpen ? '取消展开快捷卡片' : '重新展开快捷卡片');
    capsule.classList.toggle('handed-off', phase !== 'closed');
    capsule.classList.toggle('active', targetOpen);
    capsule.setAttribute('aria-expanded', String(targetOpen));
    capsule.setAttribute('aria-label', targetOpen ? '收起快捷卡片' : '展开快捷卡片');
    document.querySelector('.status').textContent = {
      closed: '已收起', opening: '展开中', open: '已展开', closing: '收起中',
    }[phase];
    if (returnFocus && phase === 'closed') capsule.focus({ preventScroll: true });
  }

  function finish() {
    cancelAnimationFrame(frame);
    timeline = null;
    progress = targetOpen ? 1 : 0;
    paint();
    setPhase(targetOpen ? 'open' : 'closed');
  }

  function tick(now) {
    const value = sample(now);
    progress = value.position;
    if (value.finished) return finish();
    paint();
    frame = requestAnimationFrame(tick);
  }

  function clearIntent() {
    clearTimeout(hoverTimer);
    clearTimeout(leaveTimer);
    hoverTimer = leaveTimer = 0;
  }

  function requestOpen(next, cause) {
    clearIntent();
    if (next === targetOpen) return;
    const now = performance.now();
    const previous = sample(now);
    cancelAnimationFrame(frame);
    targetOpen = next;
    awaitingHoverConfirmation = next && cause === 'hover';
    allowReturn = !next && cause === 'leave';
    waitForExit = !next && !allowReturn;
    if (reduce.checked) {
      finish();
    } else {
      progress = previous.position;
      timeline = makeTimeline(previous, next ? 1 : 0, now);
      setPhase(next ? 'opening' : 'closing');
      // Keep the last drawn pose until the next paint, including clicks between two frames.
      frame = requestAnimationFrame(tick);
    }
    if (next && cause !== 'play') popup.focus({ preventScroll: true });
  }

  function stopPlayback() {
    for (const timer of playbackTimers) clearTimeout(timer);
    playbackTimers.clear();
  }

  function schedulePlayback(callback, delay) {
    const id = setTimeout(() => { playbackTimers.delete(id); callback(); }, delay);
    playbackTimers.add(id);
  }

  function play(reverse = false) {
    stopPlayback();
    clearIntent();
    targetOpen = false;
    finish();
    const rate = slow.checked ? 3 : 1;
    requestOpen(true, 'play');
    if (reverse) {
      schedulePlayback(() => requestOpen(false, 'play'), 58 * rate);
      schedulePlayback(() => requestOpen(true, 'play'), 111 * rate);
    }
    schedulePlayback(() => requestOpen(false, 'play'), 850 + 300 * rate);
  }

  function contains(bounds, x, y) {
    return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
  }

  // The entry and panel share a hover corridor. An explicit close requires a fresh exit and return.
  function trackPointer(event) {
    if (event.pointerType === 'touch') return;
    const { clientX: x, clientY: y } = event;
    const source = capsule.getBoundingClientRect();
    const atSource = contains(source, x, y);
    const sceneBounds = scene.getBoundingClientRect();
    const target = geometry.destination;
    const left = sceneBounds.left + scene.clientLeft + target.x;
    const top = sceneBounds.top + scene.clientTop + target.y;
    const atDestination = contains({ left, top, right: left + target.width, bottom: top + target.height }, x, y);
    const inBridge = x >= source.left && x < source.right && y >= top + target.height && y < source.top;
    const inside = atSource || atDestination || inBridge || contains(popup.getBoundingClientRect(), x, y);
    if (!atSource) { clearTimeout(hoverTimer); hoverTimer = 0; }
    if (phase === 'closed') {
      if (!atSource) waitForExit = false;
      if (atSource && !hoverTimer && !waitForExit) {
        hoverTimer = setTimeout(() => { stopPlayback(); requestOpen(true, 'hover'); }, 300);
      }
      return;
    }
    if (inside) {
      clearTimeout(leaveTimer);
      leaveTimer = 0;
      if (phase === 'closing' && allowReturn) {
        stopPlayback();
        requestOpen(true, 'hover');
      }
    } else if (phase === 'closing') {
      allowReturn = true;
    } else if (!leaveTimer) {
      leaveTimer = setTimeout(() => { stopPlayback(); requestOpen(false, 'leave'); }, 350);
    }
  }

  function updatePreference() {
    reverseButton.disabled = reduce.checked;
    scene.dataset.reduced = String(reduce.checked);
    if (reduce.checked) finish();
  }

  document.querySelector('#replay').addEventListener('click', () => play());
  reverseButton.addEventListener('click', () => play(true));
  document.querySelector('#toggle').addEventListener('click', () => { stopPlayback(); requestOpen(!targetOpen, 'click'); });
  caption.addEventListener('click', () => { stopPlayback(); requestOpen(!targetOpen, 'click'); });
  capsule.addEventListener('click', () => {
    stopPlayback();
    if (targetOpen && awaitingHoverConfirmation) {
      awaitingHoverConfirmation = false;
      clearIntent();
      popup.focus({ preventScroll: true });
    } else {
      requestOpen(!targetOpen, 'click');
    }
  });
  closeButton.addEventListener('click', () => { stopPlayback(); requestOpen(false, 'click'); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && targetOpen) {
      event.preventDefault();
      stopPlayback();
      requestOpen(false, 'key');
    }
  });
  document.addEventListener('pointermove', trackPointer);
  document.addEventListener('pointerleave', () => {
    clearIntent();
    if (targetOpen) leaveTimer = setTimeout(() => { stopPlayback(); requestOpen(false, 'leave'); }, 350);
    else { allowReturn = true; waitForExit = false; }
  });
  reduce.addEventListener('change', updatePreference);
  preference.addEventListener('change', (event) => { reduce.checked = event.matches; updatePreference(); });
  window.addEventListener('resize', measure);
  reduce.checked = preference.matches;
  measure();
  updatePreference();
  finish();
})();
