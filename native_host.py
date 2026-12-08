"""One request per Chrome Native Messaging connection, then exit."""
import sys
sys.dont_write_bytecode = True

import argparse
import fcntl
import json
import os
import signal
import struct
import threading
from pathlib import Path

import codex_bridge as bridge

HOST_NAME = "com.rednote.organizer"


def read_exact(stream, size):
    result = bytearray()
    while len(result) < size:
        chunk = stream.read(size - len(result))
        if not chunk:
            if not result:
                return None
            raise ValueError("Native Messaging 消息不完整")
        result.extend(chunk)
    return bytes(result)


def read_message(stream):
    header = read_exact(stream, 4)
    if header is None:
        return None
    size = struct.unpack("=I", header)[0]
    if not 0 < size <= bridge.MAX_BODY:
        raise ValueError("分类消息为空或过大")
    body = read_exact(stream, size)
    if body is None:
        raise ValueError("Native Messaging 消息不完整")
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeError, ValueError):
        raise ValueError("分类消息 JSON 格式错误") from None


def write_message(stream, message):
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    if len(data) > 1024 * 1024:
        raise ValueError("分类结果过大")
    stream.write(struct.pack("=I", len(data)) + data)
    stream.flush()


def configure(config_path, origin):
    try:
        config = json.loads(Path(config_path).read_text(encoding="utf-8"))
        if origin.rstrip("/") != config["origin"].rstrip("/"):
            raise ValueError("此扩展未获本机助手授权，请重新安装本机助手")
        binary = config["codex_bin"]
        if not isinstance(binary, str) or not Path(binary).is_absolute():
            raise ValueError("Codex 路径配置无效，请重新安装本机助手")
        os.environ["RNO_CODEX_BIN"] = binary
        os.environ["PATH"] = config["path"]
        bridge.MODEL = config.get("model", "")
    except (OSError, KeyError, TypeError, json.JSONDecodeError):
        raise ValueError("本机助手配置无效，请重新运行一次安装程序") from None


def handle_request(message, cancel, config_dir):
    if not isinstance(message, dict) or message.get("type") not in ["health", "classify"]:
        raise ValueError("不支持的本机助手操作")
    if message["type"] == "health":
        return bridge.codex_health()
    # A filesystem lock works across separate host processes and Chrome windows.
    fd = os.open(Path(config_dir) / "classification.lock", os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
    with os.fdopen(fd, "a+") as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("已有另一批 AI 分类正在处理，请稍候再试") from None
        return bridge.classify(message.get("data"), cancel)


def main(argv=None, input_stream=None, output_stream=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("origin")
    args = parser.parse_args(argv)
    source, output = input_stream or sys.stdin.buffer, output_stream or sys.stdout.buffer
    cancel = threading.Event()
    for sig in [signal.SIGTERM, signal.SIGINT]:
        signal.signal(sig, lambda *_: cancel.set())
    try:
        configure(args.config, args.origin)
        message = read_message(source)
        if message is None:
            return 0
        # Chrome closes stdin on port disconnect. Stop the active Codex child
        # rather than letting it consume quota after the user presses Stop.
        def watch_disconnect():
            try:
                os.read(source.fileno(), 1)
            finally:
                cancel.set()
        threading.Thread(target=watch_disconnect, daemon=True).start()
        result = handle_request(message, cancel, Path(args.config).parent)
        response = {"ok": True, "result": result}
    except ValueError as error:
        response = {"ok": False, "error": str(error)}
    except Exception:
        response = {"ok": False, "error": "本机助手执行失败，请检查安装和 Codex 登录后重试"}
    try:
        if not cancel.is_set():
            write_message(output, response)
    except (BrokenPipeError, OSError):
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
