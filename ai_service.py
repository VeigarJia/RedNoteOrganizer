"""Compatibility notice for users upgrading from the former HTTP bridge."""
import sys
sys.dont_write_bytecode = True

if __name__ == "__main__":
    print("已改为 Native Messaging，无需运行常驻服务或填写配对码。")
    print("首次使用请运行 python3 -B install_native_host.py，之后直接在扩展中点击 AI 分类。")
