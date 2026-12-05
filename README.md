# dsh-go-skills-manager

**中文** | [English](./README.en.md)

dsh-go（DSH 手机 App）的技能管理器：基于开源 [skills-manager](https://github.com/shenysun/skills-manager)（MIT）裁剪适配。上游的完整文档（架构、ADR、CLI 全量命令、Dashboard 等）见 **[官方 README](https://github.com/shenysun/skills-manager#readme)** 与 [README.zh-CN](https://github.com/shenysun/skills-manager/blob/main/README.zh-CN.md)。

插件已提交到 [dsh-go-market](https://github.com/ccch1mneyyy/dsh-go-market) 插件市场，装好即用：**面板里点按完成技能的全局开关、按工作区固定、更新与体检**，也可以在对话里说「装个技能」「更新技能」交给 skills-manager 技能处理。

## 工作方式

```
~/.skills-manager/          ← hub：唯一内容权威（skills/ + registry.yaml）
        │ distribute
        ├─ 全局：~/.dsh/skills/<技能>        （软链，hub 单副本）
        └─ 工作区：<工作区>/.dsh/skills/<技能> （复制，适配 /sdcard 无软链）
```

- **全局开关** = user 级 distribute / undistribute（软链挂摘，DSH 引擎 watcher 自动发现，无需重启）
- **工作区固定** = project 级分发，只在该工作区生效（引擎原生支持 `<工作区>/.dsh/skills`）
- **更新锚定** = 上游技能子目录 tree SHA，无关提交不触发下载
- **内置 CLI** = 插件自带精简版 skills-manager（约 0.5 MB），单次进程、零常驻

## 面板入口

- 「全部功能」/ 对话详情「插件」页签 / 插件入口 →「技能管理」
- 技能行点按 = 全局开/关；多选固定到当前工作区；「体检」「全部更新」

## 命令行（内置 CLI，可在终端直接用）

```sh
node cli/dist/cli.js add <owner/repo> -s <子路径> -y   # 安装（自带安全扫描）
node cli/dist/cli.js update                            # 更新（SHA 锚定）
node cli/dist/cli.js list                              # 已装技能（JSON）
node cli/dist/cli.js doctor                            # 体检
node cli/dist/cli.js distribute --to project --project <工作区> -a dsh-go -s <技能>
```

完整命令与设计文档（ADR）见上游 [官方 README](https://github.com/shenysun/skills-manager#readme)。

## 防增长设计（越用越干净）

`cli/gc.sh` 在每次操作后异步触发（自带 24h 节流，毫秒级检查）：

| 项目 | 上限 |
|---|---|
| 分发备份 distribute-backups | 7 天过期 |
| activity / distributions 日志 | 256 KiB 截尾 |
| detection 日志 | 128 KiB 截断 |
| V8 编译缓存 | 4 MiB 重建 |

## 从源码重建

`src/` 是裁剪后的上游源码（删 dashboard、sync、preset/categories、backup、archive、adopt、migrate-*、trigger、audit 等命令与 7 个运行时依赖，CLI 运行时仅剩 commander + yaml）。构建需在 Linux 原生文件系统进行（/sdcard 的 fuse 挂载无法安装构建依赖）：

```sh
scripts/build.sh   # 安装 typescript、tsc 编译、复制 catalog 快照、清理 sourceMap
```

## 许可证与致谢

MIT —— 版权与署名见 [LICENSE](./LICENSE)：上游 © [shenysun](https://github.com/shenysun/skills-manager)，dsh-go 适配 © [xiroic-x](https://github.com/xiroic-x)。

<!-- 引用上游官方 README：https://github.com/shenysun/skills-manager#readme -->
