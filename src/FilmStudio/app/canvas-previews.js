// Keep asset I/O and swaps off the camera's animation path.
(function(root){
  'use strict';

  function height(width, compact, source) {
    if (compact) return 120;
    const p=source.gen?.params || {};
    const video=source.kind==='video';
    const size=/^(\d+(?:\.\d+)?)[x:](\d+(?:\.\d+)?)$/.exec(p.ratio || p.size || '');
    const ratio=size && +size[1]>0 && +size[2]>0 ? +size[1]/+size[2] : video ? 16/9 : 1;
    return Math.max(1, Math.min(video ? 228 : 200, Math.round(width/ratio)));
  }

  // Decode once per asset. A blob URL also lets a card and dozens of tiny
  // reference chips share the bytes without revalidating the HTTP URL.
  async function decode(url, signal) {
    const src=/\.svg(?:\?|$)/i.test(url) ? url : url.replace(/^\/files\//,'/thumbs/');
    let response=await fetch(src,{signal});
    if (!response.ok && src!==url && /\.(png|jpe?g|gif|webp)(?:\?|$)/i.test(url)) {
      response=await fetch(url,{signal});
    }
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw Error('Preview unavailable');
    const blob=URL.createObjectURL(await response.blob());
    try {
      const image=new Image();
      image.decoding='async';
      image.draggable=false;
      image.alt='';
      image.src=blob;
      await image.decode();
      return {image,dispose:()=>URL.revokeObjectURL(blob)};
    } catch (error) {
      URL.revokeObjectURL(blob);
      throw error;
    }
  }

  function create({world,nodes,view,busy,viewport=()=>[innerWidth,innerHeight],
                   load=decode,request=cb=>requestAnimationFrame(cb)}) {
    const assets=new Map();
    let queued=false,dirty=false,active=0,work=[];
    let hoverTimer, player, hovered;

    function release(entry) {
      entry.controller?.abort();
      entry.decoded?.dispose();
      assets.delete(entry.url);
    }
    function stopVideo(card) {
      if (card && hovered!==card) return;
      clearTimeout(hoverTimer);
      hovered=null;
      if (!player) return;
      player.pause();
      player.remove();
      player.removeAttribute('src');
      player.load();
      player=null;
    }
    function hover(card,url) {
      stopVideo();
      if (busy()) return;
      hovered=card;
      hoverTimer=setTimeout(()=>{
        const slot=card.querySelector('.card-preview');
        if (!slot || !slot.isConnected || busy() || !card.matches(':hover')) return;
        const video=player=slot.ownerDocument.createElement('video');
        video.muted=true;
        video.loop=video.playsInline=true;
        video.onplaying=()=>{
          if (video===player && !busy() && slot.isConnected) video.style.opacity='1';
        };
        slot.append(video);
        video.src=url;
        video.play().catch(()=>{ if(player===video) stopVideo(); });
      },160);
    }
    function reset() {
      stopVideo();
      for(const entry of assets.values()) release(entry);
      work=[];
    }

    // Recompute priorities only on idle, after the final camera position is known.
    // Use project coordinates rather than forcing layout via getBoundingClientRect.
    function collect() {
      if (hovered && !hovered.isConnected) stopVideo();
      const [w,h]=viewport(),{x,y,k}=view();
      const byId=new Map(nodes().map(n=>['n_'+n.id,n]));
      const live=new Set();
      work=[];
      for (const slot of world.querySelectorAll('[data-preview]')) {
        const url=slot.dataset.preview;
        live.add(url);
        if(slot.classList.contains('ready') || slot.classList.contains('unavailable')) continue;
        const n=byId.get(slot.closest('.node').id);
        if(!n) continue;
        const left=x+n.x*k,top=y+n.y*k,right=left+(n.w||320)*k,bottom=top+Math.max(420,n.h||0)*k;
        const outside=Math.max(-right,left-w,-bottom,top-h,0);
        if(outside>160) continue;
        const distance=Math.hypot(((left+right)/2-w/2)/w,((top+bottom)/2-h/2)/h);
        const priority=(outside ? 4 : 0)+(slot.classList.contains('card-preview') ? 0 : 2)+distance;
        work.push({slot,url,priority});
      }
      for(const entry of assets.values()) if(!live.has(entry.url)) release(entry);
      work.sort((a,b)=>a.priority-b.priority);
    }
    function schedule() {
      if (queued || busy()) return;
      queued=true;
      request(pump);
    }
    function refresh() {
      dirty=true;
      schedule();
    }
    async function start(url) {
      const entry={url,controller:new AbortController()};
      assets.set(url,entry);
      active++;
      try {
        const decoded=await load(url,entry.controller.signal);
        if (assets.get(url)!==entry) decoded.dispose();
        else entry.decoded=decoded;
      } catch {
        entry.failed=true;
      } finally {
        entry.controller=null;
        active--;
        schedule();
      }
    }
    function pump() {
      queued=false;
      if (busy()) return;
      if (dirty) { dirty=false; collect(); }
      let changes=0,more=false;
      work=work.filter(({slot,url})=>{
        if(!slot.isConnected || slot.dataset.preview!==url) return false;
        const entry=assets.get(url);
        if (!entry) {
          if (active<3) start(url);
          return true;
        }
        if (entry.controller) return true;
        if (changes>=6) { more=true; return true; }
        changes++;
        if (entry.failed) {
          slot.classList.add('unavailable');
          slot.title='预览暂不可用，可打开详情查看原素材';
        } else {
          const image=entry.decoded.image.cloneNode();
          if (slot.classList.contains('inline-preview')) image.className='prompt-image';
          // A hover can start playback while the poster is still decoding.
          // Leave the playing element connected as the image arrives below it.
          if (player && player.parentNode===slot) {
            slot.querySelector('svg')?.remove();
            slot.insertBefore(image,player);
          } else slot.replaceChildren(image);
          slot.classList.add('ready');
        }
        return false;
      });
      if (more) schedule();
    }
    return {refresh,reset,hover,stopVideo};
  }

  const api={height,create};
  if (typeof module==='object') module.exports=api;
  else root.CanvasPreviews=api;
})(globalThis);
