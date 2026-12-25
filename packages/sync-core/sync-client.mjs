import {OPERATION_TYPES,SYNC_PROTOCOLS} from "../contracts/sync.mjs";
const copy = (value) => JSON.parse(JSON.stringify(value));
const isId = (value) =>
  typeof value === "string" &&
  /^[a-zA-Z0-9_-]{1,120}$/.test(value) &&
  !["__proto__", "constructor", "prototype"].includes(value);
const uid = () =>
  `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
function issue(code, message) {
  return Object.assign(new Error(message), { code });
}
function validRecord(record) {
  return (
    record &&
    isId(record.id) &&
    Number.isSafeInteger(record.version) &&
    record.version > 0 &&
    typeof record.purged === "boolean" &&
    (record.deletedAt === null || typeof record.deletedAt === "string") &&
    (record.purged
      ? record.data === null
      : record.data &&
        typeof record.data === "object" &&
        !Array.isArray(record.data) &&
        record.data.id === record.id)
  );
}
function merge(before, patch, id) {
  const next = {...before,...patch,id};
  if (patch.itemState) {
    next.itemState = Object.assign({}, before && before.itemState);
    Object.keys(patch.itemState).forEach((itemId) => {
      if (!isId(itemId)) throw issue("INVALID_DATA", "事项 ID 无效");
      const purgedAt =
        next.itemState[itemId]?.purgedAt || patch.itemState[itemId]?.purgedAt;
      next.itemState[itemId] = purgedAt
        ? { purgedAt }
        : Object.assign({}, next.itemState[itemId], patch.itemState[itemId]);
    });
  }
  return next;
}

// Keep the durable operation stable across retries. Sending a whole long AI
// result to edit one card exceeds the ordinary request limit.
function resultPatch(before, after) {
  if (
    !before ||
    !after ||
    !Array.isArray(before.items) ||
    !Array.isArray(after.items) ||
    before.items.length !== after.items.length
  )
    return null;
  const fields = {},
    items = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (
      key === "items" ||
      JSON.stringify(before[key]) === JSON.stringify(after[key])
    )
      continue;
    if (!["summary", "warnings"].includes(key) || !(key in after)) return null;
    fields[key] = after[key];
  }
  after.items.forEach((value, index) => {
    if (JSON.stringify(value) !== JSON.stringify(before.items[index]))
      items.push({ index, value });
  });
  return { fields, items };
}
function utf8Bytes(text) {
  let size = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return size;
}

// No wx or Node dependency: the same queue can later serve the desktop client.
// write() must persist synchronously; a failed write never advances in-memory state.
function createSyncClient({
  read,
  write,
  request,
  makeId = uid,
  protocolVersion = 2,
}) {
  if (!SYNC_PROTOCOLS.includes(protocolVersion))
    throw issue("INCOMPATIBLE_SERVICE", "同步协议版本不兼容");
  const api = `/api/v${protocolVersion}`;
  let state = read() || {
    version: 1,
    epoch: null,
    cursor: 0,
    records: {},
    outbox: [],
    conflicts: [],
  };
  if (
    state.version !== 1 ||
    !Number.isSafeInteger(state.cursor) ||
    state.cursor < 0 ||
    !state.records ||
    typeof state.records !== "object" ||
    Array.isArray(state.records) ||
    !Array.isArray(state.outbox) ||
    !Array.isArray(state.conflicts)
  )
    throw issue(
      "LOCAL_DATA_INVALID",
      "本机同步资料无法读取，请保留数据并联系开发者",
    );
  state = copy(state);
  let running = null;
  function commit(next) {
    // Snapshots are immutable by contract. The synchronous adapter owns atomic persistence.
    write(next);
    state = next;
  }
  function view() {
    const rows = {...state.records};
    for (const pending of state.outbox)
      rows[pending.operation.id] = pending.local;
    for (const conflict of state.conflicts)
      rows[conflict.id] = Object.assign({},conflict.local, {
        conflict: true,
      });
    return rows;
  }
  function applyBatch(operations,finish) {
    if(!Array.isArray(operations)) throw issue("INVALID_OPERATION","操作列表无效");
    if(!operations.length)return [];
    const latest=new Map(state.outbox.map(e=>[e.operation.id,e]));
    const used=new Set(state.outbox.map(e=>e.operation.opId));
    const next={...state,outbox:state.outbox.slice()};
    const ids=[];
    for(const entry of operations){
    const {type,id}=entry??{};
    if(!OPERATION_TYPES.includes(type))throw issue("INVALID_OPERATION","同步操作无效");
    const data=entry.patch??entry.data;
    if(type==="put"&&(!data||typeof data!=="object"||Array.isArray(data)||(data.id!==undefined&&data.id!==id)))
      throw issue("INVALID_DATA","投递内容无效");
    if (!isId(id)) throw issue("INVALID_DATA", "投递 ID 无效");
    if (state.conflicts.some((entry) => entry.id === id))
      throw issue("UNRESOLVED_CONFLICT", "请先处理这次投递的同步冲突");
    if (next.outbox.length >= 1000)
      throw issue("QUEUE_FULL", "未同步操作较多，请先连接服务器完成同步");
    const previous=latest.get(id);
    const before=previous?.local??(Object.hasOwn(state.records,id)?state.records[id]:undefined);
    if (before && before.purged) throw issue("PURGED", "投递已永久删除");
    if (type !== "put" && !before) throw issue("NOT_FOUND", "投递不存在");
    if (type === "put" && before && before.deletedAt)
      throw issue("DELETED", "请先恢复投递");
    const opId = makeId();
    if(!isId(opId)||used.has(opId))throw issue("OP_ID_REUSED","重复或无效操作 ID");
    used.add(opId);
    const operation = {
      opId,
      id,
      type,
      baseVersion: (state.records[id] || {}).version || 0,
    };
    let merged;
    if (type === "put") {
      operation.data = {...data};
      // Existing server-owned long result/coverage is preserved by merge. Only
      // changed fields travel upstream; the optimistic local view stays whole.
      if (before?.data)
        for (const key of Object.keys(operation.data))
          if (
            JSON.stringify(operation.data[key]) ===
            JSON.stringify(before.data[key])
          )
            delete operation.data[key];
      operation.data=copy(operation.data);
      merged=merge(before?.data,operation.data,id);
      if (
        operation.data.result &&
        utf8Bytes(JSON.stringify(operation.data.result)) > 800000
      ) {
        const compact = resultPatch(
          before?.data?.result,
          operation.data.result,
        );
        if (
          compact &&
          JSON.stringify(compact).length <
            JSON.stringify(operation.data.result).length
        ) {
          operation.resultPatch = compact;
          delete operation.data.result;
        }
      }
    }
    const local = {
      id,
      version: (before || {}).version || 0,
      data:
        type === "put" ? merged : before.data,
      deletedAt:
        type === "delete"
          ? new Date().toISOString()
          : type === "restore" || type === "put"
            ? null
            : before.deletedAt,
      purged: type === "purge",
      pending: true,
    };
    if (type === "purge") {
      if (!before.deletedAt) throw issue("NOT_DELETED", "请先移入最近删除");
      local.data = null;
    }
    next.outbox.push({
      operation,
      dependsOn: previous ? previous.operation.opId : null,
      local,
    });
    latest.set(id,next.outbox[next.outbox.length-1]);
    ids.push(id);
    }
    if(finish)finish(next);
    commit(next);
    return ids;
  }
  function enqueue(type,id,data,finish){return applyBatch([{type,id,data}],finish)[0]}
  async function pull() {
    let more;
    do {
      const cursor = state.cursor;
      const result = await request(
        "GET",
        `${api}/changes?cursor=${cursor}&epoch=${encodeURIComponent(state.epoch)}`,
      );
      if (result.epoch !== state.epoch)
        throw issue("RESET_REQUIRED", "服务器资料版本已变化，未同步内容已保留");
      if (
        !Number.isSafeInteger(result.cursor) ||
        result.cursor < cursor ||
        !Array.isArray(result.records) ||
        !result.records.every(validRecord) ||
        typeof result.more !== "boolean" ||
        (result.more && result.cursor <= cursor)
      )
        throw issue("INVALID_RESPONSE", "同步响应无效，本机内容已保留");
      if (result.cursor === cursor && !result.records.length) return;
      const next = {...state};
      next.records={...state.records};
      result.records.forEach((row) => {
        if (
          !next.records[row.id] ||
          next.records[row.id].version <= row.version
        )
          next.records[row.id] = row;
      });
      next.cursor = result.cursor;
      commit(next);
      more = result.more;
    } while (more);
  }
  async function execute() {
    const status = await request("GET", `${api}/status`);
    if (protocolVersion === 3 && status.protocolVersion === 3 && !status.epoch) {
      const account = await request("GET", `${api}/account`);
      status.epoch = account.epoch;
    }
    if (
      status.application !== "shixu-sync" ||
      status.protocolVersion !== protocolVersion ||
      typeof status.epoch !== "string"
    )
      throw issue("INCOMPATIBLE_SERVICE", "该地址不是兼容的拾序同步服务");
    if (state.epoch && state.epoch !== status.epoch)
      throw issue(
        "RESET_REQUIRED",
        "服务器资料版本已变化，本机内容已保留，请核对后重新接入",
      );
    if (!state.epoch) {
      const next = {...state};
      next.epoch = status.epoch;
      commit(next);
    }
    await pull();
    const hadOperations = state.outbox.length > 0;
    while (state.outbox.length) {
      const entry = copy(state.outbox[0]);
      if (entry.dependsOn)
        throw issue("QUEUE_DEPENDENCY", "同步队列顺序异常，本机内容已保留");
      const op = entry.operation;
      if (op.resultPatch && !status.capabilities?.resultItemPatches)
        throw issue(
          "CLIENT_UPGRADE_REQUIRED",
          "服务尚不支持长结果分项编辑，修改已保留，请升级服务后同步",
        );
      let result;
      try {
        result = await request("POST", `${api}/operations`, {
          epoch: state.epoch,
          operation: op,
        });
      } catch (error) {
        if (
          ![
            "REVISION_CONFLICT",
            "DELETED",
            "PURGED",
            "NOT_DELETED",
            "INVALID_MANIFEST",
            "UPLOAD_LIMIT",
            "INVALID_ATTACHMENT",
            "INVALID_DATA",
            "INVALID_RESULT_PATCH",
            "TOO_LARGE",
          ].includes(error.code)
        )
          throw error;
        const same = state.outbox.filter((item) => item.operation.id === op.id);
        const next = {...state};
        next.records={...state.records};next.conflicts=state.conflicts.slice();
        if (error.current?.id===op.id && validRecord(error.current))
          next.records[op.id] = error.current;
        next.conflicts.push({
          id: op.id,
          local: copy(same[same.length - 1].local),
          code: error.code,
        });
        next.outbox = next.outbox.filter((item) => item.operation.id !== op.id);
        commit(next);
        continue;
      }
      if (
        result.opId !== op.opId ||
        !validRecord(result.record) ||
        result.record.id !== op.id ||
        !Number.isSafeInteger(result.acceptedVersion) ||
        result.acceptedVersion < 1 ||
        result.record.version < result.acceptedVersion
      )
        throw issue("INVALID_RESPONSE", "同步确认无效，操作已保留以便安全重试");
      const next = {...state};
      next.records={...state.records};
      if (
        !next.records[op.id] ||
        next.records[op.id].version <= result.record.version
      )
        next.records[op.id] = result.record;
      next.outbox = next.outbox.filter(
        (item) => item.operation.opId !== op.opId,
      );
      next.outbox=next.outbox.map(item=>item.dependsOn===op.opId?
        {...item,dependsOn:null,operation:{...item.operation,baseVersion:result.acceptedVersion}}:item);
      commit(next);
    }
    if (hadOperations) await pull();
    return {
      pending: state.outbox.length,
      conflicts: state.conflicts.length,
      capabilities: status.capabilities || {},
      epoch: status.epoch,
    };
  }
  return {
    newId: makeId,
    applyBatch:operations=>applyBatch(operations),
    putMany(entries){applyBatch(entries.map(({id,patch})=>({type:"put",id,patch})))},
    put: (id, data) => enqueue("put", id, data),
    remove: (id) => enqueue("delete", id),
    restore: (id) => enqueue("restore", id),
    purge: (id) => enqueue("purge", id),
    records: () => Object.values(view()).map(copy),
    pendingCount: () => state.outbox.length,
    conflicts: () => copy(state.conflicts),
    acceptRemote(id) {
      if(!state.conflicts.some(c=>c.id===id))return;
      const next = {...state};
      next.conflicts = next.conflicts.filter((item) => item.id !== id);
      commit(next);
    },
    keepLocalCopy(id) {
      const conflict = state.conflicts.find((entry) => entry.id === id);
      if (!conflict || !conflict.local.data)
        throw issue("NOT_FOUND", "没有可另存的本机内容");
      const newId = makeId();
      // A single durable write both creates the copy and resolves the conflict.
      enqueue(
        "put",
        newId,
        Object.assign({}, conflict.local.data, { id: newId }),
        (next) => {
          next.conflicts = next.conflicts.filter((entry) => entry.id !== id);
        },
      );
      return newId;
    },
    sync() {
      if (!running)
        running = execute().finally(() => {
          running = null;
        });
      return running;
    },
  };
}
export {createSyncClient,uid as makeId};
