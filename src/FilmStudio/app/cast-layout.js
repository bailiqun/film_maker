// Shared by automatic placement and the canvas Arrange action.
const CastLayout = (() => {
  const gap = 24, pad = 26, label = 34;
  function isStage(n) {
    return n?.kind === 'group' && !n.parentGroup && n.layout !== 'storyboard' &&
      !n.legacyCastStage && /人物|角色|选角|肖像|造型/.test(n.title) &&
      !/剧情|剧本|故事|简报|创意|文档|分镜|导演|首帧|声音|音频|音色|配乐/.test(n.title);
  }
  function index(nodes) {
    const children = new Map();
    for (const n of nodes) {
      if (!children.has(n.parentGroup)) children.set(n.parentGroup, []);
      children.get(n.parentGroup).push(n);
    }
    return children;
  }
  function fit(group, children, measure = () => 0, board) {
    if (board && group.layout === 'storyboard') return board(group);
    const items = (children.get(group.id) || []).slice().sort((a,b) =>
      Number(b.kind === 'group') - Number(a.kind === 'group') ||
      (a.layoutRow ?? 0) - (b.layoutRow ?? 0));
    if (!items.length) {
      group.w ||= 332;
      group.h ||= 160;
      return;
    }
    const rows = [], subjects = new Map();
    let cards;
    for (const item of items) {
      if (item.kind !== 'group') {
        if (!cards || cards.length === 3) rows.push(cards = []);
        cards.push(item);
        continue;
      }
      cards = null;
      // Keep separate portrait and voice groups addressable by their original IDs.
      const name = item.title?.split(/[·｜|]/)[0].trim();
      const key = name && name !== item.title && isStage(group) ? name : null;
      let row = key && subjects.get(key);
      if (!row || row.length === 3) {
        rows.push(row = []);
        if (key) subjects.set(key,row);
      }
      row.push(item);
    }
    let y = group.y + 40, right = group.x;
    for (const row of rows) {
      let x = group.x + pad, height = 0;
      if (row[0].kind === 'group') y += label;
      for (const n of row) {
        n.x = x;
        n.y = y;
        if (n.kind === 'group') fit(n,children,measure,board);
        const min = {image:236, text:150, audio:190, video:360};
        height = Math.max(height, n.h || 0, min[n.kind] || 0, n.kind === 'group' ? 0 : measure(n));
        x += (n.w || (n.kind === 'video' && !n.sourceId ? 320 : 280)) + gap;
      }
      right = Math.max(right,x-gap);
      y += height + gap;
    }
    group.w = right - group.x + pad;
    group.h = y - gap - group.y + pad;
  }
  // Anchor at the existing cast column. Move neighbouring columns only if needed.
  function place(nodes, added) {
    const byId = new Map(nodes.map(n => [n.id,n]));
    let root = added;
    while (root?.parentGroup) root = byId.get(root.parentGroup);
    if (!isStage(root)) return false;
    nodes = [...nodes, added];
    const stages = nodes.filter(isStage);
    const others = stages.filter(n => n !== added);
    const left = others.length ? Math.min(...others.map(n => n.x)) :
      Math.max(-80,...nodes.filter(n => n !== added).map(n => n.x + (n.w || 280))) + 80;
    let top = others.length ? Math.min(...others.map(n => n.y)) : -20;
    const children = index(nodes);
    let right = left;
    for (const stage of stages.sort((a,b) => a.title.localeCompare(b.title,'zh-CN',{numeric:true}))) {
      stage.x = left;
      stage.y = top;
      fit(stage,children);
      right = Math.max(right,left + stage.w);
      top += stage.h + 84;
    }
    const neighbours = nodes.filter(n => !n.parentGroup && !isStage(n) && n.x > left);
    const dx = right + 80 - Math.min(...neighbours.map(n => n.x));
    function shift(n) {
      n.x += dx;
      for (const child of children.get(n.id) || []) shift(child);
    }
    if (dx > 0) neighbours.forEach(shift);
    return true;
  }
  return {isStage,fit,place,index};
})();
if (typeof module !== 'undefined') module.exports = CastLayout;
