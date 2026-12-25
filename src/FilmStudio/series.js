'use strict';

// The library and each episode are ordinary, independently editable FilmStudio projects.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const layout = require('./app/canvas-layout');

const hash = data => createHash('sha256').update(data).digest('hex');
function fileHash(file) {
  const digest = createHash('sha256');
  const chunk = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let count;
    while ((count = fs.readSync(fd, chunk))) digest.update(chunk.subarray(0, count));
  } finally { fs.closeSync(fd); }
  return digest.digest('hex');
}
const group = (id, title) => ({id, title, kind:'group', parentGroup:null, status:'draft', refs:[], versions:[], tags:[]});
function copyAsset(from, to) {
  fs.mkdirSync(path.dirname(to),{recursive:true});
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
}
function metadata(id, episode = 0) {
  return {id, role:episode ? 'episode' : 'library', episode, library:id+'-library'};
}
function snapshot(source, project, sha256) {
  return {id:source.id, library:project.id, sha256,
    version:source.versions?.find(v=>v.file===source.file)?.v ?? 1};
}
// Do not inherit an image's synthesis graph, previous versions or prompts from a different project.
function card(source, sharedAsset, parentGroup) {
  return {
    id:source.id, kind:source.kind, title:source.title, file:source.file, sharedAsset, parentGroup,
    ...(source.continuity ? {continuity:String(source.continuity).slice(0,180)} : {}),
    status:source.status || 'draft', tags:source.tags || [], refs:[],
    versions:[{v:1,file:source.file,source:'共享素材库 · 版本 '+sharedAsset.version,time:new Date().toISOString()}]
  };
}
function arrange(project) {
  layout.arrange(project);
  project.layoutHash=hash(layout.structure(project.nodes));
  project.updated=new Date().toISOString();
}

function requireId(id) {
  if (!/^[a-zA-Z0-9_一-龥-]+$/.test(id || '')) throw new Error('无效的工程 ID');
  return id;
}
function child(root, rel) {
  if (!rel || path.isAbsolute(rel) || /^[a-zA-Z][\w+.-]*:/.test(rel) || rel.split(/[\\/]/).some(p=>!p || p==='.' || p==='..')) {
    throw new Error('必须使用工程内的文件路径');
  }
  let here = root;
  for (const part of rel.split(/[\\/]/)) {
    here = path.join(here, part);
    try {
      if (fs.lstatSync(here).isSymbolicLink()) throw new Error('共享素材不能是符号链接：'+rel);
    } catch (err) { if (err.code!=='ENOENT') throw err; }
  }
  return here;
}

const index = p => new Map(p.nodes.map(n=>[n.id,n]));
function validate(p) {
  const byId = index(p);
  if (byId.size !== p.nodes.length) throw new Error('同一工程内的节点 ID 不能重复');
  for (const n of p.nodes) {
    if (n.parentGroup && byId.get(n.parentGroup)?.kind !== 'group') throw new Error(n.id+' 所属组不存在');
    if (n.sourceId && byId.get(n.sourceId)?.kind !== n.kind) throw new Error(n.id+' 缺少相同类型的源素材 '+n.sourceId);
    for (const key of ['parentGroup','sourceId']) {
      const seen=new Set([n.id]);
      let parent=byId.get(n[key]);
      while (parent) {
        if (seen.has(parent.id)) throw new Error(n.id+' 循环引用 '+parent.id);
        seen.add(parent.id);
        parent=byId.get(parent[key]);
      }
    }
    for (const r of n.refs || []) {
      if (!byId.has(r.id)) throw new Error(n.id+' 未绑定本工程素材 '+r.id);
    }
    for (const [,kind,id] of (n.gen?.prompt||'').matchAll(/\{\{(image|video|audio):([^{}]+)\}\}/g)) {
      if (byId.get(id)?.kind!==kind || !n.refs?.some(r=>r.id===id)) throw new Error(n.id+' 提示词缺少匹配引用 '+id);
    }
  }
}

