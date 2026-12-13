-- KEYS[1]: one shop in one run. ARGV: capacity, tokens per second, run TTL (ms).
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local ts = tonumber(state[2]) or now
local tokens = tonumber(state[1]) or capacity

-- Never credit the same interval twice if the server clock moves backwards.
now = math.max(now, ts)
tokens = math.min(capacity, tokens + (now - ts) * refill / 1000)
local allowed, retryAfter = 0, 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  retryAfter = math.ceil((1 - tokens) / refill)
end

-- Returning a Lua number directly would truncate the fractional token in RESP2.
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', now)
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return {allowed, retryAfter, tostring(tokens)}
