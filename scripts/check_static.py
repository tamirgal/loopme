"""Exercise dist on an ordinary static host with a fresh browser profile."""
import json
import os
import shutil
import tempfile
import threading
import zlib
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def check_full_list(page):
    listing = page.get_by_test_id("loops-list")
    assert listing.evaluate("""list => getComputedStyle(list).maxHeight === 'none'
        && list.scrollHeight <= list.clientHeight + 1"""), "Closed loop list is clipped"


def check_passage_menu(row):
    trigger = row.get_by_role("button", name="More actions for")
    trigger.click()
    menu = row.get_by_role("dialog")
    expect(menu).to_be_visible()
    button, panel = trigger.bounding_box(), menu.bounding_box()
    gap_below = panel["y"] - button["y"] - button["height"]
    gap_above = button["y"] - panel["y"] - panel["height"]
    assert min(abs(gap_below - 6), abs(gap_above - 6)) < 2
    assert panel["x"] <= button["x"] < panel["x"] + panel["width"]


def check_last_editor(page):
    check_full_list(page)
    row = page.get_by_test_id("loop-row").last
    toggle = row.get_by_test_id("loop-edit-toggle")
    check_passage_menu(row)
    toggle.click()
    editor = row.get_by_test_id("loop-editor")
    expect(editor).to_be_visible()
    assert editor.evaluate("""editor => {
        const list = editor.closest('.pr-loops').getBoundingClientRect();
        const form = editor.getBoundingClientRect();
        return form.top >= list.top && form.bottom <= list.bottom + 1;
    }"""), "Expanded editor is clipped by the loop list"
    field = row.get_by_test_id("tag-editor-input")
    tag = "swing" if page.viewport_size["width"] > 600 else "shuffle"
    field.fill(tag)
    row.get_by_role("option", name=f"Create tag “{tag}”").click()
    expect(row.get_by_test_id("tag-editor-chip").filter(has_text=tag)).to_be_visible()
    toggle.click()
    expect(editor).to_have_count(0)
    check_full_list(page)


def enable_youtube(page):
    page.get_by_role("checkbox", name="I agree").check()
    page.get_by_role("button", name="Agree and continue", exact=True).click()


def check_shelf_filters(browser, base):
    channel = "Strings & Keys"
    date = "2026-01-01T00:00:00Z"
    videos = [
        dict(videoId=id, title=title, channel=name, durationMs=0, lastPositionMs=0,
             speed=1, range=dict(startMs=None, endMs=None, enabled=False), lastLoopId=None,
             createdAt=date, updatedAt=date, lastOpenedAt=date)
        for id, title, name in [("aaaaaaaaaaa", "Picking", channel), ("bbbbbbbbbbb", "Chords", "Jazz Workshop"),
                                ("ccccccccccc", "Picking again", channel + " Live"), ("ddddddddddd", "Interview", channel)]
    ]
    videos[0]["artist"] = channel.lower()
    videos[1]["artist"] = channel
    item = dict(videoId="aaaaaaaaaaa", id="verse", name="Verse", notes="", startMs=1000,
                endMs=3500, createdAt=date, updatedAt=date)
    backup = dict(format="LoopMe", version=1, videos=videos, items=[item])
    with browser.new_context(viewport={"width": 390, "height": 844}) as context:
        page = context.new_page()
        page.goto(base + "#/")
        enable_youtube(page)
        page.locator('input[type=file]').set_input_files(dict(name="lessons.json",
            mimeType="application/json", buffer=json.dumps(backup).encode()))
        shelf = page.get_by_test_id("shelf")
        search = page.get_by_role("searchbox", name="Search saved videos")
        search.fill("PICK")
        expect(shelf.locator("li:visible")).to_have_count(2)
        shelf.get_by_role("link", name=channel.lower(), exact=True).click()
        expect(search).to_have_value("")
        expect(shelf.locator("li:visible")).to_have_count(3)
        expect(shelf.get_by_role("link", name="Resume Chords")).to_be_visible()
        shelf.locator("li").filter(has_text="Chords").get_by_role("link", name=channel, exact=True).click()
        expect(shelf.locator("li:visible")).to_have_count(3)
        page.reload()
        expect(shelf.locator("li:visible")).to_have_count(3)
        search.fill("unknown")
        expect(page.get_by_text("No saved videos match.")).to_be_visible()
        page.get_by_role("link", name="Clear credit filter").click()
        expect(search).to_have_value("unknown")
        page.go_back()
        expect(page.get_by_role("link", name="Clear credit filter")).to_be_visible()
        search.fill("")
        shelf.get_by_role("link", name=channel, exact=True).first.click()
        expect(shelf.locator("li:visible")).to_have_count(3)
        page.goto(base + "#/library?sim=1")
        page.get_by_test_id("lib-row").get_by_role("link", name=channel.lower(), exact=True).click()
        expect(shelf.locator("li:visible")).to_have_count(3)
        page.goto(base + "#/video/aaaaaaaaaaa?sim=1")
        page.locator(".pr-session-heading").get_by_role("link").filter(has_text="Simulation").click()
        expect(page.get_by_role("link", name="Clear credit filter")).to_be_visible()
        expect(shelf.get_by_role("link", name="Simulation")).to_have_count(1)


