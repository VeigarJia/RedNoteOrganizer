#!/bin/zsh
cd -- "${0:A:h}" || exit 1
python3 -B install_native_host.py "$@"
result=$?
if (( result != 0 )); then
  print '请从 chrome://extensions 复制「小红书收藏整理助手」的扩展 ID。'
  read 'extension_id?粘贴扩展 ID 并按回车（留空取消）：'
  if [[ -n "$extension_id" ]]; then
    python3 -B install_native_host.py --extension-id "$extension_id"
    result=$?
  fi
fi
read 'reply?按回车关闭此窗口。'
exit "$result"
