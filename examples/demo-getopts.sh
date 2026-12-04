#!/usr/bin/env bash
# 演示：bash + getopts 脚本，参数由 dsh-script-runner 推断后自动生成表单。
set -euo pipefail

count=2
name="世界"
mode="fast"

while getopts "n:c:m:" opt; do
  case "$opt" in
    n) name="$OPTARG" ;;
    c) count="$OPTARG" ;;
    m) mode="$OPTARG" ;;
    *) echo "未知参数：$opt" >&2; exit 2 ;;
  esac
done

delay=0.12
if [ "$mode" = "slow" ]; then delay=0.5; fi

for index in $(seq 1 "$count"); do
  echo "[$index/$count] 你好，$name（$mode）"
  sleep "$delay"
done
echo "完成"
