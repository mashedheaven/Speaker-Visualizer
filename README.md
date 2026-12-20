# Speaker Visualizer

A quiet second screen for talks. It listens while you present and puts the **subject** of what you're saying on screen: the city you mention, the stock you're discussing, the sum you're working through, the ideas your team throws around. It doesn't talk back and it isn't a chatbot. Small talk is ignored.

---

## How it works

```
microphone ─▶ speech-to-text ─▶ director ─▶ stage
             (Gemini / Whisper)  (decides)   (renders a scene)
```

1. **Transcription.** Audio is chunked on natural pauses and transcribed with Gemini or OpenAI Whisper.
2. **Direction.** Each new sentence goes to the *director* together with the last ~2 minutes of speech and whatever is on stage now. The director returns one of three things:
   - `skip`: greetings, filler, "next slide", unfinished thoughts, or nothing new.
   - `show`: a new scene.
   - `update`: same subject with new information (another idea, a changed number, "what about tomorrow?").

   When one sentence names several subjects ("Singapore's politics has been stable, the PAP has governed since 1959, and corruption is very low"), `show` can carry up to four **topics** at once.
3. **Stage.** The scene is drawn right away, then live data is filled in. Several topics share the stage as glass cards, each in its own colour. Earlier scenes stay in the reel at the bottom.

### Scene kinds

| Kind | Triggered by | What you see |
|---|---|---|
| Place | "I spent two weeks in Kyoto" | Photo, summary, position on a wireframe globe, local time, current conditions |
| Weather | "it was freezing in Reykjavík" | Current reading, 24-hour curve, 7-day strip (Open-Meteo, no key) |
| Market | "Nvidia had a wild year" | Live price, change, price history |
| Calculation | "if I'd bought 200 shares of Apple…" | A ledger of inputs (live prices pulled in) and each step, with the result. The math runs on your machine, not in the model |
| Figures | "revenue went from 2M to 3.5M to 6M" | Bar, line or share chart from the numbers you said |
| Comparison | "iPhone versus Pixel" | Side-by-side table with optional bars |
| Timeline | "from Sputnik to Apollo 11" | Dated events on a track |
| Concept | "photosynthesis is…" | Plain-language summary, three key points, a reference image |
| Brainstorm | "what if we tried a demo workspace…" | A board that grows as ideas come in, similar products that already exist, and a generated illustration |
| Key point | a line worth pinning | The line in large type |
| Visuals | "this is what the aurora looks like" | Photo mosaic (Wikimedia Commons / Unsplash) |

---

## Presenter controls

| Key | Action |
|---|---|
| <kbd>Space</kbd> | Start / stop listening |
| <kbd>←</kbd> <kbd>→</kbd> | Step through earlier scenes |
| <kbd>H</kbd> | **Hold**: freeze the current scene. New scenes queue in a side panel until you release or discard them |
| <kbd>Esc</kbd> | **Blank**: clear the stage, so attention comes back to you. Press again to bring the last scene back |
| <kbd>F</kbd> | **Present**: hide the controls, leaving just the stage and captions |
| <kbd>/</kbd> | Type a line as if you'd said it (good for rehearsing) |
| <kbd>⌘</kbd><kbd>⇧</kbd><kbd>V</kbd> | Global toggle, even when the window isn't focused (desktop app) |

The phrase that triggered a scene is underlined in the caption strip, in the same colour as its card, so you can see what the director picked up on.

---

## Getting started

The desktop app is a **Tauri** shell written in Rust; the UI is plain HTML/CSS/JS in `web/`.

**Prerequisites:** Node 18+, Xcode Command Line Tools, and Rust:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

```bash
npm install
npm run dev      # desktop app with live reload
npm run build    # signed-ready .app / .dmg in src-tauri/target/release/bundle
npm run web      # browser-only version at http://localhost:5179 (no stock quotes, no keychain)
```

Open **Settings** and add a **Gemini** API key (free at [aistudio.google.com](https://aistudio.google.com/apikey)) or an **OpenAI** key. In the desktop app keys are stored in the **macOS Keychain** (Windows Credential Manager / Linux keyutils elsewhere); the browser version keeps them in localStorage.

| Setting | Purpose |
|---|---|
| Provider + key | Transcription and direction |
| Model | Gemini model used by the director (default `gemini-3.5-flash`) |
| Generate images | Brainstorm illustrations (Gemini image model, default `gemini-2.5-flash-image`; `gpt-image-1` on OpenAI) |
| Unsplash key | Optional. Better photos; otherwise Wikimedia is used |

**No key?** The app falls back to an offline director. It handles places, tickers, weather and simple share/percentage sums from typed lines. Speech-to-text needs a key.

### Layout

The page adapts from a projector down to a phone:

- **Wide (> 1100px):** each scene is a fixed composition filling the frame.
- **Tablet / narrow window (≤ 900px) or short window (< 620px tall):** scenes become a scrolling single column, and images keep their aspect ratio.
- **Phone (≤ 600px):** status pill on top, a glass dock at the bottom with the caption, the mic and Hold / Blank; vertical timeline, stacked comparison rows, scrollable 7-day forecast.

---

## Project layout

```text
web/                     The app (served as-is by Tauri or any static server)
  index.html
  css/app.css            The whole visual system ("Quiet Glass") + responsive rules
  js/
    app.js               Wires mic → transcript → director → stage; keyboard, captions, meter
    platform.js          The only file that knows about Tauri vs. browser
    speech.js            PCM capture → 16 kHz WAV, pause detection, Gemini / Whisper transcription
    director.js          Decides skip / show / update and returns a scene spec (+ offline fallback)
    stage.js             Current scene or multi-topic cluster, transitions, reel, blank
    scenes.js            One renderer per scene kind, plus SVG chart, globe and weather glyphs
    settings.js          Settings dialog
    lib/llm.js           Gemini / OpenAI JSON + image generation
    lib/calc.js          Arithmetic evaluator with variables, no eval (CSP-safe)
    sources/             weather (Open-Meteo), market (Yahoo / CoinGecko), wiki (Wikipedia, Commons, Unsplash)
  dev/mock-scenes.js     In DevTools: await import('/dev/mock-scenes.js'); mockAll() or mockTopics(4)
src-tauri/               Rust shell
  src/lib.rs             Tray, ⌘⇧V global shortcut, keychain settings, allow-listed fetch, external links
  tauri.conf.json        Window, CSP, bundle settings
  capabilities/          Webview permissions
  Info.plist             Microphone usage description (macOS)
  Entitlements.plist     Audio input + network for hardened-runtime builds
scripts/
  make-icons.py          Draws the app + tray icons (stdlib only); `npm run icons` regenerates all sizes
  serve.mjs              Zero-dependency static server for `npm run web`
```

## License

MIT
