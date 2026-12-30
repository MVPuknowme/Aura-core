"""Real-browser checks for the independent research workspaces.

Uses synthetic text only. CI runs this with Playwright and the runner's Chrome.
SPEAK_SCREENSHOT_DIR and CHROME_EXECUTABLE are optional local overrides.
"""

import json
import os
from pathlib import Path
import re
import subprocess
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect


ROOT = Path(__file__).resolve().parents[1]
SCREENSHOTS = Path(os.environ.get("SPEAK_SCREENSHOT_DIR", "/tmp/speak-browser-screenshots"))


class WorkspaceBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = subprocess.Popen(
            ["node", "scripts/speak-research-server.mjs"],
            cwd=ROOT, env={**os.environ, "HOST": "127.0.0.1", "PORT": "0"},
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        line = cls.server.stdout.readline()
        match = re.search(r"http://127\.0\.0\.1:\d+", line)
        if not match:
            cls.server.terminate()
            raise RuntimeError(f"Preview server did not start: {line}")
        cls.base = match.group(0)
        cls.runtime = sync_playwright().start()
        options = {"headless": True}
        if os.environ.get("CHROME_EXECUTABLE"):
            options["executable_path"] = os.environ["CHROME_EXECUTABLE"]
        else:
            options["channel"] = "chrome"
        try:
            cls.browser = cls.runtime.chromium.launch(**options)
        except Exception:
            cls.runtime.stop()
            cls.server.terminate()
            cls.server.wait(timeout=5)
            cls.server.stdout.close()
            raise
        print(f"Browser: {cls.browser.version}", flush=True)
        SCREENSHOTS.mkdir(parents=True, exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.runtime.stop()
        cls.server.terminate()
        cls.server.wait(timeout=5)
        cls.server.stdout.close()

    def setUp(self):
        self.context = self.browser.new_context(
            viewport={"width": 1440, "height": 1000}, reduced_motion="reduce",
            color_scheme="light", locale="en-US", accept_downloads=True,
        )
        self.context.add_init_script("""
            window.__unexpectedInputs = [];
            if (window.speechSynthesis) {
                window.speechSynthesis.speak = () => window.__unexpectedInputs.push('speech');
            }
            if (navigator.mediaDevices) {
                navigator.mediaDevices.getUserMedia = () => {
                    window.__unexpectedInputs.push('microphone');
                    return Promise.reject(new Error('Unexpected microphone activation'));
                };
            }
        """)
        self.page = self.context.new_page()
        self.errors = []
        self.external = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("request", lambda request: self.external.append(request.url)
                     if urlsplit(request.url).scheme in ("http", "https")
                     and not request.url.startswith(self.base + "/") else None)

    def tearDown(self):
        try:
            self.assertEqual(self.errors, [], "Unexpected browser exceptions")
            self.assertEqual(self.external, [], "Workspace made an external request")
            if self.page.url != "about:blank":
                self.assertEqual(self.page.evaluate("window.__unexpectedInputs"), [])
        finally:
            self.context.close()

    def goto(self, route):
        response = self.page.goto(self.base + route)
        self.assertEqual(response.status, 200)

    def download(self, selector):
        with self.page.expect_download() as event:
            self.page.locator(selector).click()
        return json.loads(Path(event.value.path()).read_text())

    def capture_layouts(self, name):
        for width, height, suffix in [(1440, 1000, "desktop"), (390, 844, "mobile")]:
            self.page.set_viewport_size({"width": width, "height": height})
            self.page.evaluate("""async () => {
                document.activeElement?.blur();
                window.scrollTo({top: 0, behavior: 'instant'});
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            }""")
            dimensions = self.page.evaluate("""({
                content: document.documentElement.scrollWidth,
                viewport: document.documentElement.clientWidth
            })""")
            self.assertLessEqual(dimensions["content"], dimensions["viewport"] + 1,
                                 f"Horizontal overflow: {name} {suffix}")
            if name == "whisper-review":
                expect(self.page.locator("#stop-window")).to_be_in_viewport()
                expect(self.page.locator("#revoke-window")).to_be_in_viewport()
            self.page.screenshot(path=str(SCREENSHOTS / f"{name}-{suffix}.png"), full_page=True)

    def start_speak(self):
        self.page.locator("#consent").check()
        self.page.locator("#power-button").click()

    def test_speak_stop_confirmation_export_and_source_change(self):
        self.goto("/speak/")
        expect(self.page.locator("#power-label")).to_have_text("OFF")
        expect(self.page.locator("#power-button")).to_be_disabled()
        self.start_speak()
        self.page.locator("#stop-button").click()
        self.page.wait_for_timeout(800)
        expect(self.page.locator("#power-label")).to_have_text("OFF")
        expect(self.page.locator("#candidate-text")).to_contain_text("Start a sample")
        self.start_speak()
        expect(self.page.locator("#candidate-tag")).to_have_text("SYNTHETIC")
        original = self.page.locator("#candidate-text").inner_text()
        self.page.locator("#confirm-button").click()
        expect(self.page.locator("#confirmed-text")).to_have_text(original)
        expect(self.page.locator("#speak-button")).to_be_disabled()
        self.page.locator("#speak-button").evaluate("button => { button.disabled = false; button.click(); }")
        expect(self.page.locator("#message")).to_contain_text("requires verified review authorization")
        metadata = self.download("#export-button")
        self.assertNotIn(original, json.dumps(metadata))
        self.assertEqual(metadata["authorization"], "not-issued")
        self.page.locator("#volume").focus()
        self.page.locator("#volume").press("End")
        expect(self.page.locator("#volume-value")).to_have_text("100%")
        self.capture_layouts("speak-confirmed")
        self.page.locator("#bluetooth-source").check()
        expect(self.page.locator("#consent")).not_to_be_checked()
        expect(self.page.locator("#power-label")).to_have_text("OFF")
        self.page.locator("#consent").check()
        expect(self.page.locator("#power-button")).to_be_disabled()
        self.page.locator("#clear-button").click()
        expect(self.page.locator("#confirmed-text")).to_have_text("Nothing confirmed.")

    def test_speak_expiry_and_navigation_do_not_resume(self):
        self.page.clock.install()
        self.goto("/speak/")
        self.start_speak()
        self.page.clock.fast_forward(301000)
        expect(self.page.locator("#power-label")).to_have_text("OFF")
        expect(self.page.locator("#consent")).not_to_be_checked()
        self.start_speak()
        self.goto("/")
        self.page.go_back()
        expect(self.page.locator("#power-label")).to_have_text("OFF")
        expect(self.page.locator("#consent")).not_to_be_checked()

    def test_jaxon_wording_uncertainty_preferences_and_deletion(self):
        self.goto("/jaxons-aura/")
        expect(self.page.locator("#empty-state")).to_be_visible()
        self.page.locator("[data-example]").first.click()
        expect(self.page.locator("#result-content")).to_be_hidden()
        self.page.locator("#wording").fill("  Fine.  ")
        self.page.locator('input[name="cue"]').first.check()
        self.page.locator("#interpret-button").click()
        self.assertEqual(self.page.locator("#original").text_content(), "  Fine.  ")
        self.assertGreaterEqual(self.page.locator("#possibilities li").count(), 2)
        expect(self.page.locator("#uncertainty")).not_to_be_empty()
        expect(self.page.locator("#cue-result")).to_contain_text("reported by you")
        metadata = self.download("#export-button")
        self.assertNotIn("Fine", json.dumps(metadata))
        self.capture_layouts("jaxon-guidance")
        self.page.locator("#profile").select_option("concise")
        expect(self.page.locator("#result-content")).to_be_hidden()
        self.page.locator("#wording").press("Control+Enter")
        expect(self.page.locator("#result-content")).to_be_visible()
        hostile = '<img src=x onerror="window.__xss = true">'
        self.page.locator("#wording").fill(hostile)
        expect(self.page.locator("#result-content")).to_be_hidden()
        self.page.locator("#direct-button").click()
        self.assertEqual(self.page.locator("#original").text_content(), hostile)
        self.assertEqual(self.page.locator("#original img").count(), 0)
        expect(self.page.locator("#guide-result")).to_be_hidden()
        self.assertIsNone(self.page.evaluate("window.__xss"))
        self.page.locator("#clear-button").click()
        expect(self.page.locator("#wording")).to_have_value("")
        expect(self.page.locator("#result-content")).to_be_hidden()

    def test_jaxon_long_unicode_input_and_navigation(self):
        self.goto("/jaxons-aura/")
        self.page.locator("#wording").fill("🌱" * 2001)
        self.page.locator("#interpret-button").click()
        expect(self.page.locator("#input-error")).to_be_visible()
        expect(self.page.locator("#result-content")).to_be_hidden()
        self.assertEqual(len(self.page.locator("#wording").input_value()), 2001)
        self.page.locator("#wording").fill("Private test wording")
        self.goto("/")
        self.page.go_back()
        expect(self.page.locator("#wording")).to_have_value("")

    def fill_emergency(self):
        values = {
            "incident-description": "Fictional training incident ALPHA-47.",
            "observed-facts": "A training observer saw a closed practice area.",
            "unverified-reports": "A second participant reported a drill.",
            "purpose": "Prepare a bounded request for independent review.",
            "source-description": "Manually entered training notes.",
            "requested-actions": "Review these entered facts only.",
            "legal-basis": "Unverified training statement, not a grant.",
        }
        for field, value in values.items():
            self.page.locator("#" + field).fill(value)
        self.page.locator("#operator-role").select_option("police")
        self.page.locator("#consent-status").select_option("not-given")
        self.page.locator("#duration-minutes").select_option("1")

    def test_whisper_emergency_window_request_stop_revoke_and_clear(self):
        self.goto("/whisper-breaker/")
        self.fill_emergency()
        self.page.locator("#start-window").click()
        expect(self.page.locator("#case-status")).to_have_text("Not started")
        self.page.locator("#emergency-declared").check()
        self.page.locator("#start-window").click()
        expect(self.page.locator("#case-status")).to_have_text("Active")
        expect(self.page.locator("#incident-description")).to_be_disabled()
        self.page.locator("#draft-authority-request").click()
        expect(self.page.locator("#draft-review")).to_be_visible()
        expect(self.page.locator("#review-fields")).to_contain_text("ALPHA-47")
        expect(self.page.locator("#status-message")).to_contain_text("has not been submitted or approved")
        metadata = self.download("#export-metadata")
        self.assertNotIn("ALPHA-47", json.dumps(metadata))
        self.assertNotIn("training statement", json.dumps(metadata))
        self.capture_layouts("whisper-review")
        self.page.locator("#stop-window").click()
        expect(self.page.locator("#case-status")).to_have_text("Stopped")
        expect(self.page.locator("#draft-review")).to_be_hidden()
        self.page.locator("#revoke-window").click()
        expect(self.page.locator("#case-status")).to_have_text("Revoked")
        self.page.locator("#clear-workspace").click()
        expect(self.page.locator("#case-status")).to_have_text("Not started")
        expect(self.page.locator("#incident-description")).to_have_value("")
        expect(self.page.locator("#emergency-declared")).not_to_be_checked()

    def test_whisper_expiry_and_navigation_clear(self):
        self.page.clock.install()
        self.goto("/whisper-breaker/")
        self.fill_emergency()
        self.page.locator("#emergency-declared").check()
        self.page.locator("#start-window").click()
        self.page.clock.fast_forward(61000)
        expect(self.page.locator("#case-status")).to_have_text("Expired")
        expect(self.page.locator("#draft-authority-request")).to_be_disabled()
        self.goto("/")
        self.page.go_back()
        expect(self.page.locator("#incident-description")).to_have_value("")
        expect(self.page.locator("#case-status")).to_have_text("Not started")

    def test_launcher_links_all_independent_workspaces(self):
        self.goto("/")
        for route in ("/speak/", "/jaxons-aura/", "/whisper-breaker/"):
            expect(self.page.locator(f'a.suite-card[href="{route}"]')).to_be_visible()
        self.capture_layouts("workspaces")


if __name__ == "__main__":
    unittest.main(verbosity=2)
