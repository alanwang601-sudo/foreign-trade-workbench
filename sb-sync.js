/* FTW V6.2.3: revision-checked writes, three-way merge, durable conflicts.
   Requires database sync guard migration. Old clients are blocked server-side. */
(function () {
'use strict';
if (typeof window === 'undefined') return;
const TABLES={customers:'customers',aiHistory:'ai_history',marketAnalyses:'market_analyses',calendar:'calendar',settings:'settings'};
const SB={url:'',key:'',connected:false,lastSync:'',lastError:'',pollTimer:null,onStatus:null,lastOkAt:'',failureCount:0};
let bases={}, conflicts={}, resolvedArchive=[], initialized=false, busy=false, queue=Promise.resolve();
const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x);}
const equal=(a,b)=>canonical(a)===canonical(b);
const volatile=new Set(['updatedAt','syncedAt','_ftRevision','__syncedAt']);
function business(x){const r=clone(x||{});volatile.forEach(k=>delete r[k]);delete r.id;return r;}
function state(){return window.__ftState||{};}
function status(msg,type){SB.lastError=type==='err'?msg:'';if(SB.onStatus)SB.onStatus(msg,type);if(type==='err'&&window.toast)window.toast('同步未完成',msg,'warn');}
function storageKey(){return 'ftw_revision_sync_v620:'+SB.url;}
async function persist(){renderConflictButton();try{window.FTWStorage.setItem(storageKey(),JSON.stringify({bases,conflicts,resolvedArchive,initialized}));if(window.__ftPersistState)window.__ftPersistState();await window.FTWStorage.flush();}catch(e){throw new Error('无法保存同步凭据：'+e.message);}}
function load(){const s=JSON.parse(window.FTWStorage.getItem(storageKey())||'{}');bases=s.bases||{};conflicts=s.conflicts||{};resolvedArchive=s.resolvedArchive||[];initialized=s.initialized===true;}
function headers(extra){return Object.assign({apikey:SB.key,'Content-Type':'application/json'},extra||{});}
let quotaBlocked=false;
async function request(path,opt){if(quotaBlocked)throw new Error('云端额度受限 HTTP 402；本地数据保留，请额度恢复后手动连接');const read=!opt||!opt.method||opt.method==="GET", ms=read?90000:20000;const c=new AbortController(),timer=setTimeout(()=>c.abort(),ms);try{const r=await fetch(SB.url+'/rest/v1/'+path,Object.assign({headers:headers(),signal:c.signal},opt));if(!r.ok){if(r.status===402){quotaBlocked=true;SB.connected=false;stopPolling();}const txt=await r.text();throw new Error((r.status===409||/FTW_SYNC_CONFLICT/.test(txt)?'版本冲突，未覆盖云端；请先拉取并检查冲突。':'云端请求失败 HTTP '+r.status+'：')+txt.slice(0,180));}return r.status===204?null:await r.json();}catch(e){
 if(c.signal.aborted) throw new Error(path.split('?')[0]+' '+(read?'读取超时（90秒）':'写入超时，请先核实云端结果'));
 throw e;
}finally{clearTimeout(timer);}}
function decode(row){let d=typeof row.data==='string'?JSON.parse(row.data):row.data;return Object.assign({},d,{id:row.id,updatedAt:row.updated_at,_ftRevision:row.revision});}
function enqueue(f){const p=queue.then(f,f);queue=p.catch(()=>{});return p;}
function baseKey(key,id){return key+':'+id;}
async function saveConflict(key,id,local,remote,paths){const k=baseKey(key,id);conflicts[k]={key,id,at:new Date().toISOString(),local:clone(local),remote:clone(remote),paths};await persist();}
// Merge only changes from a known baseline. Concurrent scalar edits never silently win.
function merge3(base,local,remote,path,errors){
 if(equal(local,base))return clone(remote);
 if(equal(remote,base)||equal(local,remote))return clone(local);
 if(Array.isArray(base)&&Array.isArray(local)&&Array.isArray(remote)){
  if([...base,...local,...remote].every(v=>v&&typeof v==='object'&&v.id)){
   const bm=new Map(base.map(v=>[v.id,v])),lm=new Map(local.map(v=>[v.id,v])),rm=new Map(remote.map(v=>[v.id,v]));
   return [...new Set([...rm.keys(),...lm.keys()])].map(id=>merge3(bm.get(id),lm.get(id),rm.get(id),path+'.'+id,errors)).filter(v=>v!==undefined);
  }
  // Append-only arrays (e.g. historical notes without IDs) may safely union new entries.
  if(base.every(v=>local.some(x=>equal(x,v))&&remote.some(x=>equal(x,v)))){
   const out=clone(remote);local.forEach(v=>{if(!out.some(x=>equal(x,v)))out.push(clone(v));});return out;
  }
 }
 if(base&&local&&remote&&!Array.isArray(base)&&!Array.isArray(local)&&!Array.isArray(remote)&&typeof base==='object'&&typeof local==='object'&&typeof remote==='object'){
  const out={};for(const k of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])){const v=merge3(base[k],local[k],remote[k],path+'.'+k,errors);if(v!==undefined)out[k]=v;}return out;
 }
 errors.push(path);return clone(local);
}
async function pullTable(key){
 const table=TABLES[key], rows=[], seen=new Set();
 let label=table;
 try{
  if(!table)throw new Error('未知表');
  const size=40;
  for(;;){
   label=table+' 第'+(1+rows.length/size)+'批';
   const el=document.getElementById('sb-msg');
   if(el)el.textContent='分批读取 '+label+'，已收到 '+rows.length+' 条';
   const page=await request(table+'?select=id,data,updated_at,revision&order=id&limit='+size+'&offset='+rows.length,{cache:'no-store'});
   if(!Array.isArray(page)||page.length>size)throw new Error('返回格式异常');
   for(const row of page){
    if(!row.id||seen.has(row.id)||!Number.isInteger(row.revision))throw new Error('记录重复或版本异常，请重新拉取');
    seen.add(row.id);
    rows.push(decode(row));
   }
   if(page.length<size)break;
  }
  if(rows.length>=size || key==='customers'){
   for(let off=0;;off+=500){
    const ids=await request(table+'?select=id,revision&order=id&limit=500&offset='+off,{cache:'no-store'});
    if(!Array.isArray(ids)||ids.some((r,i)=>!rows[off+i]||r.id!==rows[off+i].id||r.revision!==rows[off+i]._ftRevision)||
       (ids.length<500&&off+ids.length!==rows.length))throw new Error('拉取期间数据发生变化，请重新拉取');
    if(ids.length<500)break;
   }
  }
  return {ok:true,records:rows};
 }catch(e){return {ok:false,error:label+'：'+e.message};}
}
async function getRemote(key,id){const a=await request(TABLES[key]+'?id=eq.'+encodeURIComponent(id)+'&select=id,data,updated_at,revision');return a.length?decode(a[0]):null;}
function secretFree(s){const out=clone(s||{});['apiKey','searchGoogleKey','searchBingKey','searchBraveKey','searchTavilyKey','webdavPass','webdavPassword','webdavUser','webdavUsername','sb_key','sbKey','supabaseKey','token','accessToken','refreshToken'].forEach(k=>delete out[k]);return out;}
async function writeOne(key,id,doc){
 const k=baseKey(key,id);if(conflicts[k])return {ok:false,error:'该记录存在未处理冲突，双方内容已保留：'+id};
 try{
  if(!SB.connected)throw new Error('未连接');
  const remote=await getRemote(key,id),base=bases[k];let desired=clone(doc);
  if(remote){
   if(equal(business(desired),business(remote))){bases[k]=clone(remote);Object.assign(doc,remote);await persist();return {ok:true,skipped:true,record:remote};}
   if(!base){await saveConflict(key,id,doc,remote,['首次连接存在不同内容']);throw new Error('已保留本地与云端差异；未覆盖：'+id);}
   const errors=[];desired=merge3(business(base),business(desired),business(remote),'record',errors);
   if(errors.length){await saveConflict(key,id,doc,remote,errors);throw new Error('并发修改冲突，未覆盖：'+id);}
   desired.id=id;
  }
  const revision=remote&&remote._ftRevision;
  const payload={id,data:JSON.stringify(desired),updated_at:new Date().toISOString()};
  const rows=await request(TABLES[key]+(remote?'?id=eq.'+encodeURIComponent(id)+'&revision=eq.'+revision:''),{method:remote?'PATCH':'POST',headers:headers(Object.assign({'Prefer':'return=representation'},remote?{'x-ft-base-revision':String(revision)}:{})),body:JSON.stringify(payload)});
  if(!Array.isArray(rows)||rows.length!==1)throw new Error('版本已变化，未写入；请重新同步');
  const saved=decode(rows[0]);
  // A separate read verifies receipt. A later concurrent write is reported, never overwritten.
  const verify=await getRemote(key,id);
  if(!verify||verify._ftRevision!==saved._ftRevision||!equal(business(verify),business(saved)))throw new Error('写入后版本再次变化，尚未完成读回核验');
  bases[k]=clone(saved);
  // Preserve edits made while network requests were in flight.
  Object.keys(doc).forEach(k=>delete doc[k]);Object.assign(doc,saved);
  await persist();return {ok:true,record:saved,verified:true};
 }catch(e){status(e.message,'err');return {ok:false,error:e.message};}

}
// Prevent an in-flight response from discarding a newer local edit.
const rawWriteOne=writeOne;
// writeOne uses this invocation-local snapshot through an explicit argument.
async function upsertRecord(key,id,doc){return enqueue(async()=>{
 const snapshot=clone(doc);
 return writeSnapshot(key,id,doc,snapshot);
});}
async function writeSnapshot(key,id,doc,snapshot){
 // Work on the snapshot, then update the live object only if unchanged.
 const before=clone(snapshot);
 const result=await rawWriteOne(key,id,snapshot);
 if(result.ok&&result.record){
  if(equal(business(doc),business(before))){Object.keys(doc).forEach(k=>delete doc[k]);Object.assign(doc,result.record);}
  const st=state(),live=key==='calendar'?st.calendar:key==='settings'?st.settings:(st[key]||[]).find(v=>v.id===id);
  if(live&&equal(business(key==='settings'?secretFree(live):live),business(before))){
   if(key==='settings')Object.assign(live,result.record);
   else{Object.keys(live).forEach(k=>delete live[k]);Object.assign(live,result.record);}
  }
  await persist();
 }
 return result;
}
async function documentHash(doc){
 const bytes=new TextEncoder().encode(canonical(business(doc)));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
async function applyVerifiedReceipts(key,map,remote,receipts){
 for(const receipt of receipts){
  if(receipt.tableKey!==key)continue;
  const conflict=conflicts[receipt.key];if(!conflict)continue;
  if(await documentHash(conflict.local)!==receipt.localHash||await documentHash(conflict.remote)!==receipt.remoteHash)continue;
  const localId=conflict.id,live=map.get(localId),target=remote.find(r=>r.id===receipt.targetId);
  if(!target)continue;
  let replacement=clone(target);
  if(live){
   const hash=await documentHash(live),safe=[receipt.localHash,receipt.remoteHash,await documentHash(target)];
   if(!safe.includes(hash)){
    // New automatic migration logs may be appended after the export. Preserve them too.
    if(key!=='calendar'||!live.v4Workspace)continue;
    const comparable=v=>{const d=business(v);if(d.v4Workspace){d.v4Workspace=clone(d.v4Workspace);delete d.v4Workspace.audit;delete d.v4Workspace.updatedAt;}return d;};
    if(!equal(comparable(live),comparable(conflict.local))&&!equal(comparable(live),comparable(conflict.remote)))continue;
    const known=new Set([...(conflict.local?.v4Workspace?.audit||[]),...(conflict.remote?.v4Workspace?.audit||[])].map(a=>a.id));
    const extra=(live.v4Workspace.audit||[]).filter(a=>!known.has(a.id));
    if(extra.some(a=>a.action!=='兼容迁移'||a.source!=='系统迁移'))continue;
    const logs=replacement.v4Workspace?.audit||[],ids=new Set(logs.map(a=>a.id));
    replacement.v4Workspace.audit=logs.concat(extra.filter(a=>!ids.has(a.id)));
   }
  }
  resolvedArchive.push(Object.assign({},conflict,{resolvedAt:new Date().toISOString(),resolution:'已逐项核对并保留合并，凭据 '+receipt.runId,liveAtResolution:clone(live)}));
  delete conflicts[receipt.key];delete bases[receipt.key];map.delete(localId);map.set(target.id,replacement);bases[baseKey(key,target.id)]=clone(target);
 }
}
async function pullAndMergeInternal(){
 const st=state();let count=0;
 const batch={};
 for(const key of ['calendar',...Object.keys(TABLES).filter(k=>k!=='calendar')]){
  const page=await pullTable(key);
  if(!page.ok)throw new Error(page.error);
  batch[key]=page;
 }
 const calendarRead=batch.calendar;
 const receiptList=(calendarRead.records.find(r=>r.id==='ftw_calendar')||{}).syncReconciliationReceipts||[];
 for(const key of Object.keys(TABLES)){
  const res=batch[key];
  const list=key==='calendar'?[st.calendar&&Object.assign({id:'ftw_calendar'},st.calendar)].filter(Boolean):key==='settings'?[st.settings&&Object.assign({id:'ftw_settings'},secretFree(st.settings))].filter(Boolean):(st[key]||[]);
  const map=new Map(list.map(v=>[v.id,v]));
  await applyVerifiedReceipts(key,map,res.records,receiptList);
  for(const remote of res.records){
   const id=remote.id,k=baseKey(key,id),local=map.get(id),base=bases[k];
   if(conflicts[k])continue;
   if(!local){map.set(id,clone(remote));bases[k]=clone(remote);continue;}
   if(!base){
    if(!equal(business(local),business(remote)))await saveConflict(key,id,local,remote,['首次升级差异，已保留本地副本；采用云端展示']);
    map.set(id,clone(remote));bases[k]=clone(remote);continue;
   }
   const errors=[],merged=merge3(business(base),business(local),business(remote),'record',errors);
   if(errors.length){await saveConflict(key,id,local,remote,errors);continue;}
   map.set(id,Object.assign({},merged,{id,updatedAt:remote.updatedAt,_ftRevision:remote._ftRevision}));bases[k]=clone(remote);
  }
  // Cloud deletions cannot be resurrected by an old local snapshot.
  const remoteIds=new Set(res.records.map(r=>r.id));
  if(!initialized){for(const [id,local] of map){const k=baseKey(key,id);if(!remoteIds.has(id)&&!bases[k]&&Object.keys(business(local)).length)await saveConflict(key,id,local,null,['首次升级：仅本地存在，先核对，防止复活已删除记录']);}}
  for(const [id,local] of map){const k=baseKey(key,id);if(bases[k]&&!remoteIds.has(id)){if(equal(business(local),business(bases[k])))map.delete(id);else await saveConflict(key,id,local,null,['云端已删除，本地仍有修改']);}}
  if(key==='calendar')st.calendar=map.get('ftw_calendar')||st.calendar;
  else if(key==='settings'){if(map.has('ftw_settings'))st.settings=Object.assign({},st.settings,map.get('ftw_settings'));}
  else {
   let values=[...map.values()];
   if(key==='customers'){
    const deleted=new Map(values.filter(v=>v._ftMeta==='customerDeleted').map(v=>[v.targetId,Date.parse(v.deletedAt||v.updatedAt)||0]));
    const clear=Math.max(0,...values.filter(v=>v._ftMeta==='customersCleared').map(v=>Date.parse(v.clearedAt||v.updatedAt)||0));
    values=values.filter(v=>{const clock=Math.max(...['updatedAt','createdAt','syncedAt','_ftImportedAt'].map(k=>Date.parse(v[k])||0));return clock>=(deleted.get(v.id)||0)&&(!clear||clock>clear);});
   }
   st[key]=values.filter(v=>!String(v.id).startsWith('__ft_'));
  }
  count+=res.records.length;
 }
 initialized=true;await persist();SB.lastSync=new Date().toLocaleString('zh-CN');return {ok:true,count,conflicts:Object.keys(conflicts).length};
}
async function pullAndMerge(){return enqueue(async()=>{try{return await pullAndMergeInternal();}catch(e){status(e.message,'err');return {ok:false,error:e.message};}});}
async function fullPush(){return enqueue(async()=>{
 try{if(!SB.connected)throw new Error('未连接');const st=state(),fail=[];let changed=0;
 for(const key of Object.keys(TABLES)){
  const list=key==='calendar'?[st.calendar&&Object.assign({id:'ftw_calendar'},st.calendar)].filter(Boolean):key==='settings'?[st.settings&&Object.assign({id:'ftw_settings'},secretFree(st.settings))].filter(Boolean):(st[key]||[]);
  for(const doc of list){if(!doc.id)continue;const k=baseKey(key,doc.id);if(conflicts[k]){fail.push(doc.id);continue;}if(bases[k]&&equal(business(doc),business(bases[k])))continue;const r=await writeSnapshot(key,doc.id,doc,clone(doc));if(!r.ok)fail.push(doc.id);else changed++;}
 }
 await persist();if(fail.length)throw new Error(fail.length+'条记录尚未同步，已保留本地内容；请处理同步冲突。');SB.lastSync=new Date().toLocaleString('zh-CN');status('同步完成，已核验 '+changed+' 条变更','ok');return {ok:true,changed};
 }catch(e){status(e.message,'err');return {ok:false,error:e.message};}
});}
async function deleteRecord(key,id){return enqueue(async()=>{try{const r=await getRemote(key,id),b=bases[baseKey(key,id)];if(!r)return {ok:true};if(!b||r._ftRevision!==b._ftRevision)throw new Error('云端记录已变化，拒绝删除');const rows=await request(TABLES[key]+'?id=eq.'+encodeURIComponent(id)+'&revision=eq.'+r._ftRevision,{method:'DELETE',headers:headers({'x-ft-base-revision':String(r._ftRevision),Prefer:'return=representation'})});if(!rows||rows.length!==1)throw new Error('删除冲突');delete bases[baseKey(key,id)];await persist();return {ok:true};}catch(e){return {ok:false,error:e.message};}});}
async function healthCheck(){try{await request('health_check?select=id&limit=1');SB.lastOkAt=new Date().toISOString();return {ok:true};}catch(e){return {ok:false,error:e.message};}}
async function connect(url,key){quotaBlocked=false;SB.url=(url||SB.url).trim().replace(/\/+$/,'');SB.key=key||SB.key;try{load();const r=await healthCheck();SB.connected=r.ok;return r;}catch(e){return {ok:false,error:e.message};}}
function startPolling(){stopPolling(); /* V6.2.3 safety: manual full sync only. */}
function stopPolling(){if(SB.pollTimer)clearInterval(SB.pollTimer);SB.pollTimer=null;}
function saveConfig(url,key){window.FTWStorage.setItem('sb_url',url||'');window.FTWStorage.setItem('sb_key',key||'');}
function getConfig(){return {url:window.FTWStorage.getItem('sb_url')||'',key:window.FTWStorage.getItem('sb_key')||''};}
async function resolveConflict(k,choice){return enqueue(async()=>{const c=conflicts[k];if(!c)return {ok:false,error:'冲突不存在'};if(choice!=='cloud')return {ok:false,error:'请先导出双方副本，再在客户页面核对编辑；禁止整档强制覆盖'};const latest=await getRemote(c.key,c.id);const st=state();if(c.key==='calendar')st.calendar=latest;else if(c.key==='settings')st.settings=Object.assign({},st.settings,latest);else{st[c.key]=(st[c.key]||[]).filter(x=>x.id!==c.id);if(latest)st[c.key].push(latest);}bases[k]=clone(latest);resolvedArchive.push(Object.assign({},c,{resolvedAt:new Date().toISOString(),resolution:'保留云端；本地副本保留在此档案'}));delete conflicts[k];await persist();renderConflictButton();return {ok:true};});}
function renderConflictButton(){
 if(!document.body||!document.createElement)return;
 let b=document.getElementById('ftw-sync-conflicts-button');const n=Object.keys(conflicts).length;
 if(!b){b=document.createElement('button');b.id='ftw-sync-conflicts-button';b.style.cssText='position:fixed;right:16px;bottom:18px;z-index:99998;padding:10px 16px;background:#9a3412;color:white;border:0;border-radius:8px;cursor:pointer';document.body.appendChild(b);b.onclick=showConflicts;}
 b.textContent='同步差异（'+n+'）';b.style.display=n?'block':'none';
}
function showConflicts(){
 let box=document.getElementById('ftw-sync-conflicts-panel');if(box)box.remove();
 box=document.createElement('div');box.id='ftw-sync-conflicts-panel';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','同步差异');
 box.style.cssText='position:fixed;inset:5%;z-index:99999;background:white;color:#222;display:flex;flex-direction:column;overflow:hidden;border:2px solid #9a3412;border-radius:10px;box-shadow:0 4px 40px #555';
 const bar=document.createElement('div');bar.style.cssText='flex:none;padding:16px 20px;border-bottom:1px solid #ddd;display:flex;align-items:center;gap:12px;background:white';
 const title=document.createElement('strong');title.textContent='同步差异（'+Object.keys(conflicts).length+'）';title.style.cssText='flex:1;font-size:18px';bar.appendChild(title);
 const close=document.createElement('button');close.textContent='关闭 ×';close.setAttribute('aria-label','关闭同步差异');close.style.cssText='padding:8px 18px;border:1px solid #999;border-radius:6px;background:white;color:#222;cursor:pointer;flex:none';close.onclick=()=>box.remove();bar.appendChild(close);box.appendChild(bar);
 const content=document.createElement('div');content.style.cssText='overflow:auto;flex:1;min-height:0;padding:16px 20px';
 const p=document.createElement('p');p.textContent='本地与云端内容不同，双方副本已保留。这不代表数据丢失。可先关闭继续工作；涉及差异的记录暂不自动上传。按 Esc 也可退出。';content.appendChild(p);
 const exp=document.createElement('button');exp.textContent='导出差异及处理历史';exp.style.cssText='padding:8px 14px;cursor:pointer';exp.onclick=()=>{const u=URL.createObjectURL(new Blob([JSON.stringify({conflicts,resolvedArchive},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='workbench-sync-differences.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);};content.appendChild(exp);
 for(const [k,c] of Object.entries(conflicts)){
  const row=document.createElement('section');row.style.cssText='border-top:1px solid #ddd;padding:16px 0;margin-top:12px';
  const h=document.createElement('h3');h.textContent=(c.local&&c.local.name)||(c.remote&&c.remote.name)||c.id;row.appendChild(h);
  const why=document.createElement('p');why.textContent=(c.paths||[]).join('；');row.appendChild(why);
  const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='展开双方完整内容';summary.style.cursor='pointer';details.appendChild(summary);
  const pre=document.createElement('pre');pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto;background:#f5f5f5;padding:12px';pre.textContent=JSON.stringify({本地:c.local,云端:c.remote},null,2);details.appendChild(pre);row.appendChild(details);
  const btn=document.createElement('button');btn.style.cssText='margin-top:12px;padding:8px 14px;cursor:pointer';btn.textContent='保留最新云端，归档本地副本';btn.onclick=async()=>{btn.disabled=true;try{const r=await resolveConflict(k,'cloud');if(!r.ok)throw new Error(r.error);showConflicts();if(window.__ftRefreshUI)window.__ftRefreshUI();}catch(e){btn.disabled=false;btn.textContent=e.message;}};row.appendChild(btn);content.appendChild(row);
 }
 box.appendChild(content);document.body.appendChild(box);if(close.focus)close.focus();
}
if(document.addEventListener)document.addEventListener('keydown',e=>{if(e.key==='Escape'){const box=document.getElementById('ftw-sync-conflicts-panel');if(box){box.remove();if(e.preventDefault)e.preventDefault();}}});
window.__ftSupabase={connect,disconnect:()=>{stopPolling();SB.connected=false;},fullPush,pullAndMerge,startPolling,stopPolling,healthCheck,pullTable,upsertRecord,deleteRecord,deleteAllRecords:async()=>({ok:false,error:'整表清空已停用，请逐条核对删除'}),clearBusinessData:async()=>({ok:false,error:'整表清空已停用，请先备份并核对删除'}),saveConfig,getConfig,getState:()=>Object.assign({},SB,{pollTimer:undefined,key:undefined,onStatus:undefined,conflictCount:Object.keys(conflicts).length}),onStatus:fn=>SB.onStatus=fn,onSettings:()=>{},getConflicts:()=>clone(conflicts),getConflictArchive:()=>clone(resolvedArchive),showConflicts,resolveConflict};
})();
