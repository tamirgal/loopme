# LoopMe

Learn a song one phrase at a time. Paste a YouTube link, slow down the tricky part, and loop it until it feels comfortable. Next time, open your library and pick up where you left off.

**[Open LoopMe](https://tamirgal.github.io/loopme/)** to start practicing in your browser, or [run it locally](#run-loopme-locally).

![Troy Downward’s pentatonic guitar lesson in LoopMe with “Lick2 - Demo” selected and the timeline zoomed to the loop from 6:05.236 to 6:09.402](docs/images/practice-loop.png)

## Try your first loop

1. Paste a YouTube link and choose **Start practicing**.
2. Play the video. Press `[` at the start of the phrase and `]` at the end. Use the speed control to take it slowly, or type the A and B times for a tighter loop.
3. Press `M` to save. Choose **Edit** to give the passage a name like “Chorus turnaround,” add a note, or tag it with what you want to practice.
4. Open **Loop library** and search by song, artist, channel, passage name, note or tag. Choose a result to hear it, then use **Next** to work through the matches.

**Just saving a moment?** Press `M` with both A and B clear to bookmark the playhead. If someone sends you a timestamped YouTube link, **Save linked instant** remembers that exact moment even after playback moves on.

**Working on timing?** Open **Metronome** to set the tempo and accents. Use its trainer to raise the tempo gradually as the phrase gets easier.

## Create a loop with an AI agent

Give your agent a YouTube link, a passage name and two times. For example, ask “Create a LoopMe loop called Riff 1 from 1:31 to 1:38” and include the video URL. The agent returns a link that opens the selected passage.

The [loopme-loop skill](.agents/skills/loopme-loop/SKILL.md) uses the open Agent Skills format. To install it in another agent, copy the entire [loopme-loop directory](.agents/skills/loopme-loop) into that agent’s skills directory. Agents with manual skill loading can read the same instructions directly. The bundled command also runs independently of an agent.

## Take your loops to your phone

Choose **Copy link** beside the current passage, or tap the copy icon on any loop or bookmark, to copy its link directly to your clipboard. To include more passages, tap the adjacent arrow and add them to the selection. Choose **Share video** in the player to start with all passages selected. Check the ones you want, or choose **Clear all** to send the video alone. Use **Copy link** or the device’s share sheet when available. The link opens a player where they can practice the shared loops and bookmarks immediately. **Add to my library** saves a new video. **Update my library** merges new passages into an existing video and lets them choose how to handle conflicting edits.

To transfer your whole library, choose **Copy library link** in **Share & backup**. The recipient can review the import before saving it. Reopening the same snapshot skips passages already saved.

Anyone with the link can read its contents, including notes. The snapshot travels in the URL fragment and works without an account. For larger libraries, transfer the **Export file** file instead.

## Run LoopMe locally

With Node.js 22 and npm installed, run these commands in the repository directory:

```sh
npm ci
npm run dev
```

Open the local URL printed in the terminal. YouTube playback needs an internet connection. LoopMe stores your practice library in your browser and works without an account.

## Take your library with you

Use **Export file** on the home screen to back up your loops, bookmarks, notes and video history. To move from a local copy to the hosted app, or to a different browser, open the new copy and choose **Import file**. LoopMe asks before replacing conflicting records. Export a backup before clearing browser data.

### Automatic Google Drive sync

On a deployment configured for Google Drive, open **Share & backup → Google Drive sync → Connect Google Drive** on each device and use the same account. Saved videos, passages, notes, tags and practice lists (including order and advance rules) sync while LoopMe is open and authorized. A visible status shows when edits are waiting, when Google needs you to reconnect, and when competing edits need review. Select the status in the header for account details, conflict review or manual sync. **Disconnect** turns sync off for that browser profile. For local testing, follow the [Google Drive setup and two-client test guide](docs/google-drive-testing.md).

## Development and hosting

Run `npm test` for the unit tests, `npm run build` for a production build, and `npm run preview` to try that build locally. A static web server can serve the resulting `dist/` directory. On a Pages-enabled repository, choose **GitHub Actions** under **Settings → Pages**, then run the **Publish LoopMe** workflow.

See the [project guide](AGENTS.md) for storage details and browser checks. LoopMe uses the [MIT License](LICENSE). Bundled dependencies retain their [third-party notices](public/THIRD-PARTY-NOTICES.txt).
