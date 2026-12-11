# Test Google Drive sync with your own account

Use two independent browser profiles on the same computer for the first test. Two tabs in the same profile share one IndexedDB library. Start both profiles at the same origin and path, with the same Google account. A physical phone can participate when both clients open the same HTTPS deployment. The cloud library is scoped to that deployment.

## Set up the local branch

1. Enable the Google Drive API in a Google Cloud project. Configure Google Auth Platform branding and audience. For a personal account, use an external testing audience and add your account as a test user. Add the `https://www.googleapis.com/auth/drive.file` scope. [Drive API setup](https://developers.google.com/workspace/drive/api/quickstart/js)
2. Create a **Web application** OAuth client. Register both `http://localhost` and `http://localhost:5173` as authorized JavaScript origins. Copy its public client ID. LoopMe uses browser authorization and needs only this ID. [Google browser client setup](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid)
3. In the feature worktree, add this line to the ignored file `.env.local`, substituting your client ID.

   ```dotenv
   VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   ```

4. With Node.js 22, run the following commands and open [LoopMe locally](http://localhost:5173/#/). Restart Vite after changing the ID. A build without a client ID offers local practice by default.

   ```sh
   npm ci
   npm run dev -- --host localhost --port 5173 --strictPort
   ```

## Real-account acceptance

| Check | Action and expected result |
|---|---|
| Connect and restore | In profile A, create a bookmark with a note, then choose **Share & backup → Google Drive sync → Connect Google Drive**. Check the account and local counts, then select **Connect library**. After **Synced with Google Drive**, connect profile B. Its library should show the bookmark automatically. My Drive should contain a **LoopMe Library** folder with JSON change files. |
| Automatic delivery | Keep the library visible in B. Rename a passage in A. With both profiles authorized, B should update on its next foreground check, normally within 15 seconds plus network time. Adjusting playback speed or seeking in A should leave B’s player alone. |
| Independent offline edits | Open the sync status in B’s header and choose **Disconnect**. Edit the name in A and the note in B. Reconnect B. Both edits should appear on both devices. |
| Conflict review | Disconnect B again. Give the same note different text in each profile. Reconnect B, open **Review changes** in the sync dropdown. On the review page, expand the note, choose **Keep both passages**, preview the decisions and apply them. For multiple conflicts, filter by type or passage, set a batch decision, and override individual rows before applying. **Decide later** leaves an exception open. Both clients should end up with exactly two versions of that passage. |
| Remember sync and disconnect | Reload an authorized profile. The library should show **Sync paused** in the header and **Reconnect Google Drive** in its settings when a token is needed. Click **Disconnect** and reload. The off status should persist. Practice locally and verify that the other profile receives those changes only after reconnecting. |
| Account and recovery | Try reconnecting with another account. LoopMe should ask for the linked account and keep pending edits. Moving a synthetic change file to Drive trash should pause sync. Restore it and use **Sync now**. |
| Revoke permission | In a test profile, revoke LoopMe’s access using Google’s account connections page, then return to LoopMe. On the next rejected authorized request it should show a reconnect action. Local practice remains available. [Google account connections](https://myaccount.google.com/connections) |

## Storage and test boundaries

- The browser sends library changes directly to Google Drive using an in-memory access token. Account binding, local rows, unsent changes, merge history and disconnect state live in deployment-scoped IndexedDB. Clearing browser data removes unsent local work.
- The folder contains immutable change files. Historical files may retain earlier notes and deleted passages. The owner controls sharing, quota and removal. To remove cloud history, disconnect the clients first and remove the LoopMe folder(s) in Drive.
- This test build retains history for replay by offline devices. It checks a 4 MiB per-change-file limit, 20,000 change files and 128 MiB of total history. At capacity it reports the problem and keeps local edits. Moving or changing the deployment origin/path selects a separate library. Long-lived history compaction is a future storage-format change.
- A transient error or an expired token can delay delivery. A first-time device can detect missing dependencies, but cannot infer the existence of a permanently deleted final change that no remaining file references. Existing devices remember which confirmed files they have seen.

## Repeat the local checks

With Node.js 22 and Python Playwright in a virtual environment, run:

```sh
npm test
npm run build
python -m playwright install chromium
python scripts/check_static.py
python scripts/check_drive_sync.py
```

The last script builds into a temporary directory using a synthetic client ID. It intercepts Google Identity Services and the Drive API in two isolated Chromium profiles and exercises the real UI, browser persistence, Drive request adapter and merge engine. The Vitest suite also exercises three independent clients, lost responses, deletion conflicts, invalid history, migration, clock-independent merging and interrupted transfers. Real OAuth consent and Google’s live Drive service are the remaining account-specific checks.

For the catch-up benchmark, interrupted downloads, and the real-device rollout plan, see [Fast catch-up for Google Drive](drive-sync-performance.md).
