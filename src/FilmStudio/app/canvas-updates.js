'use strict';

// One short-lived summary outside the scaled canvas, shared by project and text sync.
function createCanvasUpdates({nodes, locate, kindBadge, esc}) {
  const root = document.getElementById('liveUpdates');
  const button = document.getElementById('liveBtn');
  const summary = document.getElementById('liveSummary');
  const action = document.getElementById('liveAction');
  const list = document.getElementById('liveList');
  const entries = new Map();
  let timer;

  function schedule() {
    clearTimeout(timer);
    if (!root.hidden && list.hidden && !root.matches(':hover, :focus-within')) {
      timer = setTimeout(clear, 12000);
    }
  }
  function collapse() {
    list.hidden = true;
    if (entries.size > 1) button.setAttribute('aria-expanded','false');
    else button.removeAttribute('aria-expanded');
    list.replaceChildren();
    schedule();
  }
  function clear() {
    entries.clear();
    root.hidden = true;
    summary.textContent = '';
    collapse();
  }
  function itemName(n, index) {
    const title = n.title || '未命名';
    const parent = index.get(n.parentGroup);
    return n.sourceId && parent ? parent.title+' · '+title : title;
  }
  function drawList(index) {
    const groups = new Map();
    const references = [];
    for (const id of entries.keys()) {
      const n = index.get(id);
      if (!n) continue;
      if (n.sourceId) { references.push(n); continue; }
      let parent = index.get(n.parentGroup);
      const seen = new Set();
      while (parent && index.has(parent.parentGroup) && !seen.has(parent.id)) {
        seen.add(parent.id);
        parent = index.get(parent.parentGroup);
      }
      if (!groups.has(parent)) groups.set(parent,[]);
      groups.get(parent).push(n);
    }
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.node : null;
    const sections = [...groups].sort(([a],[b]) => (a?.x||0)-(b?.x||0) || (a?.y||0)-(b?.y||0));
    if (references.length) sections.push([{title:'素材引用'},references]);
    list.innerHTML = sections.map(([group,items]) => {
      const label = entries.get(items[0].id);
      const mixed = items.some(n => entries.get(n.id) !== label);
      const count = (mixed ? '' : label+' ')+items.length+' 项';
      const heading = `<h4><span>${esc(group?.title || '其他')}</span><small>${count}</small></h4>`;
      return heading + items.map(n => {
        const name = esc(itemName(n,index));
        const added = entries.get(n.id) === '新增';
        const status = mixed ? `<span class="live-label${added?' added':''}">${added?'新增':'更新'}</span>` : '';
        return `<button type="button" data-node="${esc(n.id)}" title="定位到${name}">
          ${kindBadge(n.kind)}<span class="live-title">${name}</span>${status}</button>`;
      }).join('');
    }).join('');
    if (focused) {
      const target = [...list.children].find(el => el.dataset.node === focused);
      (target || button).focus({preventScroll:true});
    }
  }
  function record(changes) {
    if (!entries.size && !changes.length) return;
    for (const [id,label] of changes) {
      if (entries.get(id) !== '新增') entries.set(id,label);
    }
    const index = new Map(nodes().map(n=>[n.id,n]));
    for (const id of entries.keys()) if (!index.has(id)) entries.delete(id);
    if (!entries.size) return clear();
    root.hidden = false;
    const single = entries.size === 1;
    if (single) {
      const [id,label] = entries.entries().next().value;
      summary.textContent = label+' '+itemName(index.get(id),index);
      collapse();
      button.removeAttribute('aria-controls');
    } else {
      const added = [...entries.values()].filter(label=>label==='新增').length;
      const updated = entries.size-added;
      summary.textContent = [added && `新增 ${added} 项`,updated && `更新 ${updated} 项`].filter(Boolean).join(' · ');
      button.setAttribute('aria-controls','liveList');
      button.setAttribute('aria-expanded',String(!list.hidden));
      if (!list.hidden) drawList(index);
    }
    action.textContent = single ? '定位' : '查看';
    summary.title = summary.scrollWidth > summary.clientWidth ? summary.textContent : '';
    schedule();
  }
  function go(id) {
    const node = nodes().find(n=>n.id===id);
    if (!node) return record([]);
    collapse();
    locate(node);
    schedule();
  }

  button.onclick = () => {
    if (entries.size === 1) return go(entries.keys().next().value);
    if (!list.hidden) return collapse();
    drawList(new Map(nodes().map(n=>[n.id,n])));
    list.hidden = false;
    button.setAttribute('aria-expanded','true');
    schedule();
  };
  list.onclick = event => {
    const row = event.target.closest('button[data-node]');
    if (row) go(row.dataset.node);
  };
  document.getElementById('liveDismiss').onclick = clear;
  root.addEventListener('pointerenter',schedule);
  root.addEventListener('pointerleave',schedule);
  root.addEventListener('focusin',schedule);
  root.addEventListener('focusout',() => queueMicrotask(schedule));
  document.addEventListener('pointerdown',event => {
    if (!list.hidden && !root.contains(event.target)) collapse();
  },true);
  root.addEventListener('keydown',event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (list.hidden) clear();
    else { collapse(); button.focus(); }
  });
  return {record,clear};
}
