const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const analytics = require('../analytics.js');

const ROOT = path.resolve(__dirname, '..');

// The real receiver is git-ignored, so it is missing on a fresh clone. Only the
// test that covers the receiver itself uses it; the rest use the stub below.
const RECEIVER_PATH = path.join(ROOT, 'analytics-server', 'server.js');
const HAS_RECEIVER = fs.existsSync(RECEIVER_PATH);

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _store: store,
    async get(keys) {
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: store.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const result = {};
        for (const key of keys) {
          if (store.has(key)) result[key] = store.get(key);
        }
        return result;
      }
      return Object.fromEntries(store.entries());
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) store.delete(key);
    },
  };
}

// Counts events in the same shape as the real receiver, without validating them.
function createStubServer({ now = () => new Date() } = {}) {
  const counts = {};
  return http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/counts') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ counts }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { event, version } = JSON.parse(body);
    const day = now().toISOString().slice(0, 10);
    counts[day] ??= {};
    counts[day][version] ??= {};
    counts[day][version][event] = (counts[day][version][event] ?? 0) + 1;
    res.writeHead(204);
    res.end();
  });
}

function startTestReceiver({ createServer = createStubServer, ...options } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tapscript-test-'));
  const dataFile = path.join(tmpDir, 'counts.json');
  const server = createServer({ dataFile, ...options });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        eventsUrl: `http://127.0.0.1:${port}/events`,
        countsUrl: `http://127.0.0.1:${port}/counts`,
        dataFile,
        async close() {
          await new Promise((r) => server.close(r));
          fs.rmSync(tmpDir, { recursive: true, force: true });
        },
      });
    });
  });
}

function createContentScriptHarness({
  storage,
  analyticsEndpoint,
  analyticsFetch,
  pageFetch,
  panelMode = 'open',
  videoId = 'abc12345',
  // The video the watch page shows, and whether that page is hidden (as on Shorts).
  pageVideoId = videoId,
  pageHidden = false,
  pathname = '/watch',
  clipboardWrite = async () => {},
} = {}) {
  const listeners = new Map();
  const windowListeners = new Map();
  let buttonEl = null;
  let clipboardText = null;
  const anchorEl = {
    children: [],
    append(el) {
      el.parentElement = this;
      this.children.push(el);
    },
  };
  const bodyEl = {
    children: [],
    append(el) {
      el.parentElement = this;
      this.children.push(el);
    },
  };

  let panelOpen = false;
  const openBtn = {
    click() {
      panelOpen = true;
    },
  };
  const closeBtn = {
    click() {
      panelOpen = false;
    },
  };
  const panelEl = {
    querySelector(sel) {
      if (sel === '#visibility-button button') return closeBtn;
      if (sel.includes('transcript-segment')) return panelOpen && panelMode === 'open' ? segmentEl : null;
      return null;
    },
  };
  const segmentEl = {
    querySelector() {
      return { textContent: 'Hello from transcript' };
    },
  };

  const watchPage = {
    getAttribute: (name) => (name === 'video-id' ? pageVideoId : null),
    querySelector: (selector) => documentMock.querySelector(selector),
    querySelectorAll: (selector) => documentMock.querySelectorAll(selector),
  };

  const makeElement = (tag) => ({
    tagName: tag.toUpperCase(),
    id: '',
    type: '',
    title: '',
    textContent: '',
    parentElement: null,
    children: [],
    style: {},
    classList: {
      classes: new Set(),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
    },
    setAttribute() {},
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    append(...els) {
      this.children.push(...els);
    },
    remove() {
      this.parentElement = null;
    },
    select() {},
  });

  const documentMock = {
    body: bodyEl,
    createElement(tag) {
      const el = makeElement(tag);
      if (tag === 'button') buttonEl = el;
      return el;
    },
    createElementNS(_ns, tag) {
      return makeElement(tag);
    },
    getElementById(id) {
      return buttonEl && buttonEl.id === id ? buttonEl : null;
    },
    querySelector(selector) {
      if (selector === 'ytd-watch-flexy:not([hidden])') return pageHidden ? null : watchPage;
      if (selector === 'ytd-watch-metadata #top-level-buttons-computed') return anchorEl;
      if (selector === 'ytd-video-description-transcript-section-renderer button') {
        return panelMode === 'no_button' ? null : openBtn;
      }
      if (selector === '#tapscript-copy-button span') {
        return buttonEl ? buttonEl.children[1] : null;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes('ENGAGEMENT_PANEL_VISIBILITY_EXPANDED')) {
        return panelOpen ? [panelEl] : [];
      }
      if (selector.includes('transcript-segment')) {
        return panelOpen && panelMode === 'open' ? [segmentEl] : [];
      }
      return [];
    },
    execCommand() {
      return true;
    },
  };

  const locationObj = {
    pathname,
    search: pathname === '/watch' ? `?v=${videoId}` : '',
  };

  const wrappedAnalytics = {
    ...analytics,
    sendEvent(eventName) {
      return analytics.sendEvent(eventName, {
        storage,
        endpoint: analyticsEndpoint,
        fetch: analyticsFetch,
        version: '1.1.0',
      });
    },
    recordTranscriptOpened() {
      return analytics.recordTranscriptOpened({
        storage,
        endpoint: analyticsEndpoint,
        fetch: analyticsFetch,
        version: '1.1.0',
      });
    },
  };

  const sandbox = {
    console: { debug() {}, error() {} },
    Date,
    URLSearchParams,
    Promise,
    setTimeout: (fn, ms) => setTimeout(fn, ms < 1000 ? Math.min(ms, 20) : ms),
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    location: locationObj,
    document: documentMock,
    window: { addEventListener: (type, fn) => windowListeners.set(type, fn) },
    navigator: {
      userActivation: { isActive: true },
      clipboard: {
        async writeText(text) {
          clipboardText = text;
          await clipboardWrite(text);
        },
      },
    },
    DOMParser: class {
      parseFromString(xml) {
        const matches = [...xml.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((m) => ({
          textContent: m[1],
        }));
        return {
          querySelectorAll() {
            return matches;
          },
        };
      }
    },
    fetch: pageFetch ?? (async () => ({ ok: false, status: 500 })),
    TapScriptAnalytics: wrappedAnalytics,
  };
  sandbox.globalThis = sandbox;

  const code = fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'content.js' });

  return {
    async click() {
      const handler = listeners.get('click');
      assert.ok(handler, 'Copy transcript button click handler should be registered');
      await handler();
      // Allow fire-and-forget analytics promises to flush.
      await new Promise((r) => setTimeout(r, 40));
    },
    getLabel() {
      return buttonEl?.children?.[1]?.textContent;
    },
    getClipboard() {
      return clipboardText;
    },
    setLocation(newPathname, newSearch = '') {
      locationObj.pathname = newPathname;
      locationObj.search = newSearch;
    },
    setPageVideoId(id) {
      pageVideoId = id;
    },
    fireWindowEvent(type) {
      windowListeners.get(type)?.();
    },
  };
}

test('1 & 2. Fresh install and existing-user upgrade default to OFF and send nothing', async () => {
  const receiver = await startTestReceiver();
  try {
    // Fresh install: empty storage
    const freshStorage = createMockStorage();
    assert.equal(await analytics.isOptedIn({ storage: freshStorage }), false);

    const freshHarness = createContentScriptHarness({
      storage: freshStorage,
      analyticsEndpoint: receiver.eventsUrl,
      analyticsFetch: fetch,
      panelMode: 'open',
    });
    await freshHarness.click();
    assert.equal(freshHarness.getClipboard(), 'Hello from transcript');
    assert.equal(freshHarness.getLabel(), 'Copied!');
    assert.equal(freshStorage._store.size, 0, 'Fresh install must not store analytics data when opted out');

    // Existing-user upgrade: storage has no analytics keys (or unrelated keys)
    const upgradeStorage = createMockStorage({ someLegacyKey: 'v1' });
    assert.equal(await analytics.isOptedIn({ storage: upgradeStorage }), false);

    const upgradeHarness = createContentScriptHarness({
      storage: upgradeStorage,
      analyticsEndpoint: receiver.eventsUrl,
      analyticsFetch: fetch,
      panelMode: 'open',
    });
    await upgradeHarness.click();
    assert.equal(upgradeHarness.getClipboard(), 'Hello from transcript');

    const countsRes = await fetch(receiver.countsUrl);
    const { counts } = await countsRes.json();
    assert.deepEqual(counts, {}, 'Neither fresh install nor upgrade should send events by default');
  } finally {
    await receiver.close();
  }
});

