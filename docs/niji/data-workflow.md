# 选手数据维护流程：抓取 → 核对 → 生成种子 → 上线

> 本文是 `docs/niji/` 数据流水线的操作手册，脚本都在 `scripts/niji/`。
> 数据源：<https://wikiwiki.jp/nijisanji>（名单 / 档案 / 组合表）；出道日兜底用 ja.wikipedia。
> 最终产物：`server/src/db/seeds/players.json`。
>
> 流程分两条路，按改动范围选择：
>
> - **A. 全量构建**：新增/调整选手、补充或修正属性（性别、出道日、身高、年龄、种族）时，人工走完整链路。
> - **B. 组合增量同步**：只有「组合/关系」（`collab_groups`）变化时，日常由 CI 自动开 PR，本地也可手动跑。

---

## 0. 文件地图

| 文件 | 角色 | 入库 |
|---|---|---|
| `scripts/niji/scrape.py` | 抓取 wikiwiki：名单 / 档案 / 组合 / 出道日 | ✅ |
| `scripts/niji/report.py` | 汇总抓取结果，生成核对文档 | ✅ |
| `scripts/niji/collab_parse.py` | 组合表解析、成员映射、异常护栏（纯函数，无网络） | ✅ |
| `scripts/niji/gen_collab_notes.py` | 抓组合「コラボ名」脚注，生成服务端 + 客户端脚注表 | ✅ |
| `scripts/niji/sync_collabs.py` | 组合增量同步（只改 `collab_groups` / 脚注 / `collabs.md`） | ✅ |
| `scripts/niji/build_seeds.py` | 由 `data-review.md` + 组合数据生成 `players.json` | ✅ |
| `scripts/niji/verify-seeds.cjs` | 种子与迁移后 DB 逐字段比对 | ✅ |
| `scripts/niji/verify-fresh-db.cjs` | 表结构 / 174 人完整性校验 | ✅ |
| `scripts/niji/smoke-e2e.cjs` | HTTP 端到端（自带 PoW 求解） | ✅ |
| `scripts/niji/ui-verify.cjs` | 浏览器 UI 校验（CDP 驱动） | ✅ |
| `scripts/niji/test_collab_parse.py` | 组合解析器单元测试 | ✅ |
| `server/src/db/seeds/players.json` | 选手种子（唯一权威数据） | ✅ |
| `server/src/db/seeds/collabLegacyNotes.json` | 服务端脚注表（原始 `*N` key → note） | ✅ |
| `client/src/config/collabNotes.ts` | 客户端脚注表（含去 `*N` 的 key），**生成物勿手改** | ✅ |
| `docs/niji/collabs.md` | 组合关系明细（生成） | ✅ |
| `docs/niji/roster.md` | 成员名单（生成） | ✅ |
| `docs/niji/race-ja.md` | 种族中文 → 日文对照（人工参考） | ✅ |
| `docs/niji/data-review.md` | 人工核对主表（生成后被人工填写） | ❌ `.gitignore` |
| `docs/niji/.data/`、`docs/niji/.cache/` | 抓取中间产物与页面缓存 | ❌ `.gitignore` |

> 脚注两份表的关系：客户端表 = 服务端表的全部 key **加上**去掉 `*N` 后的 key。两者都由 `gen_collab_notes.py` 生成，必须保持同步，不要手改。

---

## 1. 前置条件

- **Python 3**（CI 用 3.12；本机 `python` 或 `py` 均可），并装抓取依赖：
  ```bash
  pip install -r scripts/niji/requirements.txt   # curl_cffi，抓取必需
  ```
  只做「路径 B 组合同步」也需要 `curl_cffi`（`sync_collabs.py` 会导入 `scrape.py`）。
- **Node ≥ 26 + pnpm 11.13.1**（生成种子后的构建 / 测试 / 迁移）。
- 本机跑完整 server 集成测试需要 **Redis**（`REDIS_URL`，默认 `127.0.0.1:6379`）；client 测试用 jsdom 不需要。

---

