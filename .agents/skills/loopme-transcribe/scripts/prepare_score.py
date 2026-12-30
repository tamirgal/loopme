#!/usr/bin/env python3
"""Prepare a versioned score update from a LoopMe context and events/changes."""
import argparse
import base64
import zlib
import hashlib
import json
from pathlib import Path
from uuid import UUID


def fingerprint(events):
    ordered = sorted(events, key=lambda event: (event["at"], -1 if event["midi"] is None else event["midi"], event["id"]))
    data = json.dumps(ordered, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def prepare(context, operation, contents):
    if context["format"] != "LoopMeScoreContext" or context["version"] != 1:
        raise ValueError("Unsupported score context")
    if fingerprint(context["events"]) != context["scoreRevision"]:
        raise ValueError("Context revision does not match events")
    if not isinstance(contents, list):
        raise ValueError("Expected a JSON array")
    records = {event["id"]: event for event in context["events"]}
    if operation == "replace":
        records = {event["id"]: event for event in contents}
        if len(records) != len(contents):
            raise ValueError("Duplicate event ID")
    else:
        touched = set()
        for change in contents:
            action = change["action"]
            event_id = change["event"]["id"] if action == "add" else change["id"]
            if event_id in touched:
                raise ValueError("Multiple changes for one event")
            touched.add(event_id)
            if action == "add":
                if event_id in records:
                    raise ValueError("Event already exists")
                records[event_id] = change["event"]
            elif action == "remove":
                del records[event_id]
            elif action == "edit":
                event = dict(records[event_id], **change["fields"])
                for field in change.get("unset", []):
                    event.pop(field, None)
                if event["id"] != event_id:
                    raise ValueError("Cannot modify an event ID")
                records[event_id] = event
            else:
                raise ValueError("Unknown patch action")
    for event in records.values():
        UUID(event["id"])
        if not isinstance(event["at"], int) or not context["startMs"] <= event["at"] <= context["endMs"]:
            raise ValueError("Event falls outside the loop")
        if event["release"] is not None and not event["at"] < event["release"] <= context["endMs"]:
            raise ValueError("Invalid release")
    return {
        "format": "LoopMeScoreUpdate", "version": 1,
        **{key: context[key] for key in ("videoId", "loopId", "startMs", "endMs")},
        "expectedRevision": context["scoreRevision"],
        "resultRevision": fingerprint(list(records.values())),
        "operation": operation,
        "events" if operation == "replace" else "changes": contents,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("context", type=Path)
    parser.add_argument("operation", choices=["replace", "patch"])
    parser.add_argument("contents", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--link", help="Deployment base URL to print a small score import link")
    args = parser.parse_args()
    update = prepare(json.loads(args.context.read_text()), args.operation, json.loads(args.contents.read_text()))
    args.output.write_text(json.dumps(update, indent=2, ensure_ascii=False) + "\n")
    if args.link:
        raw = json.dumps(update, ensure_ascii=False, separators=(",", ":")).encode()
        compressor = zlib.compressobj(wbits=-15)
        compressed = compressor.compress(raw) + compressor.flush()
        kind, payload = ("z", compressed) if len(compressed) < len(raw) else ("s", raw)
        encoded = base64.urlsafe_b64encode(payload).decode().rstrip("=")
        link = args.link.rstrip("/") + "/#/score-import/" + kind + encoded
        if len(raw) > 256 * 1024 or len(link) > 8000:
            print("Update too large for a link. Import the JSON file.")
        else:
            print(link)


if __name__ == "__main__":
    main()