// Read only the current project. Omit all history, prompts and serialized media from agent handoffs.
function context(p, ids=[], readText=n=>n.text) {
  const byId = index(p);
  for (const id of ids) if (!byId.has(id)) throw new Error('本集没有节点 '+id);
  const selected = new Set(ids);
  if (ids.length) {
    const queue = [...ids];
    while (queue.length) {
      const parent = queue.shift();
      for (const n of p.nodes) if (n.parentGroup===parent && !selected.has(n.id)) {
        selected.add(n.id);
        if (n.kind==='group') queue.push(n.id);
      }
    }
  } else {
    for (const n of p.nodes) {
      if ((n.kind==='text' && /剧本|台本|本集概要/.test(n.title)) ||
          (n.kind==='video' && /交付|成片/.test(byId.get(n.parentGroup)?.title))) selected.add(n.id);
    }
  }
  const chosen = p.nodes.filter(n=>selected.has(n.id));
  const refs = new Set(chosen.flatMap(n=>[n.id,n.sourceId,...(n.refs||[]).map(r=>r.id)]));
  for (const id of refs) {
    const sourceId=byId.get(id)?.sourceId;
    if (sourceId) refs.add(sourceId);
  }
  // Keep single-episode props (for instance a new camera angle) with their shot.
  // They have no library pin and should never appear in the series catalogue.
  const isAsset=n=>n.sharedAsset || (n.file && !n.sourceId && ['image','audio','video'].includes(n.kind) &&
    (p.series?.role==='library' || (ids.length && refs.has(n.id) && !selected.has(n.id))));
  return {
    id:p.id, name:p.name, series:p.series,
    groups:p.nodes.filter(n=>n.kind==='group' && !n.parentGroup && (!ids.length || selected.has(n.id))).map(({id,title})=>({id,title})),
    assets:p.nodes.filter(n=>isAsset(n) && (!ids.length || refs.has(n.id)))
      .map(n=>({id:n.id,title:n.title,kind:n.kind,file:n.file,version:n.sharedAsset?.version ?? n.versions?.find(v=>v.file===n.file)?.v,
        ...(n.continuity ? {continuity:String(n.continuity).slice(0,180)} : {})})),
    nodes:chosen.filter(n=>!isAsset(n) && !n.sourceId).map(n=>({
      id:n.id,title:n.title,kind:n.kind,status:n.status,file:n.file,refs:n.refs?.map(r=>r.id),
      ...(n.kind!=='text' ? {} : ids.length ? {text:readText(n)} :
        /本集概要/.test(n.title) ? {text:(readText(n)||'').slice(0,800)} : {})
    }))
  };
}

