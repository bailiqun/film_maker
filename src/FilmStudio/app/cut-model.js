// Shared by the browser preview and the FFmpeg renderer.
(function(root){
  const type=lane=>({main:'video',overlay:'video',voice:'audio',music:'audio'})[lane]||lane.split('-')[0];
  const layer=lane=>({main:0,overlay:1})[lane]??((type(lane)==='text'?1000:0)+Number(lane.split('-')[1]||0));
  const length=c=>(c.end-c.start)/(c.speed??1);
  const end=c=>c.at+length(c);
  const local=(c,t)=>c.start+(t-c.at)*(c.speed??1);
  const fade=(c,t,a,b)=>Math.max(0,Math.min(1,a?(t-c.at)/a:1,b?(end(c)-t)/b:1));
  function rect(c,w,h){
    const even=v=>Math.max(2,2*Math.round(v/2));
    return {x:Math.round((c.x??0)*w),y:Math.round((c.y??0)*h),w:even((c.w??1)*w),h:even((c.h??1)*h)};
  }
  const groups=['text','grade','video','audio'];
  // Legacy projects inferred their rows from four defaults and the clip IDs.
  function lanes(model){
    const legacy=['overlay','main','voice','music',...(model.extra||[]),...model.clips.map(c=>c.lane)];
    const weight=l=>l==='voice'?1000:layer(l);
    const rows=model.lanes?.slice()??[...new Set(legacy)].sort((a,b)=>
      groups.indexOf(type(a))-groups.indexOf(type(b))||weight(b)-weight(a));
    for(const c of model.clips)if(!rows.includes(c.lane))insertRow(rows,c.lane);
    return rows;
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
  // FFmpeg sorts numbered layers from bottom to top. Preserve main for format selection.
  function renderLanes(rows){
    const counts={video:0,grade:0,text:0};
    return new Map(rows.slice().reverse().map(l=>{
      const k=type(l);
      return [l,k==='audio'||l==='main'?l:k+'-'+(++counts[k])];
    }));
  }
  const api={lanes,insertRow,deleteRow,renderLanes,type,layer,length,end,local,fade,rect};
  if(typeof module==='object')module.exports=api;else root.CutModel=api;
})(globalThis);
