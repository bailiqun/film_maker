'use strict';
// One isolated WebGL page per export. Only binary RGBA frames cross the
// loopback boundary. No project paths, user profile or CDP access.
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');


async function browserLoop(){
  const call=async (url,body)=>{
    const r=await fetch(url,body?{method:'POST',body}:{});
    if(!r.ok)throw Error('转场通信失败 '+r.status);
    return r;
  };
  try{
    const draw=CutGPU.create(document.createElement('canvas'));
    for(;;){
      const {preset,n,w,h}=await (await call('next')).json();
      const output=new Uint8Array(w*h*4);
      for(let i=0;i<n;i++){
        const pair=new Uint8Array(await (await call('frame')).arrayBuffer());
        draw(preset,i/n,pair.subarray(0,output.length),pair.subarray(output.length),w,h,output);
        await call('result',output);
      }
      await call('done');
    }
  }catch(e){await call('error',String(e));}
}

function executable(){
  const file=[process.env.FILMSTUDIO_CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&fs.existsSync(p));
  if(!file)throw Error('导出 GPU 转场需要 Chrome 或 Chromium，请安装或设置 FILMSTUDIO_CHROME');
  return file;
}
async function createWorker(temp){
  const chrome=executable(),prefix='/'+randomUUID()+'/';
  const engine=fs.readFileSync(path.join(__dirname,'app/cut-gpu.js'),'utf8');
  let next,job,failure,closing=false;
  function fail(e){
    if(closing)return;
    failure??=e;job?.reject(failure);
  }
  function dispatch(){
    if(!next||!job||job.sent)return;
    job.sent=true;next.end(JSON.stringify(job.spec));next=null;
  }
  const server=http.createServer(async(req,res)=>{
    try{
      res.setHeader('Cache-Control','no-store');
      if(!req.url.startsWith(prefix)||req.headers.host!==server.host){res.writeHead(404);return res.end();}
      switch(req.url.slice(prefix.length)){
        case '':
          res.setHeader('Content-Type','text/html; charset=utf-8');
          return res.end('<!doctype html><script>'+engine+'\n;('+browserLoop+')()</script>');
        case 'next': next=res;dispatch();return;
        case 'frame':{
          const frame=await job.frames.next();
          if(frame.done)throw Error('转场源帧不足');
          res.setHeader('Content-Type','application/octet-stream');
          return res.end(frame.value);
        }
        case 'result':
          if(Number(req.headers['content-length'])!==job.bytes)throw Error('转场帧尺寸错误');
          for await(const chunk of req){
            if(!job.encoder.stdin.write(chunk))await once(job.encoder.stdin,'drain');
          }
          job.count++;job.timer.refresh();return res.end();
        case 'done':
          if(job.count!==job.spec.n)throw Error('转场输出帧数错误');
          job.encoder.stdin.end();job.resolve();return res.end();
        case 'error':{
          let message='';for await(const chunk of req)message+=chunk;
          throw Error('GPU 转场渲染失败 '+message);
        }
        default:res.writeHead(404);res.end();
      }
    }catch(e){fail(e);res.destroy();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  server.host='127.0.0.1:'+server.address().port;
  const browser=spawn(chrome,['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
    '--user-data-dir='+path.join(temp,'chrome'),'http://'+server.host+prefix],{stdio:'ignore'});
  browser.on('error',fail);
  browser.on('exit',()=>fail(Error('Chrome 转场渲染进程意外退出')));
  async function render(spec,args,target){
    if(failure)throw failure;
    const {n,w,h,fps}=spec,bytes=w*h*4;
    const decoder=spawn('ffmpeg',args,{stdio:['ignore','pipe','pipe']});
    const encoder=spawn('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','rgba','-s',w+'x'+h,'-r',String(fps),'-i','pipe:0',
      '-c:v','ffv1','-pix_fmt','bgra',target],{stdio:['pipe','ignore','pipe']});
    encoder.stdin.on('error',fail);
    async function* frames(){
      let offset=0,pair=Buffer.allocUnsafe(bytes*2);
      for await(const chunk of decoder.stdout){
        let start=0;
        while(start<chunk.length){
          const len=chunk.copy(pair,offset,start);
          start+=len;offset+=len;
          if(offset===pair.length){yield pair;offset=0;pair=Buffer.allocUnsafe(bytes*2);}
        }
      }
    }
    const completed=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(Error('GPU 转场渲染超时')),45000);
      job={spec,resolve,reject,timer,encoder,bytes,frames:frames(),count:0};
      dispatch();
    });
    function check(child){
      let log='';child.stderr.on('data',data=>log+=data);
      return once(child,'close').then(([code])=>{if(code!==0)throw Error(log||'转场编解码失败');});
    }
    try{await Promise.all([completed,check(decoder),check(encoder)]);}
    finally{
      clearTimeout(job.timer);job=null;
      for(const child of [decoder,encoder])if(child.exitCode===null)child.kill('SIGKILL');
    }
  }
  async function close(){
    closing=true;server.close();server.closeAllConnections();
    if(browser.pid&&browser.exitCode===null&&!browser.signalCode){
      const stopped=once(browser,'exit');browser.kill();await stopped;
    }
  }
  return {render,close};
}
module.exports={createWorker};
