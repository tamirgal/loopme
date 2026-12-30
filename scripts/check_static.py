"""Exercise dist on an ordinary static host with a fresh browser profile."""
import json
import base64
import hashlib
import os
import re
import runpy
import shutil
import tempfile
import threading
import zlib
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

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


def check_break_entry(browser, base):
    with browser.new_context(viewport={"width": 320, "height": 760}) as ctx:
        page = ctx.new_page()
        page.goto(base + "#/video/aaaaaaaaaaa?sim=1")
        enable_youtube(page)
        page.locator(".pr-timing summary").click()
        for field, value in [("a-field", "1"), ("b-field", "7")]:
            page.get_by_test_id(field).fill(value)
            page.get_by_test_id(field).press("Enter")
        page.get_by_test_id("save-loop").click()
        page.get_by_role("button", name="Edit score", exact=True).click()
        editor = page.get_by_role("region", name="Free-time score")
        editor.get_by_role("button", name="Piano", exact=True).click()
        key = editor.get_by_role("button", name="C4", exact=True)
        head = editor.get_by_role("slider", name="Score playhead")
        editor.get_by_role("button", name="Go to loop start").click()
        editor.get_by_role("button", name="Forward one second").click()
        expect(head).to_have_value("2000")
        editor.get_by_role("button", name="Back one second").click()
        expect(head).to_have_value("1000")
        expect(editor.get_by_role("button", name="Add break", exact=True)).to_have_count(1)
        pad = editor.locator(".sc-timing").get_by_role("button", name="Add break", exact=True)
        button = pad.bounding_box()
        assert button["height"] >= 44 and 0 <= button["x"] <= button["x"] + button["width"] <= 320
        pad.press("Space")
        breaks = editor.locator(".sc-tone[data-rest]")
        pad.click()
        expect(breaks).to_have_count(1)
        first_ms = int(breaks.first.get_attribute("aria-label").split(" at ")[1].split()[0])
        page.wait_for_function("at => window.__practiceSim.adapter.getTimeMs() > at + 150", arg=first_ms)
        pad.press("Enter")
        expect(breaks).to_have_count(2)
        pause = editor.get_by_role("button", name="Pause video", exact=True)
        expect(pause).to_be_visible()
        pause.click()
        second = breaks.nth(1)
        timestamp = second.get_attribute("aria-label").split(" at ")[1]
        editor.get_by_role("button", name="Return to last playback start").click()
        expect(head).to_have_value("1000")
        # Drag a break onto C4, then up to D4, without moving the parked playhead.
        event_id = second.get_attribute("data-event-id")
        event = editor.locator(f'[data-event-id="{event_id}"]')
        pitch_sheet = editor.locator(".sc-pitch-scroll")
        pitch_sheet.evaluate("el => el.scrollIntoView({block: 'center'})")
        def drag_to_pitch(label):
            row = editor.locator(".sc-pitch-row").filter(has_text=re.compile("^" + label + "$"))
            target = row.bounding_box()
            source = event.bounding_box()
            x = source["x"] + source["width"] / 2
            page.mouse.move(x, source["y"] + source["height"] / 2)
            page.mouse.down()
            page.mouse.move(x, target["y"] + target["height"] / 2, steps=8)
            page.mouse.up()
            expect(event).to_have_attribute("aria-label", label + " at " + timestamp)
            expect(head).to_have_value("1000")
        drag_to_pitch("C4")
        drag_to_pitch("D4")
        event.click()
        expect(head).to_have_value(timestamp.split()[0])
        event.press("Space")
        page.wait_for_function("""at => {
            const player = window.__practiceSim.adapter;
            return player.getState() === 1 && player.getTimeMs() >= at;
        }""", arg=int(timestamp.split()[0]))
        pause.click()
        editor.get_by_role("button", name="Return to last playback start").click()
        expect(head).to_have_value(timestamp.split()[0])
        editor.get_by_role("button", name="Go to loop start").click()
        editor.get_by_role("button", name="Undo", exact=True).click()
        expect(event).to_have_attribute("aria-label", "C4 at " + timestamp)
        editor.get_by_role("button", name="Undo", exact=True).click()
        expect(event).to_have_attribute("aria-label", "Break at " + timestamp)
        second.click()
        expect(head).to_have_value(timestamp.split()[0])
        # Holding the next break keeps the current event selected until release.
        first = breaks.first
        selected_tools = editor.get_by_role("group", name="Selected event", exact=True)
        build_chord = selected_tools.get_by_role("button", name="Build chord", exact=True)
        first.scroll_into_view_if_needed()
        box = first.bounding_box()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        expect(build_chord).to_have_attribute("aria-pressed", "false")
        expect(second).to_have_attribute("aria-pressed", "true")
        page.mouse.up()
        expect(first).to_have_attribute("aria-pressed", "true")
        expect(build_chord).to_be_visible()
        expect(head).to_have_value(str(first_ms))
        key.click()
        expect(editor.locator(".sc-tone:not([data-rest])")).to_have_count(1)
        expect(key).to_have_attribute("aria-pressed", "true")
        key.click()
        expect(breaks).to_have_count(2)
        second.click()
        build_chord.click()
        key.click()
        expect(event).to_have_attribute("aria-label", "C4 at " + timestamp)
        editor.get_by_role("button", name="D4", exact=True).click()
        expect(editor.get_by_role("button", name="D4 at " + timestamp, exact=True)).to_be_visible()
        expect(head).to_have_value(timestamp.split()[0])
        selected_tools.get_by_role("button", name="Finish chord").click()
        editor.get_by_role("button", name="Undo", exact=True).click()
        expect(editor.get_by_role("button", name="D4 at " + timestamp, exact=True)).to_have_count(0)
        editor.get_by_role("button", name="Undo", exact=True).click()
        expect(event).to_have_attribute("aria-label", "Break at " + timestamp)
        second.click()
        editor.get_by_role("button", name="Hear original", exact=True).click()
        expect(pause).to_be_visible()
        expect(editor.get_by_role("button", name="Play video", exact=True)).to_be_visible()
        key.click()
        editor.get_by_role("button", name="D4", exact=True).click()
        # Step directly from instrument input while keeping keyboard focus.
        key.press("ArrowLeft")
        expect(editor.locator(".sc-event-strip [aria-current=step]")).to_have_text("𝄽")
        expect(editor.get_by_role("button", name="Previous event")).to_have_attribute("aria-disabled", "true")
        key.click()
        expect(editor.locator(".sc-event-strip [aria-current=step]")).to_have_text("C4")
        key.press("ArrowRight")
        expect(key).to_be_focused()
        expect(editor.locator(".sc-event-strip [aria-current=step]")).to_have_text("D4")
        expect(editor.get_by_role("button", name="Next event")).to_have_attribute("aria-disabled", "true")
        editor.get_by_role("button", name="Previous event").click()
        key.click()
        editor.get_by_role("button", name="Next event").click()
        expect(head).to_have_value(timestamp.split()[0])
        editor.get_by_role("button", name="Hear it", exact=True).click()
        tone = editor.get_by_role("button", name="D4 at " + timestamp, exact=True)
        expect(tone).to_be_visible()
        expect(breaks).to_have_count(1)
        editor.get_by_role("button", name="Make break").click()
        expect(breaks).to_have_count(2)
        expect(second).to_have_attribute("aria-label", "Break at " + timestamp)
        editor.get_by_role("button", name="Undo", exact=True).click()
        expect(tone).to_be_visible()
        editor.get_by_role("button", name="Play score").click()
        expect(editor.get_by_role("button", name="Stop score")).to_be_visible()
        editor.get_by_role("button", name="Stop score").click()
        editor.locator(".sc-selection").scroll_into_view_if_needed()
        play = editor.get_by_role("button", name="Play video", exact=True)
        assert play.evaluate("""el => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }"""), "Notation transport is covered while editing"


def check_score_resize(browser, base):
    for width in [320, 1024]:
        with browser.new_context(viewport={"width": width, "height": 800}) as context:
            page = context.new_page()
            page.goto(base + "#/video/aaaaaaaaaaa?sim=1")
            enable_youtube(page)
            page.locator(".pr-timing summary").click()
            for field, value in [("a-field", "1"), ("b-field", "7")]:
                page.get_by_test_id(field).fill(value)
                page.get_by_test_id(field).press("Enter")
            page.get_by_test_id("save-loop").click()
            page.get_by_role("button", name="Edit score", exact=True).click()
            editor = page.get_by_role("region", name="Free-time score")
            head = editor.get_by_role("slider", name="Score playhead")
            editor.get_by_role("button", name="Piano", exact=True).click()
            head.press("Home")
            add_bar = editor.get_by_role("button", name="Barline at playhead", exact=True)
            add_bar.click()
            forward = editor.get_by_role("button", name="Forward one second")
            forward.click()
            editor.get_by_role("button", name="C4", exact=True).click()
            forward.click()
            editor.get_by_role("button", name="E4", exact=True).click()
            c = editor.locator(".sc-tone").filter(has_text="C4")
            c.press("Enter")
            value = editor.get_by_role("group", name="Note value")
            eighth = value.get_by_role("button", name="Eighth note", exact=True)
            quarter = value.get_by_role("button", name="Quarter note", exact=True)
            expect(value).to_have_count(0)
            expect(head).to_have_value("2000")
            for _ in range(3):
                forward.click()
            expect(head).to_have_value("5000")
            add_bar.click()
            expect(editor.get_by_role("group", name="Barlines").get_by_role("button")).to_have_count(2)
            c.press("Enter")
            eighth.click()
            length = editor.get_by_role("textbox", name="Length", exact=True)
            expect(length).to_have_value("0:00.5")
            quarter.click()
            expect(length).to_have_value("0:01.0")
            eighth.click()
            expect(eighth).to_have_attribute("aria-pressed", "true")
            assert eighth.evaluate("el => el.getBoundingClientRect().height >= 44 && el.getBoundingClientRect().right <= innerWidth")

            def drag(target, ms, offset, snap=True):
                target.scroll_into_view_if_needed()
                box = target.bounding_box()
                track = editor.locator(".sc-roll").bounding_box()
                x, y = box["x"] + offset, box["y"] + box["height"] / 2
                page.mouse.move(x, y)
                page.mouse.down()
                page.mouse.move(x + ms * track["width"] * .94 / 6000, y, steps=6)
                expect(editor.locator(".sc-roll .sc-note-snap")).to_have_count(int(snap))
                page.mouse.up()

            editor.get_by_role("radio", name="Note", exact=True).check()
            left_grip = editor.get_by_role("button", name="Resize start of C4")
            grip = editor.get_by_role("button", name="Resize end of C4")
            expect(grip).to_be_visible()
            for handle in [left_grip, grip]:
                assert handle.evaluate("el => el.offsetWidth >= 44 && el.offsetHeight >= 44")
            left_grip.press("Shift+ArrowLeft")
            expect(c).to_have_attribute("aria-label", "C4 at 1999 milliseconds")
            expect(length).to_have_value("0:00.501")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(c).to_have_attribute("aria-label", "C4 at 2000 milliseconds")
            drag(left_grip, -940, 37)
            expect(c).to_have_attribute("aria-label", "C4 at 1000 milliseconds")
            expect(editor.get_by_text("Ends at 0:02.500", exact=False)).to_be_visible()
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(c).to_have_attribute("aria-label", "C4 at 2000 milliseconds")
            drag(grip, 440, 7)
            expect(length).to_have_value("0:01.0")  # release snaps to E4 at 3 s
            drag(grip, 1940, 7)
            expect(length).to_have_value("0:03.0")  # release snaps to the barline at 5 s
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(length).to_have_value("0:01.0")
            editor.get_by_role("button", name="Redo", exact=True).click()
            expect(length).to_have_value("0:03.0")
            eighth.click()
            expect(length).to_have_value("0:00.5")
            drag(c, 440, 4)  # moving the body snaps its trailing edge to E4
            expect(c).to_have_attribute("aria-label", "C4 at 2500 milliseconds")
            expect(length).to_have_value("0:00.5")
            drag(c, 440, 4)  # moving the body snaps its leading edge to E4
            expect(c).to_have_attribute("aria-label", "C4 at 3000 milliseconds")
            editor.get_by_role("radio", name="Bar", exact=True).check()
            drag(c, 1940, 2)
            expect(c).to_have_attribute("aria-label", "C4 at 5000 milliseconds")
            expect(length).to_have_value("0:00.5")
            expect(value).to_be_visible()
            expect(editor.get_by_role("button", name="Seek to automatic score end")).to_be_visible()
            editor.get_by_role("button", name="Until next note", exact=True).click()
            start = editor.get_by_role("textbox", name="Note start")
            start.fill("4.5")
            start.press("Enter")
            expect(c).to_have_attribute("aria-label", "C4 at 4500 milliseconds")
            editor.get_by_role("radio", name="Note", exact=True).check()
            drag(c, -1940, 4)
            expect(c).to_have_attribute("aria-label", "C4 at 2500 milliseconds")
            expect(editor.get_by_text("Ends at 0:05.000", exact=False)).to_be_visible()
            editor.get_by_role("radio", name="Off", exact=True).check()
            drag(c, 440, 4, snap=False)
            expect(c).not_to_have_attribute("aria-label", "C4 at 2500 milliseconds")
            at = int(c.get_attribute("aria-label").split(" at ")[1].split()[0])
            assert abs(at - 2940) <= 5, at

            editor.get_by_role("button", name="E4 at 3000 milliseconds").press("Enter")
            length.fill("0.35")
            length.press("Enter")
            expect(editor.get_by_text("Ends at 0:03.350", exact=False)).to_be_visible()
            c.press("Enter")
            end_label = editor.locator(".sc-group-edit small").inner_text()
            editor.get_by_role("radio", name="Note", exact=True).check()
            drag(left_grip, 3300 - at, 37)
            expect(c).to_have_attribute("aria-label", "C4 at 3350 milliseconds")
            expect(editor.locator(".sc-group-edit small")).to_have_text(end_label)

            head.press("Home")
            editor.get_by_role("button", name="Add break", exact=True).click()
            rest = editor.get_by_role("button", name="Break at 1000 milliseconds")
            rest.press("Enter")
            eighth_rest = value.get_by_role("button", name="Eighth rest", exact=True)
            eighth_rest.click()
            expect(length).to_have_value("0:00.5")
            expect(eighth_rest).to_have_attribute("aria-pressed", "true")
            c.click(modifiers=["Shift"])
            quarter.click()
            expect(quarter).to_have_attribute("aria-pressed", "true")
            c.press("Enter")
            expect(length).to_have_value("0:01.0")
            rest.press("Enter")
            expect(length).to_have_value("0:01.0")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(length).to_have_value("0:00.5")
            c.press("Enter")
            expect(editor.locator(".sc-group-edit small")).to_have_text(end_label)


