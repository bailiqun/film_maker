// The camera always uses viewport pixels. Combine wheel events against the
// pending destination, including when the pointer moves between wheel ticks.
(function(root){
  function zoom(view, x, y, factor) {
    const k = Math.max(.08, Math.min(2.5, view.k * factor));
    const ratio = k / view.k;
    return {k, x:x-(x-view.x)*ratio, y:y-(y-view.y)*ratio};
  }
  function create({view, paint, reduced, request = requestAnimationFrame, cancel = cancelAnimationFrame, now = () => performance.now()}) {
    let target, frame = null, previous, damping;
    function stop() {
      if(frame !== null) cancel(frame);
      frame = null;
      target = null;
    }
    function step(time) {
      frame = null;
      const v = view();
      const dt = Math.min(64, Math.max(6, time - previous));
      previous = time;
      const a = damping ? 1 - Math.exp(-dt / damping) : 1;
      const done = a === 1 || (Math.abs(v.k-target.k) < .0001 &&
        Math.max(Math.abs(v.x-target.x),Math.abs(v.y-target.y)) < .15);
      for(const key of ['x','y','k']) v[key] = done ? target[key] : v[key] + (target[key]-v[key])*a;
      if(done) target = null;
      else frame = request(step);
      paint();
    }
    function go(next, ease = 0) {
      target = next;
      damping = reduced() ? 0 : ease;
      if(frame === null) {
        previous = now();
        frame = request(step);
      }
    }
    function flush() {
      if(frame === null) return;
      cancel(frame);
      damping = 0;
      step(now());
    }
    return {
      stop, flush, go,
      get target() { return target; },
      pan(dx,dy,ease=0) {
        const v = target || view();
        go({x:v.x-dx, y:v.y-dy, k:v.k},ease);
      },
      zoomAt(x,y,factor,ease=0) { go(zoom(target || view(), x,y,factor),ease); }
    };
  }
  const api = {create,zoom};
  if(typeof module==='object') module.exports=api;
  else root.CanvasCamera=api;
})(globalThis);
