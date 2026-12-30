# ShadowLingua

ShadowLingua is a desktop-first English/German video shadowing workspace. It supports YouTube videos through the official YouTube IFrame Player API and local MP4/WebM files. Learning data and generated captions are saved separately in browser storage.

## Start the app

1. Install Node.js 20 or newer from [nodejs.org](https://nodejs.org/) if it is not already installed.
2. Open this project folder in VS Code.
3. In the VS Code terminal, run:

   ```powershell
   npm install
   npm run dev
   ```

4. Open the local URL printed by Vite (usually `http://localhost:5173`).

To make a production build, run `npm run build`. To open that build locally, run `npm run preview`.
If you are using the portable Node.js runtime already present in this workspace, run this in PowerShell instead:

```powershell
$nodeDir = Join-Path (Get-Location) '.tools\node-v22.24.0-win-x64'
$env:Path = "$nodeDir;$env:Path"
& (Join-Path $nodeDir 'npm.cmd') install
& (Join-Path $nodeDir 'npm.cmd') run dev
```

## First version

- **Video:** YouTube links and local MP4/WebM files; shared play/pause, seeking, volume, speed, fullscreen, timeline, and remembered playback position.
- **Subtitles:** Import an original SRT/WebVTT file and an optional Persian SRT/WebVTT file. Translation cues are paired by order; edit any Persian cue in the transcript sidebar. YouTube captions are not extracted.
- **Shadowing:** Sentence repeat and navigation, A–B looping, optional pause between cues, adjustable pause time, listen-and-repeat, hide-original, and hide-translation modes.
- **Learning library:** Favorites, notes, vocabulary, session count, theme, subtitle visibility/font size, practice settings, subtitle pairs, and playback position are stored in browser local storage.
- **Demonstration captions:** The English and German sample cues with Persian translations are example data for exploring the interface. Choose “English demo” or “German demo” to switch sample languages. They are not a transcript of an opened video.

## GitHub Pages and the caption companion

The web app can be deployed as a static site with GitHub Pages; the workflow in `.github/workflows/pages.yml` builds and publishes it after pushes to `main` or `master`. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**.

The GitHub Pages site does not run speech recognition itself. Users install the local caption companion from a GitHub Release. The companion starts in the background at sign-in and accepts requests only on `127.0.0.1`; the browser may ask permission to connect to the user's local network. The first-run setup in the web app guides users through installing the companion and downloading the models. The companion downloads pinned model revisions directly from Hugging Face, not from this repository, and needs about 3 GB of free disk space. The models are stored under `%LOCALAPPDATA%\ShadowLingua` on Windows, `~/Library/Application Support/ShadowLingua` on macOS, and `$XDG_DATA_HOME/ShadowLingua` (or `~/.local/share/ShadowLingua`) on Linux. The NLLB Persian translation model is licensed CC-BY-NC-4.0 and is not for commercial use.

To build installers, push a version tag such as `v0.2.0` with `git tag v0.2.0` followed by `git push origin v0.2.0`. The `companion-release.yml` workflow creates a Windows x64 installer, macOS x64 and Apple Silicon installers, and a Linux x64 Debian/Ubuntu package. The installers are currently unsigned, so the operating system may show a security warning. Linux support is currently limited to Debian-based x64 distributions.

Learning data remains in each user's browser storage. Local video files and offline caption processing remain on the user's computer. YouTube playback still requires an internet connection. Azure processing remains optional and requires the user to configure credentials in the companion's data directory and confirm cloud processing.

## Automatic captions during development

Automatic speech recognition and translation require a separate local Python backend. In a second VS Code terminal, from the project folder, run:

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-torch-cpu.txt --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\.venv\Scripts\python.exe -m backend.download_models
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Run the `py -3.14 -m venv .venv` line only the first time, or if the environment is missing. This setup was tested with Python 3.14.7 on Windows. The model download is an explicit step and uses internet bandwidth and several gigabytes of local storage. Whisper `small` detects and transcribes English/German; NLLB-200 distilled 600M translates the segments to Persian. Review and correct the result: speech recognition and translation can make mistakes. NLLB is licensed CC-BY-NC-4.0 and must not be used commercially. In development, model files and processing temporary files are kept under `.models` and `.tmp` in this project; the installed companion stores them in the user's application data directory.

After the one-time dependency and model setup, launch the app in two terminals: run `npm run dev` (or the portable Node commands above) in the first, and `.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000` in the second. Open Vite's printed URL. Press Ctrl+C in each terminal to stop its server.

The app defaults to **Offline**. **Automatic** tries only the local pipeline first; when local models are missing, it asks before sending any audio to Azure. **Cloud** also requires a per-video confirmation. To configure Azure, copy `backend\.env.example` to `backend\.env` and fill in credentials for an Azure AI Speech resource and Translator resource. Do not put credentials in frontend code. No Azure resources are created by this project; Azure usage may incur charges under your account.

The current automatic pipeline accepts local MP4/WebM only. It does not extract captions from YouTube or other websites, nor bypass DRM, authentication, or platform restrictions. Manual SRT/WebVTT import remains available.

Voice recording and pronunciation assessment are still future features. Azure processing remains inactive until backend credentials are configured and the user confirms cloud processing.

The pipeline was validated with a temporary short local excerpt of *Elephants Dream* by the Orange Open Movie Project Studio; that test file is not included in the workspace. The [Internet Archive item](https://archive.org/details/ElephantsDream) lists CC BY 3.0 US; the original project's [license notice](https://orange.blender.org/blog/creative-commons-license-2/) specifies CC BY 2.5. Attribution for excerpts: “(c) copyright 2006, Blender Foundation / Netherlands Media Art Institute / www.elephantsdream.org”.

## Live Captions

Choose **Live Captions** in the caption workflow to start local MP4/WebM playback immediately while audio is captured in roughly 2-second chunks (with a 0.4-second overlap) and processed by the local Whisper and Persian models. This is separate from **Preprocess**, which continues to analyze the selected video before displaying its generated track. Live mode does not use cloud services or switch to them.

Live captions follow the video timeline; pausing flushes the current audio chunk, seeking clears buffered audio and invalidates older results, and playback can continue at supported speeds. When local inference falls behind, the backend favors newer waiting chunks to limit delay, so some speech may be skipped. Generated cues are saved with the other generated tracks in browser storage.

Live audio capture requires a browser that supports `HTMLMediaElement.captureStream()` (tested with Chromium/Chrome) and a video codec that the browser can decode. MP4 and WebM are containers, not guarantees of codec support; a file can open but still lack a usable captured audio track. Live mode also requires the local backend and both models to be ready.

On the development machine, the rolling delay indicator showed about 8–10 seconds for warmed-up original captions and Persian translations; cold-start delays exceeded 20 seconds. These are approximate observations, not guarantees: CPU speed, model startup, speech, and translation load all affect latency. Faster GPUs may help, while slower CPUs can increase delay and cause chunks to be dropped.

## Notes

- YouTube playback requires an internet connection and a video that allows embedding.
- A local video file is selected again after a page reload; browsers do not expose a durable local file URL. Its last position is remembered using its name, size, and modification time.
- Subtitle translations are paired by cue order. Make sure the original and translation files have matching cue order.
