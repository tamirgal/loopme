# <img src="public/practice-favicon.svg" width="36" height="36" alt=""> LoopMe

Loop the tricky bars of a YouTube lesson. Slow them down, play along, and save the phrase by name so you can find it at your next practice.

**[Open LoopMe](https://tamirgal.github.io/loopme/#/)** · [Watch the 80-second demo](https://tamirgal.github.io/loopme/#/demo) · [Run locally](#run-locally)

## Make your first loop

1. Paste a YouTube link anywhere outside a text field to open the video. You can also choose **New video** in the navigation, paste the link, and select **Start practicing**.
2. Choose **Set A** where the phrase starts and **Set B** where it ends. On a keyboard, press <kbd>[</kbd> and <kbd>]</kbd>. The phrase repeats while you play along. Adjust the speed or type either time to fine-tune the cut.
3. Choose **Save loop** or press <kbd>M</kbd>. Use **Edit** to name it something you’ll remember, like “Chorus turnaround.”

![Opening run selected in the player, with the A–B timeline zoomed to the phrase and playback speed set to 0.75×.](docs/images/practice-loop.png)

*A 4.4-second practice loop in Troy Grady’s lesson, from 0:27.4 to 0:31.8.*

### Add a score by ear

Select a saved loop and use the pencil beside the score controls to open the editor. Play, pause, replay and change video speed beside the staff, piano or fretboard. **Try pitches** auditions without saving. **Play score** plays the written pitches and releases at the current speed.

For live entry, click a pitch as you hear it. Its timestamp comes from first contact. At the same onset a second click on a piano key or guitar fret turns the note into a break. At a later time it creates another attack. Tap **Add break** during playback to mark each onset. Each tap saves a silent break in the timing chart. Select a break or note, then tap a pitch on the fretboard, piano, or staff to put it on the chart. Tap the assigned pitch again to leave a break with the same timing. Each change supports **Undo**. **Hear it** plays the edited phrase around the event, and **Hear original** replays that part of the video. **Done** returns to entering notes at the playhead.

Select a note to hear it, drag to move its start, tap another pitch to replace it, or edit its length. **Build chord** pins the onset for additional pitches. Breaks have the same start and length controls as notes. **Undo** and **Redo** are separate for each loop. Zoom in to see **Follow playback** beside the time-window slider. It pages through the phrase during video or score playback. Uncheck it to pin the window, or check it again to catch up. This preference is saved in this browser. Pan the time window without seeking, zoom around the working phrase, and fit or enlarge the chromatic pitch rows independently. **Done editing** closes the tools. In **Score options**, select any combination of staff, guitar tab, fretboard and piano, and place them under, beside or on the video.

Selecting a note or break leaves the video playhead in place. In the editor, Space starts or pauses playback and Enter activates a focused control. The sticky transport has shortcuts to the loop start, the left edge of the visible timing window, the last playback start, and one second earlier or later. Hover over a transport icon for its label.

In **Performance timing**, Shift-click events or drag a selection box from empty space. Shift-drag adds to the selection. On touch screens, turn on **Multi-select** and tap events. **Select all** (⌘A / Ctrl+A) includes the whole loop and its breaks. For a repeated wrong pitch, select one occurrence and choose **Select same pitch**. Drag horizontally to move the phrase in time. Drag a note vertically to transpose the selected pitches together, or drag a break onto a pitch row to assign it. Vertical drags preserve event timing. Left and right arrows select the previous or next event from the chart or the instrument. The chevrons beside the event name do the same on touch screens. Selection leaves the video playhead in place. Alt+Left/Right nudges by 20 ms and Shift+Left/Right by 1 ms. Up and down transpose by one semitone, or an octave with Shift. Delete removes the selection, Esc clears it, and each group edit takes one Undo. These shortcuts work with focus inside the timing editor.

Add downbeats in **Bars** to show rhythmic notation. A short lead-in can appear automatically as a pickup. **Customize pickup** lets you set its start and length. A short ending after the last barline gets a final measure.

Scores travel in file backups, Drive sync, and loop, video, and library links. Reload clients on an older build before syncing a compact Drive library that contains scores. The video share dialog lets you turn off **Include score**. Practice-list links carry the passage ranges, speeds and advance rules.

### At your next practice

- **Find a phrase.** Search the **Loop library** by passage name, song, artist, channel, note, or tag. Play a result, then choose **Next** to move through the matches.
- **Build up speed.** Open **Metronome** to set the tempo and accents. Its trainer can raise the tempo gradually as you play.
- **Find a video.** Search by title or channel in **Continue practicing**. Select a channel name in the player or a list to see all your saved videos from that channel.
- **Star a loop or bookmark.** Select the star beside a saved passage in the player or library. Choose **★ Starred** to see your favorite loops and bookmarks. Select **Bookmarks** as well to include all bookmarks. **All** clears the category selection and keeps your search and tags. Stars follow your library through backups and Drive sync and stay private when you share a link.
- **Keep a single moment.** With A and B clear, press <kbd>M</kbd> to bookmark the playhead. When you open a timestamped YouTube link, **Save linked instant** keeps the original timestamp even after playback moves on.

<img src="docs/images/loop-library.png" width="449" alt="Searching the Loop library for pentatonic finds two loops and a bookmark, with timing, notes, and tags for each result.">

## Share a passage or move your library

**Send a loop to a bandmate or student.** Choose **Copy link** beside a loop or bookmark. Use the adjacent arrow to include more passages. **Share video** starts with every passage selected, and **Clear all** lets you send just the video. Copy the link or use your device’s share sheet. The recipient can practice immediately, then choose **Add to my library** or **Update my library** to keep the passages and review conflicting edits.

**Switch devices.** In **Share & backup**, choose **Copy library link** and open it on the other device. You can review the snapshot before saving. Importing it again skips passages you already have. Anyone with the link can read the shared content, including notes.

**Back up your work.** LoopMe keeps your library in your browser without an account. Choose **Export file** before clearing browser data or when transferring a large library. Use **Import file** in the destination browser to restore it and review conflicts.

### Automatic Google Drive sync

On a deployment configured for Google Drive, open **Share & backup → Google Drive sync → Connect Google Drive** on each device and use the same account. Saved videos, passages, notes, tags and practice lists (including order and advance rules) sync while LoopMe is open and authorized. A visible status shows when edits are waiting, when Google needs you to reconnect, and when competing edits need review. Select the status in the header for account details, conflict review or manual sync. **Disconnect** turns sync off for that browser profile. For local testing, follow the [Google Drive setup and two-client test guide](docs/google-drive-testing.md).

## Create a loop with an AI agent

Give an agent the YouTube URL and the passage you want. For example, paste the video link and ask:

> Make a LoopMe loop called “Riff 1” from 1:31 to 1:38.

The agent returns a link that opens the passage. To set this up, copy the [loopme-loop directory](.agents/skills/loopme-loop) into your agent’s skills directory. Agents that load skills manually can read the [skill instructions](.agents/skills/loopme-loop/SKILL.md), which also explain how to run the link generator on its own.

## Run locally

From the repository directory, use Node.js 22 and npm.

```sh
npm ci
npm run dev
```

Open the URL printed in the terminal. YouTube playback requires an internet connection.

<details>
<summary><strong>Testing and hosting</strong></summary>

Run `npm test` for unit tests, `npm run build` to type-check and build, and `npm run preview` to serve that build locally. The [project guide](AGENTS.md) covers storage and browser acceptance checks.

Any static web server can serve `dist/`. For GitHub Pages, select **GitHub Actions** under **Settings → Pages**, then run the **Publish LoopMe** workflow.

</details>

LoopMe is [MIT licensed](LICENSE). Bundled dependencies retain their [third-party notices](public/THIRD-PARTY-NOTICES.txt).
