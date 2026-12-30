# Deployment status

**Status snapshot:** 2026-12-30  
**Source:** Owner-reported workflow results, with website and Windows release-asset checks performed on this date.

## GitHub Pages

- **Repository:** [arliaghat/ShadowLingua](https://github.com/arliaghat/ShadowLingua)
- **Website:** [https://arliaghat.github.io/ShadowLingua/](https://arliaghat.github.io/ShadowLingua/)
- **Pages build:** Reported successful; workflow result not independently checked.
- **Pages deployment:** Reported successful; workflow result not independently checked.
- **Website availability:** The page loaded in a browser; no deeper functional test was performed.
- **Vite base path:** `./`, suitable for a GitHub Pages project site under `/ShadowLingua/`.

## Companion release builds

The `v0.2.0` tag is present on GitHub and points to commit `e52f12a`. A GitHub Release for this tag was published on 2026-12-30 with the Windows x64 installer attached. The following build results for the other targets reflect the owner's last check, not a current inspection of GitHub Actions:

| Target | Reported result | Notes |
| --- | --- | --- |
| Windows x64 | Release asset published | `ShadowLinguaCompanion-windows-x64-setup.exe`, 307,833,500 bytes (approximately 293.6 MiB). The artifact digest matched GitHub Actions metadata; the direct download URL returned HTTP 200. The installer was not executed. |
| macOS ARM64 | Failed | Reported unsupported runner configuration. Failure details were not investigated. |
| Linux x64 | Failed | Failure details were not investigated. |
| macOS Intel | Pending at last check | Current status is unknown. |

See the [v0.2.0 GitHub Release](https://github.com/arliaghat/ShadowLingua/releases/tag/v0.2.0), [direct Windows installer download](https://github.com/arliaghat/ShadowLingua/releases/latest/download/ShadowLinguaCompanion-windows-x64-setup.exe), and [companion workflow runs](https://github.com/arliaghat/ShadowLingua/actions/workflows/companion-release.yml).

## User-facing limitations

- Companion installers are unsigned and may trigger operating-system security warnings.
- Automatic speech recognition and Persian translation require a local companion and model downloads of about 3 GB.
- NLLB is licensed CC-BY-NC-4.0 and is not for commercial use.
- Automatic preprocessing accepts local MP4/WebM only; it does not extract captions from YouTube or bypass DRM, authentication, or platform restrictions.
- Linux packaging, when available, is limited to Debian-based x64 distributions.
