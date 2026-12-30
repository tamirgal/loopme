"""Run the production Drive UI against intercepted Google endpoints in independent browser profiles."""
import argparse
import hashlib
import json
import os
import re
import runpy
import subprocess
import tempfile
import threading
from email import policy
from email.parser import BytesParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SCOPE = "https://www.googleapis.com/auth/drive.file"
GIS = """window.google={accounts:{oauth2:{initTokenClient(options){return {requestAccessToken(request){
  window.googleAttempts = (window.googleAttempts || 0) + 1;
  window.lastGoogleRequest = [options.login_hint || null, request.prompt];
  if (request.prompt === 'none' && window.blockStartup) {
    options.error_callback({type:'popup_failed_to_open'});
    return;
  }
  options.callback({access_token:'synthetic',scope:options.scope,expires_in:3600})
}}}}}};"""


class Drive:
    def __init__(self):
        self.files = {}
        self.uploads = 0
        self.changes = []
        self.failure = None
        self.delay_feed = False
        self.direct_edit_checks = 0

    def handle(self, route):
        req = route.request
        url = urlsplit(req.url)
        query = parse_qs(url.query)
        headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
                   "access-control-allow-methods": "GET,POST,PATCH,OPTIONS", "access-control-expose-headers":"ETag"}
        def respond(value, status=200):
            route.fulfill(status=status, headers=headers, content_type="application/json", body=json.dumps(value))

        if req.method == "OPTIONS":
            return respond({})
        assert req.headers.get("authorization") == "Bearer synthetic"
        if self.failure and url.path.endswith("/changes"):
            status, reason = self.failure
            self.failure = None
            return respond({"error": {"errors": [{"reason": reason}]}}, status)
        if url.path.endswith("/startPageToken"):
            return respond({"startPageToken": str(len(self.changes))})
        if url.path.endswith("/changes"):
            since = int(query["pageToken"][0])
            if self.delay_feed:
                return respond({"changes": [], "newStartPageToken": str(since)})
            return respond({"changes": self.changes[since:], "newStartPageToken": str(len(self.changes))})
        if url.path.endswith("/about"):
            return respond({"user": {"permissionId": "mock-musician", "emailAddress": "player@example.test"}})
        if url.path.endswith("/generateIds"):
            return respond({"ids": [str(uuid4())]})
        file = self.files.get(url.path.split("/")[-1])
        if file is not None:
            headers["etag"] = f'"{file["revision"]}"'
            if req.method == "GET" and query.get("alt") == ["media"]:
                return route.fulfill(status=200, headers=headers, content_type="application/json", body=file["raw"])
            if req.method == "GET":
                if self.delay_feed and "md5Checksum" in query.get("fields", [""])[0]:
                    self.direct_edit_checks += 1
                return respond(file["metadata"])
            if req.method == "PATCH":
                if "if-match" in req.headers and req.headers["if-match"] != headers["etag"]:
                    return respond({}, 412)
                meta = file["metadata"]
                if "upload" in url.path:
                    payload = req.post_data_buffer
                    if query.get("uploadType") == ["multipart"]:
                        raw = ("Content-Type: " + req.headers["content-type"] + "\r\n\r\n").encode() + payload
                        metadata, content = list(BytesParser(policy=policy.default).parsebytes(raw).iter_parts())
                        patch = json.loads(metadata.get_payload(decode=True))
                        meta["appProperties"].update(patch.pop("appProperties", {}))
                        meta.update(patch)
                        payload = content.get_payload(decode=True)
                    file.update(raw=payload, body=json.loads(payload))
                    meta.update(size=str(len(payload)), md5Checksum=hashlib.md5(payload).hexdigest())
                else:
                    patch = req.post_data_json
                    meta["appProperties"].update(patch.pop("appProperties", {}))
                    meta.update(patch)
                file["revision"] += 1
                self.changes.append({"fileId": meta["id"], "file": json.loads(json.dumps(meta))})
                return respond(meta)
        if req.method == "GET" and url.path.endswith("/files"):
            kinds = re.findall(r"key='kind' and value='([^']+)'", query["q"][0])
            return respond({"files": [f["metadata"] for f in self.files.values()
                                      if f["metadata"]["appProperties"]["kind"] in kinds]})
        if req.method == "POST" and "upload" in url.path:
            raw = ("Content-Type: "+req.headers["content-type"]+"\r\n\r\n").encode()+req.post_data_buffer
            metadata, content = list(BytesParser(policy=policy.default).parsebytes(raw).iter_parts())
            meta = json.loads(metadata.get_payload(decode=True))
            payload = content.get_payload(decode=True)
            if meta["id"] in self.files:
                return respond({}, 409)
            meta.update(size=str(len(payload)), md5Checksum=hashlib.md5(payload).hexdigest(), ownedByMe=True)
            self.files[meta["id"]] = {"metadata": meta, "body": json.loads(payload), "raw":payload, "revision":1}
            self.changes.append({"fileId": meta["id"], "file": {**meta, "ownedByMe": True}})
            self.uploads += 1
            return respond(meta)
        if req.method == "POST" and url.path.endswith("/files"):
            meta = req.post_data_json
            meta["id"] = str(uuid4())
            meta["ownedByMe"] = True
            self.files[meta["id"]] = {"metadata": meta, "revision":1}
            return respond(meta)
        raise AssertionError((req.method, req.url))


def settings(page):
    if not page.get_by_role("dialog", name="Google Drive sync").is_visible():
        page.get_by_role("button", name="Google Drive settings", exact=False).click()


def close_settings(page):
    page.get_by_role("button", name="Close sync settings").click()


