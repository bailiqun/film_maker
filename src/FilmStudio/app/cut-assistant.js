// The agent only supplies edit decisions. Media, IDs and track state come
// from the live editor. Build a copy so a failed batch cannot partially apply.
(function(root){
  const node=typeof module!=='undefined';
  const M=node?require('./cut-model'):root.CutModel;
  const looks=node?require('./cut-looks'):root.CutLooks;
  const {type,length,end}=M;
  function context(model,assets,selected,time){
    const describe=c=>({
      id:c.uid,title:c.title,lane:c.lane,kind:c.still?'image':type(c.lane),asset:c.id,
      at:c.at,duration:length(c),sourceIn:c.start,sourceOut:c.end,speed:c.speed??1,
      volume:c.volume,detached:c.detached,opacity:c.opacity,transition:c.transition,
      look:looks.find(c.look)?.name,intensity:c.intensity,appear:c.appear,disappear:c.disappear
    });
    return {playhead:time,selected,output:model.output,lanes:M.lanes(model).map(id=>({id,
      locked:!!model.locks?.[id],muted:!!model.mutes?.[id],hidden:!!model.hidden?.[id]})),
      clips:model.clips.map(describe).sort((a,b)=>a.at-b.at),
      assets:assets.map(({id,title,kind,duration})=>({id,title,kind,duration})),
      transitions:M.transitions.map(p=>p.name),looks:looks.all.map(p=>p.name)};
  }
  const fields={
    set:['clip','at','volume','opacity','speed','trimStart','trimEnd','appear','disappear','fadeIn','fadeOut','text'],
    split:['clip','at'],remove:['clip'],transition:['clip','name','duration'],
    grade:['clip','name','intensity'],caption:['text','at','duration'],insert:['asset','at','duration','volume']
  };
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  function number(v,min=0,max=86400){
    check(Number.isFinite(v)&&v>=min&&v<=max,'数值须在 '+min+' 到 '+max+' 之间');return v;
  }
  function text(v){
    check(typeof v==='string'&&v.trim()&&v.length<=500,'字幕须为 1 至 500 字');return v;
  }
  function apply(model,assets,ops){
    check(Array.isArray(ops)&&ops.length>0&&ops.length<=100,'每次可提交 1 至 100 项剪辑');
    const next=structuredClone(model),fps=next.output?.fps||30;
    M.compact(next);
    let selected;
    const overlaps=(a,b)=>a!==b&&a.lane===b.lane&&a.at<end(b)-.001&&b.at<end(a)-.001;
    function add(kind,values){
      const c={uid:crypto.randomUUID(),start:0,volume:1,...values};
      c.lane=M.lanes(next).find(lane=>type(lane)===kind&&!next.locks?.[lane]&&!next.hidden?.[lane]&&
        !next.clips.some(x=>overlaps({...c,lane},x)));
      if(!c.lane){
        let i=kind==='video'?2:1;
        const rows=M.lanes(next);
        while(rows.includes(kind+'-'+i))i++;
        c.lane=kind==='video'&&!rows.includes('main')?'main':kind+'-'+i;
      }
      next.clips.push(c);selected=c.uid;
    }
    const transitions=[];
    for(const op of ops){
      check(op&&Object.hasOwn(fields,op.op)&&Array.isArray(fields[op.op]),'不支持的剪辑指令');
      const allowed=fields[op.op];
      check(Object.keys(op).every(k=>k==='op'||allowed.includes(k)),'剪辑参数不支持，请检查操作类型');
      const c=next.clips.find(x=>x.uid===op.clip);
      if(allowed.includes('clip')){
        check(c&&op.clip,'片段已不存在');check(!next.locks?.[c.lane],'轨道已锁定');
        selected=c.uid;
      }
      const kind=c&&type(c.lane);
      switch(op.op){
        case 'set': {
          check(Object.keys(op).length>2,'未指定要调整的属性');
          if('at' in op)c.at=number(op.at);
          if('text' in op){check(M.isText(c.lane),'只能修改文字或字幕轨内容');c.title=text(op.text);}
          if('speed' in op){check(!c.still&&['video','audio'].includes(kind),'该片段不能变速');c.speed=number(op.speed,.25,4);}
          for(const k of ['volume','fadeIn','fadeOut'])if(k in op){
            check(!c.still&&!c.detached&&['video','audio'].includes(kind),'请指定带声音的片段');
            c[k]=number(op[k],0,k==='volume'?1:Math.min(3600,length(c)));
          }
          for(const k of ['opacity','appear','disappear'])if(k in op){
            check(['video','text','caption'].includes(kind),'该片段没有画面');
            c[k]=number(op[k],0,k==='opacity'?1:Math.min(60,length(c)));
          }
          c.start+=number(op.trimStart??0)*(c.speed??1);
          c.end-=number(op.trimEnd??0)*(c.speed??1);
          check(length(c)>=1/fps-1e-7,'裁剪后至少保留一帧');break;
        }
        case 'split': {
          const at=number(op.at,c.at+1/fps,end(c)-1/fps),pos=M.local(c,at);
          const tail={...c,uid:crypto.randomUUID(),at,start:pos};
          delete c.transition;c.end=pos;next.clips.push(tail);selected=tail.uid;break;
        }
        case 'remove':next.clips.splice(next.clips.indexOf(c),1);selected='';break;
        case 'transition':transitions.push(op);break;
        case 'grade': {
          check(['video','grade'].includes(kind),'请指定视频或调色片段');
          const look=looks.all.find(p=>p.name===op.name);
          check(look,'找不到调色预设');
          const values={title:look.name,look:look.id,intensity:number(op.intensity??1,0,1),brightness:1,contrast:1,saturation:1};
          if(kind==='grade')Object.assign(c,values);
          else add('grade',{...values,at:c.at,end:length(c)});
          break;
        }
        case 'caption':add('caption',{title:text(op.text),at:number(op.at),end:number(op.duration,1/fps),font:.052,baseline:.88});break;
        case 'insert': {
          const asset=assets.find(a=>a.id===op.asset);
          check(asset&&op.asset,'找不到工程素材');
          const still=asset.kind==='image';
          add(asset.kind==='audio'?'audio':'video',{title:asset.title,file:asset.file,id:asset.id,still,
            at:number(op.at),end:number(op.duration??asset.duration,1/fps,still?86400:asset.duration),volume:number(op.volume??1,0,1)});
          break;
        }
      }
    }
    M.compact(next);
    for(const lane of next.lanes){
      const row=next.clips.filter(c=>c.lane===lane).sort((a,b)=>a.at-b.at);
      check(!row.some((c,i)=>i&&overlaps(row[i-1],c)),'同轨片段重叠，请同时调整相邻片段的位置');
    }
    for(const op of transitions){
      const j=M.joins(next.clips,fps).find(j=>j.a.uid===op.clip);
      check(j,'转场需要同轨相邻片段，请指定前一段');
      if(op.name==='无'){delete j.a.transition;continue;}
      const preset=M.transitions.find(p=>p.name===op.name);
      check(preset,'找不到转场预设');
      j.a.transition={id:preset.id,to:j.b.uid,duration:Math.min(j.max,number(op.duration??preset.seconds,1/fps,2))};
      j.a.disappear=j.b.appear=0;
    }
    return {next,selected};
  }
  if(node)module.exports={context,apply};else root.CutAssistant={context,apply};
})(globalThis);
