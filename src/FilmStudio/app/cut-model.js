// Shared by the browser preview and the FFmpeg renderer.
(function(root){
  const type=lane=>({main:'video',overlay:'video',voice:'audio',music:'audio'})[lane]||lane.split('-')[0];
  const isText=lane=>['caption','text'].includes(type(lane));
  const layer=lane=>({main:0,overlay:1})[lane]??((isText(lane)?1000:0)+Number(lane.split('-')[1]||0));
  const length=c=>(c.end-c.start)/(c.speed??1);
  const end=c=>c.at+length(c);
  const local=(c,t)=>c.start+(t-c.at)*(c.speed??1);
  const fade=(c,t,a,b)=>Math.max(0,Math.min(1,a?(t-c.at)/a:1,b?(end(c)-t)/b:1));
  function rect(c,w,h){
    const even=v=>Math.max(2,2*Math.round(v/2));
    return {x:Math.round((c.x??0)*w),y:Math.round((c.y??0)*h),w:even((c.w??1)*w),h:even((c.h??1)*h)};
  }
  const groups=['caption','text','grade','video','audio'];
  // Old projects may list unused default rows. Only clips allocate tracks.
  function lanes(model){
    const used=new Set(model.clips.map(c=>c.lane));
    const weight=l=>l==='voice'?1000:layer(l);
    if(!model.lanes)return [...used].sort((a,b)=>
      groups.indexOf(type(a))-groups.indexOf(type(b))||weight(b)-weight(a));
    const rows=model.lanes.filter(l=>used.delete(l));
    for(const lane of used)insertRow(rows,lane);
    return rows;
  }
  // Older projects stored subtitles on text tracks, sometimes alongside titles.
  function migrateCaptions(model){
    const mapped=new Map(),used=new Set(model.clips.map(c=>c.lane));
    let i=1;
    for(const c of model.clips){
      if(type(c.lane)!=='text'||!(c.autoCaption||(c.baseline===.88&&c.font===.052)))continue;
      if(!mapped.has(c.lane)){
        while(used.has('caption-'+i))i++;
        const lane='caption-'+i++;
        mapped.set(c.lane,lane);
        for(const key of ['locks','hidden'])if(model[key]?.[c.lane])model[key][lane]=true;
      }
      c.lane=mapped.get(c.lane);
    }
    compact(model);
  }
  function compact(model){
    model.lanes=lanes(model);
    delete model.extra;
    for(const key of ['locks','mutes','hidden']){
      for(const lane of Object.keys(model[key]||{}))if(!model.lanes.includes(lane))delete model[key][lane];
    }
  }
  // A gap index is the number of occupied rows above the new track.
  function dropZone(rows,kind,y){
    let first=0;
    while(first<rows.length&&groups.indexOf(type(rows[first].lane))<groups.indexOf(kind))first++;
    let i=first;
    for(;i<rows.length&&type(rows[i].lane)===kind;i++){
      const {top,bottom,lane}=rows[i],edge=Math.min(14,(bottom-top)*.23);
      if(y<top+edge)return {index:i};
      if(y<=bottom-edge)return {lane};
    }
    return {index:i};
  }
  function placeInGap(model,c,index,newLane,at){
    const rows=lanes(model);
    const existing=model.clips.includes(c);
    const whole=existing&&!model.clips.some(x=>x!==c&&x.lane===c.lane);
    if(whole){
      const old=rows.indexOf(c.lane);
      rows.splice(old,1);
      if(old<index)index--;
    }else c.lane=newLane;
    if(!existing)model.clips.push(c);
    c.at=at;
    rows.splice(index,0,c.lane);
    model.lanes=rows;
  }
  function insertRow(rows,id,anchor,below=false){
    const kind=type(id);
    const i=anchor&&type(anchor)===kind?rows.indexOf(anchor):-1;
    const first=rows.findIndex(l=>groups.indexOf(type(l))>=groups.indexOf(kind));
    rows.splice(i>=0?i+Number(below):first<0?rows.length:first,0,id);
  }
  function deleteRow(model,id){
    if(model.locks?.[id])return;
    model.lanes=lanes(model).filter(l=>l!==id);
    model.clips=model.clips.filter(c=>c.lane!==id);
    for(const key of ['locks','mutes','hidden'])if(model[key])delete model[key][id];
  }
  // Main is layer zero only when no video sits beneath it.
  function renderLanes(rows){
    const counts={video:0,grade:0,text:0};
    return new Map(rows.slice().reverse().map(l=>{
      const k=isText(l)?'text':type(l);
      return [l,k==='audio'||(l==='main'&&!counts.video)?l:k+'-'+(++counts[k])];
    }));
  }
  function renderClip(model,ids,c){
    const lane=ids.get(c.lane);
    return {...c,lane,...(c.lane==='main'&&lane!=='main'?{formatSource:true}:{}),
      volume:model.mutes?.[c.lane]?0:c.volume,hidden:!!model.hidden?.[c.lane]};
  }
  // Keep live captions out of the cached picture and sound.
  function previewSpec(model){
    const ids=renderLanes(lanes(model));
    const clips=model.clips.filter(c=>!isText(c.lane)).map(c=>renderClip(model,ids,c));
    return {clips,output:model.output||{ratio:'原始',size:0,fps:30}};
  }
  // Use actual edit points, including off-grid trims and retimed clips.
  function crossEdges(clips,c,lane){
    return clips.filter(x=>x!==c&&x.lane!==lane).flatMap(x=>[x.at,end(x)]);
  }
  function snapDrop(clips,c,lane,at,scale,fps,markers=[]){
    const peers=clips.filter(x=>x!==c&&x.lane===lane);
    const span=length(c),radius=Math.max(1/fps,Math.min(.4,12/scale));
    const edges=[{at:0,edge:0}];
    for(const x of peers){
      edges.push({at:end(x),edge:end(x)},{at:x.at-span,edge:x.at});
    }
    // Other lanes supply alignment targets, never collision constraints.
    for(const edge of [...crossEdges(clips,c,lane),...markers]){
      edges.push({at:edge,edge},{at:edge-span,edge});
    }
    const near=edges.filter(x=>x.at>=0&&Math.abs(x.at-at)<=radius)
      .sort((a,b)=>Math.abs(a.at-at)-Math.abs(b.at-at));
    // Moving left to close a gap must not snap back to the original right neighbour.
    if(lane==='main'&&c.lane===lane&&at<c.at){
      const prev=peers.filter(x=>end(x)<=c.at+.001).sort((a,b)=>end(b)-end(a))[0];
      if(prev&&Math.abs(at-end(prev))<=radius)return {at:end(prev),edge:end(prev)};
    }
    for(const d of near){
      const fits=x=>d.at+span<=x.at+1e-7||d.at>=end(x)-1e-7;
      if(peers.every(fits))return d;
      // A split tail can block a small rightward alignment. Move only the
      // contiguous pieces from this same shot, never push unrelated clips.
      const delta=d.at-c.at;
      if(!c.id||c.lane!==lane||delta<=0||delta>Math.max(.5,radius)||
         !clips.some(x=>x.lane!==lane&&(x.at===d.edge||end(x)===d.edge)))continue;
      const following=[];
      let boundary=end(c);
      for(const x of peers.filter(x=>x.at>c.at).sort((a,b)=>a.at-b.at)){
        if(x.id!==c.id||Math.abs(x.at-boundary)>.001)break;
        following.push(x);boundary=end(x);
      }
      if(following.length&&peers.every(x=>following.includes(x)||end(x)<=d.at+1e-7||x.at>=boundary+delta-1e-7))
        return {...d,following};
    }
    return {at};
  }
  // Preview and commit share the same positions, including main-track
  // reordering and any split tails pulled along by snapping.
  function movePlan(clips,c,lane,dest,pointer,following){
    const moves=new Map([[c,dest]]);
    if(!lane)return {moves,dest};
    if(following){
      for(const tail of following)moves.set(tail,tail.at+(dest-c.at));
      return {moves,dest};
    }
    const ordered=clips.filter(x=>x.lane===lane);
    const collision=ordered.some(x=>x!==c&&dest<end(x)-.001&&x.at<dest+length(c)-.001);
    if(!collision)return {moves,dest};
    if(c.lane==='main'&&lane==='main'){
      ordered.sort((a,b)=>a.at-b.at);
      const target=ordered.find(x=>pointer>=x.at&&pointer<end(x));
      if(target&&target!==c){
        const gaps=ordered.map((x,i)=>i?Math.max(0,x.at-end(ordered[i-1])):x.at);
        const sequence=ordered.filter(x=>x!==c);
        sequence.splice(sequence.indexOf(target)+Number(pointer>=target.at+length(target)/2),0,c);
        let next=0;
        sequence.forEach((x,i)=>{next+=gaps[i];moves.set(x,next);next+=length(x);});
        return {moves,dest:moves.get(c)};
      }
    }
    return {moves,dest,blocked:true};
  }
  function snapTrim(clips,c,candidate,left,scale,fps,limit,ripple=false,markers=[]){
    const peers=ripple?[]:clips.filter(x=>x!==c&&x.lane===c.lane);
    const speed=c.speed||1,radius=Math.max(1/fps,Math.min(.4,12/scale));
    if(left&&type(c.lane)==='caption'){
      const low=Math.max(0,...peers.filter(x=>end(x)<=c.at+.001).map(end));
      const at=[low,...crossEdges(clips,c,c.lane),...markers]
        .filter(t=>t>=low&&t<=end(c)-1/fps&&Math.abs(t-candidate.at)<=radius)
        .sort((a,b)=>Math.abs(a-candidate.at)-Math.abs(b-candidate.at))[0];
      return at==null?candidate:{...candidate,at,start:0,end:(end(c)-at)*speed};
    }
    if(!ripple&&left&&candidate.at<c.at){
      const at=Math.max(0,...peers.filter(x=>end(x)<=c.at+.001).map(end));
      const start=c.start+(at-c.at)*speed;
      if(candidate.at-at<=radius&&start>=-1e-7)return {...candidate,at,start:Math.max(0,start)};
    }else if(!ripple&&!left&&end(candidate)>end(c)){
      const edge=Math.min(...peers.filter(x=>x.at>=end(c)-.001).map(x=>x.at));
      const stop=c.start+(edge-c.at)*speed;
      if(edge-end(candidate)<=radius&&stop<=limit+1e-7)return {...candidate,end:stop};
    }
    const point=left?candidate.at:end(candidate);
    if(point===(left?c.at:end(c)))return candidate;
    const targets=[...crossEdges(clips,c,c.lane),...markers].filter(t=>Math.abs(t-point)<=radius)
      .sort((a,b)=>Math.abs(a-point)-Math.abs(b-point));
    for(const t of targets){
      const next=left?{...c,at:t,start:c.start+(t-c.at)*speed}:{...c,end:c.start+(t-c.at)*speed};
      if(next.start<0||next.end>limit+1e-7||length(next)<1/fps-1e-7)continue;
      if(peers.every(x=>end(next)<=x.at+1e-7||next.at>=end(x)-1e-7))return next;
    }
    return candidate;
  }
  // Delta is in timeline seconds. Source in/out points are relative to the
  // original file, even after a split or a playback speed change.
  function trimRange(c,left,delta,fps,limit,ripple=c.lane==='main'){
    const speed=c.speed||1,frame=Math.min(c.end-c.start,speed/fps);
    const step=Math.round(delta*fps)*speed/fps;
    if(left&&type(c.lane)==='caption'){
      const at=Math.max(0,Math.min(end(c)-frame/speed,c.at+step/speed));
      return {...c,at,start:0,end:(end(c)-at)*speed};
    }
    if(left){
      const min=ripple?0:Math.max(0,c.start-c.at*speed);
      const start=Math.max(min,Math.min(c.end-frame,c.start+step));
      return {...c,start,at:c.at+(start-c.start)/speed};
    }
    return {...c,end:Math.max(c.start+frame,Math.min(Math.max(limit,c.end),c.end+step))};
  }
  function applyTrim(clips,c,range,magnet=true){
    if(c.lane!=='main'||!magnet){Object.assign(c,range);return;}
    // Ripple only the duration change, preserving intentional gaps and other lanes.
    const delta=length(range)-length(c);
    for(const x of clips)if(x!==c&&x.lane==='main'&&x.at>c.at)x.at+=delta;
    c.start=range.start;c.end=range.end;
  }
  // The visible surface outlives individual decoders. Never clear it on a
  // seek, decoder swap or buffering event. Resize offscreen before swapping.
  function frameSurface(parent,create=()=>document.createElement('canvas')){
    let canvas,source,last;
    function clear(){
      canvas?.remove();canvas=source=last=null;
    }
    function paint(video,clip,mediaTime){
      if(video.seeking||video.readyState<2||!video.videoWidth||!video.videoHeight||
         mediaTime<clip.start-1e-6||mediaTime>=clip.end)return;
      if(video===source&&last===mediaTime)return;
      const ratio=Math.min(1,1920/Math.max(video.videoWidth,video.videoHeight));
      const width=Math.round(video.videoWidth*ratio),height=Math.round(video.videoHeight*ratio);
      const resize=!canvas||canvas.width!==width||canvas.height!==height;
      const next=resize?create():canvas;
      if(resize){next.width=width;next.height=height;next.className='cut-main-frame';}
      try{next.getContext('2d').drawImage(video,0,0,width,height);}
      catch{return;}
      if(resize){if(canvas)canvas.replaceWith(next);else parent.append(next);canvas=next;}
      source=video;last=mediaTime;
    }
    return {clear,paint,current:video=>source===video?canvas:null};
  }
  function videoVersions(node,file){
    if(node?.kind!=='video')return [];
    const files=new Map();
    for(const v of [...(node.versions||[])].reverse()){
      if(v.file&&!files.has(v.file))files.set(v.file,v.v==null?'历史版本':'V'+v.v);
    }
    if(node.file&&!files.has(node.file))files.set(node.file,'当前素材');
    if(file&&!files.has(file))files.set(file,'原片段');
    return [...files].map(([file,label])=>({file,label:label+(file===node.file?' · 画布当前':'' )}));
  }
  function versionRange(c,duration,fps){
    if(!Number.isFinite(duration)||duration<(c.speed||1)/fps)throw Error('视频长度不足一帧');
    if(c.end<=duration)return {start:c.start,end:c.end};
    // Slide a trimmed range earlier before shortening it.
    return {start:Math.max(0,duration-(c.end-c.start)),end:duration};
  }
  // An edit belongs to a specific pair. Moving either clip away disables it.
  const transitions=[
    {id:'mix',name:'叠化',seconds:.6,hint:'回忆、时间流逝'},
    {id:'black',name:'过黑',seconds:.8,hint:'段落收尾、换场'},
    {id:'white',name:'闪白',seconds:.2,hint:'闪回、音乐重拍'},
    {id:'left',name:'横推',seconds:.4,hint:'跟随横向运动'},
    {id:'up',name:'上推',seconds:.4,hint:'竖屏连续展示'},
    ...(typeof module!=='undefined'?require('../effect-packs').presets:root.CutPacks||[])
  ];
  function joins(clips,fps){
    const result=[],last=new Map();
    for(const b of clips.filter(c=>type(c.lane)==='video').sort((x,y)=>x.at-y.at)){
      const a=last.get(b.lane);last.set(b.lane,b);
      if(!a||Math.abs(end(a)-b.at)>.00101||Math.round(end(a)*fps)!==Math.round(b.at*fps))continue;
      const frame=Math.round(b.at*fps);
      const max=Math.floor(Math.min(frame-Math.round(a.at*fps),Math.round(end(b)*fps)-frame,2*fps)/2);
      if(max<1)continue;
      const spec=a.transition;
      const preset=spec&&spec.to===b.uid&&b.uid&&transitions.find(p=>p.id===spec.id);
      const half=preset&&Number.isFinite(spec.duration)?Math.max(1,Math.min(max,Math.round(spec.duration*fps/2))):0;
      result.push({a,b,at:b.at,max:2*max/fps,preset:half?preset:null,half:half/fps});
    }
    return result;
  }
  // Hold only the opposite boundary frame, never play trimmed-away content
  // or change the audio clock. Each half uses the live clip at normal speed.
  function joinFrame(join,before,fps){
    const other=before?join.b:join.a;
    const source=before?other.start:Math.max(other.start,other.end-1/fps);
    return {other,source,axis:join.preset.id==='left'?'x':join.preset.id==='up'?'y':null};
  }
  // A node can switch between uploaded and generated takes. A generation
  // prompt on the node itself does not establish the origin of its current file.
  function assetSource(n){
    const v=n.versions?.find(item=>item.file===n.file);
    const source=v?.source||n.source||'';
    if(/^assets\/uploads\//.test(n.file)||/^(手动上传|粘贴|导入)$/.test(source)||v?.localEdit)return 'imported';
    if(/^mymcp:/.test(source)||v?.taskId||v?.model||v?.provider||v?.workflowFingerprint||
       /^assets\/gen\//.test(n.file)||/^mcp:/.test(n.file))return 'generated';
    return 'imported';
  }
  function selectSide(clips,anchor,direction,locks={}){
    return clips.filter(c=>!locks[c.lane]&&(direction==='left'?c.at<=anchor.at:end(c)>=end(anchor)));
  }
  // Drop between shots at their midpoints. Keep gaps that already existed.
  function magneticPlan(clips,c,pointer){
    const ordered=clips.filter(x=>x.lane==='main').sort((a,b)=>a.at-b.at);
    let last=0;
    const gaps=ordered.map(x=>{const gap=Math.max(0,x.at-last);last=end(x);return gap;});
    const others=ordered.filter(x=>x!==c);
    const index=others.filter(x=>pointer>=x.at+length(x)/2).length;
    if(!ordered.includes(c))gaps.splice(index,0,0);
    others.splice(index,0,c);
    const moves=new Map();
    let at=0;
    for(const [i,x] of others.entries()){
      at+=gaps[i];moves.set(x,at);at+=length(x);
    }
    return {moves,dest:moves.get(c)};
  }
  function groupPlan(clips,group,c,dest){
    const delta=Math.max(dest-c.at,-Math.min(...group.map(x=>x.at)));
    const moves=new Map(group.map(x=>[x,x.at+delta]));
    const blocked=group.some(x=>clips.some(y=>!moves.has(y)&&x.lane===y.lane&&
      moves.get(x)<end(y)-.001&&moves.get(x)+length(x)>y.at+.001));
    return {moves,dest:moves.get(c),blocked};
  }
  function removeSelection(clips,targets,magnet){
    const removed=new Set(targets);
    const keep=clips.filter(x=>!removed.has(x));
    if(magnet){
      const main=targets.filter(c=>c.lane==='main');
      for(const c of keep)if(c.lane==='main'){
        c.at=Math.max(0,c.at-main.reduce((sum,x)=>sum+(x.at<c.at?length(x):0),0));
      }
    }
    return keep;
  }
  const api={isText,migrateCaptions,selectSide,magneticPlan,groupPlan,removeSelection,assetSource,movePlan,compact,dropZone,placeInGap,renderClip,joins,joinFrame,transitions,videoVersions,versionRange,frameSurface,trimRange,applyTrim,snapTrim,snapDrop,previewSpec,lanes,insertRow,deleteRow,renderLanes,type,layer,length,end,local,fade,rect};
  if(typeof module==='object')module.exports=api;else root.CutModel=api;
})(globalThis);
