---
name: loopme-loop
description: Create a clickable LoopMe practice loop when someone gives a YouTube video, start and end times, and an optional passage name.
license: MIT
---

# Create a LoopMe loop

Take the video ID from the supplied YouTube watch, youtu.be, Shorts, live or embed link. A bare 11-character video ID also works. Use the requested endpoints even when the source URL includes a timestamp. Preserve the name, including Unicode and punctuation. Use “Loop 1” if unnamed. Ask for clarification if the video or either endpoint is missing or ambiguous.

From the skill directory, run the [generator](scripts/loop_link.py) with the video ID, name, start and end as four literal arguments. Prefer an argument array when the execution tool supports it. The example uses a synthetic video ID.

```sh
uv run --script scripts/loop_link.py -- aaaaaaaaaaa "Riff 1" 1:31 1:38
```

With Python 3.9+ and msgpack 1.x already installed, use `python3 scripts/loop_link.py --` followed by the same arguments. This works offline. Times accept seconds, M:SS or H:MM:SS, with up to three fractional digits. A loop must last at least 200 milliseconds. On a validation error, ask for the correction indicated by the generator.

Return the generated URL as a clickable link labeled with the name and time range. Opening it selects the loop in LoopMe. The listener can choose **Add to my library** to keep it.

## Other runtimes

If the helper cannot run, use the same public single-video format with a MessagePack encoder. Let A and B be nonnegative integer milliseconds within JavaScript’s safe integer range. Encode the following array using UTF-8 strings, a stable passage ID string derived from the video ID, name and endpoints, and the current Unix time in integer milliseconds.

```text
[epochMs, [videoId, [[passageId, A, B - A, name]], {"i": 0, "p": A, "w": [A, B, 1]}]]
```

Base64url-encode those bytes without padding and append the result to `https://tamirgal.github.io/loopme/#s1`. The complete URL must fit within 8,000 characters. If the agent cannot execute an encoder, provide the populated generator command for the user.
