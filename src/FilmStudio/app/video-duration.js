'use strict';
const VideoDuration=(()=>{
  // Only group totals and a timeline starting at zero describe a whole request.
  function seconds(prompt=''){
    const total=prompt.match(/(?:^|[【\s｜|，])(?:整组时长|总时长|视频时长)\s*[:：】]?\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i);
    const declared=total?Math.ceil(Number(total[1])):undefined;
    const ranges=[...prompt.matchAll(/^[ \t#*|【\[（(]*(?:(?:第?镜头|镜|Shot)\s*[\d一二三四五六七八九十]*|[^】\n]{1,30}】)?[ \t】｜|:：【\[（(]*第?(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*(?:到|至|[-–—~～])\s*第?(\d+(?:\.\d+)?)\s*(?:秒|s\b)/gim)];
    if(!ranges.length || +ranges[0][1]!==0)return declared;
    // A timed opening followed by untimed shots cannot set the group's end.
    const heads=prompt.match(/^[ \t#*|【]*(?:镜头|Shot)\s*[\d一二三四五六七八九十]+/gim);
    if(heads && heads.length>ranges.length)return declared;
    let end=0;
    for(const [,a,b] of ranges){
      if(+a<end || +b<=+a)return declared;
      end=+b;
    }
    return Math.max(declared||0,Math.ceil(end));
  }
  function sync(gen,requested){
    const duration=seconds(gen.prompt)??requested;
    if(duration!==undefined)gen.params={...gen.params,duration:Math.max(4,duration)};
    return gen;
  }
  function check(gen){
    const max=String(gen.model||gen.params?.model||'').toLowerCase()==='seedance-2.5'?30:15;
    const duration=gen.params?.duration;
    if(duration!=null && duration!==-1 && (!Number.isInteger(duration)||duration<4||duration>max))
      throw Error('当前模型支持 4–'+max+' 秒，分镜要求 '+duration+' 秒。请调整时长或按自然切点拆组。');
  }
  function merge(previous,patch){
    const gen={...previous,...patch};
    if(patch.params)gen.params={...previous?.params,...patch.params};
    if(patch.prompt){
      sync(gen);
      if(previous?.prompt && previous.prompt!==patch.prompt && patch.params?.duration==null && seconds(patch.prompt)==null)
        throw Error('修改视频提示词时请按新版整组分镜重新计时，同时传 gen.params.duration（整数秒），其余参数自动保留。');
    }
    check(gen);
    return gen;
  }
  return {seconds,sync,check,merge};
})();
if(typeof module!=='undefined')module.exports=VideoDuration;
