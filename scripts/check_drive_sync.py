"""Run the production Drive UI against intercepted Google endpoints in independent browser profiles."""
import hashlib
import json
import os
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
  window.lastGoogleRequest = [options.login_hint || null, request.prompt];
  options.callback({access_token:'synthetic',scope:options.scope,expires_in:3600})
}}}}}};"""


class Drive:
    def __init__(self):
        self.files = {}
        self.uploads = 0
        self.changes = []
        self.failure = None

    def handle(self, route):
        req = route.request
        url = urlsplit(req.url)
        query = parse_qs(url.query)
        headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
                   "access-control-allow-methods": "GET,POST,OPTIONS"}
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
            return respond({"changes": self.changes[since:], "newStartPageToken": str(len(self.changes))})
        if url.path.endswith("/about"):
            return respond({"user": {"permissionId": "mock-musician", "emailAddress": "player@example.test"}})
        if url.path.endswith("/generateIds"):
            return respond({"ids": [str(uuid4())]})
        if req.method == "GET" and query.get("alt") == ["media"]:
            return respond(self.files[url.path.split("/")[-1]]["body"])
        if req.method == "GET" and url.path.endswith("/files"):
            kind = "edits" if "value='edits'" in query["q"][0] else "folder"
            return respond({"files": [f["metadata"] for f in self.files.values()
                                      if f["metadata"]["appProperties"]["kind"] == kind]})
        if req.method == "POST" and "upload" in url.path:
            raw = ("Content-Type: "+req.headers["content-type"]+"\r\n\r\n").encode()+req.post_data_buffer
            metadata, content = list(BytesParser(policy=policy.default).parsebytes(raw).iter_parts())
            meta = json.loads(metadata.get_payload(decode=True))
            payload = content.get_payload(decode=True)
            if meta["id"] in self.files:
                return respond({}, 409)
            meta.update(size=str(len(payload)), md5Checksum=hashlib.md5(payload).hexdigest())
            self.files[meta["id"]] = {"metadata": meta, "body": json.loads(payload)}
            self.changes.append({"fileId": meta["id"], "file": {**meta, "ownedByMe": True}})
            self.uploads += 1
            return respond(meta)
        if req.method == "POST" and url.path.endswith("/files"):
            meta = req.post_data_json
            meta["id"] = str(uuid4())
            self.files[meta["id"]] = {"metadata": meta}
            return respond(meta)
        raise AssertionError((req.method, req.url))


def settings(page):
    if not page.get_by_role("dialog", name="Google Drive sync").is_visible():
        page.get_by_role("button", name="Google Drive settings", exact=False).click()


def close_settings(page):
    page.get_by_role("button", name="Close sync settings").click()


def connect(page, reconnect=False, conflict=False):
    if reconnect:
        settings(page)
    else:
        page.get_by_role("button", name="Google Drive sync settings", exact=True).click()
    page.get_by_role("button", name="Reconnect Google Drive" if reconnect else "Connect Google Drive").click()
    assert page.evaluate("window.lastGoogleRequest") == (
        ["player@example.test", ""] if reconnect else [None, "select_account"])
    if not reconnect:
        page.get_by_role("button", name="Connect library").click()
    status = "Review edits" if conflict else "Synced with Google Drive"
    expect(page.get_by_role("dialog").get_by_text(status, exact=True)).to_be_visible()
    close_settings(page)


def run(browser, url):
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
        return page
    try:
        laptop = client(1280)
        laptop.goto(url+"#/video/aaaaaaaaaaa?sim=1")
        laptop.get_by_test_id("save-loop").click()
        expect(laptop.get_by_test_id("loop-row")).to_have_count(1)
        expect(laptop.locator(".drive-indicator")).to_have_count(0)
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
        connect(laptop)
        assert mock.uploads == 1
        phone = client(390)
        connect(phone)
        phone.goto(url+"#/library")
        expect(phone.locator("[data-row]")).to_have_count(1)
        settings(phone)
        check_dropdown(phone, phone.locator(".drive-indicator"))
        phone.mouse.click(2, 2)
        expect(phone.get_by_role("dialog")).to_have_count(0)
        settings(phone)
        phone.get_by_role("button", name="Disconnect Google Drive on this device").click()
        close_settings(phone)
        expect(phone.get_by_role("button",name="Sync off · Google Drive settings")).to_be_visible()
        phone.reload()
        expect(phone.get_by_role("button",name="Sync off · Google Drive settings")).to_be_visible()
        expect(phone.get_by_role("button", name="Sync off · Google Drive settings")).to_be_in_viewport()
        laptop.goto(url+"#/video/bbbbbbbbbbb?sim=1")
        laptop.get_by_test_id("save-loop").click()
        expect(laptop.get_by_test_id("loop-row")).to_have_count(1)
        # A normal library edit triggers an upload without clicking Sync now.
        for _ in range(100):
            if mock.uploads >= 2:
                break
            laptop.wait_for_timeout(100)
        assert mock.uploads >= 2, "Automatic upload did not run"
        expect(laptop.locator(".drive-indicator")).to_have_text("Synced")
        expect(phone.locator("[data-row]")).to_have_count(1)
        connect(phone, reconnect=True)
        expect(phone.locator("[data-row]")).to_have_count(2)
        phone.reload()
        expect(phone.get_by_role("button",name="Sync paused · Google Drive settings")).to_be_visible()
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
            if page.viewport_size["width"] <= 640:
                row.get_by_role("button", name="Rename", exact=False).click()
                row.get_by_role("button", name="Edit details").click()
            else:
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
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        dest = Path(tmp)/"loopme"
        subprocess.run(["npm","run","build","--","--outDir",str(dest)], cwd=ROOT, check=True,
                       env={**os.environ,"VITE_GOOGLE_CLIENT_ID":"mock.apps.googleusercontent.com"})
        with ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=tmp)) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            browser = p.chromium.launch(channel=os.getenv("BROWSER_CHANNEL"))
            try:
                run(browser,f"http://127.0.0.1:{server.server_port}/loopme/")
                print("Passed two isolated browser clients, Google API mock, reconnect, disconnect and reload.")
            finally:
                browser.close()
                server.shutdown()
