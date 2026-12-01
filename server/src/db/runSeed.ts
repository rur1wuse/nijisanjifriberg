import { db } from './knex';
import { ensureSchema } from './schema';
import { closeRedis, initRedis } from '../redis';
import { invalidatePlayerCache } from '../services/playerCache';
import {
  backfillEmptySeedPlayerAttributes,
  insertMissingSeedPlayers,
  normalizeStoredCollabGroups,
} from './seedPlayers';

// seed 是独立进程:插入新选手后须经 Redis 通知运行中的实例重载内存里的选手缓存。
async function refreshLiveCaches(): Promise<void> {
  try {
    const ready = await initRedis();
    if (!ready) {
      console.warn('[seed] Redis 不可用,无法通知运行中的实例;请重启应用实例以加载新选手');
      return;
    }
    await invalidatePlayerCache();
    console.log('[seed] 玩家缓存已失效,运行中的实例会重新加载选手');
  } catch (error) {
    console.warn(
      '[seed] 玩家缓存失效失败,请重启应用实例以加载新选手:',
      error instanceof Error ? error.message : error
    );
  } finally {
    await closeRedis().catch(() => undefined);
  }
}

// 手动执行:补充种子数据中数据库尚不存在的选手(按昵称去重)
async function run() {
  await ensureSchema();
  const inserted = await insertMissingSeedPlayers();
  const backfilled = await backfillEmptySeedPlayerAttributes();
  const cleaned = await normalizeStoredCollabGroups();
  console.log(
    `[seed] 新增 ${inserted} 名选手,回填 ${backfilled} 条空白属性,清理 ${cleaned} 名选手组合名脚注序号`
  );
  if (inserted || backfilled || cleaned) {
    await refreshLiveCaches();
  }
  await db.destroy();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