def connect(page, reconnect=False, conflict=False, check_download=False):
    if reconnect:
        settings(page)
    else:
        page.get_by_role("button", name="Google Drive sync settings", exact=True).click()
    page.get_by_role("button", name="Reconnect Google Drive" if reconnect else "Connect Google Drive").click()
    assert page.evaluate("window.lastGoogleRequest") == (
        ["player@example.test", ""] if reconnect else [None, "select_account"])
    if check_download:
        page.evaluate("""() => {
            const fetch = window.fetch.bind(window);
            window.fetch = async (url, init) => {
                if (String(url).includes('alt=media')) {
                    window.fetch = fetch;
                    await new Promise(resolve => { window.resumeDownload = resolve; });
                }
                return fetch(url, init);
            };
        }""")
    if not reconnect:
        page.get_by_role("button", name="Connect library").click()
    if check_download:
        bar = page.get_by_role("progressbar", name="Downloading change files", exact=False)
        expect(bar).to_be_visible()
        expect(bar).to_have_attribute("value", "0")
        expect(bar).to_have_attribute("max", "1")
        expect(bar).to_be_in_viewport()
        page.evaluate("window.resumeDownload()")
    expect(page.locator(".drive-indicator")).to_have_text("Review edits" if conflict else "Synced", timeout=20000)
    # Importing the first library may remove the dialog's anchor and dismiss it on the next frame.
    page.mouse.click(2, 2)
    expect(page.get_by_role("dialog", name="Google Drive sync")).to_have_count(0)


def create_practice_list(page, url, name):
    page.goto(url+"#/lists")
    page.get_by_role("button",name="New list",exact=False).click()
    page.get_by_role("textbox",name="List name").fill(name)
    page.get_by_role("button",name="Create list").click()
    expect(page.get_by_role("heading",name=name,exact=True)).to_be_visible()


def add_cue(page, kind, text, start):
    page.get_by_role("button", name=f"Add {kind}", exact=True).click()
    page.get_by_label(kind.capitalize(), exact=True).fill(text)
    page.get_by_label("Cue start", exact=True).fill(start)
    page.get_by_role("button", name="Save cue", exact=True).click()


def cue_button(page, kind, text):
    return page.get_by_role("button", name=f"Edit {kind}: {text}", exact=True)


def import_score_note(page):
    score = page.get_by_role("region", name="Free-time score")
    score.get_by_role("button", name="Score JSON", exact=True).click()
    with page.expect_download() as download:
        score.get_by_role("button", name="Export score JSON").click()
    context = json.loads(download.value.path().read_text())
    event = dict(id=str(uuid4()), midi=60, at=context["startMs"], release=None, string=2, fret=5)
    helper = runpy.run_path(str(ROOT / ".agents/skills/loopme-transcribe/scripts/prepare_score.py"))["prepare"]
    update = helper(context, "patch", [dict(action="add", event=event)])
    score.get_by_role("button", name="Import score JSON").click()
    score.locator('input[type=file]').set_input_files(dict(name="update.json",mimeType="application/json",buffer=json.dumps(update).encode()))
    score.get_by_role("button", name="Apply update").click()
    expect(score.locator(".sc-tone")).to_have_count(1)
    score.get_by_role("button", name="Score JSON", exact=True).click()


def benchmark_catchup(mock, laptop, client, url):
    """Measure an already-authorized foreground phone, from network return to confirmed upload."""
    edit = next(f for f in mock.files.values() if f["metadata"]["appProperties"]["kind"] == "edits")
    key = next(w["key"] for w in edit["body"]["writes"] if json.loads(w["key"])[2] == "name")
    marker = edit["metadata"]["appProperties"]["loopme"]
    parent = edit["body"]["id"]

    def put(kind, body, **props):
        raw = json.dumps(body, separators=(",", ":")).encode()
        meta = {"id": str(uuid4()), "ownedByMe": True, "size": str(len(raw)),
                "mimeType": "application/json", "md5Checksum": hashlib.md5(raw).hexdigest(),
                "appProperties": {"loopme": marker, "kind": kind, **props}}
        mock.files[meta["id"]] = {"metadata": meta, "body": body, "raw": raw, "revision": 1}
        mock.changes.append({"fileId": meta["id"], "file": meta})

    def append(count):
        nonlocal parent
        for i in range(count):
            batch = str(uuid4())
            put("edits", {"format":"LoopMe Drive", "version":1, "id":batch, "writes":[
                {"key":key, "value":"Remote phrase " + str(i), "replaces":[parent]}]})
            parent = batch

    def checkpoint():
        coverage, registers = [], {}
        for entry in mock.files.values():
            meta, batch = entry["metadata"], entry.get("body", {})
            if meta["appProperties"]["kind"] != "edits":
                continue
            coverage.append([meta["id"], meta["md5Checksum"], batch["id"]])
            for write in batch["writes"]:
                values = registers.setdefault(write["key"], {})
                for replaced in write["replaces"]:
                    values.pop(replaced, None)
                values[batch["id"]] = write["value"]
        body = {"format":"LoopMe checkpoint","version":1,"account":"mock-musician",
                "coverage":coverage,"candidates":[[k,list(v.items())] for k,v in registers.items()]}
        raw = json.dumps(body,separators=(",", ":")).encode()
        put("checkpoint", body, count=str(len(coverage)), digest=hashlib.sha256(raw).hexdigest())

    append(75)
    checkpoint()
    phone = client(320)
    connect(phone)
    phone.context.set_offline(True)
    create_practice_list(phone, url, "Offline benchmark edit")
    append(412)
    checkpoint()
    append(2)
    phone.evaluate("""() => {
        const fetch = window.fetch.bind(window);
        window.metrics = {calls:0, reads:[], bytes:0, responseBytes:0};
        window.fetch = async (url, options) => {
            if (!String(url).includes('www.googleapis.com')) return fetch(url, options);
            const metrics = window.metrics;
            metrics.calls++;
            await new Promise(done => setTimeout(done, 1000));
            const response = await fetch(url, options);
            const size = (await response.clone().arrayBuffer()).byteLength;
            metrics.responseBytes += size;
            if (String(url).includes('alt=media')) {
                metrics.reads.push(new URL(url).pathname);
                metrics.bytes += size;
            }
            return response;
        };
        window.addEventListener('online', () => {window.startSync = performance.now()}, {once:true});
    }""")
    settings(phone)
    phone.context.set_offline(False)
    snapshot_bar = phone.get_by_role("progressbar", name="Downloading library snapshot")
    expect(snapshot_bar).to_be_in_viewport()
    box = snapshot_bar.bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= phone.viewport_size["width"]
    # Wait for a new completed sync, including the upload receipt.
    try:
        phone.wait_for_function("""window.metrics.reads.length >= 4 &&
            document.querySelector('.drive-indicator')?.textContent === 'Synced'""", timeout=15000)
    except Exception:
        print("Benchmark diagnostic", phone.evaluate("""({...window.metrics, online:navigator.onLine,
            start:window.startSync, status:document.querySelector('.drive-indicator')?.textContent,
            alert:document.querySelector('.drive-panel [role=alert]')?.textContent})"""), flush=True)
        raise
    metrics = phone.evaluate("({...window.metrics, elapsed:performance.now()-window.startSync})")
    assert len(set(metrics["reads"])) == len(metrics["reads"]) == 4, metrics
    assert metrics["elapsed"] < 10000, metrics
    print(f"Drive phone benchmark: {metrics['elapsed']/1000:.2f}s, {metrics['calls']} HTTP requests started, "
          f"{len(metrics['reads'])} content reads, {metrics['bytes']} content bytes, "
          f"{metrics['responseBytes']} total response body bytes.", flush=True)
    laptop.goto(url + "#/lists")
    settings(laptop)
    laptop.get_by_role("button", name="Sync now").click()
    expect(laptop.get_by_role("button",name="Offline benchmark edit")).to_be_visible(timeout=20000)


