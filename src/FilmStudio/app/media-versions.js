'use strict';
const MediaVersions = (() => {
  function next(node) {
    const versions=node.versions||[];
    return 1+versions.reduce((max,item)=>Math.max(max,Number(item.v)||0),
      Math.max(versions.length,Number(node.lastVersionNumber)||0));
  }
  function nextGeneration(node) {
    return next(node)+(node.file && !node.versions?.some(v=>v.file===node.file)?1:0);
  }
  function rememberOriginal(node) {
    node.versions ||= [];
    if(node.file && !node.versions.some(item=>item.file===node.file)){
      const original={v:next(node),file:node.file,note:'原有素材'};
      if(node.kind==='video' && node.file.startsWith('assets/uploads/'))original.source='手动上传';
      node.versions.push(original);
    }
  }
  // Provider amounts are decimal strings. Never infer a charge from tokens,
  // duration or the cost of an earlier version.
  function cents(value) {
    if(typeof value!=='number' && typeof value!=='string')return null;
    const match=/^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value).trim());
    if(!match)return null;
    const amount=Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
    return Number.isSafeInteger(amount)?amount:null;
  }
  function display(amount) {
    return amount==null ? '未记录' : (amount/100).toFixed(2);
  }
  function receipt(info) {
    const data=info.data||{}, out={};
    const amount=cents(data.platformDeduction??info.platformDeduction);
    if(amount!==null)out.platformDeduction=display(amount);
    const task=data.taskId||info.task_id||info.taskId;
    if(typeof task==='string' && task.trim())out.taskId=task.trim();
    const tokens=data.totalTokens??info.totalTokens??info.usage?.total_tokens;
    if(Number.isSafeInteger(tokens) && tokens>=0)out.totalTokens=tokens;
    return out;
  }
  function charge(item) {
    const amount=cents(item?.platformDeduction);
    if(amount!==null)return amount;
    if(item?.localEdit || item?.source==='手动上传')return 0;
    return null;
  }
  function spending(node) {
    // Selection changes what plays, not what has been paid. Count a provider
    // task once, even if its result was attached more than once.
    const tasks=new Map();
    if(node.file && !node.versions?.some(v=>v.file===node.file)){
      tasks.set(node.file,node.file.startsWith('assets/uploads/')?0:null);
    }
    for(const item of [...(node.versions||[]),...(node.removedVideoCharges||[])]){
      const key=item.taskId||item.file||item;
      if(tasks.get(key)==null)tasks.set(key,charge(item));
    }
    let total=0, missing=0;
    for(const amount of tasks.values()){
      if(amount===null)missing++;
      else total+=amount;
    }
    return {total:missing && !total?null:total,missing};
  }
  function remove(node,item) {
    const list=node.versions,index=list.indexOf(item);
    if(index<0 || list.length<2)return false;
    const fallback=list.slice().reverse().find(v=>v!==item && v.file);
    if(!fallback)return false;
    node.lastVersionNumber=next(node)-1;
    if(node.kind==='video' && charge(item)!==0) {
      // Preserve only the payment reference, never the removed prompt/media.
      (node.removedVideoCharges||=[]).push({v:item.v,...receipt(item)});
    }
    list.splice(index,1);
    if(node.file===item.file)node.file=fallback.file;
    return true;
  }
  return {next,nextGeneration,rememberOriginal,remove,receipt,display,charge,spending};
})();
if(typeof module!=='undefined')module.exports=MediaVersions;
