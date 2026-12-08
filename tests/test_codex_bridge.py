import json
import os
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import codex_bridge as service


def request_data():
    return {"notes": [{"id": "real-note", "title": "收藏一下"}],
            "boards": [{"id": "english", "name": "英语"}, {"id": "other", "name": "其他"}], "rules": "英语收录考试"}


def codex_response(items=None):
    return json.dumps({"items": items if items is not None else [
        {"note_id": "n0", "board_id": "b0", "uncertain": True, "reason": "无法判断"}]})


class ClassificationTests(unittest.TestCase):
    def test_request_strips_extra_data_and_anonymizes_ids(self):
        request = request_data()
        request["notes"][0].update(url="secret-token-url", cookie="secret-cookie")
        validated = service.validate_request(request)
        schema, prompt = service.make_codex_task(validated)
        serialized = json.dumps(schema) + prompt
        for value in ["secret-token-url", "secret-cookie", "real-note", '"english"']:
            self.assertNotIn(value, serialized)
        self.assertFalse(schema["additionalProperties"])
        self.assertEqual(schema["properties"]["items"]["items"]["properties"]["note_id"]["enum"], ["n0"])

    def test_uncertain_forces_other(self):
        result = service.parse_codex_response(codex_response(), service.validate_request(request_data()))
        self.assertEqual(result["items"][0]["boardId"], "other")
        self.assertEqual(result["items"][0]["noteId"], "real-note")

    def test_invalid_model_output_is_an_error(self):
        valid = service.validate_request(request_data())
        item = {"note_id": "n0", "board_id": "b0", "uncertain": False, "reason": "英语"}
        for response in ["", "这批无法分类", "```json\n{}\n```", "null", "{\"items\":null}", codex_response([]),
                         codex_response([item, item]), codex_response([{**item, "board_id": "new"}]),
                         codex_response([{**item, "note_id": "other"}]), codex_response([{**item, "uncertain": "false"}])]:
            with self.subTest(response=response), self.assertRaises(ValueError):
                service.parse_codex_response(response, valid)

    def test_bad_input_and_missing_other_are_rejected(self):
        data = request_data()
        variants = [None, {}, {**data, "notes": []}, {**data, "notes": data["notes"] * 41},
                    {**data, "boards": data["boards"][:1]}, {**data, "boards": data["boards"] * 2},
                    {**data, "rules": "x" * 10001}]
        for variant in variants:
            with self.subTest(variant=variant), self.assertRaises(ValueError):
                service.validate_request(variant)

    def test_cli_classification_uses_stdin_schema_temp_directory_and_chatgpt_auth(self):
        locations = []
        def runner(command, prompt, directory, env, cancel):
            locations.append(directory)
            self.assertNotEqual(directory.parent, Path(service.__file__).parent)
            self.assertEqual(command[-1], "-")
            self.assertIn('--ignore-user-config', command)
            self.assertIn('--ephemeral', command)
            self.assertIn('--no-daemon', command)
            self.assertIn('read-only', command)
            self.assertIn('forced_login_method="chatgpt"', command)
            self.assertIn('features.shell_tool=false', command)
            self.assertIn('features.plugins=false', command)
            self.assertIn('features.hooks=false', command)
            self.assertNotIn('real-note', prompt)
            self.assertTrue((directory / 'schema.json').is_file())
            (directory / 'result.json').write_text(codex_response(), encoding='utf-8')
        with patch.object(service, 'check_codex', return_value=('/test/codex', {})), patch.object(service, 'run_codex', side_effect=runner):
            self.assertEqual(service.classify(request_data())["items"][0]["boardId"], "other")
        self.assertFalse(locations[0].exists())

    def test_missing_cli_output_is_not_treated_as_other(self):
        with patch.object(service, 'check_codex', return_value=('/test/codex', {})), patch.object(service, 'run_codex'):
            with self.assertRaisesRegex(ValueError, '没有完整返回'):
                service.classify(request_data())