def set_score_options(page, *, view=None, placement=None):
    settings = page.get_by_role("button", name="Score display settings")
    settings.click()
    picker = page.locator(".score-picker")
    if view:
        target = picker.get_by_role("button", name=view, exact=True)
        if target.get_attribute("aria-pressed") == "false":
            target.click()
        for option in ("Staff", "Guitar tab", "Fretboard", "Piano"):
            if option == view:
                continue
            choice = picker.get_by_role("button", name=option, exact=True)
            if choice.get_attribute("aria-pressed") == "true":
                choice.click()
    if placement:
        picker.get_by_role("button", name=placement, exact=True).click()
    settings.press("Escape")
    expect(picker).to_have_count(0)


def assert_notation_aligned(reader):
    staff = reader.get_by_role("region", name="Staff score", exact=True)
    tab = reader.get_by_role("region", name="Guitar tab score", exact=True)
    expect(staff).to_be_visible()
    expect(tab).to_be_visible()
    assert reader.evaluate("""reader => {
        const xs = nodes => [...nodes].map(node => {
            const x = node.getAttribute('cx') ?? node.getAttribute('x') ?? node.getAttribute('x1');
            return new DOMPoint(Number(x), 0).matrixTransform(node.ownerSVGElement.getScreenCTM()).x;
        });
        const aligns = (a, b) => a.length > 0 && a.length === b.length &&
            a.every((x, i) => Math.abs(x - b[i]) < 0.5);
        const [staff, tab] = reader.querySelectorAll('[data-aligned-notation]');
        return aligns(xs(staff.querySelectorAll('.sc-printed-note ellipse')), xs(tab.querySelectorAll('.sc-tab-note text'))) &&
            aligns(xs(staff.querySelectorAll('.sc-score-playhead')), xs(tab.querySelectorAll('.sc-score-playhead')));
    }"""), "Staff and tab notes and playheads should share screen columns"


