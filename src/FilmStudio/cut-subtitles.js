'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
const {source,probe,validate}=require('./cut-export');
const {length,end}=require('./app/cut-model');

function captions(utterances,duration){
  const rows=[];
  for(const {text,start_time,end_time} of utterances){
    if(!text?.trim()||!Number.isFinite(start_time)||!Number.isFinite(end_time))continue;
    const at=Math.max(0,start_time/1000,rows.at(-1)?.until||0),stop=Math.min(duration,end_time/1000);
    if(stop-at<.05)continue;
    // The service supplies sentence boundaries. Only subdivide long sentences.
    const parts=[];
    let line='';
    for(const token of text.trim().match(/[A-Za-z0-9']+|./gu)||[]){
      if(line.trim()&&(line.length+token.length>20||line.length>=8&&/[，。！？,;；]$/.test(line))){
        parts.push(line.trim());line='';
      }
      line+=token;
    }
    if(line.trim())parts.push(line.trim());
    const size=parts.join('').length;
    let cursor=at;
    for(const title of parts){
      const until=cursor+(stop-at)*title.length/size;
      rows.push({at:cursor,until,title});cursor=until;
    }
  }
  return rows;
}
async function recognize(call,bytes,hotwords,signal){
  let result;
  try{
    result=await call('asr',{audio:'data:audio/wav;base64,'+bytes.toString('base64'),hotwords},signal);
  }catch(e){
    if(signal?.aborted)throw e;
    throw Error('无法连接 Movie MCP 语音识别服务，请检查 mcpUrl 和服务状态');
  }
  const raw=result?.content?.find(c=>c.type==='text')?.text||'';
  if(result?.isError){
    if(/45000030|resource not granted/.test(raw))throw Error('豆包语音未授权，请开通录音文件识别极速版（volc.bigasr.auc_turbo）或更换语音密钥');
    if(/beiyan|北研|MOVIE_MCP_ASR_PROVIDER=volcengine/.test(raw))throw Error('请设置 MOVIE_MCP_ASR_PROVIDER=volcengine 并重启 Movie MCP');
    if(/API_KEY|401|403/.test(raw))throw Error('请检查 Movie MCP 的 VOLC_SPEECH_API_KEY 和语音识别权限');
    throw Error('豆包语音识别失败，请检查 Movie MCP 服务日志');
  }
  const data=JSON.parse(raw);
  if(!Array.isArray(data.utterances)||(!data.utterances.length&&data.text?.trim()))throw Error('语音服务未返回分句时间码');
  return data.utterances;
}
async function transcribe(clips,project,resolve,call,signal,terms=''){
  if(!Array.isArray(clips)||typeof terms!=='string'||terms.length>500)throw Error('字幕参数无效');
  const hotwords=[...new Set(terms.split(/[，,、\s]+/).filter(Boolean))].slice(0,100);
  const args=['-v','error','-nostdin'],filters=[],mix=[],media=new Map();
  let duration=0;
  for(const c of clips){
    if(!c.volume||c.detached||c.still||!/^(main|overlay|voice|(video|audio)-\d+)$/.test(c.lane))continue;
    validate(c);
    if(![c.at,c.start,c.end,c.volume].every(Number.isFinite)||c.at<0||c.start<0||c.end<=c.start||c.volume<0||c.volume>1||end(c)>86400)throw Error('片段时间或音量无效');
    const {file}=source(c,project,resolve);
    if(!media.has(file))media.set(file,await probe(file));
    const m=media.get(file);
    if(!m.audio)continue;
    const i=mix.length,rate=Math.sqrt(c.speed??1);
    args.push('-ss',String(c.start),'-t',String(c.end-c.start),'-i',file);
    const chain=['aresample=16000','aformat=channel_layouts=mono','asetpts=PTS-STARTPTS'];
    if(rate!==1)chain.push('atempo='+rate,'atempo='+rate);
    if(c.fadeIn)chain.push('afade=in:d='+c.fadeIn);
    if(c.fadeOut)chain.push('afade=out:st='+Math.max(0,length(c)-c.fadeOut)+':d='+c.fadeOut);
    chain.push('volume='+c.volume,'atrim=duration='+length(c),'adelay='+Math.round(c.at*1000));
    filters.push('['+i+':a:0]'+chain.join(',')+'[a'+i+']');
    mix.push('[a'+i+']');duration=Math.max(duration,end(c));
  }
  if(!mix.length)throw Error('没有可识别的音频，请检查原声和对白轨是否静音');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'film-subtitles-'));
  try{
    filters.push(mix.join('')+'amix=inputs='+mix.length+':normalize=0[out]');
    // Bound each MCP body and recover offsets from actual PCM sample counts.
    await run('ffmpeg',[...args,'-filter_complex',filters.join(';'),'-map','[out]','-ar','16000',
      '-c:a','pcm_s16le','-f','segment','-segment_time','480','-reset_timestamps','1',path.join(dir,'%05d.wav')],{signal});
    const entries=[];
    let offset=0;
    for(const file of (await fs.readdir(dir)).sort()){
      signal?.throwIfAborted();
      const wav=await fs.readFile(path.join(dir,file));
      const seconds=(wav.length-wav.indexOf('data')-8)/32000;
      const utterances=await recognize(call,wav,hotwords,signal);
      for(const row of captions(utterances,Math.min(seconds,duration-offset)))
        entries.push({...row,at:row.at+offset,until:row.until+offset});
      offset+=seconds;
    }
    return entries;
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
async function correct(entries,chat,script,terms){
  const titles=[];
  for(let i=0;i<entries.length;i+=60){
    const subtitles=entries.slice(i,i+60).map(row=>row.title);
    const reply=await chat(JSON.stringify({script,terms,subtitles}));
    const lines=JSON.parse(reply.trim().replace(/^```(?:json)?|```$/g,''));
    if(!Array.isArray(lines)||lines.length!==subtitles.length||
       lines.some((line,j)=>typeof line!=='string'||!line.trim()||line.length>subtitles[j].length+8))
      throw Error('字幕校对结果无效');
    titles.push(...lines);
  }
  entries.forEach((row,i)=>row.title=titles[i].trim());
}
module.exports={transcribe,captions,recognize,correct};
