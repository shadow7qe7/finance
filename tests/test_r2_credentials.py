import os
from pathlib import Path
import unittest
from unittest.mock import patch
from uuid import uuid4

from kr_market_data import r2_credentials as credentials


class R2CredentialTests(unittest.TestCase):
    def setUp(self):
        self.values = dict(zip(credentials.FIELDS, ['0' * 32, 'test-access', 'test-secret-for-check']))
        self.directory = Path('.test-tmp') / uuid4().hex
        self.directory.mkdir(parents=True)
        self.addCleanup(self.directory.rmdir)
        self.path = self.directory / 'credentials.dpapi'
        self.addCleanup(self.path.unlink, missing_ok=True)
        self.enterContext(patch.object(credentials, 'credentials_path', return_value=self.path))
        self.enterContext(patch.dict(os.environ, {key: '' for key in credentials.FIELDS}))

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI')
    def test_register_load_rotate_and_keep_previous_on_cancel(self):
        with patch.object(credentials.sys.stdin, 'isatty', return_value=True), \
                patch('builtins.input', return_value='0' * 32), \
                patch.object(credentials, 'getpass', side_effect=['test-access', 'test-secret-for-check']):
            self.assertEqual(credentials.configure(), self.path)
        self.assertNotIn(b'test-secret-for-check', self.path.read_bytes())
        with patch.object(credentials, '_prompt', side_effect=AssertionError):
            self.assertEqual(credentials.load(), self.values)
        with patch.object(credentials, '_prompt', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            credentials.configure()
        self.assertEqual(credentials.load(), self.values)
        updated = {**self.values, 'R2_SECRET_ACCESS_KEY': 'replacement'}
        with patch.object(credentials, '_prompt', return_value=updated):
            credentials.configure()
        self.assertEqual(credentials.load(), updated)

    def test_environment_takes_priority(self):
        self.path.write_bytes(b'corrupt')
        with patch.dict(os.environ, self.values):
            self.assertEqual(credentials.load(), self.values)