class CodexRuntimeTests(unittest.TestCase):
    def test_auth_environment_removes_api_credentials_but_preserves_user_login_location(self):
        values = {'OPENAI_API_KEY': 'secret', 'CODEX_API_KEY': 'secret', 'OPENAI_BASE_URL': 'http://other',
                  'CODEX_ACCESS_TOKEN': 'secret', 'CODEX_HOME': '/test/codex-home'}
        with patch.dict(os.environ, values):
            env = service.codex_environment()
        for name in ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_ACCESS_TOKEN']:
            self.assertNotIn(name, env)
        self.assertEqual(env['CODEX_HOME'], '/test/codex-home')

    def test_auth_checks_reject_api_key_and_signed_out_states(self):
        for text in ['Logged in using an API key - secret-key', 'Not logged in']:
            result = subprocess.CompletedProcess([], 0, text, '')
            with patch.object(service.shutil, 'which', return_value='/test/codex'), patch.object(service.subprocess, 'run', return_value=result):
                with self.assertRaisesRegex(ValueError, 'ChatGPT') as error:
                    service.check_codex()
            self.assertNotIn('secret-key', str(error.exception))

    def test_chatgpt_auth_and_cli_flags_are_checked(self):
        status = subprocess.CompletedProcess([], 0, '', 'Logged in using ChatGPT')
        help_result = subprocess.CompletedProcess([], 0, '--ignore-user-config --ignore-rules --ephemeral --output-schema', '')
        with patch.object(service.shutil, 'which', return_value='/test/codex'), patch.object(service.subprocess, 'run', side_effect=[status, help_result]):
            self.assertEqual(service.check_codex()[0], '/test/codex')
        with patch.object(service.shutil, 'which', return_value='/test/codex'), patch.object(service.subprocess, 'run', side_effect=[status, subprocess.CompletedProcess([], 0, '', '')]):
            with self.assertRaisesRegex(ValueError, '版本过旧'):
                service.check_codex()

    def test_missing_cli_and_auth_timeouts_are_actionable(self):
        with patch.object(service.shutil, 'which', return_value=None):
            with self.assertRaisesRegex(ValueError, '未找到 Codex'):
                service.check_codex()
        with patch.object(service.shutil, 'which', return_value='/test/codex'), patch.object(service.subprocess, 'run', side_effect=subprocess.TimeoutExpired('codex', 15)):
            with self.assertRaisesRegex(ValueError, 'login status'):
                service.check_codex()

    def test_quota_and_auth_errors_are_sanitized(self):
        for text, expected in [(b'usage limit reached secret-token', '额度'), (b'401 unauthorized secret-token', '登录'), (b'unknown error secret-token', '分类失败')]:
            def popen(*args, **kwargs):
                kwargs['stderr'].write(text)
                process = MagicMock(returncode=1)
                return process
            with tempfile.TemporaryDirectory() as directory, patch.object(service.subprocess, 'Popen', side_effect=popen):
                with self.assertRaisesRegex(ValueError, expected) as error:
                    service.run_codex(['codex'], 'prompt', Path(directory), {})
                self.assertNotIn('secret-token', str(error.exception))

    def test_timed_out_process_group_is_stopped(self):
        process = MagicMock(pid=123456, returncode=None)
        process.poll.return_value = None
        process.communicate.return_value = (None, None)
        with tempfile.TemporaryDirectory() as directory, patch.object(service.subprocess, 'Popen', return_value=process), patch.object(service.os, 'killpg') as terminate, patch.object(service.time, 'monotonic', side_effect=[0, 181]):
            with self.assertRaisesRegex(ValueError, '超时'):
                service.run_codex(['codex'], 'prompt', Path(directory), {})
            terminate.assert_called_once_with(123456, service.signal.SIGTERM)



if __name__ == "__main__":
    unittest.main()
