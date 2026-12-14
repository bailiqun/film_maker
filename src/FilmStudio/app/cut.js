(()=>{
  const dialog=$('#cutEditor'),track=$('#cutTrack'),screen=$('#cutScreen'),msg=$('#cutMessage');
  const {type,layer,length,end,local,fade,rect}=CutModel;
  const videoLane=l=>type(l)==='video';
  const stage=$('#cutStage'),picture=$('#cutPicture'),tools=$('#cutTools'),menu=$('#cutMenu');
  let tool='',tab='视频',clipboard=null,W=1280,H=720,activeLane='main';
  const labels={video:'视频',audio:'音频',text:'文字',grade:'调色'};
  const names=()=>Object.fromEntries(CutModel.lanes(model).map(l=>[l,
    ({main:'主视频',overlay:'叠加视频',voice:'对白',music:'音乐'})[l]||labels[type(l)]+' '+l.split('-')[1]]));
  let zOrder=new Map();
  const z=lane=>zOrder.get(lane)??layer(lane);
  const locked=l=>!!model.locks?.[l];
  function nextLane(kind){
    let i=kind==='video'?2:1;
    while(names()[kind+'-'+i])i++;
    return kind+'-'+i;
  }
  function addLane(kind,anchor,below=false){
    const restoreMain=kind==='video'&&!anchor&&!names().main;
    const lane=restoreMain?'main':nextLane(kind);
    change(()=>{
      if(restoreMain){anchor=model.lanes.filter(videoLane).at(-1);below=true;}
      CutModel.insertRow(model.lanes,lane,anchor,below);
      activeLane=lane;selected='';
    });
    reveal(lane);
  }
  function removeLane(lane){
    if(locked(lane)||!names()[lane])return;
    const count=clips().filter(c=>c.lane===lane).length;
    const snapshot=model;
    const remove=()=>{
      if(model!==snapshot||locked(lane)||clips().filter(c=>c.lane===lane).length!==count)return;
      change(()=>{
        CutModel.deleteRow(model,lane);
        if(!current())selected='';
        activeLane=model.lanes[0]||'main';
      });
      msg.textContent='轨道已删除，可撤销';
    };
    if(!count)return remove();
    menu.replaceChildren();menu.hidden=false;
    const prompt=document.createElement('p');
    prompt.textContent='删除「'+names()[lane]+'」及其中的 '+count+' 个片段？工程素材会保留。';
    menu.append(prompt);
    button(menu,'取消',()=>{}).focus({preventScroll:true});
    button(menu,'确认删除轨道',remove).className='cut-danger';
  }
  function laneMenu(lane){
    const heading=document.createElement('small');
    heading.textContent=names()[lane]||'轨道';menu.append(heading);
    if(lane){
      const kind=type(lane);
      button(menu,'在上方新增'+labels[kind]+'轨',()=>addLane(kind,lane));
      if(lane!=='main')button(menu,'在下方新增'+labels[kind]+'轨',()=>addLane(kind,lane,true));
      button(menu,'删除轨道',()=>removeLane(lane),locked(lane)).className='cut-danger';
    }
    if(lane&&videoLane(lane)&&!names().main)button(menu,'新增主视频轨',()=>addLane('video'));
    for(const [kind,label] of Object.entries(labels)){
      if(!lane||type(lane)!==kind)button(menu,'新增'+label+'轨',()=>addLane(kind));
    }
  }
  function reveal(lane){
    const row=track.querySelector('[data-lane="'+lane+'"]'),view=$('#cutScroll');
    if(!row)return;
    if(row.offsetTop<view.scrollTop+32)view.scrollTop=row.offsetTop-32;
    if(row.offsetTop+row.offsetHeight>view.scrollTop+view.clientHeight)view.scrollTop=row.offsetTop+row.offsetHeight-view.clientHeight;
    const x=80+time*px();
    if(x<view.scrollLeft+80||x>view.scrollLeft+view.clientWidth-20)view.scrollLeft=x-120;
  }
  function button(parent,label,action,disabled=false){
    const b=document.createElement('button');b.textContent=label;b.disabled=disabled;
    b.onclick=()=>{menu.hidden=true;action();};parent.append(b);return b;
  }
  function heading(text){
    const h=document.createElement('h3');h.textContent=text;tools.append(h);
  }
  function patch(c,values){
    if(!c||locked(c.lane))return;
    const next={...c,...values};
    if(!fits(next)){msg.textContent='同轨片段重叠，请先移动后面的片段。';renderTools();return;}
    change(()=>{
      Object.assign(c,values);
      if('at' in values||'speed' in values||'end' in values)time=Math.max(c.at,Math.min(time,end(c)-1/fps()));
    });
  }
  function field(c,label,key,initial,min,max,scale=1,step=.01){
    const row=document.createElement('label'),input=document.createElement('input');
    input.type='number';input.min=min;input.max=max;input.step=step;
    input.value=(step===1?Math.round:round)((c[key]??initial)*scale);
    input.onchange=()=>{if(input.value==='')return renderTools();
      patch(c,{[key]:Math.max(min,Math.min(max,+input.value))/scale});};
    row.append(label,input);tools.append(row);
  }
  function colorFields(c){
    field(c,'亮度 %','brightness',1,0,200,100,1);
    field(c,'对比度 %','contrast',1,0,200,100,1);
    field(c,'饱和度 %','saturation',1,0,200,100,1);
    button(tools,'重置色彩',()=>patch(c,{brightness:1,contrast:1,saturation:1}));
  }
  function inspector(){
    const c=current();
    if(!c)return heading('选择时间线上的片段');
    heading(c.title);
    const k=type(c.lane);
    if(locked(c.lane))return heading('轨道已锁定');
    const tabs=k==='audio'?['音频','变速']:k==='grade'?['色彩']:k==='text'?['文本']:c.still?['视频','色彩']:['视频','音频','色彩','变速'];
    if(!tabs.includes(tab))tab=tabs[0];
    const bar=document.createElement('div');bar.className='cut-tabs';tools.append(bar);
    for(const name of tabs)button(bar,name,()=>{tab=name;renderTools();}).setAttribute('aria-pressed',name===tab);
    if(tab==='视频'||tab==='文本'){
      if(tab==='文本'){
        const input=document.createElement('textarea');input.value=c.title;input.maxLength=500;
        input.onchange=()=>patch(c,{title:input.value.trim()||c.title});tools.append(input);
        field(c,'字号','font',.06,8,H,H,1);
        const color=document.createElement('input');color.type='color';color.value=c.color||'#ffffff';
        color.onchange=()=>patch(c,{color:color.value});tools.append(color);
      }
      field(c,'位置 X','x',0,-2*W,2*W,W,1);field(c,'位置 Y','y',0,-2*H,2*H,H,1);
      if(k==='video'){
        field(c,'宽度 W','w',1,Math.ceil(W*.01),3*W,W,1);field(c,'高度 H','h',1,Math.ceil(H*.01),3*H,H,1);
      }
      field(c,'透明度 %','opacity',1,0,100,100,1);
      button(tools,'恢复位置和大小',()=>patch(c,{x:0,y:0,w:1,h:1,opacity:1}));
    }
    if(tab==='音频'){
      if(c.detached)return heading('原声已分离，请在音频轨编辑');
      field(c,'音量 %','volume',1,0,100,100,1);
      field(c,'淡入（秒）','fadeIn',0,0,length(c));
      field(c,'淡出（秒）','fadeOut',0,0,length(c));
      if(k==='video')button(tools,'声音分离',()=>analyze('audio'));
    }
    if(tab==='变速'){
      field(c,'变速倍数','speed',1,.25,4);
      heading('时长  '+clock(length(c)));
    }
    if(tab==='色彩')colorFields(c);
    field(c,'开始时间（秒）','at',0,0,86400);
    if(c.still||k==='text'||k==='grade')field(c,'结束点（素材秒）','end',3,c.start+1/fps(),86400);
  }
  function addGenerated(kind,title,props={}){
    const c={uid:crypto.randomUUID(),lane:nextLane(kind),title,start:0,end:3,at:round(time),volume:1,...props};
    const compatible=Object.keys(names()).find(l=>type(l)===kind&&!locked(l)&&fits({...c,lane:l}));
    if(compatible)c.lane=compatible;
    change(()=>{clips().push(c);selected=c.uid;activeLane=c.lane;time=c.at;});
    openInspector();reveal(c.lane);
  }
  function renderTools(){
    tools.replaceChildren();
    if(tool==='属性')return inspector();
    if(!tool)return;
    heading(tool);
    const c=current();
    if(tool==='文本'||tool==='字幕'){
      const input=document.createElement('textarea');input.maxLength=500;input.placeholder='输入'+tool;tools.append(input);
      button(tools,'添加到播放头',()=>addGenerated('text',input.value.trim()||tool,{font:tool==='字幕'?.052:.09,baseline:tool==='字幕'?.88:.5}));
      if(tool==='字幕'){
        const file=document.createElement('input');file.type='file';file.accept='.srt';
        file.onchange=async()=>{
          const ticket=epoch,data=await file.files[0].text();if(ticket!==epoch)return;
          const seconds=t=>t.split(':').reduce((a,b)=>a*60+Number(b.replace(',','.')),0);
          const lane=nextLane('text'),entries=[];
          for(const chunk of data.trim().split(/\r?\n\s*\r?\n/)){
            const match=chunk.match(/(\d+:\d+:\d+[,\.]\d+)\s*-->\s*(\d+:\d+:\d+[,\.]\d+).*\r?\n([\s\S]+)/);
            if(!match)continue;
            const at=seconds(match[1]),duration=seconds(match[2])-at;
            if(duration<=0||at<(entries.length?end(entries.at(-1))-.001:0)){msg.textContent='字幕时间无效或重叠';return;}
            entries.push({uid:crypto.randomUUID(),lane,at,start:0,end:duration,volume:1,title:match[3].trim(),baseline:.88,font:.052});
          }
          if(!entries.length){msg.textContent='未识别到 SRT 字幕';return;}
          change(()=>{clips().push(...entries);selected=entries[0].uid;time=entries[0].at;});reveal(lane);
        };
        heading('导入 SRT 字幕');tools.append(file);
      }
    }
    if(tool==='调色'){
      for(const [name,brightness,contrast,saturation] of [['黑白',1,1,0],['鲜明',1,1.15,1.35],['柔和',1.08,.9,.8],['自定义',1,1,1]]){
        button(tools,name,()=>addGenerated('grade',name,{at:c?.at??time,end:c?length(c):3,brightness,contrast,saturation}));
      }
      heading('调色轨作用于下方视频，时长跟随所选片段');
    }
    if(tool==='转场'){
      if(!c||!videoLane(c.lane)||locked(c.lane))return heading('请选择未锁定的视频或图片');
      heading(c.title);
      field(c,'淡入（秒）','appear',0,0,Math.min(60,length(c)));
      field(c,'淡出（秒）','disappear',0,0,Math.min(60,length(c)));
      const next=clips().find(x=>x.lane===c.lane&&Math.abs(x.at-end(c))<.002);
      button(tools,'与下一个片段淡出淡入',()=>change(()=>{c.disappear=next.appear=Math.min(.5,length(c)/2,length(next)/2);}),!next);
      button(tools,'清除本片段淡化',()=>patch(c,{appear:0,disappear:0}));
    }
  }
  function openInspector(){
    tool='属性';panel($('#cutInspect'));
  }
  function paste(lane=activeLane,at=time){
    if(!names()[lane]||!clipboard||locked(lane)||type(lane)!==type(clipboard.lane)){msg.textContent='请选择未锁定的同类轨道';return;}
    const c={...clipboard,lane,uid:crypto.randomUUID(),at:round(at)};
    if(!fits(c)){msg.textContent='粘贴位置已被占用';return;}
    change(()=>{clips().push(c);selected=c.uid;time=c.at;activeLane=lane;});openInspector();
  }
  function copy(c,cut=false){
    clipboard=structuredClone(c);activeLane=c.lane;
    if(cut)edit('remove');else msg.textContent='已复制，选择空位粘贴';
  }
  function context(e,c,lane,at){
    e.preventDefault();e.stopPropagation();pause();activeLane=lane||activeLane;
    menu.replaceChildren();menu.hidden=false;
    const blocked=locked(lane);
    if(c){
      selected=c.uid;draw();openInspector();
      button(menu,'复制',()=>copy(c));button(menu,'剪切',()=>copy(c,true),blocked);
      button(menu,'删除',()=>edit('remove'),blocked);
      if(videoLane(lane)&&!c.still){
        button(menu,'声音分离',()=>analyze('audio'),blocked||c.detached);
        button(menu,'智能镜头分割',()=>analyze('scenes'),blocked);
        button(menu,'静音粗剪',()=>analyze('silence'),blocked);
      }
      button(menu,'复制到新轨道',()=>{
        const duplicate={...c,uid:crypto.randomUUID(),lane:nextLane(type(lane))};
        change(()=>{clips().push(duplicate);selected=duplicate.uid;});reveal(duplicate.lane);
      });
    }else if(lane){
      button(menu,'粘贴',()=>paste(lane,at),blocked||!clipboard||type(clipboard.lane)!==type(lane));
    }
    laneMenu(lane);
    menu.style.left=Math.min(e.clientX,innerWidth-menu.offsetWidth-8)+'px';
    menu.style.top=Math.min(e.clientY,innerHeight-menu.offsetHeight-8)+'px';
  }
  $('#cutScroll').oncontextmenu=e=>context(e,null,null,time);
  dialog.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))menu.hidden=true;});
  dialog.addEventListener('cancel',e=>{if(!menu.hidden){e.preventDefault();menu.hidden=true;}});
  async function analyze(mode){
    const c=current();if(!c||locked(c.lane)||!videoLane(c.lane)||c.still)return;
    const before=JSON.stringify(model),ticket=epoch;pause();msg.textContent='正在分析所选片段…';
    try{
      const result=await api('/api/projects/'+encodeURIComponent(S.pid)+'/analyze-cut',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clip:c,mode})});
      if(ticket!==epoch||before!==JSON.stringify(model)||current()!==c){if(dialog.open)msg.textContent='时间线或选择已变化，分析结果未应用';return;}
      if(mode==='audio'){
        if(!result.audio||c.detached){msg.textContent='没有可分离的原声';return;}
        const a={...c,uid:crypto.randomUUID(),lane:nextLane('audio'),title:'原声 · '+c.title};
        change(()=>{c.detached=true;clips().push(a);selected=a.uid;activeLane=a.lane;});openInspector();reveal(a.lane);return;
      }
      const points=[c.start,...result.cuts.filter(t=>t>=c.start&&t<=c.end),c.end],parts=[];
      let at=c.at;
      for(let i=1;i<points.length;i+=mode==='scenes'?1:2){
        const start=points[i-1],stop=points[i];
        if((stop-start)/(c.speed||1)<1/fps())continue;
        const part={...c,uid:crypto.randomUUID(),at:round(at),start,end:stop};parts.push(part);at=end(part);
      }
      if(!parts.length||!result.cuts.length){msg.textContent='未找到可用的切点';return;}
      change(()=>{model.clips=clips().filter(x=>x!==c).concat(parts);selected=parts[0].uid;time=c.at;});
      msg.textContent='已保留 '+parts.length+' 个片段，可撤销';
    }catch(e){if(ticket===epoch)msg.textContent=e.message;}
  }
  const peaks=new Map(),waveQueue=[];
  let reading=false;
  async function readWaves(){
    if(reading)return;
    reading=true;
    while(waveQueue.length){
      const {url,clip,resolve}=waveQueue.shift();
      try{
        const r=await api(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clip,mode:'wave'})});
        resolve(r.peaks);
      }catch{resolve([]);}
    }
    reading=false;
  }
  const waveObserver=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){
      waveObserver.unobserve(entry.target);entry.target.paintWave();
    }
  },{root:$('#cutScroll')});
  function waveform(b,c){
    const canvas=document.createElement('canvas');
    canvas.className='cut-wave';canvas.width=Math.min(4096,Math.max(1,Math.ceil(length(c)*px())));canvas.height=40;
    canvas.paintWave=async()=>{
      const key=fileUrl(c.file);
      if(!peaks.has(key)){
        peaks.set(key,new Promise(resolve=>waveQueue.push({resolve,clip:{id:c.id,file:c.file},url:'/api/projects/'+encodeURIComponent(S.pid)+'/analyze-cut'})));
        readWaves();
      }
      const data=await peaks.get(key);
      if(!canvas.isConnected||!data?.length)return;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#b7f3ef';
      for(let x=0;x<canvas.width;x++){
        const t=c.at+x/canvas.width*length(c),a=Math.floor(local(c,t)*50);
        const stop=Math.ceil(a+(c.end-c.start)*50/canvas.width);
        let peak=0;for(let i=a;i<stop;i++)peak=Math.max(peak,data[i]||0);
        const h=Math.min(20,Math.sqrt(peak/255)*24*c.volume*fade(c,t,c.fadeIn,c.fadeOut));
        ctx.fillRect(x,20-h,1,Math.max(1,2*h));
      }
    };
    b.append(canvas);waveObserver.observe(canvas);
  }
  const selection=document.createElement('div');selection.id='cutSelection';stage.append(selection);
  for(const side of ['nw','n','ne','e','se','s','sw','w']){
    const handle=document.createElement('i');
    handle.style.left=side.includes('w')?'0':side.includes('e')?'100%':'50%';
    handle.style.top=side.includes('n')?'0':side.includes('s')?'100%':'50%';
    handle.style.cursor=side+'-resize';selection.append(handle);
    handle.onpointerdown=e=>{
      const c=current();if(!c||locked(c.lane))return;
      e.preventDefault();pause();handle.setPointerCapture(e.pointerId);
      const bounds=stage.getBoundingClientRect(),w=c.w||1,h=c.h||1;
      let values;
      handle.onpointermove=ev=>{
        const dx=(ev.clientX-e.clientX)/bounds.width,dy=(ev.clientY-e.clientY)/bounds.height;
        let width=w+(side.includes('e')?dx:side.includes('w')?-dx:0);
        let height=h+(side.includes('s')?dy:side.includes('n')?-dy:0);
        if(side.length===2&&!ev.shiftKey){
          const scale=Math.abs(dx/w)>Math.abs(dy/h)?width/w:height/h;
          width=w*scale;height=h*scale;
        }
        const x=(c.x||0)+(side.includes('w')?w-width:0),y=(c.y||0)+(side.includes('n')?h-height:0);
        if(width<.01||height<.01||width>3||height>3||Math.abs(x)>2||Math.abs(y)>2)return;
        values={w:width,h:height,x,y};
        const next={...c,...values};place(players.get(c.lane),next,time);positionSelection(next);
      };
      handle.onpointerup=()=>{handle.onpointermove=null;if(values)patch(c,values);};
      handle.onpointercancel=()=>{handle.onpointermove=null;sync();};
    };
  }
  function positionSelection(c){
    selection.hidden=!c;
    if(!c)return;
    const r=rect(c,W,H);
    Object.assign(selection.style,{left:r.x/W*100+'%',top:r.y/H*100+'%',width:r.w/W*100+'%',height:r.h/H*100+'%'});
  }
  function startTransform(e,c,el){
    if(e.button||locked(c.lane))return;
    pause();selected=c.uid;activeLane=c.lane;openInspector();
    draw();
    $('#cutVolume').value=c.volume*100;sync();
    const bounds=stage.getBoundingClientRect();
    let patchValues;
    el.setPointerCapture(e.pointerId);
    el.onpointermove=ev=>{
      const dx=(ev.clientX-e.clientX)/bounds.width,dy=(ev.clientY-e.clientY)/bounds.height;
      const clamp=v=>Math.max(-2,Math.min(2,v));
      patchValues={x:clamp((c.x||0)+dx),y:clamp((c.y||0)+dy)};
      const next={...c,...patchValues};place(el,next,time);positionSelection(next);
    };
    el.onpointerup=()=>{el.onpointermove=null;if(patchValues)patch(c,patchValues);};
    el.onpointercancel=()=>{el.onpointermove=null;sync();};
  }
  function trimHandle(b,c,left){
    const handle=document.createElement('i');handle.className=left?'cut-left':'cut-right';handle.title=left?'裁剪起点':'裁剪终点';b.append(handle);
    handle.onpointerdown=e=>{
      if(e.button||locked(c.lane))return;
      pause();e.preventDefault();e.stopPropagation();b.draggable=false;handle.setPointerCapture(e.pointerId);
      const speed=c.speed||1,limit=c.still||!c.file?86400:assets.find(n=>n.file===c.file)?.duration??c.end;
      let next;
      handle.onpointermove=ev=>{
        const delta=Math.round((ev.clientX-e.clientX)/px()*fps())/fps();
        const start=Math.max(0,c.start-c.at*speed,Math.min(c.end-speed/fps(),c.start+delta*speed));
        const candidate=left?{...c,start,at:c.at+(start-c.start)/speed}:{...c,end:Math.min(limit,Math.max(c.start+speed/fps(),c.end+delta*speed))};
        if(!fits(candidate))return;
        next=candidate;b.style.left=next.at*px()+'px';b.style.width=length(next)*px()+'px';
      };
      handle.onpointerup=()=>{handle.onpointermove=null;b.draggable=true;if(next)change(()=>{Object.assign(c,next);selected=c.uid;time=left?c.at:end(c)-.001;});};
      handle.onpointercancel=()=>draw();
    };
  }
  function trackControls(row,lane,name){
    const title=document.createElement('strong');row.append(title);
    const label=document.createElement('span');label.textContent=name;title.append(label);
    const bar=document.createElement('div');title.append(bar);
    function toggle(key,on,off,path){
      const set=!!model[key]?.[lane],label=(set?off:on)+' · '+name;
      const b=button(bar,'',()=>change(()=>{model[key]={...model[key],[lane]:!set};}));
      b.title=label;b.setAttribute('aria-label',label);b.setAttribute('aria-pressed',set);
      b.innerHTML='<svg viewBox="0 0 24 24"><path d="'+path+'"/></svg>';
    }
    if(['video','audio'].includes(type(lane)))toggle('mutes','静音','取消静音',model.mutes?.[lane]?paths.Silent:paths.Mute);
    if(type(lane)!=='audio')toggle('hidden','隐藏','显示','M2 12Q12 -3 22 12Q12 27 2 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'+(model.hidden?.[lane]?'M3 3l18 18':''));
    toggle('locks','锁定','解锁','M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0'+(locked(lane)?'v3':''));
    row.classList.toggle('is-locked',locked(lane));
    row.classList.toggle('is-hidden',!!model.hidden?.[lane]);
    row.oncontextmenu=e=>context(e,null,lane,title.contains(e.target)?time:Math.max(0,(e.clientX-row.getBoundingClientRect().left)/px()));
  }
  const key=c=>JSON.stringify([c.id,c.file]);
  const round=t=>Math.round(t*1000)/1000;
  const metadata=new Map(),players=new Map();
  let assets=[],model,selected='',time=0,playing=false,startClock=0,frame,undo=[],redo=[],epoch=0,signature='',exporting=false;
  const clips=()=>model.clips;
  const total=()=>Math.max(0,...clips().map(end));
  const current=()=>clips().find(c=>c.uid===selected);
  const px=()=>Number($('#cutZoom').value);
  const clock=t=>Math.floor(t/60)+':'+(t%60).toFixed(2).padStart(5,'0');
  let kind='', muted=false;
  const settings=()=>model.output||{ratio:'原始',size:0,fps:30};
  const fps=()=>settings().fps;
  function configure(patch){
    if(assets.length||clips().length)change(()=>model.output={...settings(),...patch});
  }
  for(const ratio of ['21:9','16:9','4:3','1:1','3:4','9:16','原始']){
    const b=document.createElement('button'),box=document.createElement('i');
    const [w,h]=ratio.split(':').map(Number);
    box.style.aspectRatio=w/h||1.5;
    box.style[w<h?'height':'width']='17px';
    b.append(box,ratio);b.onclick=()=>configure({ratio});$('#cutRatios').append(b);
  }
  $('#cutSize').onchange=e=>configure({size:+e.target.value});
  $('#cutRate').onchange=e=>configure({fps:+e.target.value});
  function panel(button){
    const config=button.id==='cutSettings';
    tool=button.dataset.tool||'';
    $('#cutConfig').hidden=!config;tools.hidden=!tool;dialog.querySelector('.cut-bin').hidden=config||!!tool;
    dialog.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-pressed',b===button));
    if(!config&&!tool){
      kind=button.dataset.bin;$('#cutSearch').value='';
      $('#cutKind').hidden=!!kind;$('#cutKind').value=kind;
      dialog.querySelector('.cut-bin h3').textContent=kind?'工程配乐 · 追加到音乐轨':'工程素材';
      drawAssets();
    }
    renderTools();if(model)sync();
  }
  dialog.querySelectorAll('nav button').forEach(b=>b.onclick=()=>panel(b));
  const paths={
    Undo:'M4 5v6h6 M4 11Q9 3 16 7T17 20',Redo:'M20 5v6h-6 M20 11Q15 3 8 7T7 20',
    Split:'M9 5H4v14h5M15 5h5v14h-5M12 2v20',In:'M9 4H5v16h4M8 12h13m-4-4 4 4-4 4',
    Out:'M15 4h4v16h-4M3 12h13m-4-4 4 4-4 4',Remove:'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7m4-7v7',
    Reset:'M3 3v6h6M4 9a9 9 0 1 1 0 7',Fit:'M3 5v14M21 5v14M6 12h12M9 9l-3 3 3 3m6-6 3 3-3 3',
    Full:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',Mute:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14',
    Silent:'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',Play:'M6 3v18l14-9z',Pause:'M7 4h3v16H7zM15 4h3v16h-3z'
  };
  function icon(id,type=id,label){
    const b=$('#cut'+id),title=label||b.title||b.textContent;
    b.title=title;b.setAttribute('aria-label',title);
    b.innerHTML='<svg viewBox="0 0 24 24"><path d="'+paths[type]+'"/></svg>';
    if(id==='Split')b.append('分割');
  }
  for(const id of Object.keys(paths))if($('#cut'+id))icon(id);
  $('#cutMute').onclick=()=>{muted=!muted;icon('Mute',muted?'Silent':'Mute',muted?'取消静音':'预览静音');sync();};
  $('#cutFull').onclick=()=>document.fullscreenElement?document.exitFullscreen():dialog.querySelector('.cut-monitor').requestFullscreen();
  function zoomTo(value){
    const view=$('#cutScroll'),offset=80+time*px()-view.scrollLeft;
    $('#cutZoom').value=value;draw();
    view.scrollLeft=80+time*px()-Math.min(view.clientWidth-30,Math.max(80,offset));
  }
  $('#cutMinus').onclick=()=>zoomTo(px()/1.5);
  $('#cutPlus').onclick=()=>zoomTo(px()*1.5);
  $('#cutFit').onclick=()=>{zoomTo(Math.floor(($('#cutScroll').clientWidth-96)/(total()||1)));$('#cutScroll').scrollLeft=0;};

  // Decode only visible strips. Cache small frames across timeline redraws.
  const cache=new Map(),queue=[];
  let workers=0;
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries)if(isIntersecting){
      observer.unobserve(target);queue.push(target);
    }
    pump();
  },{root:$('#cutScroll'),rootMargin:'150px'});
  function pump(){
    while(workers<2&&queue.length){
      const canvas=queue.shift();if(!canvas.isConnected)continue;
      workers++;paint(canvas).finally(()=>{workers--;pump();});
    }
  }
  async function paint(canvas){
    const {url,start,step}=canvas.dataset,ctx=canvas.getContext('2d');
    const video=document.createElement('video');video.muted=true;
    try{
      for(let x=0;x<canvas.width&&canvas.isConnected&&dialog.open;x+=160){
        const t=+start+x/160*step,k=url+'@'+t.toFixed(3);
        let img=cache.get(k);
        if(!img){
          await new Promise((resolve,reject)=>{
            const timer=setTimeout(reject,4500);
            video.onseeked=()=>{clearTimeout(timer);resolve();};
            video.onerror=()=>{clearTimeout(timer);reject();};
            if(!video.src)video.src=url;
            video.currentTime=t;
          });
          img=document.createElement('canvas');img.width=160;img.height=90;
          const scale=Math.max(160/video.videoWidth,90/video.videoHeight);
          const w=video.videoWidth*scale,h=video.videoHeight*scale;
          img.getContext('2d').drawImage(video,(160-w)/2,(90-h)/2,w,h);
          cache.set(k,img);if(cache.size>450)cache.delete(cache.keys().next().value);
        }
        ctx.drawImage(img,x,0);
      }
    }catch{/* Keep the clip label for unsupported codecs. */}
    finally{video.removeAttribute('src');video.load();}
  }
  function strip(b,c){
    const width=length(c)*px();
    for(let x=0;x<width;x+=800){
      const canvas=document.createElement('canvas');
      canvas.width=1600;canvas.height=90;canvas.style.left=x+'px';
      Object.assign(canvas.dataset,{url:fileUrl(c.file),start:c.start+x/px()*(c.speed||1)+.001,step:80/px()*(c.speed||1)});
      canvas.width=160*Math.ceil(Math.min(800,width-x)/80);
      canvas.style.width=canvas.width/2+'px';
      b.append(canvas);observer.observe(canvas);
    }
  }
  for(const vertical of [true,false]){
    const grip=document.createElement('div');
    grip.className=vertical?'cut-side-grip':'cut-track-grip';
    grip.title=vertical?'拖动调整侧栏宽度':'拖动调整时间线高度';
    grip.setAttribute('role','separator');grip.setAttribute('aria-label',grip.title);
    grip.setAttribute('aria-orientation',vertical?'vertical':'horizontal');
    const work=dialog.querySelector('.cut-work'),view=$('#cutScroll');
    (vertical?work:dialog.querySelector('footer')).append(grip);
    grip.onpointerdown=e=>{grip.setPointerCapture(e.pointerId);e.preventDefault();};
    grip.onpointermove=e=>{
      if(!grip.hasPointerCapture(e.pointerId))return;
      if(vertical)work.style.setProperty('--bin',Math.max(264,Math.min(innerWidth*.48,e.clientX-62))+'px');
      else view.style.height=Math.max(180,Math.min(innerHeight-250,innerHeight-e.clientY-49))+'px';
    };
  }
  function info(n){
    const url=fileUrl(n.file);
    if(n.kind==='image')return {duration:3};
    if(!metadata.has(url)){
      const task=new Promise((resolve,reject)=>{
        const el=document.createElement(n.kind);el.preload='metadata';
        function finish(ok){
          const data={duration:el.duration,width:el.videoWidth,height:el.videoHeight};
          clearTimeout(timer);el.onloadedmetadata=el.onerror=null;el.removeAttribute('src');el.load();
          if(ok && Number.isFinite(data.duration) && data.duration>0)resolve(data);else reject(Error(n.title));
        }
        const timer=setTimeout(()=>finish(false),15000);
        el.onloadedmetadata=()=>finish(true);el.onerror=()=>finish(false);el.src=url;
      });
      metadata.set(url,task);task.catch(()=>metadata.delete(url));
    }
    return metadata.get(url);
  }
  function sequence(){
    const order=n=>n.title?.match(/^\s*(\d+)[-－.](\d+)/);
    return nodes().filter(n=>!n.sourceId && n.file && ['video','audio','image'].includes(n.kind)).sort((a,b)=>{
      const x=order(a),y=order(b);
      if(x&&y)return +x[1]-y[1]||+x[2]-y[2];
      return Number(!!y)-Number(!!x)||a.x-b.x||a.y-b.y;
    });
  }
  function piece(n,lane,at,start=0,endTime=n.duration){
    return {uid:crypto.randomUUID(),id:n.id,file:n.file,title:n.title,still:n.kind==='image',lane,at:round(at),start,end:endTime,volume:1};
  }
  const signatureOf=(list,saved)=>JSON.stringify([S.pid,list.map(n=>[n.id,n.file,n.title]),saved]);
  function save(){
    S.project.cutTimeline=structuredClone(model);
    signature=signatureOf(sequence(),model);markDirty();
  }
  function change(fn){
    menu.hidden=true;msg.textContent='';pause();redo=[];
    undo.push(structuredClone(model));if(undo.length>80)undo.shift();
    model.lanes=CutModel.lanes(model);delete model.extra;
    fn();model.lanes=CutModel.lanes(model);activeLane=current()?.lane||activeLane;
    save();draw();
  }
  function fits(c){
    return !clips().some(other=>other.uid!==c.uid && other.lane===c.lane && c.at<end(other)-.001 && other.at<end(c)-.001);
  }
  function insert(n,lane,at){
    if(locked(lane)||type(lane)!==(n.kind==='audio'?'audio':'video')){msg.textContent='请选择同类型轨道。';return;}
    const c=piece(n,lane,at);
    if(!fits(c)){msg.textContent='该位置已有片段，请放到轨道空白处。';return;}
    change(()=>{clips().push(c);selected=c.uid;activeLane=lane;time=c.at;});reveal(lane);msg.textContent='';
  }
  async function refresh(){
    if(!dialog.open)return;
    const list=sequence(),saved=S.project.cutTimeline;
    const sig=signatureOf(list,saved);
    if(sig===signature)return;
    signature=sig;const ticket=++epoch;
    const results=await Promise.allSettled(list.map(async n=>({...n,...await info(n)})));
    if(ticket!==epoch||!dialog.open)return;
    assets=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
    model=structuredClone(S.project.cutTimeline||{clips:[],seen:[]});
    const videos=saved?[]:assets.filter(n=>n.kind==='video');
    let at=0;
    for(const n of videos){
      if(model.seen.includes(n.id))continue;
      model.seen.push(n.id);
      const ranges=S.project.cutRanges?.[key(n)]||[[0,n.duration]];
      const added=ranges.filter(([a,b])=>a>=0&&b>a&&b<=n.duration+.01).map(([a,b])=>{
        const c=piece(n,'main',at,a,b);at=round(end(c));return c;
      });

      clips().push(...added);
    }
    if(!current())selected=clips().find(c=>c.lane==='main')?.uid||clips()[0]?.uid||'';
    activeLane=current()?.lane||'main';
    drawAssets();draw();reveal(activeLane);
    const failed=list.filter((_,i)=>results[i].status==='rejected');
    msg.textContent=failed.length?'无法读取：'+failed.map(n=>n.title).join('、'):'';
  }
  function drawAssets(){
    const list=$('#cutAssets');list.replaceChildren();
    const query=$('#cutSearch').value.trim().toLowerCase();
    const matches=assets.filter(n=>(!kind||n.kind===kind)&&n.title.toLowerCase().includes(query));
    if(!matches.length)list.textContent=assets.length?'没有匹配的素材':'暂无可剪辑素材';
    matches.forEach(n=>{
      const b=document.createElement('button');b.draggable=true;b.title='拖到轨道，或点击追加到轨尾';
      const thumb=document.createElement(n.kind==='video'?'video':n.kind==='image'?'img':'i');
      if(n.kind==='video'){thumb.preload='metadata';thumb.muted=true;thumb.src=fileUrl(n.file)+'#t=0.1';}else if(n.kind==='image'){thumb.loading='lazy';thumb.src=fileUrl(n.file);}else thumb.textContent='♫';
      const label=document.createElement('span'),duration=document.createElement('small');label.textContent=n.title;duration.textContent=clock(n.duration);b.title=n.title+' · 点击追加，或拖到轨道';b.append(thumb,label,duration);list.append(b);
      b.ondragstart=e=>e.dataTransfer.setData('application/x-film-asset',n.id);
      b.onclick=()=>{const preferred=n.kind==='audio'?($('#cutKind').hidden?'music':'voice'):n.kind==='image'?'overlay':'main';
        const lane=names()[preferred]?preferred:Object.keys(names()).find(l=>type(l)===type(preferred)&&!locked(l))||preferred;
        insert(n,lane,Math.max(0,...clips().filter(c=>c.lane===lane).map(end)));};
    });
  }
  function pause(){playing=false;cancelAnimationFrame(frame);players.forEach(el=>el.pause?.());icon('Play','Play','播放');}
  function textCanvas(c){
    const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;
    const ctx=canvas.getContext('2d'),size=Math.round((c.font||.06)*H);
    ctx.font='600 '+size+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.strokeStyle='#000b';ctx.lineWidth=Math.max(2,size*.075);ctx.fillStyle=c.color||'white';
    const lines=c.title.split('\n');
    lines.forEach((line,i)=>{
      const y=H*c.baseline+size*1.2*(i-(lines.length-1)/2);
      ctx.strokeText(line,W/2,y,W*.95);ctx.fillText(line,W/2,y,W*.95);
    });
    return canvas;
  }
  function filter(c){
    return 'brightness('+(c.brightness??1)+') contrast('+(c.contrast??1)+') saturate('+(c.saturation??1)+')';
  }
  function place(el,c,t){
    const r=rect(c,W,H);
    Object.assign(el.style,{left:r.x/W*100+'%',top:r.y/H*100+'%',width:r.w/W*100+'%',height:r.h/H*100+'%',
      opacity:(c.opacity??1)*fade(c,t,c.appear,c.disappear),filter:filter(c),zIndex:z(c.lane)+1});
  }
  function release(el){
    el.pause?.();el.removeAttribute('src');el.load?.();el.remove();
  }
  function sync(){
    const t=time===total()&&time>0?Math.max(0,time-.001):time;
    const active=clips().filter(c=>c.at<=t&&t<end(c)).sort((a,b)=>z(a.lane)-z(b.lane));
    picture.style.filter=active.filter(c=>type(c.lane)==='grade'&&!model.hidden?.[c.lane]).map(filter).join(' ');
    for(const [lane,el] of players)if(!active.some(c=>c.lane===lane&&c.uid===el.dataset.uid)){
      release(el);players.delete(lane);
    }
    for(const c of active){
      const lane=c.lane,k=type(lane);
      if(k==='grade')continue;
      let el=players.get(lane);
      if(!el){
        el=k==='text'?textCanvas(c):document.createElement(c.still?'img':k);
        el.dataset.uid=c.uid;el.playsInline=true;el.draggable=false;players.set(lane,el);
        (k==='text'?stage:picture).append(el);
        if(c.file)el.src=fileUrl(c.file);
        if(k!=='audio')el.onpointerdown=e=>startTransform(e,c,el);
      }
      if(k!=='audio'){
        place(el,c,t);el.hidden=!!model.hidden?.[lane];
        el.classList.toggle('chosen',tool==='属性'&&selected===c.uid&&!locked(lane));
      }
      if(c.still||k==='text')continue;
      if(el.readyState<1){el.onloadedmetadata=()=>{el.onloadedmetadata=null;if(dialog.open)sync();};continue;}
      const target=local(c,t);el.playbackRate=c.speed||1;
      if(Math.abs(el.currentTime-target)>(playing?.12:.001))el.currentTime=target;
      el.volume=c.volume*fade(c,t,c.fadeIn,c.fadeOut);el.muted=muted||!!model.mutes?.[lane]||!!c.detached;
      if(playing&&el.paused&&!el.ended)el.play().catch(e=>{if(e.name!=='AbortError'&&playing){pause();msg.textContent='播放失败：'+e.message;}});
    }
    positionSelection(tool==='属性'&&!playing&&active.find(c=>c.uid===selected&&videoLane(c.lane)&&!locked(c.lane)&&!model.hidden?.[c.lane]));
    $('#cutClock').textContent=clock(time);$('#cutTotal').textContent=clock(total());
    $('#cutSeek').value=time;
    const head=track.querySelector('.cut-head');if(head){
      const x=80+time*px(),view=$('#cutScroll');
      head.style.left=x+'px';head.dataset.time=clock(time);
      if(playing&&(x>view.scrollLeft+view.clientWidth-24||x<view.scrollLeft+80))view.scrollLeft=x-120;
    }
  }
  function tick(){
    if(!playing)return;
    time=Math.min(total(),(performance.now()-startClock)/1000);
    if(time>=total())pause();
    sync();if(playing)frame=requestAnimationFrame(tick);
  }
  function play(){
    if(playing){pause();return;}
    if(!total())return;
    if(time>=total())seek(0);
    playing=true;icon('Play','Pause','暂停');startClock=performance.now()-time*1000;tick();
  }
  function seek(t){pause();time=Math.max(0,Math.min(t,total()));sync();}
  function draw(){
    const view=$('#cutScroll'),scrollTop=view.scrollTop,scrollLeft=view.scrollLeft;
    time=Math.min(time,total());observer.disconnect();waveObserver.disconnect();queue.length=0;track.replaceChildren();
    const first=clips().filter(c=>videoLane(c.lane)).sort((a,b)=>Number(b.lane==='main')-Number(a.lane==='main')||a.at-b.at)[0];
    const format=first && !first.still && assets.find(n=>n.file===first.file);
    const {ratio,size}=settings(),[x,y]=ratio.split(':').map(Number);
    const aspect=x/y||format?.width/format?.height||16/9;
    screen.style.setProperty('--aspect',aspect);
    const short=size||Math.min(format?.width||1280,format?.height||720);
    W=2*Math.round(short*Math.max(1,aspect)/2);H=2*Math.round(short*Math.max(1,1/aspect)/2);
    for(const [lane,el] of players)if(type(lane)==='text'){release(el);players.delete(lane);}
    $('#cutSpec').textContent=W+' × '+H+'  ·  '+fps()+' fps';
    $('#cutRate').value=fps();$('#cutSize').value=size;
    for(const b of $('#cutRatios').children)b.setAttribute('aria-pressed',b.textContent===ratio);
    const span=Math.max(total()+Math.min(5,12/px()),($('#cutScroll').clientWidth-80)/px());
    track.style.width=(80+span*px())+'px';track.style.setProperty('--grid',px()+'px');
    const ruler=document.createElement('div');ruler.className='cut-row cut-ruler';track.append(ruler);
    const step=[1,2,5,10,15,30,60].find(n=>n*px()>=65);
    const divisions=px()>=320?Math.ceil(fps()/5):1;
    ruler.style.setProperty('--tick',step*px()/divisions/5+'px');
    for(let i=0;i*step/divisions<span;i++){
      const t=Math.floor(i/divisions)*step+(i%divisions)*5/fps();
      const label=document.createElement('span');label.style.left=t*px()+'px';
      label.textContent=i%divisions?(i%divisions)*5+'f':clock(t).split('.')[0];ruler.append(label);
    }
    const position=(e,row)=>Math.max(0,round((e.clientX-row.getBoundingClientRect().left)/px()));
    ruler.onpointerdown=e=>{ruler.setPointerCapture(e.pointerId);seek(position(e,ruler));};
    ruler.onpointermove=e=>{if(ruler.hasPointerCapture(e.pointerId))seek(position(e,ruler));};
    const rows=Object.entries(names());
    zOrder=new Map(rows.map(([lane],i)=>[lane,rows.length-i]));
    for(const [lane,name] of rows){
      const row=document.createElement('div');row.className='cut-row';row.dataset.lane=lane;track.append(row);
      trackControls(row,lane,name);
      row.onclick=e=>{if(e.target===row){activeLane=lane;selected='';seek(position(e,row));draw();}};
      row.ondragover=e=>e.preventDefault();
      row.ondrop=e=>{
        e.preventDefault();if(locked(lane))return;const at=position(e,row);
        const asset=assets.find(n=>n.id===e.dataTransfer.getData('application/x-film-asset'));
        if(asset){insert(asset,lane,at);return;}
        const c=clips().find(c=>c.uid===e.dataTransfer.getData('application/x-film-piece'));
        if(!c||locked(c.lane)||type(c.lane)!==type(lane))return;
        const dest=Math.max(0,round(at-Number(e.dataTransfer.getData('text/plain')||0)));
        if(!fits({...c,lane,at:dest}) && c.lane==='main' && lane==='main'){
          const ordered=clips().filter(x=>x.lane==='main').sort((a,b)=>a.at-b.at);
          const target=ordered.find(x=>at>=x.at && at<end(x));
          if(target && target!==c){
            const gaps=ordered.map((x,i)=>i?Math.max(0,x.at-end(ordered[i-1])):x.at);
            const reordered=ordered.filter(x=>x!==c);
            reordered.splice(reordered.indexOf(target)+(at>=target.at+length(target)/2?1:0),0,c);
            change(()=>{let next=0;reordered.forEach((x,i)=>{x.at=round(next+gaps[i]);next=end(x);});selected=c.uid;time=c.at;});
            msg.textContent='';return;
          }
        }
        if(!fits({...c,lane,at:dest})){msg.textContent='同轨片段重叠，请选择空位或另一条轨道。';return;}
        change(()=>{c.lane=lane;c.at=dest;selected=c.uid;time=dest;});msg.textContent='';
      };
      for(const c of clips().filter(c=>c.lane===lane)){
        const b=document.createElement('button');b.className='cut-piece'+(selected===c.uid?' selected':'');b.style.left=c.at*px()+'px';b.style.width=Math.max(2,length(c)*px())+'px';
        b.dataset.uid=c.uid;b.draggable=!locked(lane);
        if(c.still){const img=document.createElement('img');img.src=fileUrl(c.file);b.append(img);}
        else if(videoLane(lane))strip(b,c);
        if(type(lane)==='audio'||(videoLane(lane)&&!c.still&&!c.detached))waveform(b,c);
        if(!locked(lane)){trimHandle(b,c,true);trimHandle(b,c,false);}
        b.oncontextmenu=e=>context(e,c,lane,position(e,row));
        const caption=document.createElement('span');caption.textContent=c.title;b.append(caption);
        b.title=c.title+' · '+clock(c.start)+' – '+clock(c.end);row.append(b);
        b.ondragstart=e=>{e.dataTransfer.setData('application/x-film-piece',c.uid);e.dataTransfer.setData('text/plain',String(position(e,row)-c.at));};
        b.onclick=e=>{activeLane=lane;selected=c.uid;seek(e.detail?Math.min(end(c)-.001,position(e,row)):c.at);openInspector();draw();};
      }
    }
    const head=document.createElement('i');head.className='cut-head';track.append(head);
    view.scrollTop=scrollTop;view.scrollLeft=scrollLeft;
    $('#cutSeek').max=total();$('#cutVolume').value=Math.round((current()?.volume??1)*100);
    for(const id of ['cutSplit','cutIn','cutOut','cutRemove','cutVolume'])$('#'+id).disabled=!current()||locked(current().lane);
    for(const id of ['cutDetach','cutScenes','cutRough'])$('#'+id).disabled=!current()||locked(current().lane)||!videoLane(current().lane)||current().still||(id==='cutDetach'&&current().detached);
    $('#cutVolume').disabled||=!!current()?.detached||['grade','text'].includes(type(current()?.lane||'main'));
    renderTools();
    $('#cutReset').disabled=locked('main');
    $('#cutRedo').disabled=!redo.length;$('#cutUndo').disabled=!undo.length;$('#cutExport').disabled=!clips().length||exporting;sync();
  }
  function edit(action){
    const c=current();if(!c||locked(c.lane))return;
    const pos=local(c,time);
    if(action!=='remove' && (time-c.at<1/fps() || end(c)-time<1/fps())){msg.textContent='请把播放头移到选中片段内部。';return;}
    change(()=>{
      if(action==='remove'){model.clips=clips().filter(x=>x!==c);selected='';}
      if(action==='split'){const tail={...c,uid:crypto.randomUUID(),at:round(time),start:pos};c.end=pos;clips().push(tail);selected=tail.uid;}
      if(action==='in'){c.start=pos;c.at=round(time);}
      if(action==='out'){c.end=pos;time=Math.max(c.at,time-1/fps());}
    });msg.textContent='';
  }
  menu.oncontextmenu=e=>e.preventDefault();
  $('#cutVideoLane').onclick=()=>addLane('video');
  $('#cutAudioLane').onclick=()=>addLane('audio');
  $('#cutDetach').onclick=()=>analyze('audio');
  $('#cutScenes').onclick=()=>analyze('scenes');
  $('#cutRough').onclick=()=>analyze('silence');
  $('#cutOpen').onclick=()=>{
    if(!S.project)return;
    activeLane='main';clipboard=null;menu.hidden=true;model={clips:[],seen:[]};selected='';time=0;signature='';undo=[];redo=[];assets=[];
    $('#cutSearch').value='';panel($('#cutSettings'));$('#cutAssets').replaceChildren();
    msg.textContent='正在读取素材…';$('#cutProject').textContent=S.project.name;
    dialog.showModal();draw();refresh();
  };
  $('#cutClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{++epoch;observer.disconnect();waveObserver.disconnect();queue.length=0;pause();players.forEach(release);players.clear();};
  dialog.addEventListener('keydown',e=>{e.stopPropagation();if(!menu.hidden)return;if(e.target.closest('input,select,textarea'))return;
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(e.shiftKey)restore(redo,undo);else restore(undo,redo);return;}
    if((e.metaKey||e.ctrlKey)&&['c','x','v'].includes(e.key.toLowerCase())){
      e.preventDefault();const key=e.key.toLowerCase();
      if(key==='v')paste();else if(current()&&(key==='c'||!locked(current().lane)))copy(current(),key==='x');
      return;
    }
    if(e.metaKey||e.ctrlKey||e.altKey)return;
    if(e.key===' '){e.preventDefault();play();}
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();seek(time+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:1/fps()));}
    if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();edit('remove');}
    if(e.key.toLowerCase()==='s')edit('split');});
  document.addEventListener('film-project-render',refresh);
  $('#cutPlay').onclick=play;
  $('#cutSeek').oninput=e=>{seek(Number(e.target.value));reveal(current()?.lane||activeLane);};
  $('#cutZoom').oninput=()=>{draw();reveal(current()?.lane||activeLane);};
  const timelineViewport=$('#cutScroll');
  timelineViewport.onscroll=()=>track.style.setProperty('--scroll',timelineViewport.scrollLeft+'px');
  timelineViewport.addEventListener('wheel', e=>{
    const scale=px(), zoom=$('#cutZoom');
    const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?timelineViewport.clientWidth:1);
    if(e.ctrlKey||e.metaKey){
      e.preventDefault();
      const offset=e.clientX-timelineViewport.getBoundingClientRect().left;
      const anchor=Math.max(0,(timelineViewport.scrollLeft+offset-80)/scale);
      zoom.value=Math.max(Number(zoom.min),Math.min(Number(zoom.max),Math.round(scale*Math.exp(-delta*.012))));
      if(px()!==scale){draw();timelineViewport.scrollLeft=80+anchor*px()-offset;}
    }else if(!e.deltaX&&timelineViewport.scrollWidth>timelineViewport.clientWidth&&timelineViewport.scrollHeight<=timelineViewport.clientHeight+1){
      e.preventDefault();timelineViewport.scrollLeft+=delta;
    }
  },{passive:false});
  $('#cutVolume').onchange=e=>{const c=current();if(c&&!locked(c.lane))change(()=>{c.volume=Number(e.target.value)/100;});};
  for(const [id,action] of [['cutSplit','split'],['cutIn','in'],['cutOut','out'],['cutRemove','remove']])$('#'+id).onclick=()=>edit(action);
  function restore(from,to){
    if(!from.length)return;
    menu.hidden=true;msg.textContent='';pause();to.push(structuredClone(model));model=from.pop();if(!current())selected=clips()[0]?.uid||'';activeLane=current()?.lane||'main';save();draw();
  }
  $('#cutUndo').onclick=()=>restore(undo,redo);
  $('#cutRedo').onclick=()=>restore(redo,undo);
  $('#cutSearch').oninput=drawAssets;$('#cutKind').onchange=e=>{kind=e.target.value;drawAssets();};
  $('#cutReset').onclick=()=>{
    if(locked('main'))return;
    change(()=>{
    let at=0;
    const ordered=assets.filter(n=>n.kind==='video').map(n=>{const c=piece(n,'main',at);at=round(end(c));return c;});
    if(!model.lanes.includes('main')){
      const last=model.lanes.filter(videoLane).at(-1);
      CutModel.insertRow(model.lanes,'main',last,true);
    }
    model.clips=clips().filter(c=>c.lane!=='main').concat(ordered);
    model.seen=ordered.map(c=>c.id);selected=ordered[0]?.uid||'';time=0;
    });
  };
  $('#cutExport').onclick=async()=>{
    if(exporting||!clips().length)return;
    const renderIds=CutModel.renderLanes(CutModel.lanes(model));
    const pid=S.pid;exporting=true;$('#cutExport').disabled=true;msg.textContent='正在合成多轨 MP4…';
    try{
      const result=await api('/api/projects/'+encodeURIComponent(pid)+'/export-cut',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clips:clips().map(c=>({...c,lane:renderIds.get(c.lane),volume:model.mutes?.[c.lane]?0:c.volume,hidden:!!model.hidden?.[c.lane],png:type(c.lane)==='text'?textCanvas(c).toDataURL():undefined})),output:settings()})});
      if(pid!==S.pid)return;
      const a=document.createElement('a');a.href=fileUrl(result.file);a.download=result.file.split('/').pop();a.textContent='下载 MP4';msg.replaceChildren('已保存到工程 exports 文件夹。',a);
    }catch(e){if(pid===S.pid)msg.textContent='导出失败：'+e.message;}
    finally{exporting=false;$('#cutExport').disabled=!clips().length;}
  };
})();
