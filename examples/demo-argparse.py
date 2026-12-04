#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""演示：argparse 脚本，参数由 dsh-script-runner 推断后自动生成表单。"""

import argparse
import sys
import time

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="逐行输出中文，用来演示参数表单")
    parser.add_argument("--name", required=True, help="打招呼的对象")
    parser.add_argument("--count", type=int, default=2, help="循环次数")
    parser.add_argument("--mode", choices=["fast", "slow"], default="fast", help="节奏")
    parser.add_argument("--dry-run", action="store_true", help="只打印计划，不做事")
    parser.add_argument("--out", default="", help="可选：输出文件路径")
    parser.add_argument("--note", default="", help="可选：备注（多行文本）")
    parser.add_argument("--when", default="", help="可选：日期 YYYY-MM-DD")
    args = parser.parse_args()

    delay = 0.5 if args.mode == "slow" else 0.12
    if args.dry_run:
        print(f"[dry-run] 计划向 {args.name} 问好 {args.count} 次（{args.mode}）", flush=True)
    if args.note:
        print(f"备注：{args.note}", flush=True)
    if args.when:
        print(f"日期：{args.when}", flush=True)
    if args.out:
        print(f"输出路径（演示用，不会真的写）：{args.out}", flush=True)

    for index in range(1, args.count + 1):
        print(f"[{index}/{args.count}] 你好，{args.name}（{args.mode}）", flush=True)
        time.sleep(delay)
    print("完成", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
