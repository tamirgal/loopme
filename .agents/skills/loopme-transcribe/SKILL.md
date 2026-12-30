---
name: loopme-transcribe
description: Transcribe or refine authorized user-provided audio/video for a LoopMe saved loop or a standalone synced guitar score. Use score context and score-update JSON for stored loops.
---

# LoopMe transcription

For a saved loop, resolve it by video ID, stable loop ID, name and range. Ask the user to open its Score editor, choose Score JSON and copy or export the context if it is not already accessible. Use the UI for application and verification. For standalone audio, use the provided recording and track timing from the start of the file; render the requested notation and verify playback synchronization.

Default to **self** mode using the current agent. For **specialist** mode delegate musical analysis to the explicitly requested model (e.g. Astra) only when available and authorized. If unavailable, report that and ask how to proceed. **Auto** mode may delegate difficult analysis when authorized. Never substitute a different specialist silently.

Default to **auto** video analysis. Use **off** for audio only and **full** to systematically inspect frames near attacks and technique transitions where available.

For every guitar transcription or refinement, require a full pitch-contour bend pass even in audio-only mode. This applies to self, specialist and auto analysis, including analysis for standalone notation and synced HTML. Give the specialist the [bend-detection requirements](references/transcription-workflow.md#required-bend-detection) and require its timestamped bend findings before rendering or importing the score. If the bend pass is incomplete, request a focused reanalysis. Preserve the distinction between fretted and sounding pitches. Classify ordinary vibrato, including broad or asymmetric oscillations on a fretted note, separately from intentional bends. Group recurring vibrato cycles into one gesture; require evidence of a sustained raised target before using bend vibrato.

Before finalizing guitar TAB, require a [phrase-level fretboard fingering pass](references/transcription-workflow.md#required-phrase-level-fretboard-fingering). Evaluate common scale and arpeggio shapes, position continuity, string changes, shifts, stretches, and technique constraints across the complete performance. Apply this to all analysis modes, including delegated specialist analysis. Require timestamped fingering rationale and verification of playability before rendering or importing TAB.

Only analyze authorized material supplied by the user or accessible through an authorized library. Never fetch protected music or reconstruct missing portions. Confirm the recording and exact timeline alignment: absolute video time for a saved loop, and clip-relative time for standalone audio.

Read [transcription workflow](references/transcription-workflow.md) for musical verification and protocol details. For saved loops, generate an update with the helper in scripts/prepare_score.py. Import through Score JSON, review the target and changes and apply after the user-authorized operation. Verify the stored score and playback alignment; when Drive is connected check its sync status. For standalone output, verify the rendered notation against the analysis and seek through the source recording. Report uncertainty as observed, inferred or uncertain.

For a partial refinement prefer a patch. Preserve stable event IDs and unrelated fields. For complete transcription use replace only with explicit intent to replace the complete score.