## 2. 路径 A：全量构建

### 2.1 抓取

`scrape.py` 把结果写到 `docs/niji/.data/`，页面缓存到 `docs/niji/.cache/`（2s/请求限速、429/403 指数退避、curl_cffi Safari 指纹防 403）。

```bash
python scripts/niji/scrape.py roster     # 名单      -> .data/roster.json
python scripts/niji/scrape.py profiles   # 每人档案（可断点续跑）-> .data/profiles.json
python scripts/niji/scrape.py collabs    # 组合表    -> .data/collabs.json
python scripts/niji/scrape.py wiki       # wikipedia 活动开始日兜底 -> .data/wikipedia_debut.json + wikipedia_alias.json
python scripts/niji/scrape.py debut      # 可选：出道日不全者从「直播一览」兜底 -> .data/debut_from_lives.json
```

> `report.py` / `build_seeds.py` **只消费** `roster` / `profiles` / `collabs` / `wiki` 的产物，不读 `debut_from_lives.json`（那是人工排查用的辅助产物）。
> 注：脚本 docstring 里曾写 `scrape.py report`，但该子命令并不存在；汇总请用下文的 `report.py`。

### 2.2 生成核对文档

```bash
python scripts/niji/report.py
```

产出：

- `docs/niji/data-review.md`：人工核对主表（本地文件，不入库）
- `docs/niji/collabs.md`：每位成员的组合明细 + 全部组合清单（入库）
- `docs/niji/roster.md`：成员名单（入库）

取值优先级：出道日 `wikiwiki 档案 > ja.wikipedia 活动开始日 > 空`；其他属性只取 wikiwiki 档案，缺失留空。重跑时只更新「组合数」「状态」，**不会覆盖**已填的性别 / 出道日 / 身高 / 年龄 / 种族（这些从现有 `data-review.md` 读回）。

### 2.3 人工核对（review）

在 `data-review.md` 主表逐行确认 / 补全：

- **性别、种族**：wikiwiki 无这两个字段，需人工填写（游戏内相同为绿、不同为红）。
- **出道日**：`YYYY-MM-DD`；档案不精确时按「补记」提示改用 wikipedia 日期。
- **身高、年龄**：保留原文（如 `151cm`、`16歳`、`142億歳`、`不明`）；同一格多值会用 ` / ` 连写，需人工选定。
- 同时核对 `collabs.md`（关系判定：同一组合绿、不同红，所有组合一律计入）与 `roster.md`（名单是否完整）。

状态列图例：`✅` 完整 ／ `⚠️多值` 需筛选 ／ `❌缺` 需补 ／ `🟣年龄不详`（游戏内显示紫色）。

> `data-review.md` 被 `.gitignore` 忽略，是**本地工作文件**；它的内容会在下一步被解析成种子。

### 2.4 生成种子

```bash
python scripts/niji/build_seeds.py
```

- 读取 `docs/niji/data-review.md`（人工核定值）+ `docs/niji/.data/collabs.json`（组合关系）+ `server/src/db/seeds/collabLegacyNotes.json`（脚注）。
- 写出 `server/src/db/seeds/players.json`：每人 `collab_groups`（去 `*N` 序号、按 `name+note` 去重排序）、`difficulties: ['normal']`、`is_enabled: true`。
- 处理别名（如 wiki 页面「ましろ爻」→ 种子昵称「ましろ」）。

### 2.5 校验

先装依赖并建库，再跑 Node 校验脚本（这些脚本读取 `server/` 的 `node_modules` 与数据库；**在 `server/` 目录下执行**）：

```bash
pnpm install
pnpm migrate                                   # 在 server/data/ 建库并导入种子

cd server
node ../scripts/niji/verify-seeds.cjs                      # 种子与 DB 逐字段比对（默认读 server/data/nijisanjifriberg.sqlite3）
node ../scripts/niji/verify-fresh-db.cjs ./data/nijisanjifriberg.sqlite3   # 表结构 + 174 人 + 难度归属
node ../scripts/niji/smoke-e2e.cjs                         # HTTP 端到端（自带 PoW）
node ../scripts/niji/ui-verify.cjs                         # 浏览器 UI（CDP）
cd ..
```

