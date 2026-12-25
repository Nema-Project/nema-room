# 任务表按消息建索引：升级与恢复

日期：2026-12-25。Issue：[Nema-Project/nema-room#472](https://github.com/Nema-Project/nema-room/issues/472)。产品判断标准：[#45](https://github.com/Nema-Project/nema-room/issues/45)。

**如何服务 #45**：停止或失败的提示会说明它属于哪条消息、那条消息后来有没有再排队（#450）。这是对话里的证据，任务多了也要能很快读到。本改动不改变这些信息的含义。

## 改动

新增一个迁移 `027_tasks_message_index.sql`：`create index tasks_message_idx on tasks (message_id, seq)`。不改数据、列或快照格式。

## 升级

- hub 启动时自动执行，在开始提供服务之前。每个迁移文件各用一个事务，建索引和写入 `schema_migrations` 一起提交。
- 用时（PGlite 存盘，每档 5 次；当时机器上有其他任务，大表的数字波动大）：

| 任务数 | 中位数 | 范围 | 索引大小 |
| --- | --- | --- | --- |
| 1,000 | 7 ms | 7–10 ms | 88 kB |
| 50,000 | 52 ms | 46–120 ms | 3.3 MB |
| 500,000 | 6.3 s | 1.8–8.1 s | 32 MB |

- 桌面启动给数据库、hub 和网关留了 20 秒（`STARTUP_WORK_BUDGET_MS`），50 万个任务时测到的最慢一次也在其内；机器更慢、任务更多时可能不够。
- PostgreSQL 建索引时会阻塞对 `tasks` 的写入，也会等待已经在写的事务。升级时不要让另一个 hub 连着同一个数据库。

## 失败时

事务回滚，hub 不启动，数据不变，下次启动重试。已在 PGlite 上验证：

- **磁盘满**：在写满的小磁盘映像上启动，报 `No space left on device`；腾出空间后，任务内容不变，没有残留索引，再次启动成功。
- **进程被杀**：20 万个任务，建索引途中用 SIGKILL 结束进程，结果相同。

Compose 的 hub 设了 `restart: unless-stopped`，会自己反复重试；原因要看 hub 日志。

## 回到 v0.4.2

直接换回旧版本即可，不用删索引。`migrate` 只查自己带的文件是否已执行，不理会多出来的名字。已用 `v0.4.2` 标签的 hub 源码打开升级后的副本验证：能启动、发消息、领取并结束任务、读消息；原有任务不变。再升级时不会重复建索引。

## 手工删除

一般不需要。确实要删时，先停 hub、备份，在**同一个事务**里做两件事：

```sql
begin;
drop index tasks_message_idx;
delete from schema_migrations where name = '027_tasks_message_index.sql';
commit;
```

- 只删记录不删索引：新版本下次启动报 `relation "tasks_message_idx" already exists`，起不来。补上 `drop index` 即可恢复。
- 只删索引不删记录：能启动，但索引不会重建，读取变回原来的速度。
- 两件都做：新版本下次启动会重新建索引。所以这只对留在旧版本有意义。

## 副本

都不需要改代码。

- **桌面首次运行的数据库种子**（`make-preset-db.mjs`）：比较迁移名的集合与随包文件是否完全相等。种子在打包时由同一份 hub 生成，会自动带上 027。种子只用于还没有数据库的目录，不影响已有用户。
- **从 Compose 搬到桌面**（导出 / 快照 / 导入）：快照只含列和行，不含索引，也不读 `schema_migrations`；`schemaVersion` 仍是 1。导入先建一个跑完全部迁移的新库，再写入数据，所以索引已在。新旧版本的快照可以互相导入。
- **升级测试**（`upgradeRecovery.test.ts`）：不写死版本号，不用改。`migrations.test.ts` 有一处假定 026 是最后一个迁移，已改。

## 未验证

- 真正的 PostgreSQL：本机没有可用的 Docker。PGlite 0.5.12 用的是 PostgreSQL 18.6 的规划器，但存储和并发不同。
- Windows 和 Linux 上的升级。
