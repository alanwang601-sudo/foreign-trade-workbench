/* FTW 6.2.3: durable large-record storage; legacy data removed only after readback. */
(function () {
'use strict';
const native = window.localStorage, cache = new Map(), dirty = new Map();
let db, running = null, ready = false, lastError = null;
const managed = k => String(k).startsWith('ftw_');
function banner(message, error) {
 let el=document.getElementById('ftw-storage-status');
 if(!el){el=document.createElement('div');el.id='ftw-storage-status';el.style.cssText='position:fixed;bottom:8px;left:8px;right:8px;z-index:100000;padding:10px;background:#fff4ce;color:#453500;border:1px solid #d99;border-radius:8px;white-space:pre-wrap';document.body.appendChild(el);}
 el.textContent=message;el.hidden=!message;el.dataset.error=error?'true':'false';
}
function open(){return new Promise((resolve,reject)=>{const r=indexedDB.open('ftw-durable-storage-v1',1);r.onupgradeneeded=()=>{for(const name of ['kv','migration'])if(!r.result.objectStoreNames.contains(name))r.result.createObjectStore(name);};r.onsuccess=()=>{db=r.result;db.onversionchange=()=>{db.close();banner('存储版本已变化，请先导出备份后重新打开。',true);};resolve();};r.onerror=()=>reject(r.error);r.onblocked=()=>banner('存储升级被其他标签页阻挡，请关闭其他工作台标签页。',true);});}
function transaction(stores,mode,fn){return new Promise((resolve,reject)=>{const t=db.transaction(stores,mode);let result;try{result=fn(t);}catch(e){t.abort();reject(e);return;}t.oncomplete=()=>resolve(result);t.onerror=()=>reject(t.error||new Error('本地事务失败'));t.onabort=()=>reject(t.error||new Error('本地事务取消'));});}
function get(store,key){return new Promise((resolve,reject)=>{const t=db.transaction(store,'readonly'),r=t.objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function all(){const values=new Map();await transaction(['kv'],'readonly',t=>{const r=t.objectStore('kv').openCursor();r.onsuccess=()=>{const c=r.result;if(c){values.set(c.key,c.value);c.continue();}};});return values;}
async function initialize(){
 await open();
 const stored=await all(),legacy={};
 for(let i=0;i<native.length;i++){const k=native.key(i);if(managed(k))legacy[k]=native.getItem(k);}
 const prior=await get('migration','legacy-original');
 // A legacy page may have written after migration. Preserve both; never pick a winner silently.
 for(const [k,v] of Object.entries(legacy))if(stored.has(k)&&v!==stored.get(k)&&(!prior||prior[k]!==v))throw new Error('检测到旧版与新版同时修改：'+k+'。双方数据均已保留，请先关闭旧标签页并导出备份后核对。');
 const imports=Object.entries(legacy).filter(([k])=>!stored.has(k));
 if(imports.length||!prior){await transaction(['kv','migration'],'readwrite',t=>{for(const [k,v] of imports)t.objectStore('kv').put(v,k);if(!prior)t.objectStore('migration').put(legacy,'legacy-original');});}
 const verified=await all();
 for(const [k,v] of imports)if(verified.get(k)!==v)throw new Error('迁移读回核验失败，原数据未清理：'+k);
 for(const [k,v] of Object.entries(legacy)){
  const safe=verified.get(k)===v||(prior&&prior[k]===v&&verified.has(k));
  if(safe&&native.getItem(k)===v)native.removeItem(k);
 }
 for(const [k,v] of verified)cache.set(k,v);
 ready=true;
}
async function flush(){
 if(running){await running;if(!dirty.size)return;}
 const work=(async()=>{while(dirty.size){const batch=new Map(dirty);await transaction(['kv'],'readwrite',t=>{for(const [k,v] of batch)v===null?t.objectStore('kv').delete(k):t.objectStore('kv').put(v,k);});for(const [k,v] of batch)if(dirty.get(k)===v)dirty.delete(k);}lastError=null;banner('',false);})();
 running=work;
 try{await work;}catch(e){lastError=e;banner('本地保存未完成，请勿关闭页面。请导出备份后重试：'+e.message,true);throw e;}finally{if(running===work)running=null;}
}
function schedule(){banner('正在保存本地数据，请稍候…',false);queueMicrotask(()=>flush().catch(()=>{}));}
const api={
 getItem(k){k=String(k);return managed(k)?(cache.has(k)?cache.get(k):null):native.getItem(k);},
 setItem(k,v){k=String(k);v=String(v);if(!managed(k)){native.setItem(k,v);return;}if(!ready)throw new Error('本地存储尚未就绪');if(cache.get(k)===v&&!dirty.has(k))return;cache.set(k,v);dirty.set(k,v);schedule();},
 removeItem(k){k=String(k);if(!managed(k)){native.removeItem(k);return;}cache.delete(k);dirty.set(k,null);schedule();},
 key(i){return [...new Set([...cache.keys(),...Array.from({length:native.length},(_,j)=>native.key(j)).filter(k=>!managed(k))])][i]||null;},
 get length(){return cache.size+Array.from({length:native.length},(_,i)=>native.key(i)).filter(k=>!managed(k)).length;},
 flush,
 getStatus(){return {ready,pending:dirty.size,lastError:lastError?.message||null};},
 async exportRecovery(){const old=db?await get('migration','legacy-original'):{};const legacyNow={};for(let i=0;i<native.length;i++){const k=native.key(i);if(managed(k))legacyNow[k]=native.getItem(k);}const disk=db?Object.fromEntries(await all()):{};const payload={version:'6.2.3',exportedAt:new Date().toISOString(),current:{...disk,...Object.fromEntries(cache)},legacyCurrent:legacyNow,legacyOriginal:old||{}};const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='workbench-storage-recovery.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
};
window.FTWStorage=api;
window.addEventListener('beforeunload',e=>{if(dirty.size){e.preventDefault();e.returnValue='本地数据仍在保存，请先等待或导出备份。';}});
window.FTWStorageReady=navigator.locks?new Promise((resolve,reject)=>{navigator.locks.request('ftw-storage-editor-v623',{ifAvailable:true},async lock=>{if(!lock){reject(new Error('已有其他新版工作台标签页正在使用本地数据，请关闭其他标签页后重试。'));return;}try{await initialize();resolve();await new Promise(()=>{});}catch(e){reject(e);}}).catch(reject);}):initialize();
window.FTWStorageReady.catch(e=>{banner('工作台未启动，原数据已保留。'+e.message,true);const b=document.createElement('button');b.textContent='导出双方恢复备份';b.onclick=()=>api.exportRecovery();document.getElementById('ftw-storage-status').appendChild(b);});
})();
