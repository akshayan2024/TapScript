(() => {
  const analytics = globalThis.TapScriptAnalytics;
  const toggle = document.getElementById('analytics-toggle');
  const status = document.getElementById('status');
  let statusTimer = null;

  if (!analytics || !toggle) return;

  function showStatus(message) {
    if (!status) return;
    clearTimeout(statusTimer);
    status.textContent = message;
    if (message) {
      statusTimer = setTimeout(() => {
        status.textContent = '';
      }, 2000);
    }
  }

  async function loadSetting() {
    toggle.checked = await analytics.isOptedIn();
  }

  toggle.addEventListener('change', async () => {
    toggle.disabled = true;
    try {
      await analytics.setOptIn(toggle.checked);
      showStatus(toggle.checked ? 'Usage statistics enabled.' : 'Usage statistics disabled.');
    } catch {
      // Show what is really stored, never a choice that wasn't saved.
      toggle.checked = await analytics.isOptedIn();
      showStatus('Couldn’t save your choice. Please try again.');
    } finally {
      toggle.disabled = false;
    }
  });

  if (globalThis.chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && analytics.STORAGE_KEYS.enabled in changes) {
        toggle.checked = changes[analytics.STORAGE_KEYS.enabled].newValue === true;
      }
    });
  }

  loadSetting();
})();
