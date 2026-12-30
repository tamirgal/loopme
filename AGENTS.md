# LoopMe project guide

For requests to create a named practice loop from a YouTube video and two times, use the [loopme-loop skill](.agents/skills/loopme-loop/SKILL.md).

For requests to transcribe or refine the score of a saved loop using authorized audio or video, use the [loopme-transcribe skill](.agents/skills/loopme-transcribe/SKILL.md).

## Working with main and deployed code

Agents must make all repository changes in a separate, task-specific Git worktree on a dedicated branch. This includes code, tests, documentation, and configuration. Before editing, fetch `origin` and create the worktree from `origin/main`, or resume the existing worktree for that task. Keep the primary LoopMe checkout clean and on `main`. If another session has edits there, leave them in place and continue in the task worktree.

After a task’s changes land on GitHub’s `main`, fetch `origin` and check the primary LoopMe worktree. If it is on `main`, is clean (including untracked files), and is behind `origin/main`, run `git merge --ff-only origin/main` in that worktree. Verify that its `HEAD` matches `origin/main`. If the checkout cannot be updated safely, preserve local work and report the mismatch and its cause in the handoff.

For questions about current repository behavior, verify the relevant branch on GitHub and inspect its files at that commit. For questions about live behavior, verify the commit of the latest successful Pages deployment and inspect that revision. If the active worktree differs in a way that affects the answer, identify the revision used.

## Development

Use Node.js 22 and npm. Install with `npm ci`, run the dev server with `npm run dev`, run Vitest with `npm test`, and type-check and bundle with `npm run build`. Serve the build with `npm run preview` or any static HTTP server. Serve remote deployments over HTTPS.

- `src/main.tsx` owns hash navigation. `src/shared/` holds timing, URL parsing, library projections, settings and deployment keys.
- `src/client/practice/` holds home, player, library, IndexedDB operations in `api.ts`, JSON backup controls, playback adapters, metronome and scoped styling. Tests sit beside their subjects.
- `public/` contains favicons and redistribution notices. `.github/workflows/pages.yml` publishes the built `dist/` directory after manual dispatch.
- `scripts/check_static.py` verifies the built application using isolated browser profiles, a temporary static server and synthetic data.

## UI decisions

- Before adding a control, inspect the screen where it will live. Identify the user's main task and what the new control will push out of view, especially on a phone.
- For a frequent action, compare an inline control with a menu. Prefer visible, one-tap choices when their labels fit comfortably. Use a menu when the choices are numerous, long, or rarely needed.
- Put controls beside the content they affect. Before adding a toolbar or a full-width row, try the existing row with realistic content.
- Keep the current state visible, keyboard focus clear, and touch targets at least 44px tall. Save space by arranging controls while preserving readable text and comfortable hit areas.
- Before handoff, inspect the rendered change at 320px and desktop width. Use populated data, long labels, and active filters where applicable. Report one concrete observation about fit or interaction.

## Google Drive sync and shareable links

Evaluate **Google Drive sync** and **shareable links** separately when designing every new feature or changing an existing one. Recheck both before handoff. Record the decision for each in the PR description or handoff, including the reason when a feature is device-local or outside a link’s scope.

- For Drive, identify which user-created data should follow the user across devices and which settings belong to one device. For synced data, cover creation, edits, deletions, stable references and order, concurrent edits, and recovery after compaction. Verify affected behavior with independent clients against the Drive mock.
- For links, decide what the sender intends to share and what a recipient needs to open, play, or save it in a fresh browser. Check the applicable loop, video, library, and practice-list link formats. Preserve older links and exclude private or device-only state unless sharing it is explicit. Test the encode/decode round trip and the affected recipient workflow.

## Persistence

The database name is `loopme:` followed by the deployment directory, including its trailing slash. The current IndexedDB version is 9. Existing items upgraded from versions 1–6 get an empty score when they lack one. Score events have stable IDs and absolute video times in milliseconds. Pitched notes can store spelling and guitar position. A null release for a note or break follows the next distinct attack. IndexedDB version 4 initializes existing items as unstarred. Version 3 includes practice lists and their migration marker alongside Drive sync state. Upgrade the standalone list database before copying its rows and committing the migration marker. The library retains a videos store keyed by videoId and an items store keyed by [videoId, id], indexed by videoId. Video rows hold metadata, optional artist and tags, tag revision, last position, speed, working range, selected item and dates. Item rows hold a stable identifier, integer millisecond times, name, notes, explicit tags and dates. A null end denotes a point. Derive inherited tags at read time. Write individual fields in transactions. A periodic resume write changes position independently of range, speed, tags and items. Delete a video and its items in the same transaction.

Theme, metronome and pending video-tag edits have namespaced localStorage keys. The last library view uses namespaced sessionStorage. JSON backups have format LoopMe, with separate videos/items arrays. Export the lowest version that supports the contents. Version 1 holds the unscored library, 2 adds practice lists, 3 adds pitched notes, 4 adds breaks, 5 adds score cues and key signatures, 6 adds barlines and pickups, 7 adds grace notes, 8 adds straight 32nd-note beat subdivisions, and 9 adds eighth-note, sextuplet, and septuplet beat subdivisions. Continue to restore all nine versions. Validate the entire input, review conflicts, then merge atomically. Preserve unrelated local entries. The v1-to-v2 database migration adds the drive store for account binding, sync state and pending changes. For a schema change, increment its version, migrate existing rows in the upgrade transaction and test restoration from each previously supported backup version.

## Navigation and playback

Keep asset URLs deployment-relative. The document uses hash routes and requires no server rewrites, application API, secrets or account. Parse pasted YouTube URLs separately from the app fragment. An explicit timestamp, including zero, supersedes resume and disables the old working loop. Opening creates no saved item. The explicit linked-instant action uses the original millisecond value and selects an existing point when present. Keep playhead bookmarking separate. Future timestamp detection should produce ordinary named point bookmarks.

Preserve the persistent library iframe, explicit play fallback, tag inheritance, theme and metronome handoff. A video with missing metadata stays searchable by ID. Keep tests synthetic and public-safe. Exclude exported personal data, real user histories, secrets and local machine paths.

## Verification

Run unit tests and the production build. For browser acceptance, install Python Playwright in a virtual environment, run `python -m playwright install chromium`, then `python scripts/check_static.py`. Set `BROWSER_CHANNEL=chrome` to use an installed Chrome. The check serves the default relative build under two nested names without rewrites and verifies asset loading, refresh, history, precise timing, backups and mobile layout.

Run `python scripts/check_drive_sync.py` to exercise two independent browser clients with mocked Google OAuth and Drive.

Exercise a real YouTube embed with normal browser autoplay policy as a separate observation. Confirm the reported video ID, playback state and advancing clock. The simulator can verify UI behavior independently of the network. Repeat deep links and real playback on the approved Pages origin before declaring a release verified. Project-owned code and artwork use the MIT license. Confirm permission before changing repository visibility or deploying.