test('3. Options page has required label, exact copy, and updates storage on toggle', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'options.html'), 'utf8');
  assert.ok(html.includes('Share usage statistics'), 'Toggle label must be present');
  assert.ok(
    html.includes(
      'Share counts of button clicks, whether transcripts open, and whether you use the button again on another day. We don’t send video titles, links, or transcript text.'
    ),
    'Exact required disclosure text must be present'
  );

  const storage = createMockStorage({
    analyticsEnabled: true,
    analyticsFirstSuccessDate: '2026-12-01',
    analyticsUsedAgainSent: true,
  });

  let changeListener = null;
  const toggleEl = {
    checked: false,
    disabled: false,
    addEventListener(event, fn) {
      if (event === 'change') changeListener = fn;
    },
  };
  const statusEl = { textContent: '' };

  const sandbox = {
    setTimeout,
    clearTimeout,
    document: {
      getElementById(id) {
        if (id === 'analytics-toggle') return toggleEl;
        if (id === 'status') return statusEl;
        return null;
      },
    },
    chrome: { storage: { local: storage } },
    TapScriptAnalytics: {
      ...analytics,
      isOptedIn: () => analytics.isOptedIn({ storage }),
      setOptIn: (val) => analytics.setOptIn(val, { storage }),
    },
  };
  sandbox.globalThis = sandbox;

  const optionsCode = fs.readFileSync(path.join(ROOT, 'options.js'), 'utf8');
  vm.runInNewContext(optionsCode, sandbox, { filename: 'options.js' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(toggleEl.checked, true);

  // Toggle OFF -> clears local analytics history
  toggleEl.checked = false;
  await changeListener();
  assert.equal(await analytics.isOptedIn({ storage }), false);
  assert.equal(storage._store.has('analyticsFirstSuccessDate'), false);
  assert.equal(storage._store.has('analyticsUsedAgainSent'), false);
});

test('4. Opting in sends only event and version to receiver and updates aggregate counts', async () => {
  const receiver = await startTestReceiver({ now: () => new Date('2026-12-06T12:00:00Z') });
  const observedRequests = [];
  const spyFetch = async (url, init) => {
    observedRequests.push({ url, init, body: JSON.parse(init.body) });
    return fetch(url, init);
  };

  try {
    const storage = createMockStorage();
    await analytics.setOptIn(true, { storage });

    const harness = createContentScriptHarness({
      storage,
      analyticsEndpoint: receiver.eventsUrl,
      analyticsFetch: spyFetch,
      panelMode: 'open',
    });
    await harness.click();

    assert.equal(observedRequests.length, 2);
    for (const req of observedRequests) {
      assert.deepEqual(Object.keys(req.body).sort(), ['event', 'version']);
      assert.equal(req.body.version, '1.1.0');
      assert.equal(req.init.credentials, 'omit');
      assert.equal(req.init.referrerPolicy, 'no-referrer');
    }
    assert.deepEqual(
      observedRequests.map((r) => r.body.event),
      ['button_clicked', 'transcript_opened']
    );

    const { counts } = await (await fetch(receiver.countsUrl)).json();
    assert.deepEqual(counts, {
      '2026-12-06': {
        '1.1.0': {
          button_clicked: 1,
          transcript_opened: 1,
        },
      },
    });
  } finally {
    await receiver.close();
  }
});

test('5. Unavailable transcripts and extension failures produce different outcomes', async () => {
  const receiver = await startTestReceiver({ now: () => new Date('2026-12-06T12:00:00Z') });
  try {
    const storage = createMockStorage();
    await analytics.setOptIn(true, { storage });

    // Case A: YouTube indicates no transcript available (no panel button + OK player without captions)
    const unavailableHarness = createContentScriptHarness({
      storage,
      analyticsEndpoint: receiver.eventsUrl,
      analyticsFetch: fetch,
      panelMode: 'no_button',
      pageFetch: async () => ({
        ok: true,
        async json() {
          return { playabilityStatus: { status: 'OK' } };
        },
      }),
    });
    await unavailableHarness.click();
    assert.equal(unavailableHarness.getLabel(), 'No transcript available');

    // Case B: Extension failure (panel times out and fallback HTTP fails)
    const errorHarness = createContentScriptHarness({
      storage,
      analyticsEndpoint: receiver.eventsUrl,
      analyticsFetch: fetch,
      panelMode: 'timeout',
      pageFetch: async () => ({ ok: false, status: 503 }),
    });
    await errorHarness.click();
    assert.equal(errorHarness.getLabel(), 'Copy failed');

    const { counts } = await (await fetch(receiver.countsUrl)).json();
    assert.deepEqual(counts, {
      '2026-12-06': {
        '1.1.0': {
          button_clicked: 2,
          transcript_unavailable: 1,
          extension_error: 1,
        },
      },
    });
  } finally {
    await receiver.close();
  }
});

