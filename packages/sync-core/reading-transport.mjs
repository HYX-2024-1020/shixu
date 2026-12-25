// Shared by the native mini client and Windows main process. Hydration finishes
// before the sync engine can advance its cursor. A changed version aborts the
// whole pull, preserving the local queue and previous cursor for a safe retry.
async function hydrateReadingChanges(request, path) {
  const response = await request(
    "GET",
    path.replace(/^\/api\/v[23]\/changes/, "/api/v4/changes"),
  );
  const result={...response,records:response.records.slice()};
  for (let index = 0; index < result.records.length; index++) {
    const record = result.records[index];
    if (!record.paged) continue;
    if(!Number.isSafeInteger(record.paged.units)||record.paged.units<1||!/^[a-zA-Z0-9_-]{1,120}$/.test(record.id))throw invalidPage();
    const parts = [];
    let offset = 0;
    while (offset < record.paged.units) {
      const page = await request(
        "GET",
        `/api/v4/records/${record.id}?epoch=${encodeURIComponent(result.epoch)}&version=${record.version}&offset=${offset}`,
      );
      if (
        page.offset !== offset ||
        page.version !== record.version ||
        page.total !== record.paged.units ||
        typeof page.text !== "string" ||
        !page.text.length ||
        page.text.length > 65536
      )
        throw Object.assign(Error("长结果分页已变化，请重试同步"), {
          code: "INVALID_PAGE",
        });
      parts.push(page.text);
      offset += page.text.length;
      if (offset > page.total) throw invalidPage();
    }
    let hydrated;try{hydrated=JSON.parse(parts.join(""))}catch{throw invalidPage()}
    if (hydrated?.id !== record.id || hydrated.version !== record.version)
      throw invalidPage();
    result.records[index] = hydrated;
  }
  return result;
}
function invalidPage(){return Object.assign(Error("长结果分页无效"),{code:"INVALID_PAGE"})}
export {hydrateReadingChanges};

// One cache per workspace. A revision change invalidates the serialized record.
export function createPageCache(limit=8){
 if(!Number.isSafeInteger(limit)||limit<1)throw RangeError("limit");
 const entries=new Map();
 return {clear:()=>entries.clear(),page(epoch,record,offset=0,size=65536){
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(size)||size<1||size>65536)throw invalidPage();
 const key=JSON.stringify([epoch,record.id,record.version]);
 if(!entries.has(key)){
 entries.set(key,JSON.stringify(record));
 if(entries.size>limit)entries.delete(entries.keys().next().value);
 }
 const text=entries.get(key);
 if(offset>=text.length)throw invalidPage();
 return {offset,version:record.version,total:text.length,text:text.slice(offset,offset+size)};
 }};
}
