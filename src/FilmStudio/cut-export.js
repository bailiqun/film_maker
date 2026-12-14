'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const run=require('node:util').promisify(require('node:child_process').execFile);
const {randomUUID}=require('node:crypto');

async function probe(file){
  const {stdout}=await run('ffprobe',['-v','error','-show_streams','-show_format','-of','json',file]);
  const {streams,format}=JSON.parse(stdout);
  const video=streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
  const rotated=video?.side_data_list?.some(s=>Math.abs(s.rotation||0)%180===90);
  return {duration:Number(format.duration),audio:streams.some(s=>s.codec_type==='audio'),
    width:rotated?video?.height:video?.width,height:rotated?video?.width:video?.height};
}
async function exportCut(clips,project,resolve,directory,output={}){
  if(!Array.isArray(clips)||!clips.length)throw Error('时间线上没有片段');
  const parts=[],media=new Map(),items=[];
  let cursor=0;
  for(const c of clips){
    const lane=c.lane??'main',at=c.at??cursor,volume=c.volume??1;
    if(!/^(main|overlay|voice|music|(video|audio|text|grade)-[0-9]{1,3})$/.test(lane))throw Error('无效轨道');
    validate(c);
    let file,still=false,m={duration:Infinity,audio:false};
    if(['video','audio'].includes(type(lane))){
      const src=source(c,project,resolve);file=src.file;still=src.kind==='image';
      if(type(lane)==='video'?!['image','video'].includes(src.kind):!['audio','video'].includes(src.kind))throw Error('轨道类型与素材不匹配');
      if(!media.has(file))media.set(file,await probe(file));
      m=media.get(file);
      if(type(lane)==='audio'&&!m.audio)throw Error('素材没有音轨');
    }
    if(![at,c.start,c.end,volume].every(Number.isFinite)||at<0||c.start<0||c.end<=c.start||(!still&&c.end>m.duration+.1)||volume<0||volume>1)throw Error('片段位置、音量或入出点无效');
    cursor=Math.round((at+length(c))*1000)/1000;
    items.push({...c,lane,at,until:cursor,volume,file,meta:m,still});
  }
  const video=items.filter(c=>c.meta.width && type(c.lane)==='video').sort((a,b)=>Number(b.lane==='main')-Number(a.lane==='main')||a.at-b.at)[0];
  const {fps=30,size=0,ratio='原始'}=output;
  if(![24,25,30,50,60].includes(fps)||![0,720,1080,2160].includes(size)||!['原始','21:9','16:9','4:3','1:1','3:4','9:16'].includes(ratio))throw Error('无效的导出参数');
  const width=video&&!video.still?video.meta.width:1280,height=video&&!video.still?video.meta.height:720;
  const [x,y]=ratio.split(':').map(Number),aspect=x/y||width/height;
  const short=size||Math.min(width,height);
  const w=2*Math.round(short*Math.max(1,aspect)/2),h=2*Math.round(short*Math.max(1,1/aspect)/2);
  // Quantize boundaries once so splitting an edit never accumulates extra video frames.
  const boundaries=[...new Set([0,...items.flatMap(c=>[Math.round(c.at*fps),Math.round(c.until*fps)])])].sort((a,b)=>a-b);
  if(boundaries.length<2)throw Error('成片不足一帧');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'film-cut-'));
  try{
    for(const [i,c] of items.entries())if(type(c.lane)==='text'){
      if(!c.png?.startsWith('data:image/png;base64,'))throw Error('缺少文字图层');
      c.file=path.join(temp,i+'.png');c.still=true;
      await fs.writeFile(c.file,Buffer.from(c.png.split(',')[1],'base64'));
    }
    for(let i=1;i<boundaries.length;i++){
      const from=boundaries[i-1],to=boundaries[i],duration=(to-from)/fps;
      const active=items.filter(c=>Math.round(c.at*fps)<=from && Math.round(c.until*fps)>from);
      if(new Set(active.map(c=>c.lane)).size!==active.length)throw Error('同轨片段重叠');
      const {args,filters}=graph(active,from/fps,duration,w,h,fps);
      const name='part-'+i+'.mkv';
      args.push('-filter_complex',filters.join(';'),'-map','[v]','-map','[a]','-t',String(duration),'-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-c:a','pcm_s16le',path.join(temp,name));
      await run('ffmpeg',args);parts.push("file '"+name+"'");
    }
    await fs.writeFile(path.join(temp,'list.txt'),parts.join('\n'));
    await fs.mkdir(directory,{recursive:true});
    const name='剪辑-'+randomUUID()+'.mp4',target=path.join(directory,name);
    try{await run('ffmpeg',['-v','error','-nostdin','-f','concat','-safe','1','-i',path.join(temp,'list.txt'),'-c:v','copy','-c:a','aac','-movflags','+faststart',target]);}
    catch(e){await fs.rm(target,{force:true});throw e;}
    return name;
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
const {type,layer,length,local,rect}=require('./app/cut-model');
function source(c,project,resolve){
  const node=project.nodes.find(n=>n.id===c.id);
  if(!node||![node.file,...(node.versions||[]).map(v=>v.file)].includes(c.file))throw Error('工程中找不到片段素材');
  return {kind:node.kind,file:resolve(c.file)};
}
async function analyzeCut(c,project,resolve,mode){
  const {file,kind}=source(c,project,resolve);
  const m=await probe(file);
  if(mode==='wave'){
    if(!m.audio||m.duration>3600)return {peaks:[]};
    const {stdout}=await run('ffmpeg',['-v','error','-nostdin','-i',file,'-vn','-ac','1','-ar','4000','-f','s16le','-'],{encoding:'buffer',maxBuffer:32*1024*1024});
    const peaks=[];
    for(let i=0;i<stdout.length;i+=160){
      let peak=0;
      for(let j=i;j<Math.min(i+160,stdout.length);j+=2)peak=Math.max(peak,Math.abs(stdout.readInt16LE(j)));
      peaks.push(Math.min(255,Math.round(peak/128)));
    }
    return {peaks};
  }
  if(mode==='audio')return {audio:m.audio};
  if(![c.start,c.end].every(Number.isFinite)||c.start<0||c.end<=c.start||c.end>m.duration+.1)throw Error('无效分析区间');
  const scenes=mode==='scenes';
  if(scenes?kind!=='video':!m.audio)throw Error(scenes?'请选择视频':'素材没有音轨');
  const args=['-hide_banner','-nostdin','-ss',String(c.start),'-t',String(c.end-c.start),'-i',file];
  args.push(...(scenes?['-an','-vf',"scale=256:-2,select='gt(scene,0.32)',showinfo"]:['-vn','-af','silencedetect=noise=-38dB:d=0.55']));
  const {stderr}=await run('ffmpeg',[...args,'-f','null','-'],{maxBuffer:16*1024*1024});
  const cuts=[...stderr.matchAll(scenes?/pts_time:([\d.]+)/g:/silence_(?:start|end): ([\d.]+)/g)].map(m=>c.start+Number(m[1]));
  return {cuts};
}
function validate(c){
  for(const [key,min,max] of [
    ['x',-2,2],['y',-2,2],['w',.01,3],['h',.01,3],['opacity',0,1],['speed',.25,4],
    ['brightness',0,2],['contrast',0,2],['saturation',0,2],['fadeIn',0,3600],['fadeOut',0,3600],
    ['appear',0,60],['disappear',0,60]
  ])if(c[key]!=null&&(!Number.isFinite(c[key])||c[key]<min||c[key]>max))throw Error('无效片段参数 '+key);
}
function color(c){
  const b=c.brightness??1,k=c.contrast??1,s=c.saturation??1;
  return b===1&&k===1&&s===1?'':',eq=brightness='+((b-1)*.5)+':contrast='+k+':saturation='+s;
}
function graph(active,from,duration,w,h,fps){
  const args=['-v','error','-nostdin','-filter_complex_threads','2'];
  const filters=['color=black:size='+w+'x'+h+':rate='+fps+'[base0]'],inputs=[];
  let depth=0,index=0;
  const draw=c=>{
    const j=index++,offset=Math.max(0,from-c.at),speed=c.speed??1;
    if(c.still)args.push('-loop','1','-framerate',String(fps));
    else args.push('-ss',String(Math.max(0,local(c,from))));
    args.push('-i',c.file);
    if(type(c.lane)!=='audio'&&!c.hidden){
      const r=rect(c,w,h);
      const chain=['setpts=(PTS-STARTPTS)/'+speed,'fps='+fps,'scale='+r.w+':'+r.h+':force_original_aspect_ratio=decrease:force_divisible_by=2','setsar=1'+color(c),'format=rgba','colorchannelmixer=aa='+(c.opacity??1)];
      if(c.appear||c.disappear){
        chain.push('setpts=PTS+'+offset+'/TB');
        if(c.appear)chain.push('fade=in:alpha=1:d='+c.appear);
        if(c.disappear)chain.push('fade=out:alpha=1:st='+Math.max(0,length(c)-c.disappear)+':d='+c.disappear);
        chain.push('setpts=PTS-STARTPTS');
      }
      chain.push('tpad=stop_mode=clone:stop_duration=1');
      filters.push('['+j+':v:0]'+chain.join(',')+'[v'+j+']');
      filters.push('[base'+depth+'][v'+j+']overlay=x='+r.x+'+('+r.w+'-w)/2:y='+r.y+'+('+r.h+'-h)/2[base'+(depth+1)+']');
      depth++;
    }
    if(c.meta.audio&&c.volume>0&&!c.detached){
      const chain=['aresample=48000','aformat=channel_layouts=stereo','asetpts=PTS-STARTPTS'];
      if(speed!==1)chain.push('atempo='+Math.sqrt(speed),'atempo='+Math.sqrt(speed));
      chain.push('volume='+c.volume,'asetpts=PTS+'+offset+'/TB');
      if(c.fadeIn)chain.push('afade=in:d='+c.fadeIn);
      if(c.fadeOut)chain.push('afade=out:st='+Math.max(0,length(c)-c.fadeOut)+':d='+c.fadeOut);
      chain.push('asetpts=PTS-STARTPTS','apad');
      filters.push('['+j+':a:0]'+chain.join(',')+'[a'+j+']');inputs.push('[a'+j+']');
    }
  };
  const ordered=active.slice().sort((a,b)=>layer(a.lane)-layer(b.lane));
  ordered.filter(c=>['video','audio'].includes(type(c.lane))).forEach(draw);
  for(const c of ordered.filter(c=>type(c.lane)==='grade'&&!c.hidden)){
    filters.push('[base'+depth+']null'+color(c)+'[base'+(depth+1)+']');depth++;
  }
  ordered.filter(c=>type(c.lane)==='text').forEach(draw);
  filters.push('[base'+depth+']trim=duration='+duration+'[v]');
  filters.push(inputs.length?inputs.join('')+'amix=inputs='+inputs.length+':normalize=0[a]':'anullsrc=r=48000:cl=stereo[a]');
  return {args,filters};
}
module.exports={exportCut,analyzeCut};