test('6 & 7. Same-day clicks do not trigger used_again; later local day triggers it exactly once', async () => {
  const receiver = await startTestReceiver({ now: () => new Date('2026-12-07T12:00:00Z') });
  try {
    const storage = createMockStorage();
    await analytics.setOptIn(true, { storage });

    // Day 1 morning
    const r1 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 6, 9, 0, 0),
    });
    assert.deepEqual(r1, { openedSent: true, usedAgainSent: false });

    // Day 1 late night (same local calendar day)
    const r2 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 6, 23, 55, 0),
    });
    assert.deepEqual(r2, { openedSent: true, usedAgainSent: false });

    // Day 2 early morning (next local calendar day) -> triggers used_again once
    const r3 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 7, 0, 5, 0),
    });
    assert.deepEqual(r3, { openedSent: true, usedAgainSent: true });

    // Day 2 second time & Day 3 -> must NOT trigger used_again again
    const r4 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 7, 15, 0, 0),
    });
    const r5 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 8, 10, 0, 0),
    });
    assert.deepEqual(r4, { openedSent: true, usedAgainSent: false });
    assert.deepEqual(r5, { openedSent: true, usedAgainSent: false });

    const { counts } = await (await fetch(receiver.countsUrl)).json();
    assert.deepEqual(counts['2026-12-07']['1.1.0'], {
      transcript_opened: 5,
      used_again: 1,
    });
  } finally {
    await receiver.close();
  }
});

test('8. Opting out stops collection and clears history; opting back in starts fresh', async () => {
  const receiver = await startTestReceiver({ now: () => new Date('2026-12-11T12:00:00Z') });
  try {
    const storage = createMockStorage();
    await analytics.setOptIn(true, { storage });

    // First use on Dec 6, second day on Dec 7
    await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 6, 10, 0, 0),
    });
    await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 7, 10, 0, 0),
    });

    // Opt out -> stops immediately and clears history
    await analytics.setOptIn(false, { storage });
    assert.equal(storage._store.has('analyticsFirstSuccessDate'), false);
    assert.equal(storage._store.has('analyticsUsedAgainSent'), false);

    const whileOff = await analytics.sendEvent('button_clicked', {
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
    });
    assert.equal(whileOff, false);

    // Opt back in -> starts fresh
    await analytics.setOptIn(true, { storage });
    const freshDay1 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 10, 10, 0, 0),
    });
    assert.deepEqual(freshDay1, { openedSent: true, usedAgainSent: false });

    const freshDay2 = await analytics.recordTranscriptOpened({
      storage,
      endpoint: receiver.eventsUrl,
      fetch,
      version: '1.1.0',
      now: new Date(2026, 11, 11, 10, 0, 0),
    });
    assert.deepEqual(freshDay2, { openedSent: true, usedAgainSent: true });
  } finally {
    await receiver.close();
  }
});

test('9. Unreachable analytics endpoint does not break the transcript button', async () => {
  const storage = createMockStorage();
  await analytics.setOptIn(true, { storage });

  const failingFetch = async () => {
    throw new Error('ECONNREFUSED');
  };

  const harness = createContentScriptHarness({
    storage,
    analyticsEndpoint: 'http://127.0.0.1:1/events',
    analyticsFetch: failingFetch,
    panelMode: 'open',
  });

  await harness.click();
  assert.equal(harness.getClipboard(), 'Hello from transcript');
  assert.equal(harness.getLabel(), 'Copied!');
});