def check_free_time_score(browser, base):
    with browser.new_context(permissions=["clipboard-read", "clipboard-write"]) as writer:
        page = writer.new_page()
        route = base + "#/video/aaaaaaaaaaa?sim=1"
        page.goto(route)
        enable_youtube(page)
        reader = page.get_by_role("region", name="Playback score")
        expect(reader).to_have_count(0)
        expect(page.get_by_role("button", name="Edit score")).to_be_disabled()
        show = page.get_by_role("button", name="Show score", exact=True)
        expect(show).not_to_have_attribute("data-score-available", "true")
        page.evaluate("""() => {
            window.instrumentPitches = [];
            const create = AudioContext.prototype.createOscillator;
            AudioContext.prototype.createOscillator = function () {
                const oscillator = create.call(this);
                const start = oscillator.start;
                oscillator.start = function (...args) {
                    window.instrumentPitches.push(Math.round(this.frequency.value));
                    return start.apply(this, args);
                };
                return oscillator;
            };
        }""")
        settings = page.get_by_role("button", name="Score display settings")
        settings.click()
        picker = page.locator(".score-picker")
        picker.get_by_role("button", name="Fretboard", exact=True).click()
        picker.get_by_role("button", name="Piano", exact=True).click()
        settings.press("Escape")
        expect(reader.get_by_role("group", name="Guitar fretboard", exact=True)).to_be_visible()
        expect(reader.get_by_role("group", name="Piano keyboard", exact=True)).to_be_visible()
        expect(reader.locator(".sc-instrument-timing")).to_have_count(0)
        reader.get_by_role("button", name="Play E4, e string, open", exact=True).click()
        reader.get_by_role("button", name="Play C4", exact=True).click()
        page.wait_for_function("window.instrumentPitches.length === 2")
        assert page.evaluate("window.instrumentPitches") == [330, 262]
        set_score_options(page, view="Staff")
        expect(reader).to_contain_text("Save a loop to start a score")
        page.reload()
        expect(reader).to_be_visible()
        page.goto(base + "#/video/bbbbbbbbbbb?sim=1")
        expect(reader).to_have_count(0)
        expect(show).to_be_visible()
        page.goto(route)
        expect(reader).to_be_visible()
        page.locator(".pr-timing summary").click()
        for endpoint, value in [("a-field", "6"), ("b-field", "8")]:
            page.get_by_test_id(endpoint).fill(value)
            page.get_by_test_id(endpoint).press("Enter")
        page.get_by_test_id("save-loop").click()
        expect(page.get_by_test_id("loop-row")).to_have_count(1)
        for endpoint, value in [("a-field", "1"), ("b-field", "5")]:
            page.get_by_test_id(endpoint).fill(value)
            page.get_by_test_id(endpoint).press("Enter")
        page.get_by_test_id("save-loop").click()
        page.get_by_role("button", name="Edit score", exact=True).click()
        score = page.get_by_role("region", name="Free-time score")
        playhead = score.get_by_role("slider", name="Score playhead")
        playhead.press("Home")
        original_span = int(playhead.get_attribute("max")) - int(playhead.get_attribute("min"))
        for _ in range(4):
            score.get_by_role("button", name="Zoom in", exact=True).click()
        expect(score.get_by_role("button", name="Zoom in", exact=True)).to_be_disabled()
        window = score.get_by_role("slider", name="Pan time window")
        assert int(playhead.get_attribute("max")) - int(window.get_attribute("max")) == round(original_span / 16)
        follow = score.get_by_role("checkbox", name="Follow playback")
        expect(follow).to_be_checked()
        score.get_by_role("button", name="Play video", exact=True).click()
        expect(window).not_to_have_value("1000")
        assert score.locator(".sc-roll .sc-cursor").evaluate("cursor => cursor.style.left") == "50%"
        follow.uncheck()
        parked = window.input_value()
        page.wait_for_function("at => window.__practiceSim.adapter.getTimeMs() > at + 500", arg=int(parked))
        expect(window).to_have_value(parked)
        follow.check()
        expect(window).not_to_have_value(parked)
        score.get_by_role("button", name="Pause video", exact=True).click()
        playhead.press("Home")
        expect(playhead).to_have_value("1000")
        score.get_by_role("button", name="Forward 20 milliseconds").click()
        expect(playhead).to_have_value("1020")
        score.get_by_role("button", name="Next time window").click()
        expect(window).to_have_value("1250")
        expect(playhead).to_have_value("1020")
        score.get_by_role("button", name="Previous time window").click()
        expect(window).to_have_value("1000")
        score.get_by_role("button", name="Back 20 milliseconds").click()
        expect(playhead).to_have_value("1000")
        score.get_by_role("button", name="Fit lick").click()
        assert int(playhead.get_attribute("max")) - int(playhead.get_attribute("min")) == original_span
        try_pitches = score.get_by_role("button", name="Try pitches", exact=True)
        try_pitches.click()
        score.get_by_role("button", name="Build chord").click()
        expect(try_pitches).to_have_attribute("aria-pressed", "false")
        fret = score.get_by_role("button", name="C4, string 3, fret 5", exact=True)
        fret.click()
        expect(fret).to_have_attribute("aria-pressed", "true")
        fret.click()
        expect(fret).to_have_attribute("aria-pressed", "false")
        score.get_by_role("button", name="Undo", exact=True).click()
        expect(fret).to_have_attribute("aria-pressed", "true")
        score.get_by_role("button", name="Piano", exact=True).click()
        score.get_by_role("button", name="G4", exact=True).click()
        tones = score.locator(".sc-tone")
        expect(tones).to_have_count(2)
        key = score.get_by_role("button", name="G4", exact=True)
        expect(key).to_have_attribute("aria-pressed", "true")
        key.click()
        expect(score.locator(".sc-tone[data-rest]")).to_have_count(1)
        expect(key).to_have_attribute("aria-pressed", "false")
        expect(score.get_by_role("button", name="C4", exact=True)).to_have_attribute("aria-pressed", "true")
        key.click()
        expect(tones).to_have_count(2)
        score.get_by_role("button", name="Finish chord").click()
        playhead.press("ArrowRight")
        score.get_by_role("button", name="End at playhead").click()
        expect(score.get_by_text("Ends at 0:01.001", exact=False)).to_be_visible()
        score.get_by_role("button", name="Staff", exact=True).click()
        staff = score.get_by_role("button", name="Treble staff.", exact=False)
        staff.press("ArrowUp")
        staff.press("Enter")
        expect(tones).to_have_count(3)
        # Move just G4 out of its chord, both at full scale and with a narrower timeline.
        g = tones.filter(has_text="G4")
        # Correct the timing of two chord voices together; the other voice stays put.
        g.click()
        c = tones.filter(has_text="C4")
        c.click(modifiers=["Shift"])
        selection = score.get_by_role("group", name="Edit selected events")
        expect(selection.get_by_text("2 selected")).to_be_visible()
        selection.get_by_role("button", name="+20 ms", exact=True).click()
        for tone, pitch in [(c, "C4"), (g, "G4")]:
            expect(tone).to_have_attribute("aria-label", f"{pitch} at 1020 milliseconds")
        score.get_by_role("button", name="Undo", exact=True).click()
        for tone, pitch in [(c, "C4"), (g, "G4")]:
            expect(tone).to_have_attribute("aria-label", f"{pitch} at 1000 milliseconds")
        page.evaluate("""() => {
            window.previewPitches = [];
            const start = OscillatorNode.prototype.start;
            OscillatorNode.prototype.start = function (...args) {
                window.previewPitches.push(Math.round(this.frequency.value));
                return start.apply(this, args);
            };
        }""")
        g.click()
        g.press("Enter")
        assert page.evaluate("window.previewPitches") == [392, 392]
        field = score.get_by_role("textbox", name="Note start")
        for zoomed in [False, True]:
            if zoomed:
                score.get_by_role("button", name="Zoom in", exact=True).click()
            g.scroll_into_view_if_needed()
            track = score.locator(".sc-roll").bounding_box()
            tone = g.bounding_box()
            x, y = tone["x"] + 2, tone["y"] + tone["height"]/2
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + track["width"] * .094, y, steps=5)
            page.mouse.up()
            assert page.evaluate("window.previewPitches") == [392, 392]
            expected = 1200 if zoomed else 1400
            expect(g).not_to_have_attribute("aria-label","G4 at 1000 milliseconds",timeout=3000)
            at = int(g.get_attribute("aria-label").split(" at ")[1].split()[0])
            assert abs(at - expected) <= 5, (at, expected)
            expect(tones.filter(has_text="C4")).to_have_attribute("aria-label", "C4 at 1000 milliseconds")
            field.fill("1.25")
            field.press("Enter")
            expect(g).to_have_attribute("aria-label", "G4 at 1250 milliseconds")
            expect(score.get_by_text("Ends at 0:01.251", exact=False)).to_be_visible()
            field.fill("5")
            field.press("Enter")
            expect(field).to_have_attribute("aria-invalid", "true")
            field.fill("1")
            field.press("Enter")
            expect(g).to_have_attribute("aria-label", "G4 at 1000 milliseconds")
        score.get_by_role("button", name="Fit lick").click()
        undo = score.get_by_role("button", name="Undo", exact=True)
        redo = score.get_by_role("button", name="Redo", exact=True)
        score.get_by_role("button", name="Piano", exact=True).click()
        page.evaluate("window.__practiceSim.adapter.seek(2250)")
        expect(playhead).to_have_value("2250")
        selected_g = score.get_by_role("button", name="Select G4 at 0:01.000", exact=True)
        selected_g.click()
        score.get_by_role("group", name="Selected event").get_by_role("button", name="Build chord").click()
        for pitch in ["B4", "D4"]:
            key = score.get_by_role("button", name=pitch, exact=True)
            key.click()
            expect(key).to_have_attribute("aria-pressed", "true")
            expect(tones.filter(has_text=pitch)).to_have_attribute("aria-label", f"{pitch} at 1000 milliseconds")
        expect(score.get_by_role("button", name="C4", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(selected_g).to_have_attribute("aria-current", "step")
        expect(playhead).to_have_value("1000")
        score.get_by_role("button", name="Finish chord").click()
        expect(selected_g).to_have_attribute("aria-current", "step")
        undo.click()
        expect(tones.filter(has_text="D4")).to_have_count(0)
        undo.click()
        expect(tones.filter(has_text="B4")).to_have_count(0)
        score.get_by_role("button", name="B4", exact=True).click()
        expect(tones.filter(has_text="B4")).to_have_attribute("aria-label", "B4 at 1000 milliseconds")
        expect(score.get_by_text("Ends at 0:01.001", exact=False)).to_be_visible()
        expect(tones).to_have_count(3)
        page.keyboard.press("Control+z")
        expect(g).to_have_count(1)
        page.keyboard.press("Control+Shift+z")
        expect(tones.filter(has_text="B4")).to_have_count(1)
        score.get_by_role("button", name="Delete note").click()
        expect(tones).to_have_count(2)
        undo.click()
        expect(tones.filter(has_text="B4")).to_have_count(1)
        undo.click()
        expect(g).to_have_count(1)
        expect(redo).to_be_enabled()
        host = page.get_by_test_id("video-host")
        host.evaluate("el => window.scoreVideoHost = el")
        set_score_options(page, view="Staff")
        expect(reader.locator(".sc-printed-note")).to_have_count(3)
        controls = page.get_by_role("group", name="Score controls")
        done = controls.get_by_role("button", name="Done editing", exact=True)
        expect(done).to_have_text("")
        controls.get_by_role("button", name="Hide score").click()
        expect(reader).to_have_count(0)
        expect(show).to_have_attribute("data-score-available", "true")
        expect(score).to_be_visible()
        show.click()
        expect(reader.locator(".sc-printed-note")).to_have_count(3)
        done.click()
        expect(reader.locator(".sc-printed-note")).to_have_count(3)
        expect(score).to_have_count(0)
        expect(page.get_by_role("slider", name="Score playhead")).to_have_count(0)
        attacks = reader.get_by_role("button")
        attacks.first.click()
        expect(reader.locator('.sc-printed-note[data-lit="true"]')).to_have_count(2)
        attacks.last.click()
        expect(reader.locator('.sc-printed-note[data-lit="true"]')).to_have_count(1)
        settings = page.get_by_role("button", name="Score display settings")
        settings.click()
        picker = page.locator(".score-picker")
        expect(picker).to_be_visible()
        expect(settings).to_have_text("")
        picker.get_by_role("button", name="Fretboard", exact=True).click()
        expect(reader.get_by_role("region", name="Staff score")).to_be_visible()
        expect(reader.get_by_role("region", name="Fretboard score")).to_be_visible()
        settings.press("Escape")
        expect(picker).to_have_count(0)
        for placement in ["Under", "Beside", "On video"]:
            set_score_options(page, placement=placement)
            for view in ["Guitar tab", "Fretboard", "Piano", "Staff"]:
                set_score_options(page, view=view)
                expect(reader.locator(".score-engraving,.score-diagram").first).to_be_visible()
                assert host.evaluate("el => window.scoreVideoHost === el")
        page.get_by_test_id("play").click()
        set_score_options(page, view="Guitar tab")
        expect(reader.locator(".sc-tab-note")).to_have_count(3)
        page.wait_for_function("window.__practiceSim.adapter.isPlaying() && window.__practiceSim.adapter.getTimeMs() > 1100")
        page.get_by_test_id("play").click()
        page.get_by_role("button", name="Hide score", exact=True).click()
        expect(reader).to_have_count(0)
        page.get_by_role("button", name="Show score", exact=True).click()
        page.get_by_role("button", name="Edit score").click()
        expect(tones).to_have_count(3)
        g.click()
        expect(playhead).to_have_value("1000")
        score.get_by_role("button", name="Go to loop start").click()
        score.get_by_role("button", name="Forward 20 milliseconds").click()
        score.get_by_role("button", name="Start at playhead").click()
        expect(g).to_have_attribute("aria-label", "G4 at 1020 milliseconds")
        loop_choice = score.get_by_label("Loop to edit")
        first_loop = loop_choice.input_value()
        other = next(value for value in loop_choice.locator("option").evaluate_all(
            "options => options.map(option => option.value)") if value != first_loop)
        loop_choice.select_option(other)
        expect(tones).to_have_count(0)
        expect(undo).to_be_disabled()
        expect(playhead).to_have_value("6000")
        expect(score.get_by_role("button", name="Piano", exact=True)).to_have_attribute("aria-pressed", "true")
        page.get_by_test_id("loop-row").first.locator(".pr-passage-name").click()
        expect(loop_choice).to_have_value(first_loop)
        expect(undo).to_be_enabled()
        expect(tones).to_have_count(3)
        g.click()
        score.get_by_role("button", name="Piano", exact=True).click()
        score.get_by_role("button", name="F4", exact=True).click()
        expect(tones.filter(has_text="F4")).to_have_attribute("aria-label", "F4 at 1020 milliseconds")
        score.get_by_role("button", name="Done", exact=True).click()
        score.get_by_role("button", name="Forward 20 milliseconds").click()
        score.get_by_role("button", name="Add break").click()
        rest = score.locator(".sc-tone[data-rest]")
        expect(rest).to_have_count(1)
        rest.click()
        length = score.get_by_role("textbox", name="Length", exact=True)
        length.fill("0.25")
        length.press("Enter")
        rest_start = score.get_by_role("textbox", name="Break start")
        rest_start.fill("1.5")
        rest_start.press("Enter")
        expect(rest).to_have_attribute("aria-label", "Break at 1500 milliseconds")
        expect(length).to_have_value("0:00.25")
        score.get_by_role("button", name="Delete break").click()
        expect(rest).to_have_count(0)
        undo.click()
        expect(rest).to_have_count(1)
        key_signature = score.get_by_label("Key signature", exact=True)
        key_signature.select_option("G minor")
        expect(key_signature).to_have_value("G minor")
        loop_choice.focus()
        page.keyboard.press("Escape")
        expect(page.get_by_role("button", name="Edit score")).to_be_focused()
        assert host.evaluate("el => window.scoreVideoHost === el")
        page.reload()
        expect(reader.locator(".sc-tab-note")).to_have_count(3)
        expect(page.locator(".pr-video > .score-reader")).to_be_visible()
        settings.click()
        page.locator(".score-picker").get_by_role("button", name="Staff", exact=True).click()
        settings.press("Escape")
        assert_notation_aligned(page.get_by_role("region", name="Playback score", exact=True))
        page.evaluate("""Object.defineProperty(navigator, 'share', { configurable: true,
            value: async ({url}) => { window.scoreShareURL = url } })""")
        page.get_by_role("button", name="Share video", exact=True).click()
        page.get_by_role("dialog").get_by_role("button", name="Share…").click()
        page.wait_for_function("!!window.scoreShareURL")
        link = page.evaluate("window.scoreShareURL")
        with browser.new_context(viewport={"width":390,"height":844}) as recipient:
            guest = recipient.new_page()
            guest.goto(base + "#" + urlsplit(link).fragment)
            enable_youtube(guest)
            expect(guest.get_by_role("region", name="Playback score", exact=True)).to_have_count(0)
            guest.get_by_role("button", name="Show score", exact=True).click()
            set_score_options(guest, view="Staff")
            expect(guest.locator(".sc-printed-note")).to_have_count(3)
            expect(guest.locator('g[aria-label="Key signature G minor"] text')).to_have_text(["\ue260", "\ue260"])
            expect(guest.get_by_role("button", name="Break at 1500 milliseconds")).to_be_visible()
            expect(guest.get_by_role("button", name="F4 at 1020 milliseconds")).to_be_visible()
            assert guest.evaluate("document.documentElement.scrollWidth <= innerWidth")
            guest.get_by_role("button", name="Add to my library").click()
            guest.goto(route)
            expect(guest.locator(".sc-printed-note")).to_have_count(3)
            expect(guest.locator('g[aria-label="Key signature G minor"] text')).to_have_text(["\ue260", "\ue260"])


def check_guitar_playback_layout(browser, base):
    date = "2026-01-01T00:00:00Z"
    video = dict(videoId="aaaaaaaaaaa", title="Guitar study", channel="Practice",
                 durationMs=0, lastPositionMs=0, speed=1,
                 range=dict(startMs=None, endMs=None, enabled=False), lastLoopId=None,
                 createdAt=date, updatedAt=date, lastOpenedAt=date)
    def event(index, at, **fields):
        return dict(id=str(UUID(int=index, version=4)), at=at, release=None, midi=None) | fields

    # Adjacent two-digit positions on one string expose collisions that a sparse melody misses.
    score = [event(i + 1, at, bar=dict(meter="4/4", tuplets=[]))
             for i, at in enumerate((2000, 5200, 8400))]
    score += [event(10 + i, 2000 + i * 200, midi=55 + fret, string=2, fret=fret,
                    release=2200 + i * 200)
              for i, fret in enumerate((10, 11, 12, 10, 11, 12, 10, 11, 12, 10, 11, 12, 10, 11, 12, 10))]
    score += [event(30, 5400, midi=63, string=2, fret=8, release=6000),
              event(31, 2450, cue=dict(kind="chord", text="Ab7")),
              event(32, 2725, cue=dict(kind="text", text="Keep the top line even")),
              event(33, 5550, cue=dict(kind="chord", text="G7")),
              event(34, 5550, cue=dict(kind="text", text="Resolve to Bb7")),
              event(35, 5400, midi=58, string=3, fret=8, release=6000),
              event(36, 8350, cue=dict(kind="chord", text="Dm7")),
              event(37, 2451, release=2500, cue=dict(kind="text", text="Light touch")),
              event(38, 6400, midi=24, release=6600),
              event(39, 7000, midi=103, release=7250)]
    item = dict(videoId=video["videoId"], id="guitar-study", name="Dense guitar study", notes="",
                startMs=1000, endMs=9600, createdAt=date, updatedAt=date, score=score)
    staff_item = dict(item, id="staff-study", name="Staff-only study", startMs=10000, endMs=14000,
                      score=[event(40, 10000, bar=dict(meter="4/4", tuplets=[])),
                             event(41, 10000, cue=dict(kind="chord", text="F#m7")),
                             event(42, 10000, midi=81, release=10250),
                             event(43, 10250, midi=83, release=10500),
                             event(44, 14000, bar=dict(meter="4/4", tuplets=[]))])
    backup = dict(format="LoopMe", version=1, videos=[video], items=[item, staff_item])
    for width in (320, 1728):
        with browser.new_context(viewport={"width": width, "height": 900}, has_touch=width == 320) as context:
            context.add_init_script("""(() => {
                window.noteAuditions = [];
                const create = AudioContext.prototype.createOscillator;
                AudioContext.prototype.createOscillator = function () {
                    const voice = create.call(this), start = voice.start;
                    voice.start = function (...args) {
                        start.apply(this, args);
                        window.noteAudioContext = voice.context;
                        window.noteAuditions.push(69 + 12 * Math.log2(voice.frequency.value / 440));
                    };
                    return voice;
                };
            })()""")
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="guitar.json",
                mimeType="application/json", buffer=json.dumps(backup).encode()))
            expect(page.get_by_text("Restored 1 videos and 2 items.")).to_be_visible()
            page.goto(base + "#/video/aaaaaaaaaaa?sim=1")
            rows = page.get_by_test_id("loop-row")
            guitar_row = rows.filter(has_text="Dense guitar study").locator(".pr-loop-row")
            staff_row = rows.filter(has_text="Staff-only study").locator(".pr-loop-row")
            guitar_row.click()
            reader = page.get_by_role("region", name="Playback score")
            if width == 320:
                show = page.get_by_role("button", name="Show score", exact=True)
                expect(show).to_have_attribute("data-score-available", "true")
                expect(reader).to_have_count(0)
                show.click()
            for name in ("Staff score", "Guitar tab score", "Fretboard score"):
                expect(reader.get_by_role("region", name=name, exact=True)).to_be_visible()
            settings = page.get_by_role("button", name="Score display settings", exact=True)
            settings.click()
            picker = page.locator(".score-picker")
            expect(picker.get_by_role("button", name="Beside", exact=True)).to_have_attribute("aria-pressed", "true")
            settings.press("Escape")
            if width == 320:
                assert reader.evaluate("el => el.previousElementSibling.classList.contains('pr-video')")
            else:
                assert reader.evaluate("""el => {
                    const video = document.querySelector('.pr-stage > .pr-video').getBoundingClientRect();
                    const score = el.getBoundingClientRect();
                    return score.left > video.right && Math.abs(score.top - video.top) < 2;
                }"""), "The default score should sit beside the video on desktop"
            set_score_options(page, placement="Under")
            for view, selector in (("Guitar tab", ".sc-playback-tab"), ("Fretboard", ".sc-playback-fretboard")):
                set_score_options(page, view=view)
                drawing = reader.locator(selector)
                playhead = reader.locator(".sc-score-playhead")
                page.evaluate("window.__practiceSim.adapter.seek(1000)")
                expect(playhead).to_have_attribute("data-playhead-time", "2000")
                page.evaluate("window.__practiceSim.adapter.seek(2450)")
                expect(playhead).to_have_attribute("data-playhead-time", "2450")
                page.evaluate("document.fonts.ready")
                frame = drawing.get_attribute("viewBox")
                height = reader.bounding_box()["height"]
                if view == "Guitar tab":
                    chord = drawing.get_by_role("button", name="A♭7", exact=True)
                    assert chord.evaluate("""cue => cue.getAttribute('x') ===
                        cue.ownerSVGElement.querySelector('.sc-score-playhead').getAttribute('x1')""")
                    if width > 600:
                        assert drawing.evaluate("""svg => {
                            const rules = [...svg.querySelectorAll('.sc-staff-rule')];
                            const bounds = rules.map(node => node.getBoundingClientRect());
                            return Math.max(...bounds.map(b => b.right)) - Math.min(...bounds.map(b => b.left))
                                >= svg.getBoundingClientRect().width * 0.92;
                        }"""), "The desktop drawing should use the available width"
                    notes = drawing.get_by_role("group", name="4/4 bar in guitar tab").first.locator(".sc-tab-note text")
                    expect(notes).to_have_count(16)
                    assert notes.evaluate_all("""notes => notes.every((note, i) => {
                        if (!i) return true;
                        const prev = notes[i - 1].getBoundingClientRect();
                        return note.getBoundingClientRect().left - prev.right >= 1;
                    })"""), "Adjacent two-digit frets should have visible space between them"
                    expect(drawing.locator(".sc-tab-note rect")).to_have_count(0)
                    page.evaluate("window.__practiceSim.adapter.seek(5550)")
                    expect(playhead).to_have_attribute("data-playhead-time", "5550")
                    text = drawing.get_by_role("button", name="Resolve to B♭7", exact=True)
                    assert text.evaluate("""cue => {
                        const style = getComputedStyle(cue);
                        return style.fontFamily.includes('Avenir Next') && style.fontStyle === 'italic' &&
                            style.fontWeight === '400' && cue.getAttribute('x') ===
                            cue.ownerSVGElement.querySelector('.sc-score-playhead').getAttribute('x1');
                    }""")
                else:
                    cue_context = reader.get_by_role("group", name="Current chord and instruction")
                    expect(cue_context).to_have_text("A♭7")
                    cluster = reader.get_by_role("combobox", name=re.compile(r"nearby cues"))
                    cluster.select_option("2451")
                    expect(playhead).to_have_attribute("data-playhead-time", "2451")
                    expect(cue_context).to_have_text("A♭7Light touch")
                    hints = drawing.locator(".sc-fretboard-note text")
                    expect(hints).to_have_text(["F", "G♭", "G"])
                    note = drawing.locator(".sc-fretboard-note[data-sounding=true]")
                    expect(note.locator("text")).to_have_text("G")
                    assert note.locator("ellipse").bounding_box()["width"] >= 16
                    first_window = drawing.locator(".sc-fretboard-label").first.text_content()
                    page.evaluate("window.__practiceSim.adapter.seek(2750)")
                    expect(playhead).to_have_attribute("data-playhead-time", "2750")
                    expect(hints).to_have_text(["F", "G♭", "G"])
                    expect(note.locator("text")).to_have_text("F")
                    expect(drawing.locator(".sc-fretboard-label").first).to_have_text(first_window)
                    assert drawing.evaluate("""svg => {
                        const xs = Array.from(svg.querySelectorAll('line.sc-fretboard-wire'), wire => wire.x1.baseVal.value);
                        const neck = svg.querySelector('.sc-fretboard-neck').getBoundingClientRect();
                        return xs.length > 2 && xs.slice(2).every((x, i) => x - xs[i + 1] < xs[i + 1] - xs[i])
                            && neck.width > svg.getBoundingClientRect().width * .72;
                    }"""), "The tapered neck should fill most of the diagram"
                    page.evaluate("window.__practiceSim.adapter.seek(5300)")
                    expect(playhead).to_have_attribute("data-playhead-time", "5300")
                    expect(cue_context).to_have_text("A♭7Keep the top line even")
                    expect(hints).to_have_text(["E♭", "B♭"])
                    expect(note).to_have_count(0)
                    expect(drawing.locator(".sc-fretboard-label").first).to_have_text("6")
                    hint = drawing.get_by_role("button", name="Play E♭4, G string, fret 8")
                    hint.tap() if width == 320 else hint.click()
                    page.wait_for_function("window.noteAudioContext?.state === 'running'")
                    hint.press("Space")
                    assert page.evaluate("window.noteAuditions.map(Math.round)") == [63, 63]
                    unmarked = drawing.get_by_role("button", name="Play D4, G string, fret 7")
                    unmarked.tap() if width == 320 else unmarked.click()
                    assert unmarked.evaluate("el => getComputedStyle(el).outlineStyle === 'none'")
                    unmarked.press("ArrowRight")
                    expect(hint).to_be_focused()
                    page.keyboard.press("Enter")
                    drawing.get_by_role("button", name="Play E4, e string, open").click()
                    assert page.evaluate("window.noteAuditions.map(Math.round)") == [63, 63, 62, 63, 64]
                    expect(playhead).to_have_attribute("data-playhead-time", "5300")
                    text = reader.get_by_role("button", name=re.compile(r"Seek to G7 · Resolve to B♭7"))
                    assert text.bounding_box()["height"] >= 44
                    text.press("Enter")
                    expect(playhead).to_have_attribute("data-playhead-time", "5550")
                    expect(cue_context).to_have_text("G7Resolve to B♭7")
                    assert cue_context.locator("span").evaluate("""cue => {
                        const style = getComputedStyle(cue);
                        return style.fontFamily.includes('Avenir Next') && style.fontStyle === 'italic' &&
                            cue.scrollHeight <= cue.clientHeight;
                    }""")
                    assert text.evaluate("""button => {
                        const dot = button.nextElementSibling.getBoundingClientRect();
                        const cursor = button.closest('.sc-instrument-rail')
                            .querySelector('.sc-instrument-cursor').getBoundingClientRect();
                        return Math.abs(dot.left + dot.width / 2 - cursor.left - cursor.width / 2) < 1;
                    }"""), "The cue mark should share the playhead's exact timestamp position"
                    expect(drawing).to_have_attribute("aria-label", re.compile(r"D string, fret 8"))
                    expect(drawing).to_have_attribute("aria-label", re.compile(r"G string, fret 8"))
                    markers = note.locator("ellipse")
                    expect(markers).to_have_count(2)
                    assert markers.evaluate_all("""markers => {
                        const [top, bottom] = markers.map(marker => marker.getBoundingClientRect())
                            .sort((a, b) => a.top - b.top);
                        return top.bottom < bottom.top;
                    }"""), "Adjacent strings should have separate markers"
                    reader.get_by_role("button", name=re.compile("Seek to Dm7")).click()
                    expect(playhead).to_have_attribute("data-playhead-time", "8350")
                    expect(cue_context).to_contain_text("Dm7")
                page.evaluate("window.__practiceSim.adapter.seek(9250)")
                expect(playhead).to_have_attribute("data-playhead-time", "8400")
                assert drawing.get_attribute("viewBox") == frame
                assert reader.bounding_box()["height"] == height
            set_score_options(page, placement="On video")
            assert reader.evaluate("""el => {
                const panel = el.getBoundingClientRect();
                const video = el.parentElement.getBoundingClientRect();
                return panel.top >= video.top && panel.bottom <= video.bottom;
            }"""), "Fretboard overlay should fit inside the video"
            video_host = page.get_by_test_id("video-host")
            video_host.evaluate("node => window.originalVideoHost = node")
            set_score_options(page, placement="Beside")
            for view in ("Staff", "Guitar tab", "Fretboard", "Piano"):
                set_score_options(page, view=view)
                expect(reader).to_be_visible()
                expect(reader.get_by_text("Dense guitar study", exact=True)).to_have_count(0)
                if view in ("Staff", "Guitar tab"):
                    expect(reader.locator(".sc-current-measure")).to_have_count(0)
                else:
                    assert reader.locator(".sc-instrument-active-bar").evaluate("""bar => {
                        const background = getComputedStyle(bar).backgroundColor;
                        return background !== 'rgba(0, 0, 0, 0)' &&
                            background !== getComputedStyle(bar.closest('.sc-sheet-reader')).backgroundColor;
                    }""")
                assert reader.locator(".sc-score-playhead").evaluate("""line => {
                    const style = getComputedStyle(line);
                    return (line instanceof SVGElement ? style.stroke : style.backgroundColor) === 'rgb(255, 198, 116)';
                }"""), f"{view} uses Studio’s amber playback cursor"
                assert video_host.evaluate("node => node === window.originalVideoHost")
                if view == "Staff":
                    page.evaluate("window.__practiceSim.adapter.seek(8350)")
                    staff = reader.get_by_role("group", name="Playback staff")
                    expect(staff.locator(".sc-current-measure")).to_have_count(0)
                    expect(staff.locator(".sc-score-playhead")).to_have_attribute("data-playhead-time", "8350")
                    late_chord = staff.get_by_role("button", name="Dm7", exact=True)
                    expect(late_chord).to_have_attribute("text-anchor", "end")
                    expect(late_chord.locator(".sc-chord-quality")).to_have_text("7")
                    assert late_chord.evaluate("""cue => getComputedStyle(cue).fontFamily.startsWith('Georgia')
                        && [...cue.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
                            .map(node => node.textContent).join('') === 'Dm'
                        && cue.getAttribute('x') === cue.ownerSVGElement.querySelector('.sc-score-playhead').getAttribute('x1')""")
                    assert staff.locator(".sc-staff-clef").first.evaluate(
                        "clef => getComputedStyle(clef).fontFamily === 'Bravura' && clef.getBBox().height > 36")
                    assert staff.get_by_role("button", name="Resolve to B♭7", exact=True).evaluate("""cue => {
                        const box = cue.getBBox();
                        const style = getComputedStyle(cue);
                        return style.fontFamily.includes('Avenir Next') && style.fontStyle === 'italic' &&
                            box.x >= 0 && box.x + box.width <= cue.ownerSVGElement.viewBox.baseVal.width;
                    }""")
                    assert staff.evaluate("""svg => {
                        const staff = svg.querySelector('.sc-staff-rule').getBoundingClientRect();
                        return staff.width >= svg.getBoundingClientRect().width * .9;
                    }"""), "The beside staff should fill the notation panel"
                if width <= 1000:
                    assert reader.evaluate("el => el.previousElementSibling.classList.contains('pr-video')")
                else:
                    assert reader.evaluate("""el => {
                        const video = document.querySelector('.pr-stage > .pr-video').getBoundingClientRect();
                        const score = el.getBoundingClientRect();
                        return score.left > video.right && Math.abs(score.top - video.top) < 2;
                    }"""), "Beside score should align with the top of the video"
            piano = reader.get_by_role("group", name=re.compile("Piano keyboard"))
            page.evaluate("window.__practiceSim.adapter.seek(5550)")
            expect(piano.locator('[data-lit=true]')).to_have_count(2)
            expect(piano).to_have_attribute("aria-label", re.compile(r"B♭3.*E♭4"))
            expect(reader.get_by_role("group", name="Current chord and instruction")).to_have_text("G7Resolve to B♭7")
            keyboard = piano.locator(".sc-piano-keys")
            keys = keyboard.locator("[data-midi]")
            key = piano.get_by_role("button", name="Play E♭4", exact=True)
            key.tap() if width == 320 else key.click()
            key.press("ArrowRight")
            expect(piano.get_by_role("button", name="Play E4", exact=True)).to_be_focused()
            page.keyboard.press("Enter")
            assert page.evaluate("window.noteAuditions.map(Math.round)") == [63, 63, 62, 63, 64, 63, 64]
            expect(reader.locator(".sc-instrument-cursor")).to_have_attribute("data-playhead-time", "5550")
            key_count = keys.count()
            height = reader.bounding_box()["height"]
            page.evaluate("window.__practiceSim.adapter.seek(6450)")
            expect(piano).to_have_attribute("aria-label", "Piano keyboard · C1")
            lower_scroll = piano.evaluate("el => el.scrollLeft")
            page.evaluate("window.__practiceSim.adapter.seek(7050)")
            expect(piano).to_have_attribute("aria-label", "Piano keyboard · G7")
            assert piano.evaluate("el => el.scrollLeft") > lower_scroll
            page.evaluate("window.__practiceSim.adapter.seek(9250)")
            expect(piano).to_have_attribute("aria-label", "Piano keyboard · Rest")
            expect(keys).to_have_count(key_count)
            assert reader.bounding_box()["height"] == height
            set_score_options(page, placement="On video")
            assert reader.evaluate("""el => {
                const panel = el.getBoundingClientRect();
                const video = el.parentElement.getBoundingClientRect();
                return panel.top >= video.top && panel.bottom <= video.bottom;
            }"""), "Piano overlay should fit inside the video"
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

            set_score_options(page, view="Staff")
            settings = page.get_by_role("button", name="Score display settings")
            settings.click()
            page.locator(".score-picker").get_by_role("button", name="Guitar tab", exact=True).click()
            settings.press("Escape")
            stack = page.get_by_role("region", name="Playback score", exact=True)
            for placement in ("Under", "Beside", "On video"):
                set_score_options(page, placement=placement)
                for at in (2450, 5550):
                    page.evaluate("at => window.__practiceSim.adapter.seek(at)", at)
                    expect(stack.locator(f'.sc-score-playhead[data-playhead-time="{at}"]')).to_have_count(2)
                    assert_notation_aligned(stack)
                    assert stack.evaluate("""score => {
                        const signature = name => [...score.querySelectorAll(`[aria-label="${name} score"] .sc-staff-meter text`)]
                            .slice(0, 2).map(digit => [digit.textContent, getComputedStyle(digit).fontFamily, getComputedStyle(digit).fontSize]);
                        const staff = signature('Staff');
                        const tab = signature('Guitar tab');
                        return staff.length === 2 && staff.every((digit, i) => digit[1] === 'Bravura' &&
                            digit.every((value, j) => value === tab[i]?.[j]));
                    }"""), "Staff and tab should use the same engraved meter digits"
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

            page.get_by_role("button", name="Edit score").click()
            editor = page.get_by_role("region", name="Free-time score")
            preview = editor.get_by_role("group", name="Bar preview")
            bar_one = editor.get_by_role("button", name=re.compile(r"^Select barline 1 at"))
            bar_one.click()
            expect(preview.get_by_text("Preview · Bar 1")).to_be_visible()
            expect(preview.locator(".sc-printed-note")).to_have_count(16)
            expect(preview.get_by_role("button", name="A♭7", exact=True)).to_be_visible()
            cue = preview.get_by_role("button", name="Keep the top line even", exact=True)
            expect(cue).to_be_visible()
            cue.press("Enter")
            assert page.evaluate("window.__practiceSim.adapter.getTimeMs()") == 2725
            page.evaluate("window.__practiceSim.adapter.seek(5200)")
            expect(preview.get_by_text("Preview · Bar 2")).to_be_visible()
            expect(preview.locator(".sc-printed-note")).to_have_count(4)
            expect(preview.get_by_role("button", name="A♭7", exact=True)).to_have_count(0)
            expect(preview.get_by_role("button", name="G7", exact=True)).to_be_visible()
            expect(preview.get_by_role("button", name="Resolve to B♭7", exact=True)).to_be_visible()
            expect(bar_one).to_have_attribute("aria-pressed", "true")
            assert preview.evaluate("el => el.getBoundingClientRect().right <= innerWidth")
            page.evaluate("window.__practiceSim.adapter.seek(5100)")
            editor.get_by_label("Notation speed").select_option("0.75")
            editor.get_by_role("button", name="Play video", exact=True).click()
            expect(preview.get_by_text("Preview · Bar 2")).to_be_visible()
            page.evaluate("window.__practiceSim.adapter.seek(9500)")
            expect(preview.locator(".sc-bar-staff")).to_have_count(0)
            expect(preview.get_by_text("Preview · Bar 1")).to_be_visible()
            editor.get_by_role("button", name="Pause video", exact=True).click()
            editor.get_by_role("button", name="Guitar", exact=True).click()
            head = editor.get_by_role("slider", name="Score playhead")
            head.press("Home")
            expect(head).to_have_value("1000")
            editor.get_by_role("button", name="Select G4 at 0:02.400", exact=True).click()
            fret = editor.get_by_role("button", name="G4, string 3, fret 12", exact=True)
            expect(fret).to_have_attribute("aria-pressed", "true")
            for _ in range(4):
                editor.get_by_role("button", name="Lower instrument range").click()
            expect(fret).to_have_count(0)
            editor.get_by_role("button", name="Select G♭4 at 0:02.200", exact=True).click()
            editor.get_by_role("button", name="Next event", exact=True).click()
            expect(fret).to_have_attribute("aria-pressed", "true")
            expect(head).to_have_value("2400")
            editor.get_by_label("Notation speed").select_option("0.25")
            page.evaluate("""() => {
                const player = window.__practiceSim.adapter;
                player.seek(5550);
                player.play();
            }""")
            strip = editor.get_by_role("group", name="Notes and breaks")
            playing_chord = strip.get_by_role("group", name="Together at 0:05.400", exact=True)
            expect(playing_chord.locator("button[data-playing]")).to_have_count(2)
            assert playing_chord.evaluate("""chord => {
                const strip = chord.closest('.sc-event-strip').getBoundingClientRect();
                const box = chord.getBoundingClientRect();
                return box.left >= strip.left - 1 && box.right <= strip.right + 1;
            }""")
            expect(editor.get_by_role("button", name="E♭4, string 3, fret 8", exact=True)).to_have_attribute("aria-pressed", "true")
            page.evaluate("window.__practiceSim.adapter.seek(6500)")
            expect(strip.get_by_role("button", name="Select C1 at 0:06.400")).to_have_attribute("aria-current", "step")
            page.evaluate("window.__practiceSim.adapter.pause()")
            expect(strip.get_by_role("button", name="Select G4 at 0:02.400")).to_have_attribute("aria-current", "step")
            page.get_by_role("button", name="Done editing", exact=True).click()
            staff_row.click()
            expect(page.get_by_role("button", name="Hide score", exact=True)).to_be_visible()
            expect(reader.locator(".sc-printed-note")).to_have_count(2)
            expect(reader.locator(".sc-playback-tab,.sc-playback-fretboard")).to_have_count(0)
            for placement in ("Under", "Beside", "On video"):
                set_score_options(page, placement=placement)
                chord = reader.get_by_role("button", name="F♯m7", exact=True)
                expect(chord).to_be_visible()
                assert chord.evaluate("""label => {
                    const svg = label.ownerSVGElement;
                    const beams = [...svg.querySelectorAll('g[aria-hidden=true] > path[stroke-width="3.6"]')];
                    const box = label.getBoundingClientRect();
                    return beams.length && box.top >= svg.getBoundingClientRect().top &&
                        beams.every(beam => box.bottom < beam.getBoundingClientRect().top - 1);
                }"""), "The full chord label should clear the beams and stay inside the drawing"
            settings.click()
            picker = page.locator(".score-picker")
            for view in ("Guitar tab", "Fretboard"):
                expect(picker.get_by_role("button", name=view, exact=True)).to_have_attribute("aria-pressed", "false")
            settings.press("Escape")
            guitar_row.click()
            expect(reader.locator(".sc-playback-tab")).to_be_visible()


