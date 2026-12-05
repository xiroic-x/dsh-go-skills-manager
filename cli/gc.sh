#!/bin/sh
# skills-manager GC — 节流懒清理：24h 最多跑一次，毫秒级检查，零常驻
# 保证「越用越干净」：日志/备份/缓存都有硬上限，不会随使用无限增长。
STAMP=/var/cache/skills-manager-gc.stamp
NOW=$(date +%s)
mkdir -p /var/cache 2>/dev/null
# 节流：stamp 记录「上次实际清理」时间。不存在视为 0（首次必跑），
# 成功清理后才 touch —— 避免先建 stamp 再比较导致首次永远被自锁。
M=$(stat -c %Y "$STAMP" 2>/dev/null || echo 0)
[ $((NOW - M)) -lt 86400 ] && exit 0

HUB="${SKILL_HOME:-$HOME/.skills-manager}"
SEC=$((7 * 86400))

# 1) 分发备份：保留 7 天，超期目录删除（每次 toggle 留的快照不会积累）
B="$HUB/.skills/distribute-backups"
[ -d "$B" ] && find "$B" -mindepth 1 -maxdepth 2 -type d -mmin +10080 -exec rm -rf {} + 2>/dev/null
# 空壳 origin 目录一并收走
[ -d "$B" ] && find "$B" -mindepth 1 -maxdepth 1 -type d -empty -delete 2>/dev/null

# 2) 追加型日志：超阈值截断到尾部 200 行（原子写）
trim_log() { # $1=路径 $2=字节上限
  [ -f "$1" ] || return 0
  S=$(stat -c %s "$1" 2>/dev/null || echo 0)
  [ "$S" -gt "$2" ] || return 0
  T=$(mktemp)
  tail -n 200 "$1" > "$T" && cat "$T" > "$1" && rm -f "$T"
}
# 上游写 .skills/distributions.jsonl（distribute-service），
# 旧版/活动目录还可能写 .skills/activity/ 下的同名文件，两处都覆盖
for BASE in "$HUB/.skills" "$HUB/.skills/activity"; do
  [ -d "$BASE" ] || continue
  trim_log "$BASE/activity.jsonl" 262144          # 256KiB
  trim_log "$BASE/distributions.jsonl" 262144     # 256KiB
  trim_log "$BASE/detection-log.jsonl" 131072     # 128KiB
  trim_log "$BASE/detection-log" 131072
done
# 清理跑完才记节流戳
touch "$STAMP" 2>/dev/null

# 3) V8 编译缓存：超 4MiB 清空重建（下次调用自动回填）
CC=/var/cache/skills-manager-compile
[ -d "$CC" ] && [ "$(du -sk "$CC" 2>/dev/null | cut -f1)" -gt 4096 ] && rm -rf "$CC" && mkdir -p "$CC"
exit 0