test('10. Receiver counts valid events and rejects unknown events, extra fields, and invalid versions', {
  skip: HAS_RECEIVER ? false : 'analytics-server/ is not in this checkout',
}, async () => {
  const { createServer } = require(RECEIVER_PATH);
  const receiver = await startTestReceiver({
    createServer,
    now: () => new Date('2026-12-06T12:00:00Z'),
  });
  try {
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(receiver.eventsUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'button_clicked', version: '1.1.0' }),
      });
      assert.equal(res.status, 204);
    }

    const badPayloads = [
      { event: 'unknown_event', version: '1.1.0' },
      { event: 'button_clicked', version: '1.1.0', videoId: 'secret123' },
      { event: 'button_clicked', version: '1.1.0', url: 'https://youtube.com/watch?v=1' },
      { event: 'button_clicked', version: 'not-a-version' },
      { event: 'button_clicked' },
    ];

    for (const payload of badPayloads) {
      const res = await fetch(receiver.eventsUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(payload)}`);
    }

    const { counts } = await (await fetch(receiver.countsUrl)).json();
    assert.deepEqual(counts, { '2026-12-06': { '1.1.0': { button_clicked: 2 } } });

    const preflight = await fetch(receiver.eventsUrl, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.ok(preflight.headers.get('access-control-allow-origin'));
  } finally {
    await receiver.close();
  }
});

test('11. used_again is retried until it is delivered, then never sent again', async () => {
  const storage = createMockStorage();
  await analytics.setOptIn(true, { storage });

  const sent = [];
  let online = false;
  const fakeFetch = async (_url, init) => {
    if (!online) throw new Error('offline');
    sent.push(JSON.parse(init.body).event);
    return { ok: true };
  };
  const open = (day, endpoint = 'https://example.test/events') =>
    analytics.recordTranscriptOpened({
      storage,
      endpoint,
      fetch: fakeFetch,
      version: '1.1.0',
      now: new Date(2026, 11, day, 10, 0, 0),
    });

  await open(6);
  // No endpoint configured, then an endpoint that can't be reached.
  assert.equal((await open(7, '')).usedAgainSent, false);
  assert.equal((await open(8)).usedAgainSent, false);
  assert.equal(storage._store.has('analyticsUsedAgainSent'), false);

  online = true;
  assert.equal((await open(9)).usedAgainSent, true);
  assert.equal((await open(10)).usedAgainSent, false);
  assert.equal(sent.filter((event) => event === 'used_again').length, 1);
});

test('12. used_again is not sent twice while the first request is in flight', async () => {
  const storage = createMockStorage({
    analyticsEnabled: true,
    analyticsFirstSuccessDate: '2026-12-06',
  });

  let usedAgainRequests = 0;
  let startRequest;
  let finishRequest;
  const requestStarted = new Promise((resolve) => { startRequest = resolve; });
  const requestFinished = new Promise((resolve) => { finishRequest = resolve; });
  const slowFetch = async (_url, init) => {
    if (JSON.parse(init.body).event === 'used_again') {
      usedAgainRequests += 1;
      startRequest();
      await requestFinished;
    }
    return { ok: true };
  };
  const options = {
    storage,
    endpoint: 'https://example.test/events',
    fetch: slowFetch,
    version: '1.1.0',
    now: new Date(2026, 11, 7, 10, 0, 0),
  };

  const first = analytics.recordTranscriptOpened(options);
  await requestStarted;
  const second = await analytics.recordTranscriptOpened(options);
  finishRequest();

  assert.equal(second.usedAgainSent, false);
  assert.equal((await first).usedAgainSent, true);
  assert.equal(usedAgainRequests, 1);
});

// Answers YouTube's player and caption requests with text naming the video asked for.
function captionFetch({ returnedId, xml } = {}) {
  return async (url, init) => {
    if (url.startsWith('/youtubei/')) {
      const { videoId } = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          playabilityStatus: { status: 'OK' },
          videoDetails: { videoId: returnedId ?? videoId },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [{ baseUrl: `https://captions.test/?v=${videoId}`, languageCode: 'en' }],
            },
          },
        }),
      };
    }
    const id = new URL(url).searchParams.get('v');
    return { ok: true, text: async () => xml ?? `<body><p>Captions for ${id}</p></body>` };
  };
}

test('13. Shorts never copies the transcript of the hidden, previously watched video', async () => {
  const harness = createContentScriptHarness({
    storage: createMockStorage(),
    pathname: '/shorts/short123',
    pageVideoId: 'watched1',
    pageHidden: true,
    pageFetch: captionFetch(),
  });
  await harness.click();
  assert.equal(harness.getClipboard(), 'Captions for short123');
});

test('14. A click before YouTube swaps the page copies the new video, not the old one', async () => {
  const harness = createContentScriptHarness({
    storage: createMockStorage(),
    videoId: 'newvideo',
    pageVideoId: 'oldvideo',
    pageFetch: captionFetch(),
  });
  await harness.click();
  assert.equal(harness.getClipboard(), 'Captions for newvideo');
});