def run(browser, url, trial=False, benchmark=False):
    mock = Drive()
    contexts = []
    errors = []
    google_requests = []
    def client(width):
        ctx = browser.new_context(viewport={"width": width, "height": 840})
        contexts.append(ctx)
        ctx.route("https://accounts.google.com/gsi/client", lambda r: r.fulfill(content_type="application/javascript", body=GIS))
        ctx.route("https://www.googleapis.com/**", mock.handle)
        page = ctx.new_page()
        page.on("request", lambda request: google_requests.append(request.url) if urlsplit(request.url).hostname in ("accounts.google.com", "www.googleapis.com") else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        page.goto(url+"#/")
        page.get_by_role("checkbox", name="I agree").check()
        page.get_by_role("button", name="Agree and continue").click()
        return page
    try:
        laptop = client(1280)
        laptop.goto(url+"#/video/aaaaaaaaaaa?sim=1")
        if trial:
            laptop.locator(".pr-timing summary").click()
            for field, value in [("a-field", "1"), ("b-field", "5")]:
                laptop.get_by_test_id(field).fill(value)
                laptop.get_by_test_id(field).press("Enter")
        laptop.get_by_test_id("save-loop").click()
        if trial:
            laptop.get_by_role("button", name="Edit score", exact=True).click()
            key = laptop.get_by_label("Key signature", exact=True)
            key.select_option("G minor")
            expect(key).to_have_value("G minor")
            head = laptop.get_by_role("slider", name="Score playhead")
            head.press("Home")
            import_score_note(laptop)
            laptop.get_by_role("region", name="Free-time score").get_by_role(
                "button", name="C4 at 1000 milliseconds", exact=True).press("Enter")
            laptop.get_by_role("button", name="Add grace notes", exact=True).click()
            laptop.get_by_role("button", name="D4, string 3, fret 7", exact=True).click()
            laptop.get_by_role("button", name="Finish grace notes", exact=True).click()
            expect(laptop.get_by_text("Grace notes · D4", exact=True)).to_be_visible()
            laptop.evaluate("window.__practiceSim.adapter.seek(1500)")
            expect(head).to_have_value("1500")
            laptop.get_by_role("button", name="Barline at playhead", exact=True).click()
            head.press("End")
            laptop.get_by_role("button", name="Barline at playhead", exact=True).click()
            laptop.get_by_role("button", name=re.compile(r"^(Add|Customize) pickup$")).click()
            expect(laptop.get_by_text("Preview · Pickup", exact=True)).to_be_visible()
            laptop.get_by_role("region", name="Bars").get_by_role(
                "button", name=re.compile(r"^Select barline 1 at")).click()
            laptop.get_by_label("Beat 2 subdivision").select_option(label="Sextuplet")
            expect(laptop.get_by_label("Beat 2 subdivision")).to_have_value("6")
            add_cue(laptop, "chord symbol", "G7♭9", "1.5")
            add_cue(laptop, "text cue", "Across the checkpoint", "1.625")
            expect(cue_button(laptop, "text cue", "Across the checkpoint")).to_be_visible()
        expect(laptop.get_by_test_id("loop-row")).to_have_count(1)
        expect(laptop.locator(".drive-indicator")).to_have_text("Sync off")
        expect(laptop.locator(".drive-indicator svg mask")).to_have_count(1)
        laptop.goto(url+"#/")
        assert not google_requests, google_requests
        entry = laptop.get_by_role("button", name="Google Drive sync settings")
        entry.click()
        def check_dropdown(page, trigger):
            panel = page.get_by_role("dialog", name="Google Drive sync")
            expect(trigger).to_have_attribute("aria-expanded", "true")
            assert not panel.evaluate("el => el.matches(':modal')")
            box, button = panel.bounding_box(), trigger.bounding_box()
            assert box["x"] >= 0 and box["x"] + box["width"] <= page.viewport_size["width"]
            assert min(abs(box["y"] - button["y"] - button["height"] - 6),
                       abs(button["y"] - box["y"] - box["height"] - 6)) < 2
        check_dropdown(laptop, entry)
        laptop.keyboard.press("Escape")
        expect(laptop.get_by_role("dialog")).to_have_count(0)
        expect(entry).to_be_focused()
        mock.delay_feed = not trial and not benchmark
        connect(laptop)
        if mock.delay_feed:
            assert mock.direct_edit_checks > 0
            mock.delay_feed = False
        assert mock.uploads == (2 if trial else 1)
        if benchmark:
            benchmark_catchup(mock, laptop, client, url)
            assert not errors, errors
            return
        phone = client(390)
        connect(phone, check_download=not trial)
        if trial:
            # The first client seeded a v1 library. The second migrates its verified
            # contents. The first must explicitly approve rejoining the new format.
            root = next(f for f in mock.files.values() if f["metadata"]["appProperties"]["kind"]=="edits" and "legacy" in f["body"])
            assert len(root["body"]["legacy"]) == 2
            phone.goto(url+"#/library")
            expect(phone.locator("[data-row]")).to_have_count(1)
            settings(laptop)
            laptop.get_by_role("button",name="Sync now").click()
            laptop.get_by_role("button",name="Review local changes", exact=True).last.click()
            laptop.get_by_role("button",name="Use Drive library on this device").click()
            laptop.get_by_role("button",name="Replace this device",exact=True).click()
            expect(laptop.locator(".drive-indicator")).to_have_text("Synced")
            expect(laptop.locator("[data-row]")).to_have_count(1)
            laptop.goto(url+"#/video/bbbbbbbbbbb?sim=1")
            laptop.get_by_test_id("save-loop").click()
            laptop.wait_for_function("document.querySelector('.drive-indicator')?.textContent==='Synced'")
            expect(phone.locator("[data-row]")).to_have_count(2,timeout=35000)
            assert len(root["body"]["tail"]) >= 2
            phone_ctx = phone.context
            phone.close()
            create_practice_list(laptop,url,"Checkpoint practice list")
            for _ in range(3):
                settings(laptop)
                laptop.get_by_role("button",name="Sync now").click()
                expect(laptop.locator(".drive-indicator")).to_have_text("Synced")
                if root["body"]["generation"] == 1:
                    break
                laptop.wait_for_timeout(250)
            assert root["body"]["generation"] == 1 and len(root["body"]["base"]) == 2
            assert root["body"]["tail"] == []
            phone = phone_ctx.new_page()
            phone.goto(url+"#/library")
            settings(phone)
            phone.get_by_role("button",name="Reconnect Google Drive").click()
            phone.get_by_role("button",name="Review local changes").click()
            expect(phone.get_by_role("heading",name="Review this device before syncing")).to_be_visible()
            phone.get_by_role("link",name="Stay paused").click()
            expect(phone.locator("[data-row]")).to_have_count(2)
            settings(phone)
            phone.get_by_role("button",name="Review local changes").click()
            phone.get_by_role("button",name="Use Drive library on this device").click()
            phone.get_by_role("button",name="Replace this device",exact=True).click()
            expect(phone.locator(".drive-indicator")).to_have_text("Synced")
            phone.goto(url+"#/lists")
            expect(phone.get_by_role("button",name="Checkpoint practice list",exact=False)).to_be_visible()
            phone.goto(url+"#/video/aaaaaaaaaaa?sim=1")
            phone.get_by_test_id("loop-row").locator(".pr-loop-row").click()
            phone.get_by_role("button", name="Edit score", exact=True).click()
            expect(cue_button(phone, "chord symbol", "G7♭9")).to_be_visible()
            expect(cue_button(phone, "text cue", "Across the checkpoint")).to_be_visible()
            expect(phone.get_by_label("Key signature", exact=True)).to_have_value("G minor")
            expect(phone.get_by_role("group", name="Barlines")).to_be_visible()
            phone.get_by_role("button", name=re.compile("^Seek to pickup at")).click()
            expect(phone.get_by_text("Preview · Pickup", exact=True)).to_be_visible()
            phone.get_by_role("region", name="Free-time score").get_by_role(
                "button", name="C4 at 1000 milliseconds", exact=True).press("Enter")
            expect(phone.get_by_text("Grace notes · D4", exact=True)).to_be_visible()
            phone.get_by_role("region", name="Bars").get_by_role(
                "button", name=re.compile(r"^Select barline 1 at")).click()
            expect(phone.get_by_label("Beat 2 subdivision")).to_have_value("6")
            preview = phone.get_by_role("group", name="Bar preview", exact=True)
            preview.get_by_role("button", name=re.compile(r"^C4, .*tied$")).first.press("Enter")
            preview.get_by_text("Beat and length", exact=True).click()
            preview.get_by_role("combobox", name="Length of C4 1", exact=True).select_option(label="1/2 beat")
            preview.get_by_role("button", name="Apply timing", exact=True).click()
            expect(preview.get_by_role("button", name="C4, eighth, tied", exact=True)).to_be_visible()
            laptop.goto(url+"#/video/aaaaaaaaaaa?sim=1")
            laptop.get_by_test_id("loop-row").locator(".pr-loop-row").click()
            laptop.get_by_role("button", name="Edit score", exact=True).click()
            laptop.get_by_role("region", name="Bars").get_by_role(
                "button", name=re.compile(r"^Select barline 1 at")).click()
            remote_preview = laptop.get_by_role("group", name="Bar preview", exact=True)
            expect(remote_preview.get_by_role("button", name="C4, eighth, tied", exact=True)).to_be_visible(timeout=35000)
            expect(laptop.locator('.sc-tone[aria-label="C4 at 1000 milliseconds"]')).to_have_count(1)
            for client in (laptop, phone):
                client.goto(url + "#/library?score=1&sim=1")
                expect(client.get_by_role("button", name="Has score", exact=True)).to_have_attribute("aria-pressed", "true")
                expect(client.get_by_test_id("lib-row")).to_have_count(1)
                expect(client.get_by_test_id("lib-row").locator(".pr-lrow-score")).to_be_visible()
            assert not errors, errors
            return
        phone.goto(url+"#/library")
        expect(phone.locator("[data-row]")).to_have_count(1)
        settings(phone)
        phone.set_viewport_size({**phone.viewport_size, "width": 320})
        check_dropdown(phone, phone.locator(".drive-indicator"))
        phone.set_viewport_size({**phone.viewport_size, "width": 390})
        # A suspended tab may keep the sync lock. The foreground tab must remain usable.
        phone.evaluate("""async () => {
            const key = Object.keys(localStorage).find(k => k.endsWith(':drive-event'));
            await new Promise(held => navigator.locks.request(key, () => new Promise(release => {
                window.releaseSyncLock = release;
                held();
            })));
        }""")
        sync_now = phone.get_by_role("button", name="Sync now")
        sync_now.click()
        expect(phone.get_by_role("alert")).to_contain_text("Another LoopMe tab")
        phone.evaluate("window.releaseSyncLock()")
        # Hold one Drive request until its deadline, then retry normally.
        phone.evaluate("""() => {
            const fetch = window.fetch.bind(window);
            const timeout = AbortSignal.timeout.bind(AbortSignal);
            AbortSignal.timeout = ms => timeout(Math.min(ms, 500));
            window.fetch = (url, init) => {
                if (!String(url).includes('googleapis.com/drive/')) return fetch(url, init);
                window.fetch = fetch;
                AbortSignal.timeout = timeout;
                return new Promise((_, reject) => init.signal.addEventListener(
                    'abort', () => reject(init.signal.reason), {once: true}));
            };
        }""")
        sync_now.click()
        checking = phone.get_by_role("progressbar", name="Checking Drive for changes")
        expect(checking).to_be_visible()
        assert checking.get_attribute("value") is None
        expect(phone.get_by_role("alert")).to_contain_text("too long to respond")
        expect(checking).to_have_count(0)
        sync_now.click()
        expect(phone.locator(".drive-indicator")).to_have_text("Synced")
        preference = phone.get_by_role("checkbox", name="Reconnect automatically on this device")
        expect(preference).not_to_be_checked()
        preference.click()
        expect(preference).to_be_checked()
        phone.wait_for_function("Object.entries(localStorage).some(([k,v]) => k.endsWith(':drive-event') && v.startsWith('settings:'))")
        phone.reload()
        expect(phone.locator(".drive-indicator")).to_have_text("Synced")
        assert phone.evaluate("window.lastGoogleRequest") == ["player@example.test", "none"]
        # Let the token expire while offline, then resume the same document with a queued edit.
        phone.context.set_offline(True)
        phone.evaluate("""() => {
            const now = Date.now.bind(Date);
            window.idleMs = 3601000;
            Date.now = () => now() + window.idleMs;
            window.blockStartup = true;
        }""")
        create_practice_list(phone, url, "Saved while idle")
        laptop.goto(url + "#/lists")
        phone.context.set_offline(False)
        expect(phone.get_by_text("Drive couldn’t reconnect automatically.", exact=True)).to_be_visible()
        assert phone.evaluate("window.googleAttempts") == 2
        phone.evaluate("""() => {
            window.blockStartup = false;
            window.dispatchEvent(new Event('focus'));
            window.dispatchEvent(new Event('pageshow'));
        }""")
        phone.wait_for_timeout(150)
        assert phone.evaluate("window.googleAttempts") == 2
        phone.evaluate("window.idleMs += 61000")
        expect(phone.locator(".drive-indicator")).to_have_text("Synced", timeout=25000)
        assert phone.evaluate("window.googleAttempts") == 3
        expect(laptop.get_by_role("button", name="Saved while idle")).to_be_visible(timeout=35000)
        # Drive can also reject a token before its local expiration. Renew on ordinary navigation.
        phone.route("**/drive/v3/changes?*", lambda r: r.fulfill(
            status=401, json={"error": {"message": "Expired token"}}), times=1)
        phone.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(phone.locator(".drive-indicator")).to_have_text("Sync paused")
        phone.get_by_role("link", name="Loop library", exact=True).click()
        expect(phone.locator(".drive-indicator")).to_have_text("Synced")
        assert phone.evaluate("window.googleAttempts") == 4
        assert phone.evaluate("window.lastGoogleRequest") == ["player@example.test", "none"]
        phone.add_init_script("window.blockStartup = true")
        phone.reload()
        phone.wait_for_function("window.lastGoogleRequest?.[1] === 'none'")
        expect(phone.get_by_role("dialog")).to_have_count(0)
        notice = phone.get_by_text("Drive couldn’t reconnect automatically.", exact=True)
        expect(notice).to_be_in_viewport()
        attempts = phone.evaluate("window.googleAttempts")
        phone.get_by_role("button", name="Open sync settings").click()
        assert phone.evaluate("window.googleAttempts") == attempts
        phone.get_by_role("button", name="Reconnect Google Drive").click()
        expect(phone.locator(".drive-indicator")).to_have_text("Synced")
        assert phone.evaluate("window.lastGoogleRequest") == ["player@example.test", ""]
        expect(notice).to_have_count(0)
        settings(phone)
        phone.mouse.click(2, 2)
        expect(phone.get_by_role("dialog")).to_have_count(0)
        settings(phone)
        phone.get_by_role("button", name="Disconnect Google Drive on this device").click()
        close_settings(phone)
        expect(phone.get_by_role("button",name="Sync off · Google Drive settings")).to_be_visible()
        phone.reload()
        expect(phone.get_by_role("button",name="Sync off · Google Drive settings")).to_be_visible()
        expect(phone.get_by_role("button", name="Sync off · Google Drive settings")).to_be_in_viewport()
        assert phone.evaluate("window.lastGoogleRequest") is None
        uploads_before_edit = mock.uploads
        laptop.goto(url+"#/video/bbbbbbbbbbb?sim=1")
        laptop.get_by_test_id("save-loop").click()
        expect(laptop.get_by_test_id("loop-row")).to_have_count(1)
        # A normal library edit triggers an upload without clicking Sync now.
        for _ in range(100):
            if mock.uploads > uploads_before_edit:
                break
            laptop.wait_for_timeout(100)
        assert mock.uploads > uploads_before_edit, "Automatic upload did not run"
        expect(laptop.locator(".drive-indicator svg mask")).to_have_count(0)
        expect(laptop.locator(".drive-indicator")).to_have_text("Synced")
        expect(phone.locator("[data-row]")).to_have_count(1)
        connect(phone, reconnect=True)
        expect(phone.locator("[data-row]")).to_have_count(2)
        phone.reload()
        expect(phone.get_by_role("button",name="Sync paused · Google Drive settings")).to_be_visible()
        expect(phone.locator(".drive-indicator svg mask")).to_have_count(1)
        settings(phone)
        expect(phone.get_by_role("button", name="Disconnect Google Drive on this device")).to_be_visible()
        close_settings(phone)
        expect(phone.locator("[data-row]")).to_have_count(2)
        # Edit the same note independently through each player's normal controls.
        def edit_note(page, text):
            page.goto(url+"#/video/aaaaaaaaaaa?sim=1")
            toggle = page.locator("button[aria-controls='pr-passages']")
            if toggle.is_visible() and toggle.get_attribute("aria-expanded") == "false":
                toggle.click()
            row = page.get_by_test_id("loop-row")
            expect(row).to_be_visible()
            row.get_by_role("button", name="More actions for").click()
            row.get_by_test_id("loop-edit-toggle").click()
            page.get_by_role("textbox", name="Notes for Bookmark 1").fill(text)
            page.get_by_test_id("loop-edit-toggle").click()
        edit_note(phone, "Use the slide")
        edit_note(laptop, "Use the hammer-on")
        settings(laptop)
        laptop.get_by_role("button", name="Sync now").click()
        expect(laptop.locator(".drive-indicator")).to_have_text("Synced")
        connect(phone, reconnect=True, conflict=True)
        settings(phone)
        phone.get_by_role("button", name="Review changes (1)").click()
        phone.locator(".drive-row").click()
        expect(phone.get_by_text("Use the slide", exact=True)).to_be_visible()
        expect(phone.get_by_text("Use the hammer-on", exact=True)).to_be_visible()
        phone.get_by_role("button", name="Keep both passages").click()
        phone.get_by_role("button", name="Preview decisions (1)").click()
        phone.get_by_role("button", name="Apply 1 decision", exact=True).click()
        expect(phone.get_by_text("No changes left to review.", exact=True)).to_be_visible()
        # Foreground polling must also deliver incoming changes without a manual sync.
        expect(laptop.get_by_test_id("loop-row")).to_have_count(2, timeout=25000)
        mock.failure = (403, "storageQuotaExceeded")
        settings(laptop)
        laptop.get_by_role("button", name="Sync now").click()
        expect(laptop.get_by_role("alert").filter(has_text="Google Drive is full")).to_be_visible()
        expect(laptop.get_by_test_id("loop-row")).to_have_count(2)
        settings(laptop)
        laptop.get_by_role("button", name="Sync now").click()
        expect(laptop.locator(".drive-indicator")).to_have_text("Synced")
        phone.goto(url+"#/lists")
        create_practice_list(laptop,url,"Synced practice list")
        expect(phone.get_by_role("button",name="Synced practice list",exact=False)).to_be_visible(timeout=35000)
        assert any(f["metadata"]["appProperties"]["kind"] == "list-edits" for f in mock.files.values())
        laptop.get_by_role("button", name="Edit list").click()
        laptop.get_by_role("button", name="Rename list").click()
        laptop.get_by_label("List name").fill("Renamed practice list")
        laptop.get_by_role("button", name="Save name").click()
        remote_list = phone.get_by_role("button", name="Renamed practice list", exact=False)
        expect(remote_list).to_be_visible(timeout=35000)
        laptop.get_by_role("button", name="Delete list").click()
        laptop.get_by_role("dialog").get_by_role("button", name="Delete list").click()
        expect(remote_list).to_have_count(0, timeout=35000)
        # A bookmark starred in the player appears in the other client's Starred library.
        laptop.goto(url + "#/video/bbbbbbbbbbb?sim=1")
        laptop.get_by_test_id("save-loop").click()
        bookmark_star = laptop.get_by_role("button", name="Star bookmark")
        bookmark_star.click()
        phone.goto(url + "#/library?kind=starred")
        favorite = phone.get_by_role("button", name="Star bookmark")
        expect(favorite).to_have_attribute("aria-pressed", "true", timeout=35000)
        favorite.click()
        expect(favorite).to_have_count(0)
        expect(bookmark_star).to_have_attribute("aria-pressed", "false", timeout=35000)
        # Practice speeds travel with the list and its loop, including removal of an override.
        laptop.goto(url + "#/video/bbbbbbbbbbb?sim=1")
        laptop.locator(".pr-timing summary").click()
        for field, value in [("a-field", "1"), ("b-field", "5")]:
            control = laptop.get_by_test_id(field)
            control.fill(value)
            control.press("Enter")
        laptop.get_by_test_id("save-loop").click()
        laptop_star = laptop.get_by_role("button", name="Star loop", exact=False)
        laptop_star.click()
        phone.goto(url + "#/library?kind=starred")
        phone_star = phone.get_by_role("button", name="Star loop", exact=False)
        expect(phone_star).to_have_attribute("aria-pressed", "true", timeout=35000)
        phone_star.click()
        expect(phone_star).to_have_count(0)
        expect(laptop_star).to_have_attribute("aria-pressed", "false", timeout=35000)
        laptop.get_by_role("button", name="Edit score", exact=True).click()
        score = laptop.get_by_role("region", name="Free-time score")
        import_score_note(laptop)
        phone.goto(url + "#/video/bbbbbbbbbbb?sim=1")
        phone.get_by_test_id("loop-row").filter(has=phone.locator('[data-kind="loop"]')).locator(".pr-loop-row").click()
        show = phone.get_by_role("button", name="Show score", exact=True)
        expect(show).to_have_attribute("data-score-available", "true", timeout=35000)
        show.click()
        expect(phone.locator(".sc-printed-note")).to_have_count(1, timeout=35000)
        phone.get_by_role("button", name="Edit score", exact=True).click()
        phone.locator(".sc-tone").click()
        start = phone.get_by_role("textbox", name="Note start")
        start.fill("1.125")
        start.press("Enter")
        expect(laptop.locator(".sc-tone")).to_have_attribute("aria-label", "C4 at 1125 milliseconds", timeout=35000)
        phone.get_by_role("button", name="Piano", exact=True).click()
        phone.get_by_role("button", name="D4", exact=True).click()
        expect(laptop.locator(".sc-tone")).to_have_attribute("aria-label", "D4 at 1125 milliseconds", timeout=35000)
        phone.get_by_role("button", name="Undo", exact=True).click()
        expect(laptop.locator(".sc-tone")).to_have_attribute("aria-label", "C4 at 1125 milliseconds", timeout=35000)
        lit_key = phone.get_by_role("button", name="C4", exact=True)
        expect(lit_key).to_have_attribute("aria-pressed", "true")
        lit_key.click()
        remote_rest = laptop.locator(".sc-tone[data-rest]")
        expect(remote_rest).to_have_count(1, timeout=35000)
        phone.get_by_role("textbox", name="Length", exact=True).fill("0.4")
        phone.get_by_role("textbox", name="Length", exact=True).press("Enter")
        remote_rest.click()
        expect(laptop.get_by_role("textbox", name="Length", exact=True)).to_have_value("0:00.4", timeout=35000)
        phone.locator(".sc-tone[data-rest]").click()
        phone.get_by_role("button", name="F4", exact=True).click()
        remote_note = laptop.locator(".sc-tone")
        expect(remote_note).to_have_attribute("aria-label", "F4 at 1125 milliseconds", timeout=35000)
        phone.get_by_role("button", name="Make break").click()
        expect(remote_rest).to_have_attribute("aria-label", "Break at 1125 milliseconds", timeout=35000)
        expect(laptop.get_by_role("textbox", name="Length", exact=True)).to_have_value("0:00.4")
        phone.get_by_role("button", name="Forward 20 milliseconds").click()
        phone.get_by_role("button", name="C4", exact=True).click()
        phone.get_by_role("button", name="Select all", exact=True).click()
        selection = phone.get_by_role("group", name="Edit selected events")
        selection.get_by_role("button", name="+20 ms", exact=True).click()
        expect(remote_rest).to_have_attribute("aria-label", "Break at 1145 milliseconds", timeout=35000)
        expect(score.get_by_role("button", name="C4 at 1165 milliseconds", exact=True)).to_be_visible()
        selection.get_by_role("button", name="Delete selection").click()
        expect(laptop.locator(".sc-tone")).to_have_count(0, timeout=35000)
        phone.get_by_role("button", name="Undo", exact=True).click()
        expect(laptop.locator(".sc-tone")).to_have_count(2, timeout=35000)
        phone.get_by_role("button", name="Redo", exact=True).click()
        expect(laptop.locator(".sc-tone")).to_have_count(0, timeout=35000)
        laptop_key = laptop.get_by_label("Key signature", exact=True)
        phone_key = phone.get_by_label("Key signature", exact=True)
        laptop_key.select_option("E♭ major")
        expect(phone_key).to_have_value("E♭ major", timeout=35000)
        phone_key.select_option("D major")
        expect(laptop_key).to_have_value("D major", timeout=35000)
        phone_key.select_option("")
        expect(laptop_key).to_have_value("", timeout=35000)
        score_head = score.get_by_role("slider", name="Score playhead")
        score_head.press("Home")
        laptop.get_by_role("button", name="Barline at playhead", exact=True).click()
        score_head.press("End")
        laptop.get_by_role("button", name="Barline at playhead", exact=True).click()
        phone_bar = phone.get_by_role("button", name="Select barline 1 at 0:01.0", exact=True)
        expect(phone_bar).to_be_visible(timeout=35000)
        phone_bar.click()
        phone.get_by_label("Beat 2 subdivision", exact=True).select_option("3")
        phone.get_by_label("Beat 1 subdivision", exact=True).select_option("8")
        laptop.get_by_role("button", name="Select barline 1 at 0:01.0", exact=True).click()
        expect(laptop.get_by_label("Beat 2 subdivision", exact=True)).to_have_value("3", timeout=35000)
        expect(laptop.get_by_label("Beat 1 subdivision", exact=True)).to_have_value("8", timeout=35000)
        phone.get_by_role("button", name="Delete barline", exact=True).click()
        expect(laptop.get_by_role("button", name="Select barline 1 at 0:01.0", exact=True)).to_have_count(0, timeout=35000)
        # Chord and text cues at the same instant are independent edits across devices.
        add_cue(laptop, "chord symbol", "Dm7", "1.375")
        add_cue(phone, "text cue", "Let it ring", "1.375")
        remote_chord = cue_button(phone, "chord symbol", "Dm7")
        remote_text = cue_button(laptop, "text cue", "Let it ring")
        expect(remote_chord).to_be_visible(timeout=35000)
        expect(remote_text).to_be_visible(timeout=35000)
        remote_chord.click()
        phone.get_by_label("Chord symbol", exact=True).fill("D♭maj7/F")
        phone.get_by_label("Cue start", exact=True).fill("2.125")
        phone.get_by_role("button", name="Save cue", exact=True).click()
        revised = cue_button(laptop, "chord symbol", "D♭maj7/F")
        expect(revised).to_be_visible(timeout=35000)
        revised.click()
        assert laptop.get_by_label("Cue start", exact=True).input_value().endswith("2.125")
        laptop.get_by_role("button", name="Delete cue", exact=True).click()
        expect(cue_button(phone, "chord symbol", "D♭maj7/F")).to_have_count(0, timeout=35000)
        expect(cue_button(phone, "text cue", "Let it ring")).to_be_visible()
        phone.goto(url + "#/lists")
        laptop.get_by_role("button", name="Done editing").click()
        laptop.get_by_role("link", name="Practice all loops").click()
        laptop.get_by_role("button", name="Save to list").click()
        laptop.get_by_label("List name").fill("Speed study")
        laptop.get_by_role("button", name="Create list").click()
        laptop.get_by_role("link", name="My lists").click()
        for page in [laptop, phone]:
            page.get_by_role("button", name="Speed study").click(timeout=35000)
            page.get_by_role("button", name="Start practice").click()
        laptop.get_by_label("List speed", exact=True).select_option("0.75")
        laptop.get_by_label("This loop", exact=True).select_option("0.5")
        expect(phone.get_by_label("List speed", exact=True)).to_have_value("0.75", timeout=35000)
        expect(phone.get_by_label("This loop", exact=True)).to_have_value("0.5", timeout=35000)
        phone.get_by_label("This loop", exact=True).select_option("")
        expect(laptop.get_by_label("This loop", exact=True)).to_have_value("", timeout=35000)
        for page in [laptop, phone]:
            page.get_by_role("button", name="End practice").click()
        laptop.get_by_role("combobox", name=re.compile("^Advance rule for ")).first.select_option("skip")
        expect(phone.get_by_role("combobox", name=re.compile("^Advance rule for ")).first).to_have_value("skip", timeout=35000)
        # A foreground Home page follows practice on the other device, in both directions.
        for player, observer, video_id in [(phone, laptop, "bbbbbbbbbbb"), (laptop, phone, "aaaaaaaaaaa")]:
            observer.goto(url + "#/")
            player.goto(url + "#/video/" + video_id + "?sim=1")
            player.get_by_test_id("play").click()
            first = observer.get_by_test_id("shelf").locator("li a").first
            expect(first).to_have_attribute("href", re.compile(video_id), timeout=35000)
        mock.failure = (401, "authError")
        settings(laptop)
        laptop.get_by_role("button", name="Sync now").click()
        expect(laptop.get_by_role("button", name="Reconnect Google Drive")).to_be_visible()
        expect(laptop.get_by_role("dialog").get_by_text("Sync paused", exact=True)).to_be_visible()
        assert not errors, errors
    finally:
        for ctx in contexts:
            ctx.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--benchmark-only", action="store_true")
    parser.add_argument("--webkit", action="store_true", help="Use Playwright WebKit for the browser checks")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        dest = Path(tmp)/"loopme"
        subprocess.run(["npm","run","build","--","--outDir",str(dest)], cwd=ROOT, check=True,
                       env={**os.environ,"VITE_GOOGLE_CLIENT_ID":"mock.apps.googleusercontent.com","VITE_DRIVE_COMPACTION_TRIAL":"true","VITE_DRIVE_COMPACTION_INTERVAL":"4"})
        (Path(tmp)/"drive-compact-trial").symlink_to(dest,target_is_directory=True)
        with ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=tmp)) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            browser = p.webkit.launch() if args.webkit else p.chromium.launch(channel=os.getenv("BROWSER_CHANNEL"))
            try:
                run(browser,f"http://127.0.0.1:{server.server_port}/loopme/", benchmark=True)
                if not args.benchmark_only:
                    run(browser,f"http://127.0.0.1:{server.server_port}/loopme/")
                    run(browser,f"http://127.0.0.1:{server.server_port}/drive-compact-trial/",trial=True)
                    print("Passed legacy and compact sync with two isolated browser clients, Google API mock, reconnect, disconnect and reload.")
            finally:
                browser.close()
                server.shutdown()
