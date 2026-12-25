'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');

// Project writes and file writes share the caller's project lock.
function historyStore(root,writeAtomic){
  const filename=key=>path.join(root,'logs','document-history',createHash('sha256').update(key).digest('hex')+'.json');
  async function read(key){
    try{return JSON.parse(await fs.readFile(filename(key),'utf8'));}
    catch(e){if(e.code==='ENOENT')return [];throw e;}
  }
  async function commit(changes,actor,save){
    const pending=[];
    const time=new Date().toISOString();
    for(const {key,before,after} of changes){
      if(before===after)continue;
      const rows=await read(key);
      const original=rows.length;
      if(before!==undefined && rows.at(-1)?.text!==before){
        rows.push({actor:original?'external':'baseline',text:before});
      }
      if(rows.at(-1)?.text===after && rows.length===original)continue;
      if(rows.at(-1)?.text!==after)rows.push({actor,time,text:after});
      pending.push({key,rows,original});
    }
    const written=[];
    try{
      for(const entry of pending){
        await writeAtomic(filename(entry.key),JSON.stringify(entry.rows));
        written.push(entry);
      }
      return await save();
    }catch(error){
      for(const {key,rows,original} of written){
        await writeAtomic(filename(key),JSON.stringify(rows.slice(0,original)));
      }
      throw error;
    }
  }
  async function saveFile(file,data,actor){
    let before;
    try{before=await fs.readFile(file,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
    const after=data.toString();
    if(before===after)return;
    return commit([{key:fileKey(root,file),before,after}],actor,()=>writeAtomic(file,data));
  }
  return {read,commit,saveFile};
}
function fileKey(root,file){return 'file:'+path.relative(root,file);}
function nodeKey(id,field){return JSON.stringify([id,field]);}
function snapshot(project){
  const values=new Map();
  for(const n of project.nodes||[]){
    if(n.sourceId || n.kind==='group')continue;
    if(n.kind==='text' && !n.file)values.set(nodeKey(n.id,'text'),n.text||'');
    values.set(nodeKey(n.id,'notes'),n.notes||'');
    const version=n.versions?.findLast(v=>v.file && v.file===n.file);
    const prompt=n.gen?.promptFile===(n.file||'') || (n.gen?.prompt && (!version?.prompt || n.gen.promptFile==null))
      ? n.gen.prompt??'' : version?.prompt || n.prompt || '';
    values.set(nodeKey(n.id,'prompt'),prompt);
  }
  return values;
}
function changes(before,project){
  const result=[];
  for(const [key,after] of snapshot(project)){
    if(!before.has(key) || before.get(key)===after)continue;
    result.push({key,before:before.get(key),after});
  }
  return result;
}
module.exports={historyStore,fileKey,nodeKey,snapshot,changes};