test('15. A panel read interrupted by navigation is neither copied nor cached', async () => {
  const harness = createContentScriptHarness({
    storage: createMockStorage(),
    videoId: 'videoA',
    pageFetch: captionFetch(),
  });
  const click = harness.click();
  harness.setLocation('/watch', '?v=videoB');
  harness.fireWindowEvent('yt-navigate-start');
  harness.setPageVideoId('videoB');
  await click;
  assert.equal(harness.getClipboard(), null);

  // Back on A, with the panel not yet showing it: a bad cache entry would surface here.
  harness.setLocation('/watch', '?v=videoA');
  await harness.click();
  assert.equal(harness.getClipboard(), 'Captions for videoA');
});

test('16. Captions for a different video, or an empty caption file, are reported as failures', async () => {
  for (const reply of [{ returnedId: 'someoneElse' }, { xml: '' }]) {
    const harness = createContentScriptHarness({
      storage: createMockStorage(),
      panelMode: 'no_button',
      pageFetch: captionFetch(reply),
    });
    await harness.click();
    assert.equal(harness.getClipboard(), null);
    assert.equal(harness.getLabel(), 'Copy failed');
  }
});

test('17. Opting out while a first use is being recorded leaves no date behind', async () => {
  const storage = createMockStorage({ analyticsEnabled: true });
  const originalSet = storage.set;
  storage.set = async (values) => {
    if ('analyticsFirstSuccessDate' in values) {
      storage.set = originalSet;
      await analytics.setOptIn(false, { storage });
    }
    return originalSet(values);
  };
  await analytics.recordTranscriptOpened({ storage });
  assert.equal(storage._store.get('analyticsEnabled'), false);
  assert.equal(storage._store.has('analyticsFirstSuccessDate'), false);
});

test('18. Opting in clears history left by an interrupted opt-out', async () => {
  const storage = createMockStorage({
    analyticsEnabled: false,
    analyticsFirstSuccessDate: '2026-12-01',
    analyticsUsedAgainSent: true,
  });
  await analytics.setOptIn(true, { storage });
  assert.deepEqual([...storage._store], [['analyticsEnabled', true]]);
});

test('19. Options page shows the stored choice when saving fails', async () => {
  let onChange;
  const toggle = { checked: false, disabled: false, addEventListener: (_type, fn) => { onChange = fn; } };
  const status = { textContent: '' };
  const sandbox = {
    setTimeout: () => 0,
    clearTimeout,
    document: { getElementById: (id) => (id === 'status' ? status : toggle) },
    TapScriptAnalytics: {
      ...analytics,
      isOptedIn: async () => true,
      setOptIn: async () => { throw new Error('storage failure'); },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'options.js'), 'utf8'), sandbox);

  toggle.checked = false;
  await onChange();
  assert.equal(toggle.checked, true);
  assert.equal(toggle.disabled, false);
  assert.match(status.textContent, /Couldn’t save/);
});

test('20. Receiver never overwrites a damaged counts file or keeps an event it failed to save', {
  skip: HAS_RECEIVER ? false : 'analytics-server/ is not in this checkout',
}, async () => {
  const { createServer } = require(RECEIVER_PATH);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tapscript-test-'));
  try {
    const damaged = path.join(tmpDir, 'damaged.json');
    fs.writeFileSync(damaged, '{"2026-12-06": {');
    assert.throws(() => createServer({ dataFile: damaged }), /damaged/);
    assert.equal(fs.readFileSync(damaged, 'utf8'), '{"2026-12-06": {');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const receiver = await startTestReceiver({ createServer, now: () => new Date('2026-12-06T12:00:00Z') });
  try {
    const send = () => fetch(receiver.eventsUrl, {
      method: 'POST',
      body: JSON.stringify({ event: 'used_again', version: '1.1.0' }),
    });
    // A folder in the temp file's place makes the save fail.
    fs.mkdirSync(`${receiver.dataFile}.tmp`);
    assert.equal((await send()).status, 500);
    fs.rmdirSync(`${receiver.dataFile}.tmp`);
    assert.equal((await send()).status, 204);
    const { counts } = await (await fetch(receiver.countsUrl)).json();
    assert.equal(counts['2026-12-06']['1.1.0'].used_again, 1);
  } finally {
    await receiver.close();
  }
});
