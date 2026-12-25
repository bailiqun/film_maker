'use strict';
const string={type:'string',minLength:1};
const tool=(name,description,properties,required=[])=>({name,description,
  inputSchema:{type:'object',properties,required,additionalProperties:false}});
const tools=[
  tool('scene_context','按当前分镜板剧情顺序定位前后场。默认返回相邻场目录，传 offset=-1 读上一场、1 读下一场，0 读本场。跨幕连续。',{offset:{type:'integer',minimum:-20,maximum:20}}),
  tool('scene_node','只读本工程指定节点的正文、当前版本提示词、子节点及引用。也可用 query 按标题或 ID 搜索。',{id:string,query:string}),
  tool('document_patch','局部修改。省略 nodeId 修改当前选区，指定 nodeId 可修改已读取的同工程节点的 editableField。before 必须逐字匹配目标初始文本且唯一，after 只写替换内容。禁止整篇覆盖，保留已有素材标记及顺序。按用户要求可在图片、视频提示词中插入 scene_node 返回的 imageToken。',{duration:{type:'integer',minimum:4,maximum:30,description:'视频提示词改稿后整组总秒数，含未改镜头'},nodeId:string,before:string,after:{type:'string'}},['before','after'])
];
function timeline(nodes,nodeId){
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const path=[],seen=new Set();
  for(let n=byId.get(nodeId);n&&!seen.has(n.id);n=byId.get(n.parentGroup)){
    seen.add(n.id);path.unshift(n);
  }
  const root=path.find(n=>n.layout==='storyboard' && n.kind==='group');
  if(!root)return {scenes:[],index:-1};
  const scenes=[],visited=new Set();
  function visit(group){
    if(visited.has(group.id))return;
    visited.add(group.id);
    const children=nodes.filter(n=>n.parentGroup===group.id)
      .sort((a,b)=>(a.layoutRow??Infinity)-(b.layoutRow??Infinity));
    const groups=children.filter(n=>n.kind==='group' && n.layout==='storyboard');
    const items=children.filter(n=>!n.sourceId && ['video','text'].includes(n.kind));
    if(!groups.length && items.length)scenes.push({group,items});
    else for(const child of children){
      if(groups.includes(child))visit(child);
      else if(child.kind==='video' && !child.sourceId)scenes.push({group:child,items:[child]});
    }
  }
  visit(root);
  return {scenes,index:scenes.findIndex(s=>s.items.some(n=>n.id===nodeId)||seen.has(s.group.id))};
}
const summary=n=>({id:n.id,title:n.title,kind:n.kind,parent:n.parentGroup,
  ...(n.kind==='image'&&n.sourceId?{sourceId:n.sourceId}:{}),
  ...(n.kind==='image'&&n.file&&!n.sourceId?{imageToken:'{{image:'+n.id+'}}'}:{})});
function create({project,context,loadProject,readText,applyPatch,signal}){
  const targets=new Map();
  let queue=Promise.resolve();
  return async function execute(name,args={}){
    signal.throwIfAborted();
    const schema=tools.find(t=>t.name===name)?.inputSchema;
    if(!schema||!args||Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k)))throw Error('无效的校对工具参数');
    if(name==='document_patch'){
      const {before,after}=args;
      if(typeof before!=='string'||!before.trim()||typeof after!=='string'||before===after)throw Error('请提供实际变化的原文和新文');
      const external=args.nodeId!==undefined && args.nodeId!==context.节点ID;
      const target=external?targets.get(args.nodeId):null;
      if(external && !target)throw Error('请先读取目标节点，仅可联动修改带 editableField 的节点');
      const video=external?target.kind==='video':context.节点类型==='video' && context.类型==='prompt';
      if(args.duration!==undefined){
        if(!video || !Number.isInteger(args.duration) || args.duration<4)throw Error('仅视频提示词可设整组时长，至少 4 秒');
        require('./app/video-duration').check({model:external?target.model:context.模型,params:{duration:args.duration}});
      }
      const text=target?.source??context.选区;
      if(text.indexOf(before)<0 || text.indexOf(before)!==text.lastIndexOf(before))throw Error('原文必须在本轮初始选区中唯一匹配');
      if(before===text && (external || context.范围==='全文') && text.length>100)throw Error('请拆分成局部修改');
      const result=queue.then(()=>{signal.throwIfAborted();return applyPatch({...target,...(args.duration!==undefined?{duration:args.duration}:{}),原文:before,改为:after});});
      queue=result.catch(()=>{});
      return result;
    }
    const {nodes}=await loadProject(project);
    const byId=new Map(nodes.map(n=>[n.id,n]));
    if(!byId.has(context.节点ID))throw Error('当前节点已移除');
    async function detail(n){
      const version=n.versions?.findLast(v=>v.file && v.file===n.file);
      const draft=n.gen?.promptFile===(n.file||'');
      const result={...summary(n),...(n.kind==='video'?{model:n.gen?.model||n.gen?.params?.model,duration:n.gen?.params?.duration}:{}),version:version?.v,
        prompt:draft?n.gen.prompt:version?version.prompt:(n.gen?.promptFile==null && n.gen?.prompt)||n.prompt,
        text:n.kind==='text'?(n.file && readText?await readText(n):n.text):undefined,
        refs:(n.refs||[]).map(r=>({id:r.id,title:byId.get(r.id)?.title})),
        children:n.kind==='group'?nodes.filter(x=>x.parentGroup===n.id).map(summary):undefined};
      if(n.id===context.节点ID)result[context.类型]=context.上文+context.选区+context.下文;
      else if(!n.sourceId && Array.isArray(context.linkedDrafts)){
        const field=n.kind==='text'&&!n.file?'text':['video','image','audio'].includes(n.kind)?'prompt':null;
        if(field && result[field]){
          const file=n.file||'';
          const pending=context.linkedDrafts?.find(d=>d.nodeId===n.id && d.field===field && d.file===file);
          if(pending && pending.before===result[field])result[field]=pending.after;
          result.editableField=field;
          if(!targets.has(n.id))targets.set(n.id,{...(n.kind==="video"?{kind:n.kind,model:result.model}:{}),nodeId:n.id,title:n.title||n.id,field,file,source:result[field]});
        }
      }
      return result;
    }
    if(name==='scene_node'){
      if(args.id && byId.has(args.id))return detail(byId.get(args.id));
      if(typeof args.query!=='string'||!args.query.trim())throw Error('请指定有效节点 ID 或搜索词');
      return nodes.filter(n=>n.id.includes(args.query)||n.title?.includes(args.query)).slice(0,20).map(summary);
    }
    const {scenes,index}=timeline(nodes,context.节点ID);
    if(index<0)return {error:'当前节点没有明确分镜顺序，请用 scene_node 搜索，不推测相邻场'};
    const nearby=scenes.slice(Math.max(0,index-2),index+3).map(s=>({...summary(s.group),offset:scenes.indexOf(s)-index}));
    if(args.offset===undefined)return {nearby};
    if(!Number.isInteger(args.offset)||Math.abs(args.offset)>20)throw Error('偏移量无效');
    const scene=scenes[index+args.offset];
    if(!scene)return {nearby,error:'该方向没有对应场次'};
    return {nearby,scene:summary(scene.group),nodes:await Promise.all(scene.items.map(detail))};
  };
}
module.exports={create,tools,timeline};
