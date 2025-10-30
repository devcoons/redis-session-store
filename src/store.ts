/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */

import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import fs from 'node:fs';
import { SessionStore, VerifyRotateInput, RefreshIssue, UserId, GCReport } from './types';

/* ---------------------------------------------------------------------- */

const luaRotate = fs.readFileSync(new URL('./lua/rotate.lua', import.meta.url), 'utf8');

type Cfg = { url: string; prefix?: string; absTtlSeconds: number };
type RedisClient = InstanceType<typeof Redis>;

/* ---------------------------------------------------------------------- */

function k(prefix: string, type: string, id: string) {
    return `${prefix}:${type}:${id}`;
}

/* ---------------------------------------------------------------------- */

export function createRedisStore(cfg: Cfg): SessionStore {
    const redis: RedisClient = new Redis(cfg.url, { lazyConnect: false });
    const prefix = cfg.prefix ?? 'auth';
    
    (redis as any).defineCommand('rotateRid', {
        numberOfKeys: 4,
        lua: luaRotate,
    });

    /* ------------------------------------------------------------------ */

    function deviceKey(userId: string, deviceId?: string) {
        return deviceId ? k(prefix, 'device', `${userId}:${deviceId}`) : k(prefix, 'device', `${userId}:__none__`);
    }

    /* ------------------------------------------------------------------ */

    async function callRotate(args: {
        currentRid: string;
        nextRid: string;
        userId: string;
        now: number;
        deviceId?: string;
        uaHash?: string;
        ipHash?: string;
        expAt: number;
        absExpAt: number;
        allowEmptyCurrent: boolean;
    }) {
        const res = await (redis as any).rotateRid(
            k(prefix, 'rid', args.currentRid || '__nil__'),
            k(prefix, 'rid', args.nextRid),
            k(prefix, 'user', `${args.userId}:rids`),
            k(prefix, 'device', `${args.userId}:${args.deviceId ?? ''}`),  
            String(args.now),
            String(args.userId),
            String(args.deviceId ?? ''),
            String(args.uaHash ?? ''),
            String(args.ipHash ?? ''),
            String(args.expAt),
            String(args.absExpAt),
            String(args.currentRid || ''),
            String(args.allowEmptyCurrent ? '1' : '0')
        );
        return res as string;
    }

    /* ------------------------------------------------------------------ */

    return {
        async issueInitial(userId, input) {
            const now = input.now;
            const nextRid = randomUUID();
            const expAt = now + Math.min(3600 * 24 * 2, input.absTtlSeconds); 
            const absExpAt = now + input.absTtlSeconds;

            const res = await callRotate({
                currentRid: '',
                nextRid,
                userId,
                now,
                deviceId: input.deviceId,
                uaHash: input.uaHash,
                ipHash: input.ipHash,
                expAt,
                absExpAt,
                allowEmptyCurrent: true,
            });

            if (res !== 'OK') throw new Error(`rotate_fail:${res}`);
            return { rid: nextRid, absExp: absExpAt } satisfies RefreshIssue;
        },

        /* ------------------------------------------------------------------ */

        async verifyAndRotateRefresh(input: VerifyRotateInput) {
            // fetch current rid to get userId
            const ridKey = k(prefix, 'rid', input.rid);
            const data = await redis.hgetall(ridKey);
            if (!data || !data.userId) throw new Error('not_found');

            const userId = data.userId as UserId;
            const now = input.now;
            const absExpAt = Number(data.absExpAt ?? now); 
            if (now > absExpAt) throw new Error('expired_abs');

            const nextRid = randomUUID();
            const expAt = now + Math.min(3600 * 24 * 7, absExpAt - now);

            const res = await callRotate({
                currentRid: input.rid,
                nextRid,
                userId,
                now,
                deviceId: input.deviceId,
                uaHash: input.uaHash,
                ipHash: input.ipHash,
                expAt,
                absExpAt,
                allowEmptyCurrent: false,
            });

            if (res !== 'OK') {
                throw new Error(`rotate_fail:${res}`);
            }

            return { userId, newRid: { rid: nextRid, absExp: absExpAt } };
        },

        /* ------------------------------------------------------------------ */

        async tombstoneLineage(rid: string) {
            await redis.hset(k(prefix, 'rid', rid), 'status', 'tombstoned');
        },

        /* ------------------------------------------------------------------ */

        async logoutDevice(userId: string, deviceId: string) {
            const dKey = deviceKey(userId, deviceId);
            const ridKey = await redis.get(dKey);
            if (!ridKey) return;
            await redis.hset(ridKey, 'status', 'tombstoned');
            await redis.srem(k(prefix, 'user', `${userId}:rids`), ridKey);
            await redis.del(dKey);
        },

        /* ------------------------------------------------------------------ */

        async logout(rid: string) {
            await redis.hset(k(prefix, 'rid', rid), 'status', 'tombstoned');
            const data = await redis.hgetall(k(prefix, 'rid', rid));
            if (data?.userId) {
                await redis.srem(k(prefix, 'user', `${data.userId}:rids`), k(prefix, 'rid', rid));
            }
        },

        /* ------------------------------------------------------------------ */
        
        async logoutAll(userId: string) {
            const setKey = k(prefix, 'user', `${userId}:rids`);
            const members = await redis.smembers(setKey);
            if (members.length) {
                const pipeline = redis.pipeline();
                for (const ridKey of members) pipeline.hset(ridKey, 'status', 'tombstoned');
                pipeline.del(setKey);
                await pipeline.exec();
            }
        },

        /* ------------------------------------------------------------------ */

        async getRid(rid: string) {
            const key = k(prefix, 'rid', rid);
            const exists = await redis.exists(key);
            if (!exists) return null;
            return await redis.hgetall(key);
        },

        /* ------------------------------------------------------------------ */

        async scanRids(userId: string) {
            const setKey = k(prefix, 'user', `${userId}:rids`);
            return await redis.smembers(setKey);
        },

        /* ------------------------------------------------------------------ */

        async gcOrphans(opts?: { dryRun?: boolean; graceSeconds?: number }): Promise<GCReport> {
            const dryRun = !!opts?.dryRun;
            const grace = Math.max(0, opts?.graceSeconds ?? 0);
            const now = Math.floor(Date.now() / 1000);

            let scannedUserSets = 0;
            let scannedRids = 0;
            let removedFromSets = 0;
            let addedToSets = 0;
            let deletedRidHashes = 0;

            // 1) Clean user sets: remove members whose rid hash is gone
            const setStream = (redis as any).scanStream({ match: `${prefix}:user:*:rids`, count: 500 });
            for await (const keys of setStream) {
                for (const setKey of keys as string[]) {
                    scannedUserSets++;
                    const members = await redis.smembers(setKey);
                    if (!members.length) continue;

                    // batched existence checks
                    const exists = await Promise.all(members.map(m => redis.exists(m)));
                    const toRemove: string[] = [];
                    exists.forEach((ex, idx) => {
                        if (ex === 0) toRemove.push(members[idx]);
                    });

                    if (toRemove.length && !dryRun) {
                        await redis.srem(setKey, ...toRemove);
                    }

                    removedFromSets += toRemove.length;
                }
            }

            // 2) Walk rid hashes: ensure index membership; delete safe garbage
            const ridStream = (redis as any).scanStream({ match: `${prefix}:rid:*`, count: 500 });
            for await (const keys of ridStream) {
                for (const ridKey of keys as string[]) {
                    scannedRids++;

                    const data = await redis.hgetall(ridKey);
                    if (!data || !data.userId) {
                        if (!dryRun) await redis.del(ridKey);
                        deletedRidHashes++;
                        continue;
                    }

                    const status = data.status ?? 'active';
                    const absExpAt = Number(data.absExpAt ?? 0) || 0;
                    const setKey = k(prefix, 'user', `${data.userId}:rids`);

                    // Ensure active entries are indexed
                    if (status === 'active') {
                        const isMember = await redis.sismember(setKey, ridKey);
                        if (isMember === 0) {
                            if (!dryRun) await redis.sadd(setKey, ridKey);
                            addedToSets++;
                        }
                    }

                    // Optionally delete used/tombstoned past absolute expiry (+ grace)
                    if ((status === 'used' || status === 'tombstoned') && absExpAt && now > absExpAt + grace) {
                        if (!dryRun) {
                            await redis.del(ridKey);
                            await redis.srem(setKey, ridKey); 
                        }
                        deletedRidHashes++;
                    }
                }
            }

            return { scannedUserSets, scannedRids, removedFromSets, addedToSets, deletedRidHashes };
        },
    };
}

/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */
