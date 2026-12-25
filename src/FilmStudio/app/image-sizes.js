'use strict';
const ImageSizes = (() => {
  const ratios = ['16:9','9:16','1:1','4:3','3:4'];
  const outputs = {
    '720p':['1280x720','720x1280','720x720','960x720','720x960'],
    '1080p':['1920x1080','1080x1920','1080x1080','1440x1080','1080x1440']
  };
  function tiers(gen){
    const model=String(gen.model||gen.params?.model||'seedream-5.0-pro').toLowerCase();
    const volc=gen.params?.provider==='volcengine';
    switch(model){
      case 'seedream-5.5': return ['1K','1.5K','2K'];
      case 'seedream-4.0': return volc?['1K','2K','4K']:['2K','4K'];
      case 'seedream-5.0-pro': if(volc) return ['1K','2K'];
      case 'seedream-5.0-lite': return ['2K','3K','4K'];
      default: return [];
    }
  }
  function current(p){
    return Object.keys(outputs).find(k=>outputs[k].includes(p.output_size)) || p.size;
  }
  function params(p,ratio,key){
    const next={...p,aspect_ratio:ratio,size:key};
    delete next.ratio;
    delete next.output_size;
    if(Object.hasOwn(outputs,key)){
      next.size='2K';
      next.output_size=outputs[key][ratios.indexOf(ratio)];
    }
    return next;
  }
  return {ratios,outputs,tiers,current,params};
})();
if(typeof module!=='undefined') module.exports=ImageSizes;
