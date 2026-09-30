import contextlib
import io
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

from kr_market_data.cli import diagnose, error_result
from kr_market_data.storage import ValidationError


class DiagnosticTests(unittest.TestCase):
    def test_validation_detail_is_visible(self):
        result = error_result(ValidationError("bad price on 2026-09-04"))
        self.assertIn("2026-09-04", result["detail"])

    def test_unknown_exception_body_not_exposed(self):
        self.assertNotIn("detail", error_result(RuntimeError("sensitive upstream response")))

    @patch("kr_market_data.cli.dump")
    @patch("kr_market_data.cli.subprocess.run")
    def test_selected_checks_and_history_deadline(self, run, dump):
        run.return_value = subprocess.CompletedProcess([], 0, 'RESULT: {"ok": true}\n', '')
        with contextlib.redirect_stdout(io.StringIO()):
            result = diagnose(Path("config.json"), {}, "2026-09-18", selected=["etf_bars", "history_2010"])
        self.assertEqual(result, 0)
        self.assertEqual([c.kwargs["timeout"] for c in run.call_args_list], [60, 240])
        self.assertFalse(dump.call_args.args[1]["full_suite"])

    @patch("kr_market_data.cli.dump")
    @patch("kr_market_data.cli.subprocess.run")
    def test_timeout_reports_last_stage(self, run, dump):
        run.side_effect = subprocess.TimeoutExpired([], 240, output=b"STAGE: history_adjusted\n")
        with contextlib.redirect_stdout(io.StringIO()):
            result = diagnose(Path("config.json"), {}, "2026-09-18", selected=["history_2010"])
        self.assertEqual(result, 2)
        check = dump.call_args.args[1]["checks"]["history_2010"]
        self.assertEqual(check["last_stage"], "history_adjusted")
