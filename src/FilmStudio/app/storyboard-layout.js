// Shared by the canvas and MCP. Only geometry is changed.
function layoutStoryboard(nodes, rootId, heightOf = () => 0) {
  const children = new Map(), index = new Map();
  for (const n of nodes) {
    index.set(n.id, n);
    if (!children.has(n.parentGroup)) children.set(n.parentGroup, []);
    children.get(n.parentGroup).push(n);
  }
  const root = index.get(rootId);
  if (root?.layout !== 'storyboard') return;
  const gap = 24, pad = 26, gutter = 16;
  const kind = n => index.get(n.sourceId)?.kind || n.kind;
  // Keep aliases with their first consuming video, without duplicating shared
  // cards or moving a node across an explicit parentGroup boundary.
  function batches(list) {
    const videos=list.filter(n=>kind(n)==='video');
    const consumers=new Map();
    videos.forEach((video,i)=>(video.refs||[]).forEach(({id},rank)=>{
      if(!consumers.has(id)) consumers.set(id,{i,rank});
    }));
    const owner=n=>consumers.get(n.id)||consumers.get(n.sourceId);
    const rows=videos.length ? videos.map(video=>({video,cards:[]})) : [{cards:[]}];
    for(const n of list) if(kind(n)!=='video') rows[owner(n)?.i??0].cards.push(n);
    // Without explicit per-video links, retain a single stack of takes.
    const linked=rows.some((r,i)=>i && r.cards.length);
    if(!linked) rows.length=1;
    return rows.map(({video,cards})=>{
      const images=cards.filter(n=>kind(n)==='image').sort((a,b)=>
        (a.layoutRow??0)-(b.layoutRow??0) || (owner(a)?.rank??Infinity)-(owner(b)?.rank??Infinity));
      const text=cards.filter(n=>!['image','audio'].includes(kind(n)));
      const audio=cards.filter(n=>kind(n)==='audio');
      const clips=linked?[video]:videos;
      const stacked=!text.length && audio.length===1 && images.length===1;
      const cols=images.length<=1 || (images.length===2 && !text.length && clips.length) ? 1 : images.length<=4 ? 2 : 3;
      const noteWidth=text.length || (audio.length&&!stacked) ? 296 : 0;
      const imageWidth=images.length ? cols*(160+gutter)-gutter : 0;
      const widths=[noteWidth,imageWidth,clips.length && 346].filter(Boolean);
      const width=widths.length ? widths.reduce((a,b)=>a+b)+(widths.length-1)*gutter : 296;
      return {width,images,text,audio,clips,stacked,cols,noteWidth,imageWidth};
    });
  }
  // A leaf is a shot even when the board skips the act level. An extra
  // nesting level adds only its padding, never another pair of columns.
  function plan(group) {
    const ordered = (children.get(group.id) || []).sort((a,b) => (a.layoutRow ?? 0)-(b.layoutRow ?? 0));
    const list = ordered.filter(c => c.kind !== 'group');
    const sections = ordered.filter(c => c.kind === 'group' && c !== root).map(plan);
    const slots = sections.length > 1 || sections[0]?.slots === 2 ? 2 : 1;
    const rows = [];
    for (let i=0;i<sections.length;) {
      const row=[sections[i++]];
      if(row[0].slots===1 && sections[i]?.slots===1) row.push(sections[i++]);
      rows.push(row);
    }
    const runs=rows.length ? [] : batches(list);
    const w=2*pad+(rows.length
      ? Math.max(list.length ? 345 : 0,...rows.map(row=>row.reduce((sum,s)=>sum+s.w,0)+(row.length-1)*gap))
      : Math.max(...runs.map(r=>r.width)));
    return {group,list,rows,slots,w,runs};
  }
  // Each row advances by its tallest card. Reserve space before media loads.
  function grid(items,x,y,cols,w,minHeight) {
    let bottom = y;
    for (let i=0; i<items.length; i+=cols) {
      const top = bottom + (i ? gap : 0);
      items.slice(i,i+cols).forEach((n,j) => {
        Object.assign(n, {x:x+j*(w+gutter), y:top, w});
        const measured = heightOf(n);
        bottom = Math.max(bottom, top + Math.max(minHeight,
          Number.isFinite(measured) ? measured : 0, Number.isFinite(n.h) ? n.h : 0));
      });
    }
    return bottom;
  }
  function batch({runs},x,y) {
    const left=x+pad;
    let bottom=y+24;
    for(const [i,r] of runs.entries()){
      const top=bottom+(i ? gap : 0);
      bottom=grid(r.text,left,top,1,296,128);
      if(r.audio.length&&!r.stacked) bottom=grid(r.audio,left,bottom+(r.text.length ? gap : 0),2,r.audio.length===1?296:140,180);
      const imageX=left+(r.noteWidth ? r.noteWidth+gutter : 0);
      const videoX=imageX+(r.imageWidth ? r.imageWidth+gutter : 0);
      let mediaBottom=grid(r.images,imageX,top,r.cols,160,152);
      if(r.stacked) mediaBottom=grid(r.audio,imageX,mediaBottom+gutter,1,160,180);
      bottom=Math.max(bottom,mediaBottom,grid(r.clips,videoX,top,1,346,360));
    }
    return bottom;
  }
  function place(sectionPlan,x,y) {
    const {group,list,rows,w}=sectionPlan;
    let bottom;
    if (!rows.length) {
      bottom = batch(sectionPlan,x,y);
    } else {
      const cols = Math.max(1,Math.floor((w-2*pad+gap)/369));
      bottom = list.length ? grid(list,x+pad,y+32,cols,345,236) : y;
      for (const [i,row] of rows.entries()) {
        const top = bottom + (i || list.length ? 62 : 54);
        let left=x+pad;
        for (const section of row) {
          place(section,left,top);
          left+=section.w+gap;
          bottom = Math.max(bottom,section.group.y+section.group.h);
        }
        for (const section of row) section.group.h = bottom-top;
      }
    }
    Object.assign(group,{x,y,w,h:bottom-y+pad});
  }
  place(plan(root),Number.isFinite(root.x) ? root.x : 0,Number.isFinite(root.y) ? root.y : 0);
}
if (typeof module !== 'undefined') module.exports = layoutStoryboard;
