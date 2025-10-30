/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */

export type UserId = string;

/* ---------------------------------------------------------------------- */

export interface RefreshIssue {
    rid: string;
    absExp: number;
}

/* ---------------------------------------------------------------------- */

export interface VerifyRotateInput {
    rid: string;
    deviceId?: string;
    uaHash?: string;
    ipHash?: string;
    now: number;  
}

/* ---------------------------------------------------------------------- */

export interface GCReport {
    scannedUserSets: number;
    scannedRids: number;
    removedFromSets: number;
    addedToSets: number;
    deletedRidHashes: number;
}

/* ---------------------------------------------------------------------- */

export interface SessionStore {
    issueInitial(userId: UserId, input: Omit<VerifyRotateInput, 'rid'> & { absTtlSeconds: number }): Promise<RefreshIssue>;
    verifyAndRotateRefresh(input: VerifyRotateInput): Promise<{ userId: UserId; newRid: RefreshIssue }>;
    tombstoneLineage(rid: string): Promise<void>;
    logout(rid: string): Promise<void>;
    logoutDevice(userId: string, deviceId: string): Promise<void>; 
    logoutAll(userId: UserId): Promise<void>;
    getRid(rid: string): Promise<Record<string, unknown> | null>;
    scanRids(userId: UserId): Promise<string[]>;
    gcOrphans(opts?: { dryRun?: boolean; graceSeconds?: number }): Promise<GCReport>;
}

/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */
