(() => {
  // Set to your deployed HTTPS receiver URL (e.g. 'https://.../events') when
  // enabling live reporting. Left empty so no localhost/HTTP requests are sent.
  const ANALYTICS_ENDPOINT = '';

  const ALLOWED_EVENTS = Object.freeze([
    'button_clicked',
    'transcript_opened',
    'transcript_unavailable',
    'extension_error',
    'used_again',
  ]);

  const STORAGE_KEYS = Object.freeze({
    enabled: 'analyticsEnabled',
    firstSuccessDate: 'analyticsFirstSuccessDate',
    usedAgainSent: 'analyticsUsedAgainSent',
  });

  function getLocalDateString(date = new Date()) {
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function getStorage(storageImpl) {
    return storageImpl ?? globalThis.chrome?.storage?.local ?? null;
  }

  function getExtensionVersion(versionOverride) {
    if (typeof versionOverride === 'string' && versionOverride) return versionOverride;
    try {
      return globalThis.chrome?.runtime?.getManifest?.()?.version ?? '0.0.0';
    } catch {
      return '0.0.0';
    }
  }

  async function isOptedIn(options = {}) {
    const storage = getStorage(options.storage);
    if (!storage) return false;
    try {
      const data = await storage.get(STORAGE_KEYS.enabled);
      return data?.[STORAGE_KEYS.enabled] === true;
    } catch {
      return false;
    }
  }

  async function setOptIn(enabled, options = {}) {
    const storage = getStorage(options.storage);
    if (!storage) throw new Error('Extension storage is unavailable');
    // Clear history either way, so opting in always starts fresh. Both calls are
    // issued together so closing the options page can't leave history behind.
    await Promise.all([
      storage.set({ [STORAGE_KEYS.enabled]: enabled === true }),
      storage.remove([STORAGE_KEYS.firstSuccessDate, STORAGE_KEYS.usedAgainSent]),
    ]);
  }

  async function sendEvent(eventName, options = {}) {
    if (!ALLOWED_EVENTS.includes(eventName)) return false;
    if (!(await isOptedIn(options))) return false;

    const endpoint = options.endpoint ?? ANALYTICS_ENDPOINT;
    if (!endpoint) return false;

    const fetchFn = options.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') return false;

    const payload = {
      event: eventName,
      version: getExtensionVersion(options.version),
    };

    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: true,
      });
      return Boolean(response?.ok);
    } catch {
      // Analytics is best-effort; dropping an event must never affect the UI.
      return false;
    }
  }

  async function recordTranscriptOpened(options = {}) {
    if (!(await isOptedIn(options))) return { openedSent: false, usedAgainSent: false };

    const openedSent = await sendEvent('transcript_opened', options);
    const storage = getStorage(options.storage);
    if (!storage) return { openedSent, usedAgainSent: false };

    try {
      const data = await storage.get([
        STORAGE_KEYS.enabled,
        STORAGE_KEYS.firstSuccessDate,
        STORAGE_KEYS.usedAgainSent,
      ]);

      // Re-check opt-in in case the user opted out while the event was in flight.
      if (data?.[STORAGE_KEYS.enabled] !== true) {
        return { openedSent, usedAgainSent: false };
      }

      const today = getLocalDateString(options.now ?? new Date());
      const firstDate = data[STORAGE_KEYS.firstSuccessDate];
      const alreadySent = data[STORAGE_KEYS.usedAgainSent] === true;

      if (!firstDate) {
        await storage.set({ [STORAGE_KEYS.firstSuccessDate]: today });
        // If the user opted out just before that write, don't leave the date behind.
        if (!(await isOptedIn(options))) await storage.remove(STORAGE_KEYS.firstSuccessDate);
        return { openedSent, usedAgainSent: false };
      }

      if (!alreadySent && today > firstDate) {
        // Mark it before sending so an overlapping click can't send it twice, and
        // unmark it if it wasn't delivered so the next transcript tries again.
        await storage.set({ [STORAGE_KEYS.usedAgainSent]: true });
        const usedAgainSent = await sendEvent('used_again', options);
        if (!usedAgainSent) await storage.remove(STORAGE_KEYS.usedAgainSent);
        return { openedSent, usedAgainSent };
      }

      return { openedSent, usedAgainSent: false };
    } catch {
      return { openedSent, usedAgainSent: false };
    }
  }

  const api = Object.freeze({
    ANALYTICS_ENDPOINT,
    ALLOWED_EVENTS,
    STORAGE_KEYS,
    getLocalDateString,
    isOptedIn,
    setOptIn,
    sendEvent,
    recordTranscriptOpened,
  });

  globalThis.TapScriptAnalytics = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
