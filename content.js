(() => {
  const analytics = globalThis.TapScriptAnalytics;
  const BUTTON_ID = 'tapscript-copy-button';
  const LABEL_IDLE = 'Copy transcript';
  const WATCH_PAGE = 'ytd-watch-flexy:not([hidden])';
  const WATCH_ANCHOR = 'ytd-watch-metadata #top-level-buttons-computed';
  const TRANSCRIPT_BUTTON = 'ytd-video-description-transcript-section-renderer button';
  const EXPANDED_PANEL =
    'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';
  const PANEL_SEGMENT = 'transcript-segment-view-model, ytd-transcript-segment-renderer';
  // A click only permits clipboard writes for about 5 seconds, and the fallback
  // request needs some of that time too.
  const PANEL_TIMEOUT_MS = 3000;
  const RESET_DELAY_MS = 2500;
  const WATCH_ROW_WAIT_MS = 10000;

  let busy = false;
  let resetTimer = null;
  const staleSegments = new WeakSet();
  let navigations = 0;
  let cached = { videoId: null, text: null };
  let labelledVideoId = null;
  let rowMissingSince = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function currentVideoId() {
    if (location.pathname === '/watch') {
      return new URLSearchParams(location.search).get('v');
    }
    const shorts = location.pathname.match(/^\/shorts\/([\w-]+)/);
    return shorts ? shorts[1] : null;
  }

  // ---- Transcript sources ----

  // Fallback for when the page offers no transcript panel, as on Shorts. The
  // caption URLs on the web player's own response come back empty without a
  // proof-of-origin token, and get_transcript rejects direct calls. The Android
  // client's caption URLs need neither.
  async function fetchFromCaptionTrack(videoId) {
    const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId,
        context: { client: { clientName: 'ANDROID', clientVersion: '20.10.38', hl: 'en' } },
      }),
    });
    if (!response.ok) return { status: 'error', text: null };

    const player = await response.json();
    // Never accept captions for a video other than the one asked for.
    const returnedId = player?.videoDetails?.videoId;
    if (returnedId && returnedId !== videoId) return { status: 'error', text: null };

    const track = pickTrack(player?.captions?.playerCaptionsTracklistRenderer);
    if (!track) {
      const playability = player?.playabilityStatus?.status;
      if (playability && playability !== 'OK') {
        return { status: 'error', text: null };
      }
      return { status: 'unavailable', text: null };
    }

    const captions = await fetch(`${track.baseUrl}&fmt=srv3`, { credentials: 'omit' });
    if (!captions.ok) return { status: 'error', text: null };
    const text = parseCaptions(await captions.text());
    // A listed track that comes back empty is a failure, not a video without captions.
    return text ? { status: 'ok', text } : { status: 'error', text: null };
  }

  // Prefer captions in the language being spoken over translations. A single
  // auto-generated track reveals that language. Dubbed videos list one for every
  // dub, so there we take the track YouTube ranks first for the default audio.
  function pickTrack(captions) {
    const tracks = captions?.captionTracks ?? [];
    // Regional codes such as pt-BR count as the same language as pt.
    const baseLanguage = (code) => code.split('-')[0];
    const autoTracks = tracks.filter((track) => track.kind === 'asr');

    if (autoTracks.length === 1) {
      const spoken = baseLanguage(autoTracks[0].languageCode);
      return (
        tracks.find((track) => track.kind !== 'asr' && baseLanguage(track.languageCode) === spoken) ??
        autoTracks[0]
      );
    }
    const audio = captions?.audioTracks?.[captions.defaultAudioTrackIndex ?? 0];
    return tracks[audio?.captionTrackIndices?.[0]] ?? tracks[0];
  }

  function parseCaptions(xml) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    // Auto-generated tracks include empty <p> entries used only for positioning.
    return joinLines([...doc.querySelectorAll('body > p')].map((cue) => cue.textContent));
  }

  // Let YouTube load its own transcript panel and read it. This also covers videos
  // the signed-out Android request can't see, such as age-restricted ones.
  async function fetchFromPanel(videoId) {
    const page = watchPageFor(videoId);
    const openButton = page?.querySelector(TRANSCRIPT_BUTTON);
    if (!openButton) return { status: 'no_button', text: null };
    const startedAt = navigations;

    const alreadyOpen = expandedPanels();
    if (!alreadyOpen.some((panel) => panel.querySelector(PANEL_SEGMENT))) openButton.click();

    const segments = await waitForSegments(page);
    const text = segments && joinLines(segments.map(segmentText));

    // YouTube has more than one transcript panel, so close whichever this opened.
    for (const panel of expandedPanels()) {
      if (!alreadyOpen.includes(panel)) panel.querySelector('#visibility-button button')?.click();
    }
    // The panel may have been refilled for another video while we waited.
    if (navigations !== startedAt || watchPageFor(videoId) !== page) {
      return { status: 'navigated', text: null };
    }
    if (!segments) return { status: 'timeout', text: null };
    return text ? { status: 'ok', text } : { status: 'empty', text: null };
  }

  // The URL changes a second or two before YouTube replaces the page content, and
  // the last watch page stays in the document, hidden, on Shorts. Only trust the
  // page once it says it is showing this video.
  function watchPageFor(videoId) {
    const page = document.querySelector(WATCH_PAGE);
    return page?.getAttribute('video-id') === videoId ? page : null;
  }

  function expandedPanels() {
    return [...document.querySelectorAll(EXPANDED_PANEL)];
  }

  async function waitForSegments(page) {
    const deadline = Date.now() + PANEL_TIMEOUT_MS;
    let lastCount = 0;
    while (Date.now() < deadline) {
      const segments = [...page.querySelectorAll(PANEL_SEGMENT)].filter(
        (segment) => !staleSegments.has(segment)
      );
      // Segments can render in batches, so wait until the count settles.
      if (segments.length > 0 && segments.length === lastCount) return segments;
      lastCount = segments.length;
      await sleep(300);
    }
    return null;
  }

  // Rows left over from the previous video must never be read as this one's.
  function markSegmentsStale() {
    for (const segment of document.querySelectorAll(PANEL_SEGMENT)) staleSegments.add(segment);
  }

  function segmentText(segment) {
    const text = segment.querySelector('.ytAttributedStringHost, .segment-text');
    return text ? text.textContent : '';
  }

  function joinLines(lines) {
    return lines
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }

  async function getTranscript(videoId) {
    if (cached.videoId === videoId) {
      return { outcome: 'transcript_opened', text: cached.text };
    }

    let panel;
    try {
      panel = await fetchFromPanel(videoId);
    } catch (error) {
      console.debug('[TapScript] Transcript panel read failed', error);
      panel = { status: 'error', text: null };
    }

    if (panel.status === 'ok') {
      cached = { videoId, text: panel.text };
      return { outcome: 'transcript_opened', text: panel.text };
    }

    if (currentVideoId() !== videoId) {
      return { outcome: null, text: null };
    }

    let caption;
    try {
      caption = await fetchFromCaptionTrack(videoId);
    } catch (error) {
      console.debug('[TapScript] Caption track request failed', error);
      caption = { status: 'error', text: null };
    }

    if (caption.status === 'ok') {
      cached = { videoId, text: caption.text };
      return { outcome: 'transcript_opened', text: caption.text };
    }

    if (caption.status === 'unavailable' && panel.status !== 'timeout' && panel.status !== 'error') {
      return { outcome: 'transcript_unavailable', text: null };
    }

    return { outcome: 'extension_error', text: null };
  }

  // ---- Clipboard ----

  async function copyToClipboard(text) {
    // Without a recent click, writing can stall on a permission prompt.
    if (!navigator.userActivation.isActive) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.cssText = 'position:fixed;opacity:0';
      document.body.append(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      return copied;
    }
  }

  // ---- Button ----

  function setLabel(label, resetAfterDelay = false) {
    clearTimeout(resetTimer);
    const span = document.querySelector(`#${BUTTON_ID} span`);
    if (span) span.textContent = label;
    if (resetAfterDelay) resetTimer = setTimeout(() => setLabel(LABEL_IDLE), RESET_DELAY_MS);
  }

  async function handleClick() {
    const videoId = currentVideoId();
    if (busy || !videoId) return;
    busy = true;
    setLabel('Copying…');
    void analytics?.sendEvent('button_clicked');

    try {
      const { outcome, text } = await getTranscript(videoId);
      if (currentVideoId() !== videoId) {
        setLabel(LABEL_IDLE);
      } else if (!text) {
        if (outcome === 'transcript_unavailable') {
          void analytics?.sendEvent('transcript_unavailable');
          setLabel('No transcript available', true);
        } else {
          void analytics?.sendEvent('extension_error');
          setLabel('Copy failed', true);
        }
      } else {
        void analytics?.recordTranscriptOpened();
        if (await copyToClipboard(text)) {
          setLabel('Copied!', true);
        } else {
          // A slow fetch can outlast the click's clipboard permission. The text is
          // cached now, so a second click copies it straight away.
          setLabel('Click again to copy');
        }
      }
    } catch (error) {
      console.error('[TapScript]', error);
      void analytics?.sendEvent('extension_error');
      setLabel('Copy failed', true);
    } finally {
      busy = false;
    }
  }

  function createButton() {
    const button = document.createElement('button');
    button.id = BUTTON_ID;
    button.type = 'button';
    button.title = 'Copy this video’s transcript';
    button.addEventListener('click', handleClick);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M9 2h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 2v12h9V4H9ZM4 7h1v13a1 1 0 0 0 1 1h10v2H6a3 3 0 0 1-3-3V8a1 1 0 0 1 1-1Z'
    );
    svg.append(path);

    const label = document.createElement('span');
    label.textContent = LABEL_IDLE;
    label.setAttribute('aria-live', 'polite');

    button.append(svg, label);
    return button;
  }

  // Sits with the Like and Share buttons on watch pages. Shorts has no stable
  // equivalent, so it floats there, and on watch pages if YouTube moves the row.
  function syncButton() {
    const videoId = currentVideoId();
    const existing = document.getElementById(BUTTON_ID);
    if (!videoId) {
      existing?.remove();
      return;
    }

    const isWatchPage = location.pathname === '/watch';
    const anchor = isWatchPage ? document.querySelector(WATCH_ANCHOR) : null;
    rowMissingSince = isWatchPage && !anchor ? rowMissingSince ?? Date.now() : null;

    // The row can take a few seconds to render, so don't float while it loads.
    if (rowMissingSince && Date.now() - rowMissingSince < WATCH_ROW_WAIT_MS) {
      existing?.remove();
      return;
    }

    const button = existing ?? createButton();
    if (anchor) {
      if (button.parentElement !== anchor) anchor.append(button);
      button.classList.remove('tapscript-floating');
    } else if (button.parentElement !== document.body) {
      document.body.append(button);
      button.classList.add('tapscript-floating');
    }

    if (labelledVideoId !== videoId) {
      labelledVideoId = videoId;
      if (!busy) setLabel(LABEL_IDLE);
    }
  }

  // YouTube navigates without reloading the page and rebuilds parts of it as it
  // goes, so the navigation events alone can't keep the button in place.
  window.addEventListener('yt-navigate-start', () => {
    navigations += 1;
    markSegmentsStale();
  });
  // This fires before the old content is replaced, so it catches late arrivals.
  window.addEventListener('yt-navigate-finish', () => {
    markSegmentsStale();
    syncButton();
  });
  setInterval(syncButton, 1000);
  syncButton();
})();
