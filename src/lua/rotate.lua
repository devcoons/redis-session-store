-- ----------------------------------------------------------------------
-- Filepath: packages/auth-redis/src/lua/rotate.lua
-- Args:
--  KEYS[1] = rid:<current> (may be missing if issuing first)
--  KEYS[2] = rid:<next>
--  KEYS[3] = user:<userId>:rids
--  ARGV = { now, userId, deviceId, uaHash, ipHash, expAt, absExpAt, parentRid, allowEmptyCurrent }
-- Returns:
--  "OK" or error string (e.g., "ERR_TOMBSTONED", "ERR_REPLAY", "ERR_EXPIRED", "ERR_BINDING")
-- ----------------------------------------------------------------------

local now        = tonumber(ARGV[1])
local userId     = ARGV[2]
local deviceId   = ARGV[3]
local uaHash     = ARGV[4]
local ipHash     = ARGV[5]
local expAt      = tonumber(ARGV[6])
local absExpAt   = tonumber(ARGV[7])
local parentRid  = ARGV[8]
local allowEmpty = ARGV[9] == "1"

if redis.call('EXISTS', KEYS[2]) == 1 then
  return 'ERR_COLLISION'
end

if parentRid ~= '' or allowEmpty then
  if parentRid ~= '' then
    if redis.call('EXISTS', KEYS[1]) == 0 then
      return 'ERR_NOT_FOUND'
    end
    local status = redis.call('HGET', KEYS[1], 'status')
    if status ~= 'active' then
      return 'ERR_REPLAY'
    end
    local rid_abs = tonumber(redis.call('HGET', KEYS[1], 'absExpAt'))
    if rid_abs and now > rid_abs then
      return 'ERR_EXPIRED'
    end
    -- binding checks
    if deviceId ~= '' then
      local d = redis.call('HGET', KEYS[1], 'deviceId')
      if d and d ~= deviceId then return 'ERR_BINDING' end
    end
    local u = redis.call('HGET', KEYS[1], 'uaHash')
    local i = redis.call('HGET', KEYS[1], 'ipHash')
    if (u and uaHash ~= '' and u ~= uaHash) or (i and ipHash ~= '' and i ~= ipHash) then
      return 'ERR_BINDING'
    end
    -- mark current as used
    redis.call('HSET', KEYS[1], 'status', 'used')
  end

  -- create next rid
  redis.call('HSET', KEYS[2],
    'userId', userId,
    'parentRid', parentRid,
    'createdAt', now,
    'expAt', expAt,
    'absExpAt', absExpAt,
    'deviceId', deviceId,
    'uaHash', uaHash,
    'ipHash', ipHash,
    'status', 'active'
  )
  redis.call('SADD', KEYS[3], KEYS[2])
  redis.call('EXPIREAT', KEYS[2], absExpAt)
  redis.call('EXPIREAT', KEYS[3], absExpAt)
  if deviceId ~= '' then
    redis.call('SET', KEYS[4], KEYS[2], 'EXAT', absExpAt)
  end

  return 'OK'
end

return 'ERR_INVALID_FLOW'