def check_custom_tempo(browser, base):
    stamp = "2026-01-01T00:00:00Z"
    video_id = "aaaaaaaaaaa"
    video = dict(videoId=video_id, title="Long synthetic guitar practice video",
                 channel="Practice", durationMs=16000, lastPositionMs=0, speed=1,
                 range=dict(startMs=None, endMs=None, enabled=False), lastLoopId=None,
                 createdAt=stamp, updatedAt=stamp, lastOpenedAt=stamp)
    score = [dict(id=str(UUID(int=i, version=4)), at=at, midi=None, release=None,
                  bar=dict(meter="4/4", tuplets=[]))
             for i, at in enumerate((1000, 3000, 5000), 1)]
    item = dict(videoId=video_id, id="tempo-study", name="Long phrase with timed bars",
                notes="", startMs=1000, endMs=6000, createdAt=stamp, updatedAt=stamp, score=score)
    backup = dict(format="LoopMe", version=6, videos=[video], items=[item])

    def wait_for_saved_speed(page, rate):
        page.wait_for_function("""([videoId, rate]) => new Promise(resolve => {
            const request = indexedDB.open('loopme:' + new URL('.', document.baseURI).pathname);
            request.onsuccess = () => {
                const database = request.result;
                const read = database.transaction('videos').objectStore('videos').get(videoId);
                read.onsuccess = () => { database.close(); resolve(read.result?.speed === rate); };
                read.onerror = () => { database.close(); resolve(false); };
            };
            request.onerror = () => resolve(false);
        })""", arg=[video_id, rate])

    for width in (320, 1440):
        with browser.new_context(viewport={"width": width, "height": 900}) as context:
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="tempo.json",
                mimeType="application/json", buffer=json.dumps(backup).encode()))
            expect(page.get_by_text("Restored 1 videos and 1 items.")).to_be_visible()
            page.goto(base + "#/video/" + video_id + "?sim=1")
            page.get_by_test_id("loop-row").locator(".pr-loop-row").click()
            percent = page.get_by_label("Playback speed percentage")
            bpm = page.get_by_label("Estimated current BPM")
            expect(bpm).to_have_value("120")
            page.get_by_role("button", name="Speed presets").click()
            page.get_by_role("button", name="Custom…", exact=True).click()
            expect(percent).to_be_focused()
            percent.fill("82.5")
            percent.press("Enter")
            expect(bpm).to_have_value("99")
            assert page.evaluate("window.__practicePlayer.getRate()") == 0.825
            wait_for_saved_speed(page, 0.825)
            page.reload()
            expect(percent).to_have_value("82.5")
            expect(bpm).to_have_value("99")
            if not page.evaluate("window.__practicePlayer.isPlaying()"):
                page.get_by_test_id("play").click()
            position = page.evaluate("window.__practicePlayer.getTimeMs()")
            bpm.fill("90")
            bpm.press("Enter")
            assert abs(page.evaluate("window.__practicePlayer.getTimeMs()") - position) < 500
            expect(percent).to_have_value("75")
            assert page.evaluate("window.__practicePlayer.isPlaying()")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            controls = page.get_by_role("group", name="Playback speed and tempo")
            assert controls.bounding_box()["width"] <= width
            wait_for_saved_speed(page, 0.75)
            page.reload()
            expect(percent).to_have_value("75")


