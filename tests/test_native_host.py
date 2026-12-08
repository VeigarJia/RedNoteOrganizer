import io
import json
import os
import select
import shlex
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import fcntl
import install_native_host as installer
import native_host as host

PROJECT = Path(__file__).resolve().parent.parent
EXTENSION_ID = 'a' * 32
ORIGIN = 'chrome-extension://' + EXTENSION_ID + '/'


def frame(value):
    stream = io.BytesIO()
    host.write_message(stream, value)
    return stream.getvalue()


def classification():
    return {'type': 'classify', 'data': {'notes': [{'id': 'local-id', 'title': '收藏一下'}],
        'boards': [{'id': 'english', 'name': '英语'}, {'id': 'other', 'name': '其他'}], 'rules': ''}}


class ProtocolTests(unittest.TestCase):
    def test_framing_uses_utf8_byte_length_and_round_trips(self):
        message = {'title': '中文标题'}
        encoded = frame(message)
        self.assertEqual(struct.unpack('=I', encoded[:4])[0], len(encoded[4:]))
        self.assertEqual(host.read_message(io.BytesIO(encoded)), message)

    def test_partial_reads_and_clean_eof(self):
        class Fragmented(io.BytesIO):
            def read(self, size):
                return super().read(min(size, 1))
        self.assertEqual(host.read_message(Fragmented(frame({'type': 'health'}))), {'type': 'health'})
        self.assertIsNone(host.read_message(io.BytesIO()))

    def test_truncated_oversized_empty_and_invalid_json_messages_are_rejected(self):
        for data in [b'\0', struct.pack('=I', 5) + b'{}', struct.pack('=I', 0),
                     struct.pack('=I', host.bridge.MAX_BODY + 1), struct.pack('=I', 1) + b'x']:
            with self.subTest(data=data), self.assertRaises(ValueError):
                host.read_message(io.BytesIO(data))

    def test_unknown_operations_never_invoke_codex(self):
        with tempfile.TemporaryDirectory() as name, patch.object(host.bridge, 'classify') as classify:
            for message in [None, [], {}, {'type': 'shell', 'command': 'anything'}]:
                with self.assertRaises(ValueError):
                    host.handle_request(message, threading.Event(), name)
            classify.assert_not_called()

    def test_another_native_host_cannot_start_a_second_classification(self):
        with tempfile.TemporaryDirectory() as name, patch.object(host.bridge, 'classify') as classify:
            with open(Path(name) / 'classification.lock', 'w') as lock:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                with self.assertRaisesRegex(ValueError, '另一批'):
                    host.handle_request(classification(), threading.Event(), name)
            classify.assert_not_called()


class InstallationTests(unittest.TestCase):
    def test_install_and_uninstall_with_private_paths_spaces_and_exact_origin(self):
        with tempfile.TemporaryDirectory(prefix='rno install spaces ') as name:
            home = Path(name)
            registration = installer.install(EXTENSION_ID, home=home, platform='darwin', project=PROJECT,
                python='/test/python', codex='/test/node bin/codex', model='test-model')
            manifest = json.loads(registration.read_text())
            self.assertEqual(manifest['allowed_origins'], [ORIGIN])
            self.assertEqual(manifest['name'], host.HOST_NAME)
            self.assertEqual(manifest['type'], 'stdio')
            launcher = Path(manifest['path'])
            self.assertTrue(os.access(launcher, os.X_OK))
            self.assertIn(shlex.quote(str(home / '.config/rednote-organizer/native-config.json')), launcher.read_text())
            config = json.loads((launcher.parent / 'native-config.json').read_text())
            self.assertEqual(config['codex_bin'], '/test/node bin/codex')
            self.assertTrue(config['path'].startswith('/test/node bin:'))
            self.assertEqual(config['model'], 'test-model')
            self.assertFalse((home / 'Library/LaunchAgents').exists())
            installer.uninstall(home=home, platform='darwin')
            self.assertFalse(registration.exists())
            self.assertFalse(launcher.exists())

    def test_invalid_extension_ids_do_not_write_configuration(self):
        for value in ['*', 'A' * 32, 'q' * 32, 'a' * 31, '../other']:
            with tempfile.TemporaryDirectory() as name:
                with self.assertRaises(ValueError):
                    installer.install(value, home=Path(name), platform='darwin')
                self.assertFalse((Path(name) / '.config/rednote-organizer').exists())

    def test_auto_detection_uses_only_the_matching_project_and_requires_a_unique_id(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); profile = root / 'Default'; profile.mkdir()
            preference = profile / 'Preferences'
            preference.write_text(json.dumps({'extensions': {'settings': {
                EXTENSION_ID: {'path': str(PROJECT)}, 'b' * 32: {'path': '/other/project'}
            }}}))
            self.assertEqual(installer.detect_extension_id(PROJECT, root), EXTENSION_ID)
            preference.write_text('{}')
            with self.assertRaisesRegex(ValueError, 'extension-id'):
                installer.detect_extension_id(PROJECT, root)


class NativeProcessTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='rno native process ')
        self.home = Path(self.temporary.name)
        self.fake = self.home / 'fake-bin/codex'
        self.fake.parent.mkdir()
        source = '''import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
if args and args[0] == '--no-daemon':
    args = args[1:]
if args == ['login','status']:
    print('Logged in using ChatGPT')
elif args == ['exec','--help']:
    print('--ignore-user-config --ignore-rules --ephemeral --output-schema')
else:
    sys.stdin.read()
    marker = os.environ.get('RNO_TEST_CHILD_PID')
    if marker:
        Path(marker).write_text(str(os.getpid()))
        time.sleep(60)
    schema = json.loads(Path(args[args.index('--output-schema') + 1]).read_text())
    properties = schema['properties']['items']['items']['properties']
    items = [{'note_id': n, 'board_id': properties['board_id']['enum'][0], 'uncertain': True, 'reason': '标题不明确'} for n in properties['note_id']['enum']]
    Path(args[args.index('--output-last-message') + 1]).write_text(json.dumps({'items':items}))
'''
        fake_script = self.home / 'fake-codex.py'; fake_script.write_text(source)
        self.fake.write_text('#!/bin/sh\nexec ' + shlex.quote(sys.executable) + ' -B ' + shlex.quote(str(fake_script)) + ' "$@"\n')
        self.fake.chmod(0o700)
        registration = installer.install(EXTENSION_ID, home=self.home, platform='darwin', project=PROJECT, codex=self.fake)
        self.launcher = json.loads(registration.read_text())['path']
        self.processes = []

    def tearDown(self):
        for process in self.processes:
            if process.poll() is None:
                process.terminate(); process.wait(timeout=10)
            for stream in [process.stdin, process.stdout, process.stderr]:
                if stream and not stream.closed:
                    stream.close()
        self.temporary.cleanup()

    def start(self, message, origin=ORIGIN, **env):
        process = subprocess.Popen([self.launcher, origin], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, env={**os.environ, **env})
        self.processes.append(process)
        process.stdin.write(frame(message)); process.stdin.flush()
        return process

    def response(self, process):
        self.assertTrue(select.select([process.stdout], [], [], 10)[0], 'Native host did not respond')
        response = host.read_message(process.stdout)
        process.wait(timeout=10)
        self.assertEqual(process.returncode, 0, process.stderr.read().decode())
        self.assertIsNotNone(response)
        return response

    def test_chrome_style_health_exchange_starts_and_exits_without_a_server(self):
        response = self.response(self.start({'type': 'health'}))
        self.assertTrue(response['ok'])
        self.assertEqual(response['result']['auth'], 'chatgpt')

    def test_full_framed_classification_maps_unknown_title_to_other_and_exits(self):
        response = self.response(self.start(classification()))
        self.assertEqual(response['result']['items'][0]['boardId'], 'other')
        self.assertEqual(response['result']['items'][0]['noteId'], 'local-id')

    def test_wrong_extension_origin_is_rejected_before_codex(self):
        response = self.response(self.start({'type': 'health'}, origin='chrome-extension://' + 'b' * 32 + '/'))
        self.assertFalse(response['ok'])
        self.assertIn('未获', response['error'])

    def test_closed_chrome_port_terminates_the_active_codex_process(self):
        marker = self.home / 'child.pid'
        process = self.start(classification(), RNO_TEST_CHILD_PID=str(marker))
        deadline = time.monotonic() + 10
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(marker.exists(), 'Fake Codex child never started')
        child = int(marker.read_text())
        process.stdin.close()
        process.wait(timeout=10)
        with self.assertRaises(ProcessLookupError):
            os.kill(child, 0)
        self.assertEqual(process.stdout.read(), b'')


if __name__ == '__main__':
    unittest.main()
