# /// script
# requires-python = ">=3.9"
# dependencies = ["msgpack>=1,<2"]
# ///
"""Generate a LoopMe v1 single-video share link."""
import argparse
import base64
import json
import re
import uuid
from datetime import datetime, timezone

import msgpack


def milliseconds(value):
    if not re.fullmatch(r"(?:[0-9]+:){0,2}[0-9]+(?:\.[0-9]{1,3})?", value):
        raise argparse.ArgumentTypeError("Use seconds, M:SS or H:MM:SS, optionally with milliseconds.")
    whole, _, fraction = value.partition(".")
    parts = [int(part) for part in whole.split(":")]
    if any(part >= 60 for part in parts[1:]):
        raise argparse.ArgumentTypeError("Clock fields after a colon must be below 60.")
    seconds = 0
    for part in parts:
        seconds = seconds * 60 + part
    result = seconds * 1000 + int(fraction.ljust(3, "0"))
    if result > 2**53 - 1:
        raise argparse.ArgumentTypeError("Timestamp exceeds LoopMe's supported range.")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video_id")
    parser.add_argument("name")
    parser.add_argument("start", type=milliseconds)
    parser.add_argument("end", type=milliseconds)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", args.video_id):
        parser.error("Expected an 11-character YouTube video ID.")
    if not args.name.strip() or args.end - args.start < 200:
        parser.error("Supply a loop name and an end at least 200 milliseconds after the start.")

    identity = json.dumps([args.video_id, args.name, args.start, args.end], ensure_ascii=False)
    item_id = uuid.uuid5(uuid.NAMESPACE_URL, "loopme:" + identity)
    record = [item_id.bytes, args.start, args.end - args.start, args.name]
    state = {"i": 0, "p": args.start, "w": [args.start, args.end, 1]}
    epoch = int(datetime.now(timezone.utc).timestamp() * 1000)
    packed = msgpack.packb([epoch, [args.video_id, [record], state]], use_bin_type=True)
    payload = base64.urlsafe_b64encode(packed).rstrip(b"=").decode("ascii")
    url = "https://tamirgal.github.io/loopme/#s1" + payload
    if len(url) > 8000:
        parser.error("Shorten the loop name to fit LoopMe's share link limit.")
    print(url)


if __name__ == "__main__":
    main()