def check_pickup_and_ending(browser, base):
    stamp = "2026-01-01T00:00:00Z"
    video_id = "aaaaaaaaaaa"
    video = dict(videoId=video_id, title="Pickup and ending study", channel="Practice",
                 durationMs=0, lastPositionMs=0, speed=1,
                 range=dict(startMs=None, endMs=None, enabled=False), lastLoopId=None,
                 createdAt=stamp, updatedAt=stamp, lastOpenedAt=stamp)

    def event(id_value, at, **fields):
        return dict(id=str(UUID(int=id_value, version=4)), at=at, midi=None, release=None) | fields

    score = [event(i, at, bar=dict(meter="4/4", tuplets=[]))
             for i, at in enumerate((1000, 3000, 5000), 1)]
    score += [event(4, 500, midi=71, string=0, fret=7),
              event(5, 750, midi=69, string=0, fret=5, release=1250),
              event(6, 4750, midi=67, string=0, fret=3, release=5250),
              event(7, 5250, midi=64, string=0, fret=0, release=5500)]
    item = dict(videoId=video_id, id="pickup-study", name="Pickup study", notes="",
                startMs=400, endMs=6000, createdAt=stamp, updatedAt=stamp, score=score)
    backup = dict(format="LoopMe", version=1, videos=[video], items=[item])
    for width in (320, 1728):
        with browser.new_context(viewport={"width": width, "height": 900}) as context:
            context.add_init_script("""(() => {
                window.scoreVoices = [];
                const create = AudioContext.prototype.createOscillator;
                AudioContext.prototype.createOscillator = function () {
                    const voice = create.call(this);
                    const start = voice.start.bind(voice);
                    voice.start = (time) => {
                        window.scoreVoices.push([Math.round(69 + 12 * Math.log2(voice.frequency.value / 440)), time]);
                        start(time);
                    };
                    return voice;
                };
            })()""")
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="pickup.json",
                mimeType="application/json", buffer=json.dumps(backup).encode()))
            expect(page.get_by_text("Restored 1 videos and 1 items.")).to_be_visible()
            route = base + "#/video/" + video_id + "?sim=1"
            page.goto(route)
            row = page.get_by_test_id("loop-row").locator(".pr-loop-row")
            row.click()
            if width == 320:
                page.get_by_role("button", name="Show score", exact=True).click()
            reader = page.get_by_role("region", name="Playback score", exact=True)
            for view in ("Staff score", "Guitar tab score"):
                panel = reader.get_by_role("region", name=view, exact=True)
                expect(panel.get_by_text("Pickup", exact=True)).to_be_visible()
            page.get_by_role("button", name="Edit score", exact=True).click()
            editor = page.get_by_role("region", name="Free-time score")
            bars = editor.get_by_role("region", name="Bars")
            expect(bars.get_by_role("button", name=re.compile(r"^Seek to pickup at"))).to_be_visible()
            bars.get_by_role("button", name="Customize pickup", exact=True).click()
            expect(bars.get_by_text("Preview · Pickup")).to_be_visible()
            expect(bars.get_by_role("button", name=re.compile(r"^Select barline 1 at"))).to_contain_text("0:01.0")
            pickup_length = bars.get_by_label("Pickup length", exact=True)
            expect(pickup_length).to_have_value("4")
            pickup_length.select_option("6")
            expect(pickup_length).to_have_value("6")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(pickup_length).to_have_value("4")
            expect(editor.get_by_role("button", name="B4 at 500 milliseconds", exact=True)).to_be_visible()
            for view in ("Staff score", "Guitar tab score"):
                panel = reader.get_by_role("region", name=view, exact=True)
                expect(panel.get_by_text("Pickup", exact=True)).to_be_visible()
            page.evaluate("window.__practiceSim.adapter.seek(1030)")
            tied = reader.get_by_role("button", name=re.compile(r"^A4, .*tied"), exact=False)
            expect(tied).to_have_count(2)
            page.evaluate("window.__practiceSim.adapter.seek(5100)")
            expect(bars.get_by_text("Preview · Bar 3")).to_be_visible()
            expect(tied).to_have_count(0)
            for view in ("Staff score", "Guitar tab score"):
                panel = reader.get_by_role("region", name=view, exact=True)
                expect(panel.locator("[data-final-barline]")).to_have_count(1)
                expect(panel.get_by_role("button", name=re.compile(r"^G4, .*tied"))).to_be_visible()
            expect(editor.get_by_role("button", name="Seek to automatic score end")).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            later = editor.get_by_role("button", name="Select G4 at 0:04.750", exact=True)
            later.click()
            expect(editor.get_by_role("slider", name="Score playhead")).to_have_value("4750")
            assert page.evaluate("window.__practiceSim.adapter.getTimeMs()") == 4750
            expect(reader.locator('[data-lit="true"][aria-label^="G4,"]')).to_have_count(2)
            later.press("ArrowLeft")
            expect(editor.get_by_role("slider", name="Score playhead")).to_have_value("750")
            assert page.evaluate("window.__practiceSim.adapter.getTimeMs()") == 750
            expect(reader.locator('[data-lit="true"][aria-label^="A4,"]')).to_have_count(2)
            editor.get_by_role("button", name="Piano", exact=True).click()
            editor.get_by_role("button", name="Add grace notes", exact=True).click()
            for pitch in ("C4", "D4"):
                editor.get_by_role("button", name=pitch, exact=True).click()
            draft = editor.get_by_role("group", name="Grace note sequence", exact=True)
            expect(draft).to_have_text(re.compile(r"C4.*D4.*A4.*Main note"))
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            editor.get_by_role("button", name="Finish grace notes", exact=True).click()
            grace = reader.get_by_role("group", name="Grace notes C4, D4", exact=True)
            expect(grace).to_have_count(2)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(grace).to_have_count(0)
            editor.get_by_role("button", name="Redo", exact=True).click()
            expect(grace).to_have_count(2)
            expect(editor.get_by_role("button", name="A4 at 750 milliseconds", exact=True)).to_be_visible()
            editor.get_by_label("Notation speed", exact=True).select_option("0.5")
            page.evaluate("window.scoreVoices = []")
            editor.get_by_role("button", name="Play score", exact=True).click()
            page.wait_for_function("window.scoreVoices.length >= 3")
            voices = page.evaluate("window.scoreVoices.slice(0, 3)")
            assert [voice[0] for voice in voices] == [60, 62, 69], voices
            assert all(abs(after[1] - before[1] - 0.11) < .005 for before, after in zip(voices, voices[1:])), voices
            editor.get_by_role("button", name="Stop score", exact=True).click()
            page.get_by_role("button", name="Done editing", exact=True).click()
            page.reload()
            row.click()
            expect(reader.locator(".sc-measure-number").filter(has_text="Pickup")).to_have_count(2)
            page.evaluate("window.__practiceSim.adapter.seek(750)")
            expect(grace).to_have_count(2)
            if width == 1728:
                page.evaluate("""Object.defineProperty(navigator, 'share', { configurable: true,
                    value: async ({url}) => { window.pickupShareURL = url } })""")
                page.get_by_role("button", name="Share video", exact=True).click()
                page.get_by_role("dialog").get_by_role("button", name="Share…").click()
                page.wait_for_function("!!window.pickupShareURL")
                link = page.evaluate("window.pickupShareURL")
                with browser.new_context(viewport={"width": 390, "height": 844}) as recipient:
                    guest = recipient.new_page()
                    guest.goto(base + "#" + urlsplit(link).fragment)
                    enable_youtube(guest)
                    guest.get_by_role("button", name="Show score", exact=True).click()
                    score = guest.get_by_role("region", name="Playback score", exact=True)
                    expect(score.locator(".sc-measure-number").filter(has_text="Pickup")).to_have_count(2)
                    expect(score.get_by_role("group", name="Grace notes C4, D4", exact=True)).to_have_count(2)


def check_library_scores(browser, base):
    stamp = "2026-01-01T00:00:00Z"
    video_id = "aaaaaaaaaaa"
    video = dict(videoId=video_id, title="Long guitar practice video with scored and unscored passages",
                 channel="Practice", durationMs=16000, lastPositionMs=0, speed=1,
                 range=dict(startMs=None, endMs=None, enabled=False), lastLoopId=None,
                 createdAt=stamp, updatedAt=stamp, lastOpenedAt=stamp)

    def scored(i, name, start, end, midi, starred=False):
        score = [dict(id=str(UUID(int=i, version=4)), at=start, midi=midi, release=end,
                      string=0, fret=midi-64)]
        return dict(videoId=video_id, id=f"loop-{i}", name=name, notes="", startMs=start, endMs=end,
                    createdAt=stamp, updatedAt=stamp, score=score, tags=["practice"], starred=starred)

    items = [scored(1, "Opening phrase with a long name", 1000, 3000, 64, True),
             scored(2, "Later phrase", 5000, 7000, 67),
             dict(videoId=video_id, id="bookmark", name="Start bookmark", notes="", startMs=100,
                  endMs=None, createdAt=stamp, updatedAt=stamp, tags=["practice"]),
             dict(videoId=video_id, id="unscored", name="Unscored phrase", notes="", startMs=9000,
                  endMs=11000, createdAt=stamp, updatedAt=stamp, tags=["practice"])]
    backup = dict(format="LoopMe", version=3, videos=[video], items=items)
    for width in (320, 1440):
        with browser.new_context(viewport={"width": width, "height": 900}) as context:
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="library-scores.json", mimeType="application/json",
                buffer=json.dumps(backup).encode()))
            expect(page.get_by_text("Restored 1 videos and 4 items.")).to_be_visible()
            page.goto(base + "#/library?sim=1")
            rows = page.get_by_test_id("lib-row")
            expect(rows).to_have_count(4)
            expect(rows.locator(".pr-lrow-score")).to_have_count(2)
            query = page.get_by_test_id("lib-search")
            query.fill("phrase")
            scored_filter = page.get_by_role("button", name="Has score", exact=True)
            scored_filter.click()
            expect(rows).to_have_count(2)
            page.get_by_role("button", name="Starred", exact=True).click()
            expect(rows).to_have_count(1)
            page.reload()
            expect(scored_filter).to_have_attribute("aria-pressed", "true")
            expect(rows).to_have_count(1)
            page.get_by_role("button", name="All", exact=True).click()
            expect(rows).to_have_count(3)
            query.fill("")
            expect(rows).to_have_count(4)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            rows.filter(has_text="Start bookmark").locator("[data-row]").click()
            player = page.get_by_test_id("lib-player")
            show = player.get_by_role("button", name="Show score", exact=True)
            if width == 320:
                expect(show).to_have_attribute("data-score-available", "true")
                show.click()
            page.wait_for_function("!!window.__practiceSim")
            page.evaluate("window.__practiceSim.adapter.pause()")
            source = player.get_by_test_id("library-score-source")
            def seek(at):
                page.evaluate("at => window.__practiceSim.adapter.seek(at)", at)
            seek(100)
            expect(player.get_by_text("No score at this position", exact=True)).to_be_visible()
            expect(source).to_have_count(0)
            seek(1500)
            expect(source).to_contain_text("Opening phrase with a long name")
            expect(player.get_by_role("region", name="Staff score")).to_be_visible()
            expect(player.get_by_role("region", name="Guitar tab score")).to_be_visible()
            if width == 320:
                assert player.get_by_role("group", name="Playback", exact=True).bounding_box()["y"] < source.bounding_box()["y"]
            seek(4000)
            expect(player.get_by_text("No score at this position", exact=True)).to_be_visible()
            expect(source).to_have_count(0)
            seek(5500)
            expect(source).to_contain_text("Later phrase")
            seek(12000)
            expect(source).to_have_count(0)
            expect(player.get_by_text("No score at this position", exact=True)).to_be_visible()
            rows.filter(has_text="Unscored phrase").locator("[data-row]").click()
            expect(source).to_have_count(0)
            expect(player.locator("[data-score-available]")).to_have_count(0)
            rows.filter(has_text="Opening phrase").locator("[data-row]").click()
            expect(source).to_contain_text("Opening phrase with a long name")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if width == 1440:
                page.evaluate("""Object.defineProperty(navigator, 'share', { configurable: true,
                    value: async ({url}) => { window.libraryScoreLink = url } })""")
                rows.filter(has_text="Opening phrase").get_by_role("button", name="Select more passages with Opening phrase with a long name").click()
                page.get_by_role("dialog").get_by_role("button", name="Share…").click()
                page.wait_for_function("!!window.libraryScoreLink")
                link = page.evaluate("window.libraryScoreLink")
                with browser.new_context(viewport={"width": 390, "height": 844}) as recipient:
                    guest = recipient.new_page()
                    guest.goto(base + "#" + urlsplit(link).fragment)
                    enable_youtube(guest)
                    guest.get_by_role("button", name="Add to my library").click()
                    guest.goto(base + "#/library?score=1&sim=1")
                    expect(guest.get_by_test_id("lib-row")).to_have_count(1)
                    expect(guest.get_by_test_id("lib-row").locator(".pr-lrow-score")).to_be_visible()


