# Chrome Web Store listing

Paste these into the developer dashboard. The upload file is `tapscript-1.1.0.zip`, and the images are in `screenshots/`.

## Store listing tab

**Name:** TapScript

**Short description** (from the manifest): Adds a Copy transcript button to YouTube videos.

**Category:** Tools (the dashboard may name this slightly differently)

**Language:** English

**Detailed description:**

```
Get the transcript of a YouTube video in one click.

TapScript adds a Copy transcript button next to Like and Share. Click it, and the full transcript is on your clipboard as plain text, ready to paste into your notes, a document or an AI assistant.

WHAT IT DOES
- Works on regular videos and Shorts
- Copies one caption per line, without timestamps
- On videos with captions in several languages, you may get a translation rather than the spoken language

WHAT IT NEEDS
The video must have captions, either human-written or auto-generated. TapScript doesn't generate transcripts from audio. Videos with no captions show "No transcript available".

PRIVACY
No account, no sign-up, and no tracking by default. Optional usage statistics are off by default in extension options; if enabled, TapScript sends only fixed event counts and the extension version, never video titles, links, or transcript text. Transcripts are requested directly from your browser and stay on your clipboard.

TapScript is an independent project and isn't affiliated with or endorsed by YouTube or Google.
```

## Privacy tab

**Single purpose:**

```
Copies the transcript of the YouTube video being watched to the clipboard when the user clicks a button on the page.
```

**Host access justification** (if asked, for `https://www.youtube.com/*`):

```
The content script adds the Copy transcript button to YouTube pages and requests the current video's captions from YouTube when the user clicks it. It runs on no other site.
```

**`storage` permission justification:**

```
Stores the user's optional "Share usage statistics" preference (default off) and, while opted in, the local calendar date of first successful use so a one-time return-day count can be recorded without any user identifier.
```

**Remote code:** No. All code ships in the package.

**Data collected:** If deploying live analytics reporting, disclose optional **User activity** (product interaction: button clicks and aggregate usage counts) as collected only when the user opts in, or verify the Chrome Web Store Privacy Practices checkboxes match your deployed endpoint. Keep all other categories unchecked.

**Certifications:** Tick all three only if you agree they are true. They state that data isn't sold, isn't used for unrelated purposes, and isn't used for creditworthiness or lending.

**Privacy policy URL:** Host `PRIVACY.md` somewhere public, such as a GitHub repository, and paste its link.

## Distribution tab

**Visibility:** Consider Unlisted first, which lets you try the store version and share a link before anyone can find it through search.

**Regions:** All regions.
