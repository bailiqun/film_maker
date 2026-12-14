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
  const gap = 24, pad = 26, unit = 1270, column = unit + 2 * pad;
  const ordered = n => (children.get(n.id) || []).slice().sort((a,b) => (a.layoutRow ?? 0)-(b.layoutRow ?? 0));
  const groups = n => ordered(n).filter(c => c.kind === 'group');
  const cards = n => ordered(n).filter(c => c.kind !== 'group');
  const kind = n => index.get(n.sourceId)?.kind || n.kind;
  // Each row advances by its tallest card. Reserve space before media loads.
  function grid(items,x,y,cols,w,minHeight) {
    let bottom = y;
    for (let i=0; i<items.length; i+=cols) {
      const top = bottom + (i ? gap : 0);
      items.slice(i,i+cols).forEach((n,j) => {
        Object.assign(n, {x:x+j*(w+gap), y:top, w});
        bottom = Math.max(bottom, top + Math.max(minHeight,heightOf(n)));
      });
    }
    return bottom;
  }
  function batch(g,x,y) {
    const list = cards(g), left = x+pad, top = y+34;
    const text = list.filter(n => !['image','audio','video'].includes(kind(n)));
    const audio = list.filter(n => kind(n)==='audio');
    let bottom = grid(text,left,top,1,296,128);
    if (audio.length) bottom = grid(audio,left,bottom+(text.length ? gap : 0),2,audio.length===1?296:136,180);
    bottom = Math.max(bottom,
      grid(list.filter(n=>kind(n)==='image'),left+320,top,3,160,152),
      grid(list.filter(n=>kind(n)==='video'),left+872,top,1,346,360));
    Object.assign(g,{x,y,w:unit,h:bottom-y+pad});
  }
  const acts = groups(root);
  const slots = Math.max(1,Math.min(2,acts.reduce((sum,a)=>sum+Math.max(1,groups(a).length),0)));
  const width = slots*column+(slots-1)*gap;
  let bottom = grid(cards(root),root.x+pad,root.y+40,Math.floor((width+gap)/369),345,236);
  for (let i=0; i<acts.length;) {
    const row = [acts[i++]];
    if (groups(row[0]).length<=1 && i<acts.length && groups(acts[i]).length<=1) row.push(acts[i++]);
    const y = bottom+68;
    for (const [j,act] of row.entries()) {
      const x = root.x+pad+j*(column+gap), batches = groups(act);
      const w = batches.length>1 ? width : column;
      let end = grid(cards(act),x+pad,y+36,Math.floor((w-2*pad+gap)/369),345,236);
      for (let k=0;k<batches.length;k+=2) {
        const top = end+(k || cards(act).length ? 58 : 30);
        const pair = batches.slice(k,k+2);
        pair.forEach((g,m)=>batch(g,x+pad+m*(unit+gap),top));
        end = Math.max(...pair.map(g=>g.y+g.h));
      }
      bottom = Math.max(bottom,end+pad);
      Object.assign(act,{x,y,w});
    }
    for (const act of row) act.h = bottom-y;
  }
  Object.assign(root,{w:width+2*pad,h:bottom-root.y+pad});
}
if (typeof module !== 'undefined') module.exports = layoutStoryboard;