def check_sextuplet(browser, base):
    stamp = "2026-01-01T00:00:00Z"
    video_id = "aaaaaaaaaaa"
    video = dict(videoId=video_id, title="Sextuplet study", channel="Practice", durationMs=0,
                 lastPositionMs=0, speed=1, range=dict(startMs=None, endMs=None, enabled=False),
                 lastLoopId=None, createdAt=stamp, updatedAt=stamp, lastOpenedAt=stamp)
    timings = (1505, 1596, 1669, 1756, 1834, 1912)
    score = [dict(id=str(UUID(int=i, version=4)), at=at, midi=None, release=None,
                  bar=dict(meter="4/4", tuplets=[])) for i, at in enumerate((1000, 3000), 1)]
    score += [dict(id=str(UUID(int=i, version=4)), at=at, midi=midi, release=2000 if i == 8 else None)
              for i, (at, midi) in enumerate(zip(timings, (60, 62, 64, 65, 67, 69)), 3)]
    item = dict(videoId=video_id, id="sextuplet", name="Sextuplet study", notes="", startMs=1000,
                endMs=3000, createdAt=stamp, updatedAt=stamp, score=score)
    for width in (320, 1728):
        with browser.new_context(viewport={"width": width, "height": 900}) as context:
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="sextuplet.json", mimeType="application/json",
                buffer=json.dumps(dict(format="LoopMe", version=6, videos=[video], items=[item])).encode()))
            expect(page.get_by_text("Restored 1 videos and 1 items.")).to_be_visible()
            page.goto(base + "#/video/" + video_id + "?sim=1")
            page.get_by_test_id("loop-row").locator(".pr-loop-row").click()
            if width == 320:
                page.get_by_role("button", name="Show score", exact=True).click()
            page.get_by_role("button", name="Edit score", exact=True).click()
            editor = page.get_by_role("region", name="Free-time score")
            bars = editor.get_by_role("region", name="Bars")
            bars.get_by_role("button", name=re.compile(r"^Select barline 1 at")).click()
            attacks = editor.locator(".sc-tone:not([data-rest])")
            expect(attacks).to_have_count(6)
            read_attacks = "notes => notes.map(note => note.getAttribute('aria-label'))"
            original = attacks.evaluate_all(read_attacks)
            bars.get_by_label("Beat 2 subdivision").select_option(label="Sextuplet")
            preview = bars.locator(".sc-bar-staff")
            expect(preview.get_by_role("group", name="Sextuplet 6 in the time of 4")).to_have_text("6")
            sixteenths = preview.get_by_role("button", name=re.compile(r"sixteenth$"))
            expect(sixteenths).to_have_count(6)
            expect(preview.locator('path[stroke-width="3.6"]')).to_have_count(1)
            assert attacks.evaluate_all(read_attacks) == original
            for note in sixteenths.all():
                note.press("Shift+Enter")
            bars.get_by_text("Beat and length", exact=True).click()
            expect(bars.get_by_label("Length of C4 1", exact=True).locator("option:checked")).to_have_text("1/6 beat")
            fit = bars.get_by_role("button", name="Fit to beat", exact=True)
            expect(fit).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            fit.click()
            expect(attacks.first).to_have_attribute("aria-label", "C4 at 1500 milliseconds")
            expect(attacks.last).to_have_attribute("aria-label", "A4 at 1917 milliseconds")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(attacks.first).to_have_attribute("aria-label", "C4 at 1505 milliseconds")
            assert attacks.evaluate_all(read_attacks) == original
            if width == 1728:
                page.get_by_role("button", name="Done editing", exact=True).click()
                page.evaluate("""Object.defineProperty(navigator, 'share', { configurable: true,
                    value: async ({url}) => { window.sextupletLink = url } })""")
                page.get_by_role("button", name="Share video", exact=True).click()
                page.get_by_role("dialog").get_by_role("button", name="Share…").click()
                page.wait_for_function("!!window.sextupletLink")
                link = page.evaluate("window.sextupletLink")
                with browser.new_context(viewport={"width": 390, "height": 844}) as recipient:
                    guest = recipient.new_page()
                    guest.goto(base + "#" + urlsplit(link).fragment)
                    enable_youtube(guest)
                    guest.get_by_role("button", name="Show score", exact=True).click()
                    playback = guest.get_by_role("region", name="Playback score")
                    expect(playback.get_by_role("group", name="Sextuplet 6 in the time of 4")).to_be_visible()


