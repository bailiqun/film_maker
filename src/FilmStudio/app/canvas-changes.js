'use strict';
const CanvasChanges = (() => {
  // Only compare card content. Reflow, reparenting and bookkeeping are silent.
  const defaults = {
    kind: 'text', title: '', file: '', text: '', notes: '', status: 'draft',
    sourceId: null, tags: [], refs: [], versions: [], gen: {}
  };
  const fields = Object.keys(defaults);

  // Object field order is incidental, but reference and version order matters.
  function equal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }

  function diff(previousNodes, nextNodes) {
    const previous = new Map(previousNodes.filter(n => n.kind !== 'group').map(n => [n.id, n]));
    const changedSources = new Set();
    const changes = [];
    for (const n of nextNodes) {
      if (n.kind === 'group') continue;
      const old = previous.get(n.id);
      if (old && fields.every(k => equal(old[k] ?? defaults[k], n[k] ?? defaults[k]))) continue;
      if (!n.sourceId) changedSources.add(n.id);
      changes.push([n, old ? '已更新' : '新增']);
    }
    // A source may occur after its references in project order.
    return changes.filter(([n]) => !changedSources.has(n.sourceId))
      .map(([n,label]) => [n.id,label]);
  }
  return {diff};
})();
if (typeof module !== 'undefined') module.exports = CanvasChanges;
