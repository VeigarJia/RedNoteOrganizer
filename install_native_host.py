"""Register the on-demand host for this user's Chrome; no daemon or port."""
import sys
sys.dont_write_bytecode = True

import argparse
import json
import os
import re
import shlex
import tempfile
from pathlib import Path

import codex_bridge as bridge

HOST_NAME = "com.rednote.organizer"


def chrome_root(home, platform):
    if platform == "darwin":
        return Path(home) / "Library/Application Support/Google/Chrome"
    if platform.startswith("linux"):
        return Path(home) / ".config/google-chrome"
    raise ValueError("当前一键安装支持 macOS 和 Linux 的 Google Chrome")


def detect_extension_id(project, root):
    found = set()
    for profile in [root / "Default", *root.glob("Profile *")]:
        for name in ["Preferences", "Secure Preferences"]:
            try:
                data = json.loads((profile / name).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            for extension_id, settings in data.get("extensions", {}).get("settings", {}).items():
                path = settings.get("path", "")
                if path and Path(path).is_absolute() and Path(path).resolve() == Path(project).resolve():
                    found.add(extension_id)
    if len(found) != 1:
        raise ValueError("无法唯一识别扩展 ID。请在扩展 AI 分类的连接设置中复制安装命令，或传入 --extension-id 扩展ID")
    return found.pop()


def atomic_write(path, text, mode):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as output:
            temporary = Path(output.name)
            output.write(text)
        temporary.chmod(mode)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def install(extension_id, home=None, platform=None, project=None, python=None, codex=None, model=None):
    home, platform = Path(home or Path.home()), platform or sys.platform
    project, python = Path(project or Path(__file__).parent).resolve(), Path(python or sys.executable).absolute()
    root = chrome_root(home, platform)
    extension_id = extension_id or detect_extension_id(project, root)
    if not re.fullmatch(r"[a-p]{32}", extension_id):
        raise ValueError("扩展 ID 必须是 chrome://extensions 中的 32 位小写字母")
    codex = Path(codex or bridge.check_codex()[0]).absolute()
    if not (project / "native_host.py").is_file():
        raise ValueError("未找到 native_host.py，请从完整项目目录运行安装程序")
    config_dir = home / ".config/rednote-organizer"
    if config_dir.is_symlink():
        raise ValueError("本机助手配置目录不能是符号链接")
    config_dir.mkdir(parents=True, mode=0o700, exist_ok=True)
    config_dir.chmod(0o700)
    registration = root / "NativeMessagingHosts" / (HOST_NAME + ".json")
    registration.parent.mkdir(parents=True, exist_ok=True)
    config_path, launcher = config_dir / "native-config.json", config_dir / "native-host"
    path = os.pathsep.join(dict.fromkeys([str(codex.parent), str(python.parent), "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]))
    config = {"origin": f"chrome-extension://{extension_id}/", "codex_bin": str(codex), "path": path,
              "model": bridge.MODEL if model is None else model}
    atomic_write(config_path, json.dumps(config, ensure_ascii=False, indent=2) + "\n", 0o600)
    command = " ".join(shlex.quote(str(arg)) for arg in [python, "-B", project / "native_host.py", "--config", config_path])
    atomic_write(launcher, '#!/bin/sh\nexec ' + command + ' "$@"\n', 0o700)
    manifest = {"name": HOST_NAME, "description": "RedNote Organizer on-demand Codex classifier",
                "path": str(launcher), "type": "stdio", "allowed_origins": [config["origin"]]}
    atomic_write(registration, json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", 0o600)
    return registration


def uninstall(home=None, platform=None):
    home = Path(home or Path.home())
    registration = chrome_root(home, platform or sys.platform) / "NativeMessagingHosts" / (HOST_NAME + ".json")
    registration.unlink(missing_ok=True)
    for name in ["native-config.json", "native-host", "classification.lock"]:
        (home / ".config/rednote-organizer" / name).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extension-id")
    parser.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()
    try:
        if args.uninstall:
            uninstall()
            print("已移除本用户的 Native Messaging 注册，不影响扩展内收藏与待办。")
        else:
            registration = install(args.extension_id)
            print(f"已安装按需启动的本机助手：{registration}")
            print("重新加载扩展，在 AI 分类中点击「检查连接」即可。无需启动服务、配对码或保留终端。")
    except (ValueError, OSError) as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