def check_thirty_seconds(browser, base):
    stamp = "2026-01-01T00:00:00Z"
    video_id = "aaaaaaaaaaa"
    video = dict(videoId=video_id, title="32nd-note study", channel="Practice", durationMs=0,
                 lastPositionMs=0, speed=1, range=dict(startMs=None, endMs=None, enabled=False),
                 lastLoopId=None, createdAt=stamp, updatedAt=stamp, lastOpenedAt=stamp)
    score = [dict(id=str(UUID(int=i, version=4)), at=at, midi=None, release=None,
                  bar=dict(meter="4/4", tuplets=[])) for i, at in enumerate((1000, 3000), 1)]
    pitches = [(750, 69), (1248, 70), (1316, 69), (1374, 67), (1435, 64)]
    score += [dict(id=str(UUID(int=i, version=4)), at=at, midi=midi,
                   release=1500 if i == 7 else None, string=1, fret=midi-59)
              for i, (at, midi) in enumerate(pitches, 3)]
    item = dict(videoId=video_id, id="fine-grid", name="32nd-note study", notes="", startMs=500, endMs=3000,
                createdAt=stamp, updatedAt=stamp, score=score)
    for width in (320, 1728):
        with browser.new_context(viewport={"width": width, "height": 900}) as context:
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="fine-grid.json", mimeType="application/json",
                buffer=json.dumps(dict(format="LoopMe", version=6, videos=[video], items=[item])).encode()))
            expect(page.get_by_text("Restored 1 videos and 1 items.")).to_be_visible()
            page.goto(base + "#/video/" + video_id + "?sim=1")
            row = page.get_by_test_id("loop-row").locator(".pr-loop-row")
            row.click()
            if width == 320:
                page.get_by_role("button", name="Show score", exact=True).click()
            page.get_by_role("button", name="Edit score", exact=True).click()
            editor = page.get_by_role("region", name="Free-time score")
            bars = editor.get_by_role("region", name="Bars")
            barline = bars.get_by_role("button", name=re.compile(r"^Select barline 1 at"))
            barline.click()
            beat = bars.get_by_label("Beat 1 subdivision")
            attacks = editor.locator(".sc-tone:not([data-rest])")
            expect(attacks).to_have_count(5)
            timings = attacks.evaluate_all("notes => notes.map(note => note.getAttribute('aria-label'))")
            beat.select_option(label="32nd notes")
            preview = bars.locator(".sc-bar-staff")
            expect(preview.get_by_role("button", name="A4, eighth, tied", exact=True)).to_be_visible()
            expect(preview.get_by_role("button", name=re.compile("thirty-second$"))).to_have_count(4)
            beams = preview.locator('g:has(> path[stroke-width="3.6"]) > path')
            expect(beams).to_have_count(3)
            assert attacks.evaluate_all("notes => notes.map(note => note.getAttribute('aria-label'))") == timings
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            reader = page.get_by_role("region", name="Playback score")
            for name in ("Staff score", "Guitar tab score"):
                view = reader.get_by_role("region", name=name, exact=True)
                expect(view.get_by_role("button", name=re.compile("thirty-second$"))).to_have_count(4)
            expect(editor.locator('.sc-grid-beat')).not_to_have_count(0)
            expect(editor.locator('.sc-beat-ruler')).to_be_visible()
            editor.locator('.sc-tone[aria-label="B♭4 at 1248 milliseconds"]').press("Enter")
            expect(preview.get_by_role("button", name="B♭4, thirty-second", exact=True)).to_have_attribute("aria-pressed", "true")
            preview.get_by_role("button", name="A4, eighth, tied", exact=True).locator("ellipse").click()
            for pitch in ("B♭4", "A4", "G4", "E4"):
                preview.get_by_role("button", name=pitch + ", thirty-second", exact=True).press("Shift+Enter")
            expect(preview.locator('[aria-pressed="true"]')).to_have_count(5)
            bars.get_by_text("Beat and length", exact=True).click()
            bars.get_by_role("button", name="Apply timing", exact=True).click()
            expect(editor.locator('.sc-tone[aria-label="B♭4 at 1250 milliseconds"]')).to_have_count(1)
            expect(editor.locator('.sc-tone[aria-label="A4 at 750 milliseconds"]')).to_have_count(1)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(editor.locator('.sc-tone[aria-label="B♭4 at 1248 milliseconds"]')).to_have_count(1)
            editor.get_by_role("button", name="Redo", exact=True).click()
            expect(editor.locator('.sc-tone[aria-label="B♭4 at 1250 milliseconds"]')).to_have_count(1)
            page.reload()
            row.click()
            page.get_by_role("button", name="Edit score", exact=True).click()
            barline.click()
            expect(beat).to_have_value("8")
            if width == 1728:
                editor.get_by_label("Notation speed").select_option("0.5")
                editor.get_by_role("button", name="Select B♭4 at 0:01.250", exact=True).click()
                assert page.evaluate("window.__practiceSim.adapter.getTimeMs()") == 1250
                editor.get_by_role("button", name="Play video", exact=True).click()
                page.wait_for_function("window.__practiceSim.adapter.isPlaying() && window.__practiceSim.adapter.getTimeMs() > 1250")
                page.evaluate("window.__practiceSim.adapter.seek(2850)")
                page.wait_for_function("window.__practiceSim.adapter.isPlaying() && window.__practiceSim.adapter.getTimeMs() < 750")
                editor.get_by_role("button", name="Pause video", exact=True).click()
                page.get_by_role("button", name="Done editing", exact=True).click()
                page.evaluate("""Object.defineProperty(navigator, 'share', { configurable: true,
                    value: async ({url}) => { window.fineGridShareURL = url } })""")
                page.get_by_role("button", name="Share video", exact=True).click()
                page.get_by_role("dialog").get_by_role("button", name="Share…").click()
                page.wait_for_function("!!window.fineGridShareURL")
                fragment = urlsplit(page.evaluate("window.fineGridShareURL")).fragment
                with browser.new_context(viewport={"width": 390, "height": 844}) as recipient:
                    guest = recipient.new_page()
                    guest.goto(base + "#" + fragment)
                    enable_youtube(guest)
                    guest.get_by_role("button", name="Add to my library", exact=True).click()
                    guest.wait_for_url("**/#/video/" + video_id)
                    guest.goto(base + "#/video/" + video_id + "?sim=1")
                    guest.get_by_test_id("loop-row").locator(".pr-loop-row").click()
                    guest.get_by_role("button", name="Show score", exact=True).click()
                    guest.evaluate("window.__practiceSim.adapter.seek(1250)")
                    shared = guest.get_by_role("region", name="Playback score")
                    expect(shared.get_by_role("button", name=re.compile("thirty-second$"))).to_have_count(8)
                    guest.get_by_role("button", name="Edit score", exact=True).click()
                    expect(guest.get_by_role("button", name="Select B♭4 at 0:01.250", exact=True)).to_be_visible()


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
        rule = page.get_by_role("combobox", name="Advance rule for Loop 1")
        for mode, label in [("skip", "Skip"), ("manual", "Manual")]:
            rule.select_option(mode)
            expect(rule).to_have_value(mode)
            if mode == "skip":
                expect(page.get_by_role("button", name="Start practice")).to_be_disabled()
                page.reload()
                expect(rule).to_have_value("skip")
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
    phone.get_by_role("button", name="Speed presets").click()
    phone.get_by_role("button", name="50%", exact=True).click()
    expect(phone.get_by_label("Playback speed percentage")).to_have_value("50")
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


def check_score_transfer(browser, base):
    video_id = "transfer001"
    stamp = "2026-01-01T00:00:00.000Z"
    video = dict(videoId=video_id, title="Practice study", channel="", durationMs=5000,
                 lastPositionMs=1000, speed=1, range=dict(startMs=1000,endMs=3000,enabled=True),
                 lastLoopId=None, createdAt=stamp, updatedAt=stamp, lastOpenedAt=stamp)
    item = dict(videoId=video_id, id="transfer", name="A longer phrase for practicing rhythm and fingering",
                notes="Preserve this", startMs=1000, endMs=3000, createdAt=stamp, updatedAt=stamp)
    note = dict(id=str(UUID(int=1, version=4)), at=1100,midi=60,release=1600,string=2,fret=5)
    chord = dict(id=str(UUID(int=2, version=4)), at=1100,midi=None,release=None,cue=dict(kind="chord",text="C"))
    bar = dict(id=str(UUID(int=3, version=4)), at=1000,midi=None,release=None,bar=dict(meter="4/4",tuplets=[]))
    events = [bar,chord,note]
    update = dict(format="LoopMeScoreUpdate",version=1,videoId=video_id,loopId=item["id"],
                  startMs=1000,endMs=3000,expectedRevision=hashlib.sha256(b"[]").hexdigest(),
                  operation="replace",events=events)
    raw = json.dumps(update,separators=(",",":")).encode()
    route = "#/score-import/s" + base64.urlsafe_b64encode(raw).decode().rstrip("=")
    helper = runpy.run_path(str(Path(__file__).resolve().parents[1] / ".agents/skills/loopme-transcribe/scripts/prepare_score.py"))["prepare"]
    for width in (320, 1280):
        with browser.new_context(viewport={"width":width,"height":900}, permissions=["clipboard-read","clipboard-write"]) as context:
            page = context.new_page()
            page.goto(base + "#/")
            enable_youtube(page)
            page.locator('input[type=file]').set_input_files(dict(name="score.json",mimeType="application/json",
                buffer=json.dumps(dict(format="LoopMe",version=1,videos=[video],items=[item])).encode()))
            expect(page.get_by_text("Restored 1 videos and 1 items.")).to_be_visible()
            page.goto(base + "#/video/" + video_id + "?sim=1")
            page.get_by_test_id("loop-row").locator(".pr-loop-row").click()
            page.get_by_role("button",name="Edit score",exact=True).click()
            editor = page.get_by_role("region",name="Free-time score")
            trigger = editor.get_by_role("button",name="Score JSON",exact=True)
            trigger.focus()
            trigger.press("Space")
            expect(editor.get_by_role("button",name="Copy score context")).to_be_visible()
            editor.get_by_role("button",name="Copy score context").press("Escape")
            expect(trigger).to_be_focused()
            expect(trigger).to_have_attribute("aria-expanded","false")
            trigger.click()
            with page.expect_download() as download:
                editor.get_by_role("button",name="Export score JSON").click()
            exported = json.loads(download.value.path().read_text())
            assert exported["scoreRevision"] == update["expectedRevision"]
            editor.get_by_role("button",name="Copy score context").click()
            assert json.loads(page.evaluate("navigator.clipboard.readText()")) == exported
            prepared = helper(exported, "replace", events)
            editor.get_by_role("button",name="Import score JSON").click()
            editor.get_by_role("textbox",name="Paste score update JSON").fill(json.dumps(prepared))
            editor.get_by_role("button",name="Review update").click()
            expect(editor.get_by_text("3 added · 0 edited · 0 deleted")).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if os.environ.get("SCORE_TRANSFER_SCREENSHOTS"):
                editor.locator(".sc-transfer-panel").screenshot(path=f"/tmp/loopme-score-transfer-{width}.png")
            editor.get_by_role("button",name="Copy import link").click()
            expect(editor.get_by_text("Import link copied.")).to_be_visible()
            copied_link = page.evaluate("navigator.clipboard.readText()")
            assert copied_link.startswith(base + "#/score-import/")
            editor.get_by_role("button",name="Apply update").click()
            expect(editor.locator(".sc-tone")).to_have_count(1)
            editor.get_by_role("button",name="Undo",exact=True).click()
            expect(editor.locator(".sc-tone")).to_have_count(0)
            page.goto(copied_link)
            expect(page.get_by_role("heading",name="Review score update")).to_be_visible()
            page.get_by_role("button",name="Apply update").click()
            expect(page.get_by_text("Score update applied.")).to_be_visible()
            page.reload()
            expect(page.get_by_text("0 added · 0 edited · 0 deleted")).to_be_visible()
    with browser.new_context() as context:
        page = context.new_page()
        page.goto(base + "#/")
        enable_youtube(page)
        page.goto(base + route)
        expect(page.get_by_text("The target saved loop is missing",exact=False)).to_be_visible()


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
                check_score_transfer(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_custom_tempo(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_break_entry(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_score_resize(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_free_time_score(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_pickup_and_ending(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_library_scores(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_sextuplet(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_thirty_seconds(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_guitar_playback_layout(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_shelf_filters(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_mobile_library_sort(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_pasted_video(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check_player_privacy(browser, f"http://127.0.0.1:{server.server_port}/example-repo/")
                check(browser,f"http://127.0.0.1:{server.server_port}/example-repo/",directory)
                print("Passed nested static routes, assets, desktop and phone, timestamps, backups and storage isolation.")
            finally:
                browser.close()
                server.shutdown()