再跑仓库同款测试与构建：

```bash
pnpm test      # server（串行，需 Redis）在前，client 在后
pnpm build     # build:pow -> client tsc+vite -> server tsc
```

组合解析器单元测试（纯函数、无需网络）：

```bash
python -m unittest discover -s scripts/niji -p "test_*.py"
```

### 2.6 提交与 PR review

将以下文件一并提交并开 PR 请人 review，通过后合并 `main`：

- `server/src/db/seeds/players.json`
- `server/src/db/seeds/collabLegacyNotes.json`
- `client/src/config/collabNotes.ts`
- `docs/niji/collabs.md`、`docs/niji/roster.md`（如发生变化）

> `data-review.md` 与 `.data/` / `.cache/` 不入库。

### 2.7 上线

见第 4 节。**合并 PR 本身不会改生产库。**

---

## 3. 路径 B：组合增量同步（日常）

wikiwiki 组合表变化不影响选手本身属性，只需更新 `collab_groups`（以及脚注表、`collabs.md`）。

### 3.1 自动化（推荐）

`.github/workflows/collab-sync.yml` 大约每两天（cron `0 18 */2 * *` = 北京 02:00，实际有漂移）运行：

1. 装依赖 + 跑解析器单测；
2. `python scripts/niji/sync_collabs.py --write` 抓取并写回 `players.json`（仅 `collab_groups`）、`collabLegacyNotes.json`、`collabNotes.ts`、`collabs.md`；
3. 若这四个文件有变化，用 `peter-evans/create-pull-request` 开 / 更新 PR 到 `automation/collab-sync`，PR 正文即差异报告；
4. 无变化则什么都不做。

**异常护栏**（`collab_parse.check_guards`，触发时拒绝写文件、进程退出码 `2`）：

- 组合行数 `< 1000`；
- 不同组合名 `<` 基线的 `85%`；
- 成员-组合关系 `<` 基线的 `90%`；
- 移除的关系 `>` 基线的 `10%`（确认页面无误后可加 `--allow-large-removals`）；
- 本次解析出的脚注 `<` 基线的 `90%`（页面脚注标记可能变了）；
- 有玩家的组合被整体清空（多半是页面改名或抓取异常）。

退出码：`0` 正常；`2` 触发护栏拒绝写；`3` 抓取失败。

> **CI 注意**：用默认 `GITHUB_TOKEN` 开的 PR **不会触发** `docker.yml`（因此没有 `pnpm test` / `pnpm build` 检查）。在仓库 secrets 配置 `COLLAB_SYNC_TOKEN`（细粒度 PAT，含 contents / pull_requests / workflows 写权限）后，数据 PR 才会有正常的 CI 检查。

### 3.2 本地手动

```bash
pip install -r scripts/niji/requirements.txt
python scripts/niji/sync_collabs.py                  # 只抓取并报告 diff，不写文件
python scripts/niji/sync_collabs.py --write          # 写回 players.json / 脚注表 / collabs.md
python scripts/niji/sync_collabs.py \
  --report-json /tmp/collab-report.json --report-md /tmp/collab-report.md   # 另存机器可读/可读报告
```

报告里重点看：**变动玩家**（+ 新增 / - 移除）、**组合被清空的玩家**、**未匹配成员**（不在 `players.json`，不会建号）、**无脚注的新组合**（同名易混，建议补 note）。

### 3.3 review 与合并

PR 正文就是差异报告；核对上面四类异常合理后合并。合并后仍需按第 4 节部署。


---

## 4. 上线 / 部署

生产镜像只支持 PostgreSQL，由 GitHub Actions 构建并推送到 `ghcr.io/rur1wuse/nijisanjifriberg`。部署目录与 Compose 细节见 [`deploy/README.md`](../../deploy/README.md)。

### 4.1 更新已有部署

在服务器的部署目录执行：

