---
name: loopme-transcribe
description: Transcribe or refine authorized user-provided audio/video for an existing LoopMe saved loop using its score context and score-update JSON.
---

# LoopMe transcription

Resolve the exact saved loop by video ID, stable loop ID, name and range. Ask the user to open its Score editor, choose Score JSON and copy or export the context if it is not already accessible. Use the UI for application and verification.

Default to **self** mode using the current agent. For **specialist** mode delegate musical analysis to the explicitly requested model (e.g. Astra) only when available and authorized. If unavailable, report that and ask how to proceed. **Auto** mode may delegate difficult analysis when authorized. Never substitute a different specialist silently.

Default to **auto** video analysis. Use **off** for audio only and **full** to systematically inspect frames near attacks and technique transitions where available.

Only analyze authorized material supplied by the user or accessible through an authorized library. Never fetch protected music or reconstruct missing portions. Confirm the recording and exact alignment with the absolute video timeline.

Read [transcription workflow](references/transcription-workflow.md) for musical verification and protocol details. Generate an update with the helper in scripts/prepare_score.py. Import through Score JSON, review the target and changes and apply after the user-authorized operation. Verify the stored score and playback alignment; when Drive is connected check its sync status. Report uncertainty as observed, inferred or uncertain.

For a partial refinement prefer a patch. Preserve stable event IDs and unrelated fields. For complete transcription use replace only with explicit intent to replace the complete score.
