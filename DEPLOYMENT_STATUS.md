# Deployment status

**Status snapshot:** 2026-12-30  
**Source:** Owner-reported Pages results and direct checks of the Windows release asset and workflow run on this date.

## GitHub Pages

- **Repository:** [arliaghat/ShadowLingua](https://github.com/arliaghat/ShadowLingua)
- **Website:** [https://arliaghat.github.io/ShadowLingua/](https://arliaghat.github.io/ShadowLingua/)
- **Pages build:** Reported successful; workflow result not independently checked.
- **Pages deployment:** Reported successful; workflow result not independently checked.
- **Website availability:** The page loaded in a browser; no deeper functional test was performed.
- **Vite base path:** `./`, suitable for a GitHub Pages project site under `/ShadowLingua/`.

## Companion release builds

The `v0.2.1` tag points to commit `50fe40c`. Its Windows x64 job succeeded and a GitHub Release was published with the fixed installer. The Hugging Face progress display is disabled for model downloads so the headless companion does not attempt to write to a missing console. The Linux x64 job failed in backend tests; macOS ARM64 was cancelled, and macOS Intel was still queued at the last check. The latter statuses are not claims about the current state of those jobs.

| Target | Reported result | Notes |
| --- | --- | --- |
| Windows x64 | Succeeded; release asset published | `ShadowLinguaCompanion-windows-x64-setup.exe`, 307,824,901 bytes (approximately 293.6 MiB). The artifact digest matched GitHub Actions metadata; the direct download URL returned HTTP 200. The installer was not executed. |
| macOS ARM64 | Cancelled | No installer is included. |
| Linux x64 | Failed | Backend tests failed; no installer is included. |
| macOS Intel | Queued at last check | No installer is included in this release. |

See the [v0.2.1 GitHub Release](https://github.com/arliaghat/ShadowLingua/releases/tag/v0.2.1), [direct Windows installer download](https://github.com/arliaghat/ShadowLingua/releases/latest/download/ShadowLinguaCompanion-windows-x64-setup.exe), and [companion workflow run](https://github.com/arliaghat/ShadowLingua/actions/runs/52748088984).

## User-facing limitations

- Companion installers are unsigned and may trigger operating-system security warnings.
- Automatic speech recognition and Persian translation require a local companion and model downloads of about 3 GB.
- NLLB is licensed CC-BY-NC-4.0 and is not for commercial use.
- Automatic preprocessing accepts local MP4/WebM only; it does not extract captions from YouTube or bypass DRM, authentication, or platform restrictions.
- Linux packaging, when available, is limited to Debian-based x64 distributions.
