-- DB0 is exclusive to the run. Every created envelope AND publisher lock
-- counts physically; no auxiliary quota index can be lost to allkeys-lru.
local action=ARGV[1]
local token=ARGV[2]
if action=='acquire' then
  if #KEYS~=1 or not token or #token<1 or #token>128 then return 0 end
  if redis.call('EXISTS',KEYS[1])~=0 or redis.call('DBSIZE')>=4096 then return 0 end
  local result=redis.call('SET',KEYS[1],token,'PX',1500,'NX')
  if result then return 1 else return 0 end
elseif action=='publish' then
  local body=ARGV[3]
  local ttl=tonumber(ARGV[4])
  if #KEYS~=2 or KEYS[1]==KEYS[2] or not body or #body>65536 or not ttl or ttl<1 or ttl>1800000 or ttl~=math.floor(ttl) then return 0 end
  if redis.call('GET',KEYS[1])~=token then return 0 end
  if redis.call('EXISTS',KEYS[2])==0 and redis.call('DBSIZE')>=4096 then return 0 end
  redis.call('SET',KEYS[2],body,'PX',ttl)
  return 1
elseif action=='release' then
  if #KEYS~=1 or not token or redis.call('GET',KEYS[1])~=token then return 0 end
  return redis.call('DEL',KEYS[1])
elseif action=='remove' then
  if #KEYS~=1 then return 0 end
  return redis.call('DEL',KEYS[1])
end
return 0