def check_mobile_library_sort(browser, base):
    date = "2026-01-01T00:00:00Z"
    video = dict(videoId="aaaaaaaaaaa", title="Practice session", channel="Practice",
                 durationMs=0, lastPositionMs=0, speed=1, lastLoopId=None,
                 range=dict(startMs=None, endMs=None, enabled=False),
                 createdAt=date, updatedAt=date, lastOpenedAt=date)
    verse = dict(videoId=video["videoId"], id="verse", name="Verse", notes="",
                 startMs=1000, endMs=3000, createdAt=date, updatedAt=date)
    later = "2026-01-02T00:00:00Z"
    chorus = dict(verse, id="chorus", name="Chorus", startMs=4000, endMs=6000,
                  createdAt=later, updatedAt=later)
    backup = dict(format="LoopMe", version=1, videos=[video], items=[verse, chorus])
    with browser.new_context(viewport={"width": 320, "height": 844}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        page.goto(base + "#/")
        enable_youtube(page)
        page.locator('input[type=file]').set_input_files(dict(name="practice.json",
            mimeType="application/json", buffer=json.dumps(backup).encode()))
        expect(page.get_by_test_id("shelf")).to_contain_text("Practice session")
        page.goto(base + "#/library?kind=loop&sim=1")
        rows = page.get_by_test_id("lib-row")
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text("Verse")
        newest = page.get_by_role("button", name="Newest", exact=True)
        expect(newest).to_be_in_viewport(ratio=1)
        assert newest.bounding_box()["height"] >= 44
        assert page.evaluate("document.documentElement.scrollWidth <= 320")
        newest.tap()
        expect(newest).to_have_attribute("aria-pressed", "true")
        expect(rows.first).to_contain_text("Chorus")


def check_pasted_video(browser, base):
    with browser.new_context(viewport={"width": 390, "height": 844}) as context:
        page = context.new_page()
        page.goto(base + "#/demo?sim=1")
        paste = """(element, text) => {
            const data = new DataTransfer();
            data.setData('text/plain', text);
            return element.dispatchEvent(new ClipboardEvent('paste',
                {clipboardData: data, bubbles: true, cancelable: true}));
        }"""
        body = page.locator("body")
        link = "https://youtu.be/aaaaaaaaaaa?t=0"
        assert body.evaluate(paste, "ordinary text")
        assert not body.evaluate(paste, link)
        enable_youtube(page)
        expect(page.get_by_test_id("play")).to_be_visible()
        assert page.url.endswith("#/video/aaaaaaaaaaa?t=0&sim=1")
        page.goto(base + "#/lists?sim=1")
        page.get_by_role("button", name="New video").click()
        dialog = page.get_by_role("dialog", name="New video")
        field = dialog.get_by_role("textbox")
        expect(field).to_be_focused()
        assert field.evaluate(paste, link)
        field.fill("https://www.youtube.com/shorts/bbbbbbbbbbb?t=12")
        field.press("Enter")
        expect(page.get_by_test_id("play")).to_be_visible()
        assert page.url.endswith("#/video/bbbbbbbbbbb?t=12&sim=1")
        page.get_by_role("link", name="Home", exact=True).click()
        expect(page.get_by_test_id("shelf").locator("li")).to_have_count(2)


def check_player_privacy(browser, base):
    with browser.new_context() as context:
        # Capture the host supplied to the real adapter entry points without contacting YouTube.
        context.route("https://www.youtube.com/iframe_api", lambda route: route.fulfill(
            content_type="application/javascript", body="""
              window.YT = { Player: class {
                constructor(mount, options) { mount.dataset.embedHost = options.host; }
                destroy() {}
                pauseVideo() {}
              }};
              window.onYouTubeIframeAPIReady();
            """))
        page = context.new_page()
        page.goto(base + "#/video/aaaaaaaaaaa")
        enable_youtube(page)
        embed = page.locator("[data-embed-host]")
        expect(embed).to_have_attribute("data-embed-host", "https://www.youtube.com")
        page.get_by_role("button", name="Privacy settings").click()
        option = page.get_by_role("checkbox", name="Use my YouTube account for playback")
        option.uncheck()
        page.get_by_role("button", name="Back to practice").click()
        expect(embed).to_have_attribute("data-embed-host", "https://www.youtube-nocookie.com")
        page.goto(base + "#/library")
        page.reload()
        expect(embed).to_have_attribute("data-embed-host", "https://www.youtube-nocookie.com")
        page.get_by_role("button", name="Privacy settings").click()
        option.check()
        page.get_by_role("button", name="Back to practice").click()
        expect(embed).to_have_attribute("data-embed-host", "https://www.youtube.com")

        page.goto(base + "#/video/aaaaaaaaaaa?sim=1")
        page.locator(".pr-timing summary").click()
        for field, value in [("a-field", "1"), ("b-field", "3")]:
            entry = page.get_by_test_id(field)
            entry.fill(value)
            entry.press("Enter")
        page.get_by_test_id("save-loop").click()
        page.get_by_role("button", name="Add to list", exact=True).click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_label("List name").fill("Player check")
        dialog.get_by_role("button", name="Create list").click()
        expect(dialog).to_have_count(0)
        page.get_by_role("link", name="Practice all loops").click()
        page.get_by_role("button", name="Start practice").click()
        expect(embed).to_have_attribute("data-embed-host", "https://www.youtube.com")
        page.get_by_role("button", name="End practice").click()
        page.get_by_role("link", name="My lists").click()
        page.get_by_role("button", name="Player check").click()
        for width in [320, 1280]:
            page.set_viewport_size({"width": width, "height": 844})
            for action in ["Edit queue", "Edit list"]:
                button = page.get_by_role("button", name=action, exact=True).bounding_box()
                assert button and 0 <= button["x"] and button["x"] + button["width"] <= width
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        rule = page.get_by_role("button", name="Advance rule for Loop 1")
        for mode, label in [("skip", "Skip"), ("manual", "Manual")]:
            rule.click()
            dialog.get_by_role("combobox").select_option(mode)
            dialog.get_by_role("button", name="Save", exact=True).click()
            expect(rule).to_have_text(label)
            if mode == "skip":
                expect(page.get_by_role("button", name="Start practice")).to_be_disabled()
                page.reload()
                expect(rule).to_have_text("Skip")
        page.get_by_role("button", name="Start practice").click()
        expect(embed).to_have_attribute("data-embed-host", "https://www.youtube.com")
        page.get_by_role("button", name="Edit queue").click()
        page.get_by_role("button", name="Remove Loop 1 from session").click()
        expect(page.locator(".routine-session")).to_have_count(0)
        expect(page.locator(".routine-queue li")).to_have_count(1)
        page.get_by_role("button", name="Edit queue").click()
        page.get_by_role("button", name="Remove Loop 1 from session").click()
        expect(page.get_by_role("button", name="Practice again")).to_be_disabled()
        page.get_by_role("button", name="Restore full queue").click()
        page.get_by_role("button", name="Practice again").click()
        page.get_by_role("button", name="Skip").click()
        page.reload()
        expect(page.locator(".routine-queue li")).to_have_count(1)


def check(browser, base, directory):
    context = browser.new_context(viewport={"width": 1366, "height": 900})
    page = context.new_page()
    errors, requests = [], []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("request", lambda req: requests.append(req.url))
    page.goto(base)
    expect(page.get_by_role("button", name="Desktop")).to_have_attribute("aria-pressed", "true")
    page.get_by_role("link", name="Open LoopMe").click()
    page.evaluate("""() => {
        const prefix = 'loopme:' + new URL('.', document.baseURI).pathname;
        localStorage.setItem(prefix + 'privacy-v1', 'youtube');
        localStorage.setItem(prefix + 'privacy-v2', JSON.stringify({allow:true, at:1}));
    }""")
    page.reload()
    agree = page.get_by_role("button", name="Agree and continue")
    checkbox = page.get_by_role("checkbox", name="I agree")
    expect(agree).to_be_disabled()
    checkbox.check()
    expect(agree).to_be_enabled()
    checkbox.uncheck()
    expect(agree).to_be_disabled()
    page.get_by_role("button", name="Back to demo").click()
    expect(page.get_by_role("link", name="Open LoopMe")).to_be_visible()
    for route in ["#/library", "#/video/aaaaaaaaaaa"]:
        page.goto(base + route)
        expect(page.get_by_role("heading", name="Before you practice")).to_be_visible()
        expect(page.get_by_role("button", name="Agree and continue")).to_be_disabled()
    assert all(urlsplit(url).netloc == urlsplit(base).netloc for url in requests), requests
    page.goto(base + "#/")
    enable_youtube(page)
    page.get_by_role("button", name="Privacy settings").click()
    page.get_by_role("button", name="Withdraw and leave LoopMe").click()
    page.get_by_role("link", name="Open LoopMe").click()
    enable_youtube(page)
    expect(page.get_by_test_id("shelf-empty")).to_be_visible()
    page.reload()
    expect(page.get_by_test_id("shelf-empty")).to_be_visible()
    for path in page.locator('link[rel="icon"],link[rel="stylesheet"],script[src]').evaluate_all(
        "els => els.map(el => el.href || el.src)"
    ):
        assert path.startswith(base) and page.request.get(path).ok, path

    video = base + "#/video/aaaaaaaaaaa?sim=1"
    page.goto(video)
    page.get_by_role("button", name="Tags and artist for this video").click()
    artist = page.get_by_test_id("artist-input")
    artist.fill("Cordy")
    artist.press("Enter")
    expect(page.get_by_test_id("player-artist")).to_contain_text("Cordy")
    compact = page.get_by_role("button", name="Compact video")
    page.get_by_test_id("video-host").evaluate("host => window.originalVideoHost = host")
    compact.click()
    expect(compact).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".pr-stage > .pr-video")).to_have_css("height", "200px")
    assert page.get_by_test_id("video-host").evaluate("host => host === window.originalVideoHost")
    mirror = page.get_by_role("button", name="Mirror video")
    expect(mirror).to_have_attribute("aria-pressed", "false")
    mirror.click()
    expect(page.get_by_test_id("video-host")).to_have_css("transform", "matrix(-1, 0, 0, 1, 0, 0)")
    page.reload()
    expect(mirror).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_test_id("player-artist")).to_contain_text("Cordy")
    expect(page.get_by_test_id("loop-row")).to_have_count(0)
    mirror.click()
    expect(page.get_by_test_id("video-host")).to_have_css("transform", "none")
    page.locator(".pr-timing summary").click()
    timeline = page.get_by_test_id("timeline")
    preview = timeline.locator(".pr-hover-time")
    position = page.get_by_test_id("pos-readout")
    before_hover = position.inner_text()
    for seconds in [240, 120]:
        if seconds == 120:
            page.get_by_test_id("zoom-in").click()
        timeline.scroll_into_view_if_needed()
        box = timeline.bounding_box()
        x = round(box["x"] + box["width"] / 2)
        page.mouse.move(x, round(box["y"] + box["height"] / 2))
        tenths = round((x - box["x"]) / box["width"] * seconds * 1000) // 100
        expect(preview).to_have_text(f"{tenths // 600}:{tenths // 10 % 60:02}.{tenths % 10}")
        expect(position).to_have_text(before_hover)
    page.get_by_test_id("zoom-full").click()
    expect(preview).to_have_count(0)
    for field, value in [("a-field", "12.345"), ("b-field", "17.891")]:
        inp = page.get_by_test_id(field)
        inp.fill(value)
        inp.press("Enter")
    page.get_by_test_id("save-loop").click()
    expect(page.get_by_test_id("status")).to_contain_text("Saved loop")
    rows = page.get_by_test_id("loop-row")
    expect(rows).to_have_count(1)
    name_button = rows.get_by_role("button", name="Loop 1", exact=True)
    name_button.click()
    expect(rows.get_by_label("Passage name", exact=True)).to_have_count(0)
    name_button.dblclick()
    inline_name = rows.get_by_label("Passage name", exact=True)
    expect(inline_name).to_be_focused()
    inline_name.fill("Discard this draft")
    inline_name.press("Escape")
    expect(name_button).to_be_focused()
    star = rows.get_by_role("button", name="Star loop", exact=False)
    star.click()
    expect(star).to_have_attribute("aria-pressed", "true")
    page.reload()
    expect(star).to_have_attribute("aria-pressed", "true")
    expect(rows).to_have_count(1)
    expect(page.get_by_test_id("loop-toggle")).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="Add to list", exact=True).click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("List name").fill("Warm-up")
    dialog.get_by_role("button", name="Create list").click()
    expect(dialog).to_have_count(0)
    assert page.url == video
    page.get_by_role("link", name="Practice all loops").click()
    expect(page.locator(".routine-queue li")).to_have_count(1)
    page.get_by_label("List speed", exact=True).select_option("0.75")
    page.get_by_label("Speed for Loop 1", exact=True).select_option("0.5")
    page.get_by_role("button", name="Start practice").click()
    expect(page.get_by_label("This loop", exact=True)).to_have_value("0.5")
    expect(compact).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".routine-play-area > .pr-video")).to_have_css("height", "200px")
    compact.click()
    expect(compact).to_have_attribute("aria-pressed", "false")
    expect(page.locator(".routine-session")).to_contain_text("Loop 1 of 1")
    page.get_by_role("button", name="End practice").click()
    page.get_by_role("button", name="Save to list").click()
    dialog.get_by_label("Destination").select_option(label="Warm-up")
    expect(dialog.get_by_role("button", name="Add to list")).to_be_disabled()
    dialog.get_by_label("Destination").select_option("")
    dialog.get_by_label("List name").fill("Video session")
    dialog.get_by_role("button", name="Create list").click()
    page.get_by_role("link", name="My lists").click()
    page.get_by_role("button", name="Video session").click()
    page.get_by_role("button", name="Start practice").click()
    expect(page.get_by_label("List speed", exact=True)).to_have_value("0.75")
    loop_speed = page.get_by_label("This loop", exact=True)
    expect(loop_speed).to_have_value("0.5")
    loop_speed.select_option("")
    expect(loop_speed).to_have_value("")
    page.get_by_role("button", name="End practice").click()
    page.get_by_role("button", name="Edit list").click()
    expect(page.get_by_role("link", name="Edit loop")).to_be_visible()
    page.get_by_role("button", name="Remove Loop 1 from list").click()
    expect(page.locator(".routine-queue li")).to_have_count(0)
    page.get_by_role("button", name="Delete list").click()
    dialog.get_by_role("button", name="Delete list").click()
    expect(page.get_by_role("heading", name="My lists")).to_be_visible()
    page.get_by_role("button", name="Warm-up").click()
    page.get_by_role("button", name="Edit list").click()
    page.get_by_role("button", name="Delete list").click()
    dialog.get_by_role("button", name="Delete list").click()
    expect(page.get_by_role("heading", name="My lists")).to_be_visible()
    page.goto(video)
    page.get_by_role("button", name="Tags and artist for this video").click()
    page.get_by_role("button", name="More actions for").click()
    page.get_by_test_id("loop-edit-toggle").click()
    page.get_by_role("textbox", name="Notes for Loop 1").fill("soft attack")
    for label, tag in [("Add a video tag", "rhythm"), ("Add a tag to Loop 1", "accent")]:
        field = page.get_by_label(label, exact=True)
        field.fill(tag)
        field.press("Enter")

    expect(page.get_by_test_id("tag-editor-chip")).to_contain_text("accent")
    page.get_by_test_id("loop-edit-toggle").click()
    page.goto(video + "&t=90")
    page.reload()
    expect(rows).to_have_count(1)
    expect(page.get_by_test_id("loop-toggle")).to_have_attribute("aria-pressed", "false")
    page.wait_for_function("window.__practiceSim?.adapter.getTimeMs() === 90000")
    page.get_by_test_id("play").click()
    page.wait_for_function("window.__practiceSim.adapter.getTimeMs() > 90250")
    page.get_by_test_id("play").click()
    linked = page.get_by_role("button", name="Save linked instant", exact=False)
    linked.click()
    linked.click()
    expect(rows).to_have_count(2)
    page.get_by_label("More save options").click()
    page.get_by_test_id("bookmark-here").click()
    expect(rows).to_have_count(3)
    page.goto(video + "&t=0")
    page.wait_for_function("window.__practiceSim?.adapter.getTimeMs() === 0")
    expect(rows).to_have_count(3)

    tagged = rows.filter(has=page.get_by_role("link", name="accent", exact=True))
    rows.last.locator(".pr-loop-row").click()
    strip = tagged.locator(".pr-loop-tags")
    strip.scroll_into_view_if_needed()
    bounds = strip.bounding_box()
    x, y = bounds["x"] + bounds["width"] - 5, bounds["y"] + bounds["height"] / 2
    page.mouse.move(x, y)
    assert page.evaluate("([x,y]) => getComputedStyle(document.elementFromPoint(x,y), '::before').cursor", [x,y]) == "default"
    page.mouse.click(x, y)
    expect(tagged.locator(".pr-loop-row")).to_have_attribute("aria-current", "true")
    tagged.get_by_role("link", name="accent", exact=True).click()
    expect(page.get_by_test_id("lib-row")).to_have_count(1)
    page.go_back()
    expect(rows).to_have_count(3)

    check_last_editor(page)
    context.grant_permissions(["clipboard-read", "clipboard-write"])
    page.evaluate("Object.defineProperty(navigator, 'share', {configurable: true, writable: true, value: undefined})")
    page.get_by_role("button", name="More actions for Loop 1", exact=True).click()
    page.get_by_role("button", name="Copy link to Loop 1", exact=True).click()
    expect(page.get_by_role("status").filter(has_text="Link copied")).to_be_visible()
    quick_url = page.evaluate("navigator.clipboard.readText()")
    expect(page.get_by_role("dialog", name="Share video")).to_have_count(0)
    expect(page.get_by_role("button", name="Select more passages with Loop 1")).to_have_count(0)
    page.get_by_role("button", name="Close passage actions").click()
    page.get_by_role("button", name="Share video", exact=True).click()
    sheet = page.get_by_role("dialog", name="Share video")
    boxes = sheet.get_by_role("checkbox")
    sheet.get_by_role("button", name="Clear all").click()
    boxes.first.check()
    expect(sheet.locator("input:checked")).to_have_count(1)

    def check_selection(count):
        sheet.get_by_role("button", name="Copy link", exact=True).click()
        expect(sheet.get_by_role("status")).to_have_text("Link copied")
        url = base + "#" + urlsplit(page.evaluate("navigator.clipboard.readText()")).fragment
        preview = context.new_page()
        preview.goto(url)
        expect(preview.get_by_text("Shared video", exact=True)).to_be_visible()
        expect(preview.get_by_test_id("loop-row")).to_have_count(count)
        if count == 1:
            expect(preview.get_by_role("heading", name="Loop 1", exact=True)).to_be_visible()
            expect(preview.get_by_text("soft attack", exact=True)).to_be_visible()
        preview.close()
        return url

    assert urlsplit(check_selection(1)).fragment == urlsplit(quick_url).fragment
    boxes.nth(1).check()
    check_selection(2)
    sheet.get_by_role("button", name="Select all").click()
    video_share = check_selection(3)
    sheet.get_by_role("button", name="Clear all").click()
    check_selection(0)
    sheet.get_by_role("button", name="Close sharing").click()
    page.get_by_role("button", name="Share video", exact=True).click()
    expect(sheet.locator("input:checked")).to_have_count(3)
    page.keyboard.press("Escape")
    expect(sheet).to_have_count(0)

    library = base + "#/library?q=Cordy&sim=1"
    page.goto(library)
    page.reload()
    expect(page.get_by_test_id("lib-search")).to_have_value("Cordy")
    expect(page.get_by_test_id("lib-row")).to_have_count(3)
    page.get_by_role("button", name="Select more passages with Loop 1", exact=True).click()
    expect(sheet.locator("input:checked")).to_have_count(1)
    url = check_selection(1)
    page.evaluate("""() => {
        navigator.clipboard.writeText = async () => { throw new Error('Permission denied'); };
        navigator.share = async data => { window.testSharedUrl = data.url; };
    }""")
    sheet.get_by_role("button", name="Copy link", exact=True).click()
    manual = sheet.get_by_label("Video share link")
    expect(manual).to_be_visible()
    assert urlsplit(manual.input_value()).fragment == urlsplit(url).fragment
    # Reopen to discover the simulated device share sheet.
    page.keyboard.press("Escape")
    page.get_by_role("button", name="Select more passages with Loop 1", exact=True).click()
    sheet.get_by_role("button", name="Share…", exact=True).click()
    assert urlsplit(page.evaluate("window.testSharedUrl")).fragment == urlsplit(url).fragment
    page.keyboard.press("Escape")
    page.evaluate("delete navigator.clipboard.writeText")
    page.evaluate("navigator.clipboard.writeText('clipboard sentinel')")
    page.evaluate("window.testSharedUrl = null")
    page.get_by_role("button", name="Copy link to Loop 1", exact=True).click()
    expect(page.get_by_role("status").filter(has_text="Link copied")).to_be_visible()
    assert urlsplit(page.evaluate("navigator.clipboard.readText()")).fragment == urlsplit(url).fragment
    assert page.evaluate("window.testSharedUrl") is None
    expect(sheet).to_have_count(0)
    page.get_by_role("link", name="LoopMe home").click()
    page.go_back()
    expect(page.get_by_test_id("lib-search")).to_have_value("Cordy")
    page.go_forward()
    expect(page.get_by_test_id("open-form")).to_be_visible()
    with page.expect_download() as download:
        page.get_by_role("button", name="Export file").click()
    file = directory / "backup.json"
    download.value.save_as(file)
    data = json.loads(file.read_text())
    loop, = [i for i in data["items"] if i["endMs"] is not None]
    assert (loop["startMs"],loop["endMs"],loop["notes"],loop["tags"]) == (12345,17891,"soft attack",["accent"])
    points = sorted(i["startMs"] for i in data["items"] if i["endMs"] is None)
    assert points[0] == 90000 and points[1] > 90250
    assert data["videos"][0]["tags"] == ["rhythm"]
    context.grant_permissions(["clipboard-read", "clipboard-write"])
    page.get_by_role("button", name="Copy library link").click()
    expect(page.get_by_role("status").filter(has_text="Link copied")).to_be_visible()
    link = page.evaluate("navigator.clipboard.readText()")
    assert link.startswith("https://tamirgal.github.io/loopme/#")
    shared = base + "#" + urlsplit(link).fragment
    packed_chars = len(urlsplit(link).fragment) - 2
    zipped_json = zlib.compress(json.dumps(data, separators=(",", ":")).encode(), 9)
    print(f"Three passages: {len(link)} URL characters; payload {packed_chars} vs {(len(zipped_json)*4+2)//3} for compressed JSON.")
    fresh = browser.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True)
    phone = fresh.new_page()
    phone.on("pageerror",lambda exc: errors.append(str(exc)))
    phone.on("request",lambda req: requests.append(req.url))
    phone.goto(base)
    expect(phone.get_by_role("button", name="Mobile")).to_have_attribute("aria-pressed", "true")
    phone.get_by_role("link", name="Open LoopMe").click()
    enable_youtube(phone)
    expect(phone.get_by_test_id("shelf-empty")).to_be_visible()
    phone.locator('input[type="file"]').set_input_files(file)
    expect(phone.get_by_text("Restored 1 videos and 3 items.")).to_be_visible()
    phone.goto(base + "#/library?q=Cordy+soft+rhythm+accent&sim=1")
    expect(phone.get_by_test_id("lib-row")).to_have_count(1)
    phone.goto(video)
    expect(phone.get_by_test_id("loop-row")).to_have_count(3)
    expect(phone.get_by_test_id("loops-panel")).to_be_visible()
    assert phone.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert phone.evaluate("document.documentElement.scrollWidth <= 390")
    phone.get_by_role("combobox", name="Playback speed").select_option("0.5")
    expect(phone.get_by_test_id("speed")).not_to_have_value("1")
    passages = phone.get_by_role("button", name="Loops and bookmarks", exact=False)
    expect(passages).to_have_attribute("aria-expanded", "true")
    expect(phone.get_by_label("Add a video tag", exact=True)).to_be_hidden()
    passages.click()
    expect(phone.get_by_test_id("loops-list")).to_be_hidden()
    passages.click()
    row = phone.get_by_test_id("loop-row").first
    title = row.locator(".pr-loop-title")
    field = row.get_by_role("textbox", name="Passage name")
    original = title.inner_text()
    title.scroll_into_view_if_needed()
    bounds = title.bounding_box()
    phone.touchscreen.tap(bounds["x"] + 4, bounds["y"] + bounds["height"] / 2)
    expect(row.locator(".pr-loop-row")).to_have_attribute("aria-current", "true")
    expect(field).to_have_count(0)

    def rename():
        row.get_by_role("button", name="More actions for").click()
        row.get_by_role("button", name="Rename", exact=True).click()
        expect(field).to_be_focused()

    rename()
    field.fill("Discard this draft")
    row.get_by_role("button", name="Cancel rename").click()
    expect(title).to_have_text(original)
    rename()
    field.fill("Mobile practice")
    row.get_by_role("button", name="Save name").click()
    expect(title).to_have_text("Mobile practice")
    phone.reload()
    expect(title).to_have_text("Mobile practice")
    rename()
    field.fill(original)
    field.press("Enter")
    loop = phone.get_by_test_id("loop-row").filter(has=phone.locator('[data-kind="loop"]')).first
    loop.get_by_role("button", name="Play loop").click()
    expect(phone.get_by_test_id("play")).to_have_attribute("aria-label", "Pause")
    loop.get_by_role("button", name="Pause loop").click()
    expect(phone.get_by_test_id("play")).to_have_attribute("aria-label", "Play")
    check_last_editor(phone)
    # A shared video opens directly, including when a different local version exists.
    phone.goto(video_share)
    expect(phone.get_by_test_id("loop-row")).to_have_count(3)
    expect(phone.get_by_test_id("loop-edit-toggle")).to_have_count(0)
    expect(phone.get_by_text("soft attack", exact=True)).to_be_visible()
    phone.get_by_role("button", name="Update my library").click()
    expect(phone.get_by_label("Version to save")).to_have_value("local")
    phone.get_by_test_id("loop-row").first.locator(".pr-loop-row").click()
    phone.get_by_role("link", name="LoopMe home").click()
    with phone.expect_download() as download:
        phone.get_by_role("button", name="Export file").click()
    before = json.loads(Path(download.value.path()).read_text())
    phone.goto(video_share)
    phone.get_by_test_id("loop-row").last.locator(".pr-loop-row").click()
    phone.get_by_role("link", name="LoopMe home").click()
    with phone.expect_download() as download:
        phone.get_by_role("button", name="Export file").click()
    assert json.loads(Path(download.value.path()).read_text()) == before

    visitor = browser.new_context()
    guest = visitor.new_page()
    guest.goto(video_share)
    enable_youtube(guest)
    expect(guest.get_by_role("button", name="Add to my library")).to_be_visible()
    guest.get_by_test_id("loop-row").first.locator(".pr-loop-row").click()
    guest.get_by_role("link", name="LoopMe home").click()
    expect(guest.get_by_test_id("shelf-empty")).to_be_visible()
    guest.goto(video_share)
    guest.get_by_role("button", name="Add to my library").click()
    expect(guest.get_by_test_id("loop-edit-toggle")).to_have_count(3)
    guest.goto(video_share)
    expect(guest.get_by_role("link", name="Open my library copy")).to_be_visible()
    guest.get_by_role("link", name="Open my library copy").click()
    guest.get_by_role("button", name="More actions for").first.click()
    guest.get_by_test_id("loop-edit-toggle").first.click()
    name = guest.locator(".pr-loop-name")
    name.fill("Local draft")
    name.press("Enter")
    guest.goto(video_share)
    guest.get_by_role("button", name="Update my library").click()
    guest.get_by_label("Version to save").select_option("shared")
    guest.get_by_role("button", name="Save selected versions").click()
    expect(guest.get_by_test_id("loop-edit-toggle")).to_have_count(3)
    expect(guest.get_by_test_id("loops-list")).not_to_contain_text("Local draft")
    visitor.close()

    # Same origin, second repository base, independent library.
    phone.goto(base.replace("/example-repo/","/fork/") + "#/")
    enable_youtube(phone)
    expect(phone.get_by_test_id("shelf-empty")).to_be_visible()
    phone.goto(shared.replace("/example-repo/", "/fork/"))
    expect(phone.get_by_text("1 new loops · 2 new bookmarks · 0 already saved")).to_be_visible()
    phone.get_by_role("link", name="Back to home").click()
    expect(phone.get_by_test_id("shelf-empty")).to_be_visible()
    phone.goto(shared.replace("/example-repo/", "/fork/"))
    phone.get_by_role("button", name="Add to my library").click()
    expect(phone.get_by_test_id("open-form")).to_be_visible()
    expect(phone.get_by_test_id("shelf").locator("li")).to_have_count(1)
    phone.goto(shared.replace("/example-repo/", "/fork/"))
    expect(phone.get_by_text("0 new loops · 0 new bookmarks · 3 already saved")).to_be_visible()
    assert phone.evaluate("document.documentElement.scrollWidth <= innerWidth")
    phone.goto(shared)
    expect(phone.get_by_role("combobox")).to_have_value("local")
    phone.get_by_role("combobox").select_option("both")
    phone.get_by_role("button", name="Add to my library").click()
    expect(phone.get_by_test_id("open-form")).to_be_visible()
    expect(phone.get_by_test_id("shelf").locator("li")).to_have_count(1)
    phone.goto(shared)
    expect(phone.get_by_text("0 new loops · 0 new bookmarks · 3 already saved")).to_be_visible()
    allowed_static = {"", "index.html","practice-favicon.svg","practice-favicon-16.png","practice-favicon-32.png"}
    for url in requests:
        u = urlsplit(url)
        if u.netloc == urlsplit(base).netloc:
            path = u.path.split("/",2)[-1]
            assert path in allowed_static or path.startswith(("assets/", "demos/")), url
    assert not errors, errors
    nav = fresh.new_page()
    nav.goto(base + "#/library?q=soft&sim=1")
    nav.get_by_role("link", name="My lists", exact=True).click()
    expect(nav.get_by_role("heading", name="My lists", exact=True)).to_be_visible()
    nav.reload()
    nav.get_by_role("link", name="Back to loop library").click()
    expect(nav.locator("#pr-lib-search")).to_have_value("soft")
    nav.go_forward()
    expect(nav.get_by_role("heading", name="My lists", exact=True)).to_be_visible()
    direct = fresh.new_page()
    direct.goto(base + "#/lists/direct-link")
    direct.get_by_role("link", name="Back to My lists").click()
    direct.get_by_role("link", name="Back to home").click()
    expect(direct.get_by_test_id("open-form")).to_be_visible()
    fresh.close()
    context.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as playwright:
        directory = Path(tmp)
        for name in ["example-repo","fork"]:
            shutil.copytree(Path(__file__).resolve().parents[1] / "dist", directory / name)
        handler = partial(SimpleHTTPRequestHandler, directory=tmp)
        with ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
            thread = threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            browser = playwright.chromium.launch(channel=os.getenv("BROWSER_CHANNEL"))
            try:
                check_shelf_filters(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_mobile_library_sort(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_pasted_video(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_player_privacy(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check(browser,f"http://127.0.0.1:{server.server_port}/example-repo/",directory)
                print("Passed nested static routes, assets, desktop and phone, timestamps, backups and storage isolation.")
            finally:
                browser.close()
                server.shutdown()
