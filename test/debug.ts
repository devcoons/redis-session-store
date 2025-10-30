/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */

import { createRedisStore } from '../src/store';

async function main() {
    const cmd = process.argv[2];
    const arg = process.argv[3];
    const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
    const store = createRedisStore({ url, prefix: 'auth', absTtlSeconds: 30 * 24 * 3600 });

    if (cmd === 'issue') {
        const userId = arg ?? 'user-1';
        const res = await store.issueInitial(userId, { now: Math.floor(Date.now()/1000) , deviceId: 'dev1', uaHash: 'ua', ipHash: 'ip', absTtlSeconds: 30*24*3600 });
        console.log('issued', res);
    } else if (cmd === 'rotate') {
        const rid = arg!;
        const res = await store.verifyAndRotateRefresh({ rid, now: Math.floor(Date.now()/1000), deviceId: 'dev1', uaHash: 'ua', ipHash: 'ip' });
        console.log('rotated', res);
    } else if (cmd === 'get') {
        const rid = arg!;
        console.log(await store.getRid(rid));
    } else if (cmd === 'logout-all') {
        const userId = arg!;
        await store.logoutAll(userId);
        console.log('logoutAll done');
    } else {
        console.log('Usage: pnpm redis:issue [userId] | redis:rotate <rid> | redis:get <rid> | redis:logout-all <userId>');
    }
}
main().catch(e => { console.error(e); process.exit(1); });

/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */