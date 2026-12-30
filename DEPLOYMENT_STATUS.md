# Deployment status

**Status snapshot:** 2026-12-30  
**Source:** Results supplied by the project owner. They have not been independently verified unless stated otherwise.

## GitHub Pages

- **Repository:** [arliaghat/ShadowLingua](https://github.com/arliaghat/ShadowLingua)
- **Website:** [https://arliaghat.github.io/ShadowLingua/](https://arliaghat.github.io/ShadowLingua/)
- **Pages build:** Reported successful.
- **Pages deployment:** Reported successful.
- **Website availability:** The page loaded in a browser during this documentation update; no deeper functional test was performed.
- **Vite base path:** `./`, suitable for a GitHub Pages project site under `/ShadowLingua/`.

## Companion release builds

The `v0.2.0` tag is reported as created and pushed. The following build results reflect the owner's last check, not a current inspection of GitHub Actions:

| Target | Reported result | Notes |
| --- | --- | --- |
| Windows x64 | Installer artifact built | Artifact: `installers-windows-x64`, approximately 293 MB. Its contents and availability have not been independently verified. |
| macOS ARM64 | Failed | Reported unsupported runner configuration. Failure details were not investigated. |
| Linux x64 | Failed | Failure details were not investigated. |
| macOS Intel | Pending at last check | Current status is unknown. |

The Windows installer is reported as a GitHub Actions artifact. Whether a GitHub Release for `v0.2.0` exists and contains installer assets has not been verified. See the [companion workflow runs](https://github.com/arliaghat/ShadowLingua/actions/workflows/companion-release.yml) and [Releases page](https://github.com/arliaghat/ShadowLingua/releases).

## User-facing limitations

- Companion installers are unsigned and may trigger operating-system security warnings.
- Automatic speech recognition and Persian translation require a local companion and model downloads of about 3 GB.
- NLLB is licensed CC-BY-NC-4.0 and is not for commercial use.
- Automatic preprocessing accepts local MP4/WebM only; it does not extract captions from YouTube or bypass DRM, authentication, or platform restrictions.
- Linux packaging, when available, is limited to Debian-based x64 distributions.
