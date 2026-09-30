import os
import unittest
from unittest.mock import patch

from kr_market_data.auth import ensure_krx_credentials


class AuthTests(unittest.TestCase):
    @patch.dict(os.environ, {}, clear=True)
    @patch("kr_market_data.auth.sys.stdin.isatty", return_value=False)
    def test_noninteractive_missing_credentials_stops(self, tty):
        with self.assertRaisesRegex(RuntimeError, "KRX"):
            ensure_krx_credentials()

    @patch.dict(os.environ, {"KRX_ID": "fixture", "KRX_PW": "fixture-secret"}, clear=True)
    @patch("builtins.input")
    def test_existing_credentials_not_requested_again(self, prompt):
        ensure_krx_credentials()
        prompt.assert_not_called()

    @patch.dict(os.environ, {}, clear=True)
    @patch("kr_market_data.auth.sys.stdin.isatty", return_value=True)
    @patch("builtins.input", return_value="fixture")
    @patch("kr_market_data.auth.getpass.getpass", return_value="fixture-secret")
    def test_local_prompt_sets_process_environment(self, password, login, tty):
        ensure_krx_credentials()
        self.assertEqual(os.environ["KRX_ID"], "fixture")
        self.assertEqual(os.environ["KRX_PW"], "fixture-secret")
        password.assert_called_once()