function createStore(root) {
  const dir = id => child(root,requireId(id));
  const file = (p,rel) => child(dir(p.id),rel);
  const load = id => {
    const raw = fs.readFileSync(child(dir(id),'project.json'),'utf8');
    const p = JSON.parse(raw);
    if (p.id!==id || !Array.isArray(p.nodes)) throw new Error('工程目录与 project.json 不匹配');
    return {p,raw};
  };
  function library(id) {
    const state = load(requireId(id)+'-library');
    if (state.p.series?.role!=='library' || state.p.series.id!==id || state.p.series.library!==state.p.id)
      throw new Error('共享库与系列不匹配');
    return state;
  }
  // Plan the whole operation before writing an asset. Files imported by this tool are never overwritten.
  function commit(state, transfers=[]) {
    const {p,raw} = state;
    const target = dir(p.id);
    validate(p);
    arrange(p);
    const project = file(p,'project.json');
    const data = JSON.stringify(p,null,2);
    if (raw===undefined && fs.existsSync(target)) throw new Error('工程已存在：'+p.id);
    const created=[];
    try {
      fs.mkdirSync(target,{recursive:true});
      for (const {from,to,sha256} of transfers) {
        copyAsset(from,to);
        created.push(to);
        if (fileHash(to)!==sha256) throw new Error('复制期间源素材发生变化');
      }
      if (raw===undefined) {
        fs.writeFileSync(project,data,{flag:'wx'});
      } else {
        const tmp = project+'.series-'+process.pid+'-'+Date.now();
        fs.writeFileSync(tmp,data,{flag:'wx'});
        created.push(tmp);
        if (fs.readFileSync(project,'utf8')!==raw) throw new Error('画布已更新，请重新读取');
        fs.renameSync(tmp,project);
      }
    } catch (e) {
      for (const f of created) if (fs.existsSync(f)) fs.unlinkSync(f);
      if (raw===undefined) {
        for (const f of created) {
          let parent=path.dirname(f);
          while (parent.startsWith(target+path.sep) && fs.existsSync(parent) && fs.readdirSync(parent).length===0) {
            fs.rmdirSync(parent);
            parent=path.dirname(parent);
          }
        }
        if (fs.existsSync(target) && fs.readdirSync(target).length===0) fs.rmdirSync(target);
      }
      throw e;
    }
    return p;
  }
  function transfer(source,state,ids) {
    const {p}=state, src=index(source), dest=index(p), transfers=[];
    const publishing=p.series.role==='library';
    for (const id of new Set(ids)) {
      const item=src.get(id);
      if (!item?.file || !['image','audio','video'].includes(item.kind) || item.sourceId)
        throw new Error('缺少可复用的图像、音频或视频源节点：'+id);
      const from=file(source,item.file);
      const pin=snapshot(item,source,fileHash(from));
      const old=dest.get(id);
      if (old) {
        const prior=publishing ? old.origin : old.sharedAsset;
        const origin=publishing ? prior?.project : prior?.library;
        if (origin!==source.id || prior.id!==id || prior.version!==pin.version || old.kind!==item.kind ||
            (prior.sha256 && prior.sha256!==pin.sha256) || !old.file || fileHash(file(p,old.file))!==pin.sha256)
          throw new Error('同名节点或版本冲突，未替换：'+id);
        continue;
      }
      const parent=src.get(item.parentGroup);
      // A migrated episode may already have its own group for a library character.
      const sibling=!publishing && parent && p.nodes.find(n=>n.sharedAsset?.library===source.id &&
        n.parentGroup && src.get(n.sharedAsset.id)?.parentGroup===parent.id);
      const gid=sibling?.parentGroup || (publishing?'library-':'shared-')+hash(parent?.id||'default').slice(0,12);
      if (!dest.has(gid)) {
        const g=group(gid,parent?.title||'共享素材');
        p.nodes.push(g);
        dest.set(gid,g);
      }
      const node=card(item,pin,gid);
      const ext=path.extname(item.file);
      node.file=node.versions[0].file='assets/shared/'+hash(id).slice(0,12)+'-'+pin.sha256.slice(0,16)+ext;
      if (publishing) {
        node.origin={project:source.id,id,version:pin.version,sha256:pin.sha256};
        node.versions[0].source='从工程 '+source.id+' 归集';
        delete node.sharedAsset;
      }
      transfers.push({from,to:file(p,node.file),sha256:pin.sha256});
      p.nodes.push(node);
      dest.set(id,node);
    }
    if (transfers.length || state.raw===undefined) commit(state,transfers);
    return {id:p.id,added:transfers.length,nodes:p.nodes.length};
  }

  function init(id,name) {
    if (!name?.trim()) throw new Error('缺少系列名');
    const series=metadata(requireId(id));
    return commit({p:{schema:1,id:series.library,name:name+' · 共享素材库',created:new Date().toISOString(),series,nodes:[]}}).id;
  }
  function create(id,number,title,ids=[]) {
    const episode=Number(number);
    if (!Number.isSafeInteger(episode) || episode<1 || !title?.trim()) throw new Error('请指定正整数集号和本集名称');
    const lib=library(id).p;
    const prefix=lib.name.replace(/ · 共享素材库$/,'');
    const seq=String(episode).padStart(2,'0');
    const p={schema:1,id:id+'-ep'+seq,name:prefix+' · 第 '+seq+' 集 · '+title,created:new Date().toISOString(),series:metadata(id,episode),nodes:[]};
    return transfer(lib,{p},ids);
  }
  function add(episodeId,ids) {
    const state=load(episodeId), s=state.p.series;
    if (s?.role!=='episode' || s.library!==s.id+'-library') throw new Error('请选择单集工程');
    if (!ids?.length) throw new Error('请选择素材 ID');
    return transfer(library(s.id).p,state,ids);
  }
  function publish(id,origin,ids) {
    if (!ids?.length) throw new Error('请选择素材 ID');
    const source=load(origin).p;
    if (source.series && (source.series.id!==id || source.series.role!=='episode')) throw new Error('不能跨系列归集');
    return transfer(source,library(id),ids);
  }
  function check(id) {
    const p=load(id).p;
    validate(p);
    const s=p.series;
    if (!s || s.library!==s.id+'-library' || !['library','episode'].includes(s.role) ||
      (s.role==='episode' && (!Number.isSafeInteger(s.episode) || s.episode<1)) ||
      (s.role==='library' && s.library!==id)) throw new Error('系列元数据无效');
    const lib=library(s.id).p, assets=index(lib);
    const warnings=[];
    for (const n of p.nodes) {
      for (const f of [n.file,...(n.versions||[]).map(v=>v.file)]) if (f && !fs.statSync(file(p,f)).isFile()) throw new Error('文件不可用：'+f);
      const pin=n.sharedAsset;
      if (!pin) continue;
      const src=assets.get(pin.id);
      if (!src || n.kind!==src.kind || pin.library!==lib.id || pin.id!==n.id) throw new Error('素材来源不符：'+n.id);
      if (!n.file || fileHash(file(p,n.file))!==pin.sha256) throw new Error('本集素材与锁定版本不符：'+n.id);
      const cur=snapshot(src,lib,fileHash(file(lib,src.file)));
      if (cur.sha256!==pin.sha256 || cur.version!==pin.version) warnings.push(n.id+' 共享库版本有变化，本集保留原版');
    }
    return {id,nodes:p.nodes.length,shared:p.nodes.filter(n=>n.sharedAsset).length,warnings};
  }
  function readContext(id, ids) {
    const {p}=load(id);
    if (!p.series) throw new Error('请选择分集或共享库工程');
    return context(p,ids,n=>n.file ? fs.readFileSync(file(p,n.file),'utf8') : n.text);
  }
  return {init,create,publish,add,check,context:readContext};
}

module.exports={createStore,context,copyAsset,fileHash,snapshot,card,group,metadata,arrange};
if (require.main===module) {
  try {
    const configFile=path.join(__dirname,'config.json');
    const config=fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile,'utf8')) : {};
    const root=path.resolve(__dirname,config.projectsDir||'projects');
    const store=createStore(root);
    const [cmd,a,b,c,...rest]=process.argv.slice(2);
    const args=process.argv.slice(4);
    const run={
      init:()=>store.init(a,b),create:()=>store.create(a,b,c,rest),
      publish:()=>store.publish(a,b,args.slice(1)),add:()=>store.add(a,args),
      check:()=>store.check(a),context:()=>store.context(a,args)
    };
    if (!Object.hasOwn(run,cmd)) throw new Error('命令：init | create | publish | add | check | context，详见 SERIES.md');
    console.log(JSON.stringify(run[cmd](),null,2));
  } catch (e) { console.error(e.message); process.exitCode=1; }
}
