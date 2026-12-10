# <img src="public/practice-favicon.svg" width="36" height="36" alt=""> LoopMe

Loop the tricky bars of a YouTube lesson. Slow them down, play along, and save the phrase by name so you can find it at your next practice.

**[Open LoopMe](https://tamirgal.github.io/loopme/#/)** · [Watch the 80-second demo](https://tamirgal.github.io/loopme/#/demo) · [Run locally](#run-locally)

## Make your first loop

1. Paste a YouTube link anywhere outside a text field to open the video. You can also choose **New video** in the navigation, paste the link, and select **Start practicing**.
2. Choose **Set A** where the phrase starts and **Set B** where it ends. On a keyboard, press <kbd>[</kbd> and <kbd>]</kbd>. The phrase repeats while you play along. Adjust the speed or type either time to fine-tune the cut.
3. Choose **Save loop** or press <kbd>M</kbd>. Use **Edit** to name it something you’ll remember, like “Chorus turnaround.”

![Opening run selected in the player, with the A–B timeline zoomed to the phrase and playback speed set to 0.75×.](docs/images/practice-loop.png)

*A 4.4-second practice loop in Troy Grady’s lesson, from 0:27.4 to 0:31.8.*

### At your next practice

- **Find a phrase.** Search the **Loop library** by passage name, song, artist, channel, note, or tag. Play a result, then choose **Next** to move through the matches.
- **Build up speed.** Open **Metronome** to set the tempo and accents. Its trainer can raise the tempo gradually as you play.
- **Find a video.** Search by title or channel in **Continue practicing**. Select a channel name in the player or a list to see all your saved videos from that channel.
- **Star a loop.** Select the star beside a saved loop in the player or library. Choose **★ Starred** beside the other library filters to practice your favorites. Select **Bookmarks** as well to include bookmarks alongside starred loops. **All** clears the category selection and keeps your search and tags. Stars follow your library through backups and Drive sync and stay private when you share a link.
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
