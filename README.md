# TapScript

<p align="center">
  <img src="docs/images/banner.png" alt="TapScript: YouTube transcripts, one click" width="440">
</p>

A Chrome extension that adds a **Copy transcript** button to YouTube videos. Click it and the video's full transcript is on your clipboard as plain text, one caption per line.

![The Copy transcript button below a YouTube video](docs/images/screenshot.png)

- On regular videos, the button sits next to Like and Share.
- On Shorts, it floats at the top right of the page.

## Install

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this folder.
4. Refresh any YouTube tabs that are already open.

## How it gets the transcript

1. It opens YouTube's own transcript panel, reads it, and closes it again. If you already had the panel open, it stays open. The panel chooses the language, so on videos with several caption languages you may get a translation.
2. On Shorts, just after you switch videos, or if the panel isn't available or doesn't load within 3 seconds, it requests the caption track using YouTube's Android client. This route picks captions in the language being spoken, preferring human-written ones over auto-generated ones.

Videos with no captions show "No transcript available", and your clipboard is left alone. If fetching takes too long for Chrome to allow a clipboard write from your click, the button says "Click again to copy", and a second click copies straight away.

Transcripts are only requested from YouTube. Optional usage statistics are **off by default** and can be toggled in the extension's options page (**Share usage statistics**). When enabled (and configured with a live HTTPS endpoint), TapScript sends only five fixed event names and the extension version—never video titles, URLs, IDs, or transcript text.

## If it stops working

YouTube changes these internals without notice. The most likely things to need updating are at the top of `content.js` (page selectors) and in `fetchFromCaptionTrack` (the `clientVersion` value).

## License

[MIT](LICENSE)
