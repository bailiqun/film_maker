// Keep native media controls. Only adjust the paused position of standalone previews.
(function(){
  function install(root){
    const held=new WeakMap();
    const sample=root.createElement('canvas');
    sample.width=32;sample.height=18;
    const ctx=sample.getContext('2d',{willReadFrequently:true});
    function hasPicture(video){
      if(!ctx||video.readyState<2||!video.videoWidth)return false;
      try{
        ctx.clearRect(0,0,32,18);
        ctx.drawImage(video,0,0,32,18);
        const pixels=ctx.getImageData(0,0,32,18).data;
        // Keep dark scenes. Only skip frames that are uniformly near black.
        for(let i=0;i<pixels.length;i+=4)
          if(pixels[i]>12||pixels[i+1]>12||pixels[i+2]>12)return true;
        return false;
      }catch{return true;}
    }
    function listen(name,fn){
      root.addEventListener(name,e=>{
        const video=e.target;
        if(video.matches?.('.preview video[controls], #refPreview video[controls]'))fn(video);
      },true);
    }
    listen('ended',video=>{
      if(!video.ended||!Number.isFinite(video.duration)||video.duration<=0)return;
      const state={src:video.currentSrc,at:Math.max(0,video.duration-.001),attempt:0};
      held.set(video,state);
      // Force a decoded frame even on WebKit, which may clear the surface at EOF.
      video.currentTime=state.at;
    });
    listen('seeked',video=>{
      const state=held.get(video);
      if(!state)return;
      if(video.currentSrc!==state.src||Math.abs(video.currentTime-state.at)>.004||!video.paused){
        held.delete(video);return;
      }
      if(state.done||hasPicture(video)||state.at<=0||state.attempt>=30){
        state.done=true;return;
      }
      // Back up in sub-frame steps across short black encoder tails only.
      state.at=Math.max(0,video.duration-.001-(++state.attempt)/60);
      video.currentTime=state.at;
    });
    listen('play',video=>{
      const state=held.get(video);
      held.delete(video);
      if(state&&video.currentSrc===state.src&&Math.abs(video.currentTime-state.at)<.01)video.currentTime=0;
    });
    listen('emptied',video=>held.delete(video));
  }
  if(typeof module==='object'&&module.exports)module.exports=install;
  else install(document);
})();