```bash
sudo ./update.sh
```

`update.sh` 的顺序：

1. `docker compose pull migrate app-1 app-2`；
2. `compose run --rm migrate`（建表 / 升级表结构；**仅空库时导入种子**）；
3. 逐个替换 `app-1` / `app-2`，每个都等健康检查通过再继续；
4. `apply-collabs` **dry-run** → `apply-collabs ... --apply`（只改 `collab_groups`，幂等，并失效玩家缓存）。

设置 `APPLY_COLLAB_SYNC=0` 可跳过第 4 步。镜像默认 `ghcr.io/rur1wuse/nijisanjifriberg:latest`，可用 `IMAGE=...:sha-<commit>` 固定版本。

> 镜像必须已按目标 commit 重建。自动化 PR 若以 `GITHUB_TOKEN` 合并，可能**没有触发** `docker.yml`；部署前确认拉到的镜像 `org.opencontainers.image.revision` 与目标 commit 一致，否则会部署到旧种子。

### 4.2 新增 / 修改选手属性（`migrate` 不会覆盖已有行）

- **全新库**：`docker compose up -d` 时 `migrate` 自动导入全部种子。
- **已有库**：
  - **新增选手 / 补「空白」属性**：`update.sh` 不会自动做这一步，需手动执行
    ```bash
    docker compose run --rm app-1 server/dist/db/runSeed.js
    ```
    等价于 `pnpm seed`：按昵称插入缺失选手、回填**空白**属性、清理存量组合名的脚注序号；**非空值 / 管理员改过的值一律保留**。
  - **修改已有非空属性**：用后台管理面板改（`runSeed` 不会覆盖非空值）。
  - **分部（region）修正**：
    ```bash
    docker compose run --rm --no-deps app-1 server/dist/db/applyPlayerRegions.js            # dry-run
    docker compose run --rm --no-deps app-1 server/dist/db/applyPlayerRegions.js --apply    # 只改 region，幂等
    ```

### 4.3 回滚

把 `IMAGE` 改回上一个 `sha-<commit>` 标签，然后：

```bash
docker compose pull migrate app-1 app-2
docker compose up migrate
docker compose up -d --no-deps app-1
docker compose up -d --no-deps app-2
```

PostgreSQL（bind mount `PGDATA_PATH`）与 Redis（命名卷）的数据不受镜像切换影响。


---

## 5. 速查

| 场景 | 命令 |
|---|---|
| 全量重建种子 | `scrape roster/profiles/collabs/wiki` → `report.py` → 手填 `data-review.md` → `build_seeds.py` |
| 只同步组合（CI） | 定时自动 → `sync_collabs.py --write` → 开 PR |
| 只同步组合（本地） | `python scripts/niji/sync_collabs.py [--write]` |
| 本地校验 | `verify-seeds.cjs` / `verify-fresh-db.cjs` / `unittest` / `pnpm test && pnpm build` |
| 生产常规更新 | `deploy/update.sh`（含 migrate + 滚动重启 + 组合同步） |
| 生产新增选手 / 补空白属性 | `docker compose run --rm app-1 server/dist/db/runSeed.js` |
| 生产分部修正 | `applyPlayerRegions.js`（dry-run → `--apply`） |

## 6. 注意事项

- `collabNotes.ts` 与 `collabLegacyNotes.json` 由脚本生成，**勿手改**；两者必须同步（客户端 = 服务端 key + 去序号 key）。
- 脚注序号 `*N` 会随 wiki 插入新行而整体漂移，属正常现象；它只用于把旧库里「带序号的历史字符串」迁移成 `{name, note}`，当前种子里的组合名已去序号。
- 改 `players` 结构（新增列 / 表）时，必须同步改三处：`server/src/db/schema.ts`、`server/src/db/ready.ts` 的 `REQUIRED_COLUMNS`、`server/test/db/schema.test.ts`。详见 [AGENTS.md](../../AGENTS.md)。
- 用户可见文案、错误码等改动遵循 README「开发约定」。
