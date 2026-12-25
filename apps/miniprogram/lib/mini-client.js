const { createSyncClient } = require("./sync-client");
const { isSystemRecord } = require("./records");

// The protocol client is also shipped on desktop. Keep its cursor and records
// intact, but isolate any old mobile edits to system packets from replay.
function createMiniClient({ read, write, ...options }) {
  let systemIds = new Set();
  function systemIdsIn(state) {
    return new Set(Object.values(state?.records || {}).filter(isSystemRecord).map((r) => r.id));
  }
  const isSystemId = (id) => isSystemRecord({ id }) || systemIds.has(id);
  function checkChange(id, data) {
    if (isSystemId(id) || isSystemRecord({ id, data }))
      throw new Error("系统记录不可修改");
  }
  let revision = 0;
  const reserved = { outbox: [], conflicts: [] };
  const client = createSyncClient({
    ...options,
    read() {
      const saved = read();
      systemIds = systemIdsIn(saved);
      if (!Array.isArray(saved?.outbox) || !Array.isArray(saved?.conflicts))
        return saved;
      const state = { ...saved };
      for (const key of Object.keys(reserved)) {
        state[key] = saved[key].filter((entry) => {
          const id = entry.operation?.id || entry.id;
          if (!isSystemId(id) &&
              !isSystemRecord(entry.local) && !isSystemRecord(entry.operation))
            return true;
          reserved[key].push(entry);
          return false;
        });
      }
      return state;
    },
    write(state) {
      for (const key of Object.keys(reserved))
        if (reserved[key].length) state[key].push(...reserved[key]);
      write(state);
      systemIds = systemIdsIn(state);
      revision++;
    },
  });
  return {
    ...client,
    revision: () => revision,
    isSystemId,
    put(id, data) {
      checkChange(id, data);
      return client.put(id, data);
    },
    putMany(entries) {
      for (const { id, patch } of entries) checkChange(id, patch);
      return client.putMany(entries);
    },
    remove(id) {
      checkChange(id);
      return client.remove(id);
    },
    restore(id) {
      checkChange(id);
      return client.restore(id);
    },
    purge(id) {
      checkChange(id);
      return client.purge(id);
    },
  };
}

module.exports = { createMiniClient };
