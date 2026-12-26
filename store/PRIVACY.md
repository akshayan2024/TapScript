# TapScript privacy policy

Last updated: December 26, 2026

TapScript is a Chrome extension that copies the transcript of a YouTube video to your clipboard.

## What TapScript collects

By default, nothing. Usage statistics are **off by default** for both new and existing installations.

If you turn on **Share usage statistics** in TapScript's extension options, TapScript sends minimal, aggregate-only event counts containing only:

- One of five fixed event names: `button_clicked`, `transcript_opened`, `transcript_unavailable`, `extension_error`, or `used_again`
- The TapScript extension version (for example, `1.1.0`)

TapScript **never** sends user or installation IDs, video titles, video IDs, page URLs, channel names, transcript text, browsing history, raw error messages, or exact client timestamps.

TapScript has no accounts, no ads, and does not sell or share your personal data.

## Local storage

TapScript uses `chrome.storage.local` only to store:

- Your **Share usage statistics** opt-in setting (default: off)
- While opted in: the local calendar date of your first successful transcript open and whether the one-time `used_again` return-day event has already been sent

If you turn **Share usage statistics** off, TapScript immediately stops sending events and deletes the stored first-use date and return-day flag from `chrome.storage.local`. Turning it back on starts fresh.

## What happens when you click the button

1. TapScript briefly opens YouTube's own transcript panel on the page and reads the text. This happens within your normal YouTube session, and TapScript never sees your password.
2. On Shorts, just after you switch videos, or if that doesn't work, TapScript sends the ID of the video you're watching to YouTube and downloads that video's captions from YouTube. These requests go directly from your browser to YouTube and don't include your YouTube login cookies.
3. The transcript is written to your clipboard. It stays in the page's memory until the page is closed or reloaded, and TapScript doesn't save it anywhere else.
4. Only if you have opted into **Share usage statistics**, TapScript sends the fixed event name and extension version (without cookies or referrer headers) to the analytics receiver.

TapScript only makes these requests when you click the button. YouTube's handling of YouTube requests is covered by Google's privacy policy.

## Permissions

- `https://www.youtube.com/*` — required to add the **Copy transcript** button to YouTube pages and read captions on YouTube. TapScript runs on no other site.
- `storage` — required to save your optional **Share usage statistics** preference and, when opted in, the local calendar date used to count a one-time return day.

## Changes

Any changes to this policy will be posted on this page.

## Contact

akshayan2006@gmail.com
