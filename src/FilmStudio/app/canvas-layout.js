'use strict';
// Shared by the web canvas and the project service. Layout is derived from the
// hierarchy and sequence, never from a previous (possibly incomplete) anchor.
const CanvasLayout = (() => {
  const cast = typeof module === 'undefined' ? CastLayout : require('./cast-layout');
  const storyboard = typeof module === 'undefined' ? layoutStoryboard : require('./storyboard-layout');
  const finite = Number.isFinite;
  const positive = v => finite(v) && v > 0;
  const placed = n => finite(n?.x) && finite(n?.y);
  const group = n => n.kind === 'group';
  const width = n => n.w || (n.kind === 'video' && !n.sourceId ? 320 : 280);
  const geometry = n => Object.fromEntries(['x','y','w','h'].filter(k => finite(n[k])).map(k => [k,n[k]]));
  const compare = (a,b) => String(a || '').localeCompare(String(b || ''),'zh-CN',{numeric:true});
  const order = (a,b) => (Number(a.layoutRow) || 0) - (Number(b.layoutRow) || 0);
  const categories = [
    ['story', /剧本|剧情|故事|文档|简报|创意|筹备/],
    ['cast', /人物|角色|选角|肖像|定妆|三视图|造型/],
    ['art', /画风|风格|美术|场景|布景|道具|参考图|锚点|图片|产品|资产|视觉参考|素材库/],
    ['audio', /声音|音频|试音|音色|配音|配乐|录音|音乐/],
    ['board', /分镜|导演|首帧/],
    ['video', /视频|镜头|第.+幕|生成|补拍/],
    ['post', /后期|叠加|屏幕图文|贴屏|剪辑|字幕|样片/],
    ['delivery', /交付|成片|整片|封面|导出/],
    ['archive', /备用|备查|旧稿|归档/],
    ['other', null]
  ];
  const kindCategory = {image:'art', audio:'audio', video:'video', text:'story'};
  function category(n, members) {
    const title = n.title || '';
    if (n.layout === 'storyboard') return 'board';
    if (/备用|备查|旧稿|归档/.test(title)) return 'archive';
    if (cast.isStage(n) || n.legacyCastStage) return 'cast';
    if (/^style(?:[-_]|$)/i.test(n.id)) return 'art';
    if (/^(?:0?2[.、·｜\s-]+)?素材/.test(title)) return 'art';
    if (/^(?:0?4[.、·｜\s-]+)?(?:剪辑|后期|交付|成片|导出)/.test(title)) return 'post';
    if (/分镜/.test(title)) return 'board';
    const match = categories.find(([,re]) => re?.test(title));
    if (match) return match[0];
    const kinds = new Set(members.map(c => c.kind));
    return kindCategory[kinds.size === 1 ? members[0].kind : n.kind] || 'other';
  }

  // Reserve the actual maximum preview area before fonts, Markdown and media load.
  function height(n, kind = n.kind) {
    const extra = n.notes && n.status === 'rejected' ? 80 : 0;
    const base = {text:208, audio: n.gen?.prompt || n.notes ? 258 : 192,
      image:n.w <= 160 && (n.file || n.sourceId) ? 152 : n.file || n.sourceId ? 236 : 280,
      video:n.gen?.prompt || n.notes ? 420 : 360};
    return Math.max(n.h || 0, (base[kind] || 236) + extra);
  }

  function needsRepair(nodes) {
    const positions = new Set();
    for (const n of nodes) {
      if (!placed(n) || (group(n) && (!positive(n.w) || !positive(n.h)))) return true;
      const key = JSON.stringify([n.parentGroup || null,n.x,n.y]);
      if (positions.has(key)) return true;
      positions.add(key);
    }
    return false;
  }

  // Coordinates are intentionally excluded, so dragging, resizing and undo persist.
  function structure(nodes, includeLinks=false) {
    return JSON.stringify(nodes.map(n => [n.id,n.kind,n.title,n.parentGroup,n.layout,n.layoutRow,
      n.sourceId,n.file,!!n.gen?.prompt,!!n.notes,n.status === 'rejected',!group(n) && n.w,!group(n) && n.h,
      ...(includeLinks && n.kind==='video' ? (n.refs||[]).map(r=>r.id) : [])]));
  }

  const buckets = {cover:'封面素材',overlay:'屏幕图文｜后期叠加',delivery:'成片与交付',
    cast:'人物素材',scene:'场景与道具',image:'图片素材',audio:'音频素材',video:'视频素材',text:'创作文档'};
  const automatic = g => g?.assetBucket && g.autoKind && g.title === buckets[g.autoKind];
  function containerAt(nodes, point) {
    if (!placed(point)) return;
    let owner;
    for (const g of nodes) {
      if (group(g) && placed(g) && point.x>g.x && point.y>g.y &&
          point.x<g.x+g.w && point.y<g.y+g.h && (!owner || g.w*g.h<owner.w*owner.h)) owner = g;
    }
    return owner;
  }

  function dropTarget(frames, card, point, returning=false) {
    if (!card || group(card)) return;
    const target = containerAt(frames,point);
    if (target && (returning || target.id !== card.parentGroup)) return target;
  }

  function moveInto(project, card, target) {
    const nodes = project.nodes;
    const index = new Map(nodes.map(n => [n.id,n]));
    function root(frame) {
      const seen = new Set();
      while (frame?.parentGroup && !seen.has(frame)) {
        seen.add(frame);
        frame = index.get(frame.parentGroup);
      }
      return frame && !frame.parentGroup ? frame : null;
    }
    const changed = new Set([root(index.get(card.parentGroup)),root(target)]);
    card.parentGroup = target.id;
    // An explicit drop overrides automatic categorization, including after reload.
    card.manualGroup = true;
    delete card.layoutRow;
    const children = cast.index(nodes);
    const measure = n => height(n,index.get(n.sourceId)?.kind || n.kind);
    const board = g => storyboard(nodes,g.id,measure);
    for (const frame of changed) {
      if (!frame) continue;
      cast.fit(frame,children,measure,board);
    }
    delete project.layoutUndo;
    // Only fall back to column layout when growing a frame would cover a neighbour.
    const dest = root(target);
    if (dest && nodes.some(n => !n.parentGroup && n!==dest &&
        n.x < dest.x+dest.w && n.x+width(n)>dest.x &&
        n.y < dest.y+dest.h && n.y+(group(n)?n.h:measure(n))>dest.y)) arrange(project);
  }

  function organize(nodes, index) {
    const frames = nodes.filter(group);
    const create = (id,title) => {
      const base = id;
      for (let i=2; index.has(id); i++) id = base+'-'+i;
      const g = {id,kind:'group',title,assetBucket:true};
      frames.push(g);
      nodes.push(g);
      index.set(id,g);
      return g;
    };
    for (const n of nodes) {
      if (n.parentGroup && index.get(n.parentGroup)?.kind !== 'group') delete n.parentGroup;
    }
    for (const g of frames) {
      const seen = new Set([g.id]);
      for (let p=index.get(g.parentGroup); p; p=index.get(p.parentGroup)) {
        if (seen.has(p.id)) { delete g.parentGroup; break; }
        seen.add(p.id);
      }
    }
    // Older boards identified membership solely by position. Adopt the smallest
    // enclosing frame before moving anything. An explicit null means root-level.
    for (const n of nodes) {
      if (group(n) || n.parentGroup !== undefined || !placed(n)) continue;
      const owner = containerAt(frames,n);
      if (owner) n.parentGroup = owner.id;
    }
    const children = cast.index(nodes);
    const people = frames.filter(g => {
      if (g.parentGroup || g.layout === 'storyboard' || g.legacyCastStage || g.assetBucket || cast.isStage(g)) return false;
      const cards = children.get(g.id) || [];
      if (cards.some(group) || /三视图|画风|风格|场景|道具/.test(g.title)) return false;
      return /^(cast|character)[-_]/i.test(g.id) ||
        cards.some(n => /选角肖像|造型与表演|人物三视图|角色三视图|定妆候选/.test(n.title));
    });
    if (people.length) {
      const stages = frames.filter(g => cast.isStage(g) && !g.autoKind);
      const stage = frames.find(g => !g.parentGroup && (g.legacyCastStage || g.castStage))
        || (stages.length === 1 && stages[0])
        || create('stage-cast','人物与试音');
      if (stage.assetBucket) stage.castStage = true;
      for (const person of people) person.parentGroup = stage.id;
    }

    for (const n of nodes) {
      if (group(n) || n.parentGroup !== undefined && (n.manualGroup || !automatic(index.get(n.parentGroup)))) continue;
      const kind = index.get(n.sourceId)?.kind || n.kind;
      const title = n.title || '';
      const subject = title.split(/[·｜|]/)[0].trim();
      if (subject && /定妆|表演|三视图|试音|音色|肖像/.test(title)) {
        const matches = frames.filter(g => g.parentGroup && g.title?.split(/[·｜|]/)[0].trim() === subject &&
          (cast.isStage(index.get(g.parentGroup)) || index.get(g.parentGroup)?.legacyCastStage));
        if (matches.length === 1) { n.parentGroup = matches[0].id; continue; }
      }
      const bucket = /封面/.test(title) ? 'cover' :
        /锁屏|屏幕图文|开场消息|消息气泡|来电叠加/.test(title) ? 'overlay' :
        /成片|整片|导出/.test(title) ? 'delivery' :
        /定妆|人物三视图|角色三视图|选角肖像/.test(title) ? 'cast' :
        /场景|布景|道具/.test(title) && kind === 'image' ? 'scene' : kind;
      const name = buckets[bucket] || '其他素材';
      const dest = frames.find(g => !g.parentGroup && (g.title === name || !g.assetBucket && g.autoKind === bucket))
        || Object.assign(create('auto-'+bucket,name), {autoKind:bucket});
      n.parentGroup = dest.id;
    }
  }

  // Display numbers identify the four production stages, not internal group IDs.
  function workflowStages(roots) {
    if (roots.length!==4 || !roots.every(group) || !roots.some(n=>/剧本|故事|文案|素材|剪辑|交付/.test(n.title))) return;
    const stages = new Map();
    for (const n of roots) {
      const number = /^0?([1-4])(?=[.、·｜|：:。\s-]|$)/.exec(n.title || '')?.[1];
      if (!number) return;
      stages.set(n,[null,'story','art','board','post'][number]);
    }
    if (new Set(stages.values()).size===4) return stages;
  }

  // Older services put boards before assets. Only migrate untouched automatic layouts.
  function restoreWorkflow(project) {
    const nodes=project.nodes || [];
    const roots=nodes.filter(n=>!n.parentGroup).sort((a,b)=>a.x-b.x);
    if (project.layoutUndo || !workflowStages(roots) || roots.every((n,i)=>parseInt(n.title,10)===i+1)) return false;
    if (nodes.some(n=>!placed(n.generatedLayout) || ['x','y','w','h'].some(k=>n[k]!==n.generatedLayout[k]))) return false;
    return arrange(project);
  }

  function arrange(project, {undo=false}={}) {
    const nodes = project.nodes || [];
    const index = new Map(nodes.map(n => [n.id,n]));
    const before = new Map(nodes.map(n => [n.id,{...geometry(n),parent:n.parentGroup}]));
    for (const n of nodes) {
      for (const k of ['w','h']) if (!positive(n[k])) delete n[k];
    }
    organize(nodes,index);
    const children = cast.index(nodes);
    const changes = [];
    // Retire only empty, untouched category frames generated by this layout.
    for (let i=nodes.length-1; i>=0; i--) {
      const n = nodes[i];
      if (automatic(n) && !children.has(n.id) && !n.parentGroup && !n.notes && !n.refs?.length &&
          !nodes.some(c => c.refs?.some(r => r.id === n.id))) {
        if (before.has(n.id)) changes.push({id:n.id,removed:n,at:i});
        nodes.splice(i,1);
      }
    }
    const measure = n => height(n,index.get(n.sourceId)?.kind || n.kind);
    const roots = nodes.filter(n => !n.parentGroup);
    const numberedShots = roots.some(n => /动态分镜/.test(n.title));
    const numbered = workflowStages(roots);
    const columns = new Map();
    for (const n of roots) {
      const shot = group(n) && (/^镜(?:头)?\s*\d/.test(n.title) || numberedShots && /^\d+\s*·/.test(n.title));
      const key = numbered?.get(n) || (shot ? 'shots' : category(n, children.get(n.id) || []));
      if (!columns.has(key)) columns.set(key,[]);
      columns.get(key).push(n);
    }
    const board = g => storyboard(nodes,g.id,measure);
    const keys = categories.map(([key]) => key);
    keys.splice(keys.indexOf('video'),0,'shots');
    let left = 0;
    for (const key of keys) {
      const items = columns.get(key);
      if (!items) continue;
      items.sort((a,b) => order(a,b) || Number(!!automatic(a))-Number(!!automatic(b)) || compare(a.title,b.title));
      const perRow = key === 'shots' ? 3 : 1;
      let top = 0, right = left;
      for (let i=0; i<items.length; i+=perRow) {
        let x = left, bottom = top;
        for (const n of items.slice(i,i+perRow)) {
          n.x = x;
          n.y = top;
          if (group(n)) {
            if (n.layout === 'storyboard') board(n);
            else cast.fit(n,children,measure,board);
          }
          x += width(n) + 80;
          bottom = Math.max(bottom, top + (group(n) ? n.h : measure(n)));
        }
        right = Math.max(right,x);
        top = bottom + 84;
      }
      left = right;
    }

    for (const n of nodes) {
      const prev = before.get(n.id);
      if (!prev) changes.push({id:n.id,created:true});
      else {
        const {parent,...box} = prev;
        if (parent !== n.parentGroup) changes.push({id:n.id,parentBefore:parent ?? null});
        if (['x','y','w','h'].some(k => box[k] !== n[k])) changes.push({id:n.id,before:box});
      }
      if (!undo || !placed(n.generatedLayout)) n.generatedLayout = geometry(n);
    }
    if (changes.length) {
      if (undo) project.layoutUndo = changes;
      else delete project.layoutUndo;
    }
    return changes.length > 0;
  }
  return {arrange, restoreWorkflow, needsRepair, structure, geometry, placed, height, containerAt, dropTarget, moveInto};
})();
if (typeof module !== 'undefined') module.exports = CanvasLayout;
