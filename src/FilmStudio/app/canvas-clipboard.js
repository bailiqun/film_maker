'use strict';
const CanvasClipboard = (() => {
  // Only put a locator on the OS clipboard. A different tab (or the desktop
  // app) can read the saved selection without trusting pasted files or JSON.
  const prefix = 'FilmStudio-node:';
  function key(snapshot) {
    return prefix + crypto.randomUUID() + ':' + encodeURIComponent(JSON.stringify([snapshot.pid, snapshot.ids]));
  }
  function locator(text) {
    const match = /^FilmStudio-node:[0-9a-f-]{36}:(.+)$/i.exec(text);
    if (!match) return null;
    try {
      const [pid, ids] = JSON.parse(decodeURIComponent(match[1]));
      if (typeof pid === 'string' && /^[a-zA-Z0-9_\-一-龥]+$/.test(pid) &&
          Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string' && id)) return {pid, ids};
    } catch {}
    return null;
  }

  const mentions = /\{\{(image|audio|video):([^{}]+)\}\}/g;
  function capture(pid, nodes, ids) {
    const index = new Map(nodes.map(n => [n.id,n]));
    const selected = new Set(ids);
    if (selected.size === 1) {
      const source = index.get(ids[0])?.sourceId;
      if (source) { selected.clear(); selected.add(source); }
    }
    if (!selected.size || [...selected].some(id => !index.has(id))) throw new Error('源节点已移除，请重新复制');
    const children = new Map();
    for (const n of nodes) if (n.parentGroup) {
      if (!children.has(n.parentGroup)) children.set(n.parentGroup, []);
      children.get(n.parentGroup).push(n.id);
    }
    const members = new Set(selected);
    for (const id of members) for (const child of children.get(id) || []) members.add(child);
    // Keep aliases and inline media usable on another canvas, without
    // pulling an entire production's upstream graph into a single paste.
    const included = new Set(members);
    for (const id of included) {
      const n = index.get(id);
      if (!n) throw new Error('找不到引用素材：' + id);
      if (n.sourceId) included.add(n.sourceId);
      for (const prompt of [n.gen?.prompt,n.prompt,...(n.versions || []).map(v => v.prompt)]) {
        if (typeof prompt !== 'string') continue;
        for (const [,kind,ref] of prompt.matchAll(mentions)) if (index.get(ref)?.kind === kind) included.add(ref);
      }
    }
    return {pid, ids:[...selected], members:[...members], nodes:structuredClone(nodes.filter(n => included.has(n.id)))};
  }

  function files(snapshot) {
    const paths = new Set();
    for (const n of snapshot.nodes) {
      if (n.file) paths.add(n.file);
      for (const v of n.versions || []) {
        if (v.file) paths.add(v.file);
        if (v.reference_file) paths.add(v.reference_file);
      }
    }
    return [...paths];
  }

  function materialize(snapshot, {pid,nodes,parentGroup,files:paths={},uid}) {
    const cross = snapshot.pid !== pid;
    const members = new Set(snapshot.members);
    const copies = structuredClone(snapshot.nodes.filter(n => cross || members.has(n.id)));
    const existing = new Set(nodes.map(n => n.id));
    const taken = new Set([...existing,...snapshot.nodes.map(n => n.id)]);
    const mapping = new Map();
    for (const n of copies) {
      let id;
      do { id = uid(n.kind === 'group' ? 'g' : 'n'); } while (taken.has(id));
      mapping.set(n.id,id);
      taken.add(id);
    }
    const resolve = id => mapping.get(id) || (!cross && existing.has(id) ? id : undefined);
    const file = rel => {
      if (!cross || !rel) return rel;
      if (!Object.hasOwn(paths,rel) || !paths[rel]) throw new Error('素材未复制：' + rel);
      return paths[rel];
    };
    function rewritePrompt(record) {
      if (typeof record?.prompt !== 'string') return;
      record.prompt = record.prompt.replace(mentions, (_,kind,id) => {
        const next = resolve(id);
        return next ? '{{' + kind + ':' + next + '}}' : '[缺少引用：' + id + ']';
      });
    }
    for (const n of copies) {
      const original = n.id;
      n.id = mapping.get(original);
      if (snapshot.ids.includes(original) && (!cross || nodes.some(other => other.title === n.title))) {
        n.title = (n.title || '未命名') + ' · 副本';
      }
      const parent = resolve(n.parentGroup) || (members.has(original) ? parentGroup : undefined);
      if (parent) n.parentGroup = parent;
      else delete n.parentGroup;
      if (n.sourceId) n.sourceId = resolve(n.sourceId);
      n.refs = (n.refs || []).filter(r => resolve(r.id)).map(r => ({...r,id:resolve(r.id)}));
      if (n.file) n.file = file(n.file);
      if (cross && n.gen?.promptFile) n.gen.promptFile = paths[n.gen.promptFile] || '';
      rewritePrompt(n);
      rewritePrompt(n.gen);
      for (const v of n.versions || []) {
        if (v.file) v.file = file(v.file);
        if (v.reference_file) v.reference_file = file(v.reference_file);
        for (const field of ['refs','refsSent']) {
          if (Array.isArray(v[field])) v[field] = v[field].map(resolve).filter(Boolean);
        }
        rewritePrompt(v);
      }
      delete n.x; delete n.y; delete n.generatedLayout;
      delete n.sharedAsset; delete n.origin;
      // User-pasted groups must not be merged or retired by automatic layout.
      if (n.kind === 'group') { delete n.assetBucket; delete n.autoKind; }
    }
    return {nodes:copies,ids:snapshot.ids.map(resolve)};
  }
  return {prefix,key,locator,capture,files,materialize};
})();
if (typeof module !== 'undefined') module.exports = CanvasClipboard;
