(()=>{
  const dialog=$('#cutEditor'),track=$('#cutTrack'),screen=$('#cutScreen'),msg=$('#cutMessage');
  function notify(message,ms, ...actions){
    showToast(msg,message,ms,...actions);
  }
  const {type,isText,layer,length,end,local,fade,rect}=CutModel;
  const videoLane=l=>type(l)==='video';
  const stage=$('#cutStage'),picture=$('#cutPicture'),library=$('#cutTools'),tools=$('#cutProperties'),menu=$('#cutMenu');
  let tool='',tab='视频',clipboard=null,W=1280,H=720,activeLane='main';
  const labels={video:'视频',audio:'音频',text:'文字',caption:'字幕',grade:'调色'};
  const names=()=>Object.fromEntries(CutModel.lanes(model).map(l=>[l,
    ({main:'主视频',overlay:'叠加视频',voice:'对白',music:'音乐'})[l]||labels[type(l)]+' '+l.split('-')[1]]));
  let zOrder=new Map();
  const z=lane=>zOrder.get(lane)??layer(lane);
  const locked=l=>!!model.locks?.[l];
  function nextLane(kind){
    if(kind==='video'&&!names().main)return 'main';
    let i=kind==='video'?2:1;
    while(names()[kind+'-'+i])i++;
    return kind+'-'+i;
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
      notify('轨道已删除，可撤销');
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
    if(lane)button(menu,'删除「'+names()[lane]+'」轨道',()=>removeLane(lane),locked(lane));
    if(clipboard)button(menu,'粘贴到新轨道',()=>paste(nextLane(type(clipboard.lane))));
    if(!menu.children.length)menu.hidden=true;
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
  function heading(text,parent=tools){
    const h=document.createElement('h3');h.textContent=text;parent.append(h);
  }
  function patch(c,values){
    if(!c||locked(c.lane))return;
    const next={...c,...values};
    if(!fits(next)){notify('同轨片段重叠，请先移动后面的片段。');renderTools();return;}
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
    row.append(label);
    if(['brightness','contrast','saturation','volume','opacity','speed','font'].includes(key)){
      const range=input.cloneNode();range.type='range';range.value=input.value;range.ariaLabel=label;
      range.oninput=()=>{input.value=range.value;};
      range.onchange=()=>input.onchange();
      row.className='cut-value';row.append(range);
    }
    row.append(input);tools.append(row);
  }
  function colorFields(c){
    if(c.look)strength(c);
    field(c,'亮度 %','brightness',1,0,200,100,1);
    field(c,'对比度 %','contrast',1,0,200,100,1);
    field(c,'饱和度 %','saturation',1,0,200,100,1);
    button(tools,'重置色彩',()=>patch(c,{brightness:1,contrast:1,saturation:1,...(c.look?{intensity:0}:{})}));
  }
  function versionField(c){
    const node=nodes().find(n=>n.id===c.id);
    const choices=CutModel.videoVersions(node,c.file);
    if(!choices.length)return;
    const row=document.createElement('label'),select=document.createElement('select');
    select.className='cut-version';
    select.title='仅替换当前片段，不改变画布版本';
    for(const {file,label} of choices)select.add(new Option(label,file,false,file===c.file));
    select.disabled=choices.length===1;
    row.append('视频版本',select);tools.append(row);
    select.onchange=async()=>{
      const file=select.value;
      if(file===c.file||locked(c.lane))return;
      pause();select.disabled=true;notify('正在读取视频版本…',0);
      const valid=()=>select.isConnected&&current()===c&&!locked(c.lane)&&dialog.open;
      try{
        const data=await info({...node,file});
        if(!valid())return;
        if(!data.width||!data.height)throw Error('素材没有视频画面');
        const range=CutModel.versionRange(c,data.duration,fps());
        const shorter=length({...c,...range})<length(c)-.001;
        const shifted=range.start<c.start-.001;
        change(()=>{
          CutModel.applyTrim(clips(),c,{...c,...range},prefs.Magnet);
          c.file=file;
          if(time<c.at||time>=end(c))time=c.at;
        });
        if(shorter)notify(c.lane==='main'&&prefs.Magnet?'新版较短，已缩短片段并前移后续主轨片段':'新版较短，已缩短当前片段');
        else if(shifted)notify('已前移素材入点，保持原片段时长');
      }catch(e){
        if(valid()){select.value=c.file;select.disabled=false;notify('版本切换失败，已保留原片段。请检查素材。',6500);}
      }finally{
        if(msg.textContent==='正在读取视频版本…')notify('');
      }
    };
  }
  function pieceTitle(c){
    return c.title+' · '+(type(c.lane)==='caption'?clock(c.at)+' – '+clock(end(c)):clock(c.start)+' – '+clock(c.end));
  }
  function focusCaption(){
    const input=tools.querySelector('#cutCaptionText');
    if(!input)return;
    tools.scrollTop=0;
    input.focus({preventScroll:true});input.select();
  }
  function captionEditor(c,input){
    const row=clips().filter(x=>x.lane===c.lane).sort((a,b)=>a.at-b.at),index=row.indexOf(c);
    const nav=document.createElement('div');nav.className='cut-caption-nav';
    function jump(target){
      if(!target)return;
      multi.clear();selected=target.uid;seek(target.at);draw();reveal(target.lane);focusCaption();
    }
    button(nav,'上一句',()=>jump(row[index-1]),index===0);
    const count=document.createElement('span');count.textContent=(index+1)+' / '+row.length;nav.append(count);
    button(nav,'下一句',()=>jump(row[index+1]),index===row.length-1);
    input.id='cutCaptionText';input.setAttribute('aria-label','字幕内容');
    input.placeholder='输入字幕，回车跳到下一句';
    tools.append(nav,input);
    let editing=false;
    input.onblur=()=>{editing=false;input.value=c.title;};
    input.onkeydown=e=>{
      if(e.isComposing||e.shiftKey||e.key!=='Enter')return;
      e.preventDefault();
      if(row[index+1])jump(row[index+1]);else input.blur();
    };
    // Keep the editor and IME mounted. One focus session is one timeline undo.
    input.oninput=e=>{
      const title=input.value.trim();
      if(e.isComposing||!title||c.title===title||current()!==c||locked(c.lane))return;
      if(!editing){
        editing=true;pause();redo=[];undo.push(structuredClone(model));if(undo.length>80)undo.shift();
        $('#cutUndo').disabled=false;$('#cutRedo').disabled=true;
      }
      c.title=title;
      const b=track.querySelector('.cut-piece[data-uid="'+CSS.escape(c.uid)+'"]');
      if(b){b.querySelector('span').textContent=title;b.title=pieceTitle(c);}
      const canvas=players.get(c.lane);
      if(canvas?.dataset.uid===c.uid)textCanvas(c,canvas);
      save();
    };
    input.oncompositionend=()=>input.oninput({isComposing:false});
    for(const left of [true,false]){
      const label=document.createElement('label'),field=document.createElement('input');
      field.type='number';field.step=.001;field.min=0;field.value=round(left?c.at:end(c));
      label.append(left?'开始（秒）':'结束（秒）',field);tools.append(label);
      field.onchange=()=>{
        const at=left?field.valueAsNumber:c.at,until=left?end(c):field.valueAsNumber;
        if(!(at>=0&&until<=86400&&until-at>=1/fps()-1e-7)){
          notify('请设置有效的起止时间，字幕至少显示一帧');renderTools();return;
        }
        patch(c,{at,start:0,end:until-at});
      };
    }
  }
  function inspector(){
    const c=current();
    if(!c)return heading('选择时间线上的片段');
    if(type(c.lane)!=='caption')heading(c.title);
    const k=isText(c.lane)?'text':type(c.lane);
    if(locked(c.lane))return heading('轨道已锁定');
    const tabs=k==='audio'?['音频','变速']:k==='grade'?['色彩']:k==='text'?['文本']:c.still?['视频','色彩']:['视频','音频','色彩','变速'];
    if(!tabs.includes(tab))tab=tabs[0];
    const bar=document.createElement('div');bar.className='cut-tabs';if(type(c.lane)!=='caption')tools.append(bar);
    for(const name of tabs)button(bar,name,()=>{tab=name;renderTools();}).setAttribute('aria-pressed',name===tab);
    if(tab==='视频'&&!c.still)versionField(c);
    if(tab==='视频'||tab==='文本'){
      if(tab==='文本'){
        const input=document.createElement('textarea');input.value=c.title;input.maxLength=500;
        if(type(c.lane)==='caption')captionEditor(c,input);
        else {input.onchange=()=>patch(c,{title:input.value.trim()||c.title});tools.append(input);}
        captionSelect(tools,'字体',captionFonts,c.fontFamily||'system',v=>patch(c,{fontFamily:v}));
        button(tools,'字体应用到整轨',()=>change(()=>{
          for(const item of clips())if(item.lane===c.lane)item.fontFamily=c.fontFamily||'system';
        }));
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
    if(type(c.lane)==='caption')return;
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
  const svgNS='http://www.w3.org/2000/svg';
  const definitions=document.createElementNS(svgNS,'svg');
  definitions.style.cssText='position:absolute;width:0;height:0';
  dialog.append(definitions);
  function lookFilter(c){
    if(c.intensity===0)return '';
    const id='cut-look-'+c.look+'-'+Math.round((c.intensity??1)*100);
    if(!document.getElementById(id)){
      const tone=CutLooks.tone(c);
      if(!tone)return '';
      const effect=document.createElementNS(svgNS,'filter');
      effect.id=id;effect.setAttribute('color-interpolation-filters','sRGB');
      const matrix=(type,values)=>{
        const node=document.createElementNS(svgNS,'feColorMatrix');
        node.setAttribute('type',type);node.setAttribute('values',values);effect.append(node);
      };
      matrix('saturate',tone.sat);
      const rows=tone.rgb.flatMap(([gain,bias],i)=>{
        const row=[0,0,0,0,bias/255];row[i]=gain;return row;
      });
      matrix('matrix',rows.concat([0,0,0,1,0]).join(' '));
      definitions.append(effect);
    }
    return 'url(#'+id+')';
  }
  function strength(c){
    const row=document.createElement('label'),input=document.createElement('input');
    input.type='range';input.min=0;input.max=100;input.value=Math.round((c.intensity??1)*100);
    input.setAttribute('aria-label','滤镜强度');
    const label=document.createElement('span');
    label.textContent='强度 '+input.value+'%';
    input.oninput=()=>{
      label.textContent='强度 '+input.value+'%';
      trial={...c,intensity:+input.value/100};paintGrades();
    };
    input.onchange=()=>patch(c,{intensity:+input.value/100});
    row.append(label,input);tools.append(row);
  }
  let trial=null,sample=null;
  let visibleGrades=[];
  function paintGrades(){
    const chain=visibleGrades.map(c=>filter(trial&&trial.uid===c.uid?trial:c));
    if(trial&&!trial.uid)chain.push(filter(trial));
    picture.style.filter=chain.join(' ');
  }
  function refreshSample(){
    if(!sample||playing)return;
    const source=players.get('main')||Array.from(players).find(([lane])=>videoLane(lane))?.[1];
    if(!source)return;
    const key=source.dataset.uid+'-'+time;
    if(sample.source!==source){sample.source=source;sample.key=null;}
    if(sample.key===key)return;
    sample.key=key;
    const capture=()=>{
      if(sample?.key!==key||sample.source!==source||!source.isConnected)return;
      const w=source.videoWidth||source.naturalWidth,h=source.videoHeight||source.naturalHeight;
      if(!w||!h)return;
      const size=Math.min(w,h);
      sample.getContext('2d').drawImage(source,(w-size)/2,(h-size)/2,size,size,0,0,180,180);
      for(const card of library.querySelectorAll('.cut-look canvas'))card.getContext('2d').drawImage(sample,0,0);
    };
    if(source.seeking||source.readyState<2||source.complete===false)
      source.addEventListener(source.seeking?'seeked':source.tagName==='IMG'?'load':'loadeddata',capture,{once:true});
    else capture();
  }
  function looksPanel(c){
    const editing=c&&type(c.lane)==='grade';
    const disabled=editing&&locked(c.lane);
    const grid=document.createElement('div'),hint=document.createElement('p');
    grid.className='cut-looks';hint.className='cut-look-hint';
    hint.textContent=disabled?'调色轨已锁定':editing?'悬停预览，点击替换所选调色':'悬停预览，点击添加调色轨 · '+(c?'跟随所选片段':'从播放头开始 3 秒');
    library.append(hint,grid);
    sample=document.createElement('canvas');sample.width=sample.height=180;
    const reset=()=>{trial=null;paintGrades();};
    const list=[{id:null,name:'自定义',group:'日常'},...CutLooks.all];
    for(const {id,name,group} of list){
      const values={look:id,intensity:1,brightness:1,contrast:1,saturation:1};
      const card=button(grid,name,()=>{
        reset();
        if(editing)patch(c,{title:name,...values});
        else addGenerated('grade',name,{at:c?.at??time,end:c?length(c):3,...values});
      },disabled);
      card.className='cut-look';card.dataset.key='look-'+id;card.dataset.group=group;
      card.setAttribute('aria-pressed',!!editing&&(c.look===id||(!c.look&&c.title===name)));
      const icon=document.createElement('span');
      if(id){
        const canvas=document.createElement('canvas');canvas.width=canvas.height=180;
        canvas.getContext('2d').drawImage(sample,0,0);
        icon.append(canvas);icon.style.filter=lookFilter(values);
      }else{
        icon.innerHTML='<svg viewBox="0 0 24 24"><path d="M3 6h6m4 0h8M3 12h11m4 0h3M3 18h3m4 0h11"/><circle cx="11" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/></svg>';
      }
      card.prepend(icon);
      if(!disabled){
        card.onmouseenter=card.onfocus=()=>{trial=editing?{...c,...values}:values;paintGrades();};
        card.onmouseleave=card.onblur=reset;
      }
    }
  }
  const filters={调色:{group:'全部',query:''},转场:{group:'全部',query:''}};
  const favorites=new Set();
  try{for(const id of JSON.parse(localStorage.getItem('cutFavorites')||'[]'))favorites.add(id);}catch{}
  function filterLibrary(){
    const state=filters[tool],grid=library.querySelector('.cut-looks,.cut-transitions');
    const nav=document.createElement('div'),pane=document.createElement('div');
    const search=document.createElement('input'),empty=document.createElement('p');
    nav.className='cut-categories';pane.className='cut-catalog';
    search.type='search';search.placeholder='搜索全部'+tool;search.ariaLabel=search.placeholder;search.value=state.query;
    empty.className='cut-look-hint';
    const cards=Array.from(grid.children,card=>{
      const wrap=document.createElement('div'),id=card.dataset.key;
      wrap.className='cut-preset';card.replaceWith(wrap);wrap.append(card);
      const star=button(wrap,'☆',()=>{
        if(favorites.has(id))favorites.delete(id);else favorites.add(id);
        try{localStorage.setItem('cutFavorites',JSON.stringify([...favorites]));}catch{}
        update();
      });
      star.className='cut-save';
      return {wrap,card,star,id,group:card.dataset.group};
    });
    function update(){
      for(const b of nav.children)b.setAttribute('aria-pressed',b.textContent===state.group);
      for(const {wrap,card,star,id,group} of cards){
        const saved=favorites.has(id);
        star.textContent=saved?'★':'☆';star.setAttribute('aria-pressed',saved);
        star.title=(saved?'取消收藏':'收藏')+(card.ariaLabel||card.textContent);
        star.ariaLabel=star.title;
        wrap.hidden=state.query?!((group+card.textContent).includes(state.query.trim())):
          state.group==='收藏'?!saved:state.group!=='全部'&&state.group!==group;
      }
      empty.hidden=cards.some(x=>!x.wrap.hidden);
      empty.textContent=state.query?'没有匹配的预设':'点击缩略图上的星标收藏';
    }
    for(const group of new Set(['全部','收藏',...cards.map(x=>x.group)])){
      button(nav,group,()=>{state.group=group;search.value=state.query='';pane.scrollTop=0;update();});
    }
    search.oninput=()=>{state.query=search.value;state.group='全部';pane.scrollTop=0;update();};
    pane.append(search,...library.children,empty);
    library.append(nav,pane);update();
  }
  const captionFonts={
    system:['系统默认','sans-serif'],ping:['苹方','"PingFang SC","Microsoft YaHei",sans-serif'],
    hei:['黑体','"Heiti SC",SimHei,sans-serif'],song:['宋体','"Songti SC",SimSun,serif'],
    kai:['楷体','"Kaiti SC",STKaiti,KaiTi,serif'],yuan:['圆体','"Yuanti SC",YouYuan,sans-serif'],
    fang:['仿宋','STFangsong,FangSong,serif'],xing:['行楷','"Xingkai SC",STXingkai,cursive']
  };
  let captionFont='system',captionTerms='',captionProof=false,captionJob=null;
  function captionSelect(parent,name,options,value,apply){
    const row=document.createElement('label'),select=document.createElement('select');
    select.className='cut-version';select.setAttribute('aria-label',name);
    for(const [id,[title,family]] of Object.entries(options)){
      const option=new Option(title,id);
      if(family)option.style.fontFamily=family;
      select.add(option);
    }
    select.value=value;
    select.onchange=()=>apply(select.value);
    row.append(name,select);parent.append(row);
    return select;
  }
  function speechTrack(){
    return clips().filter(c=>c.file&&!c.still&&!c.detached&&c.lane!=='music'&&!model.mutes?.[c.lane]&&
      ['video','audio'].includes(type(c.lane))&&(c.volume??1)>0)
      .map(({id,file,lane,start,end,at,speed,volume=1,fadeIn,fadeOut})=>({id,file,lane,start,end,at,speed,volume,fadeIn,fadeOut}));
  }
  function captionStatus(){
    const b=library.querySelector('#cutTranscribe');
    if(!b)return;
    b.disabled=!!captionJob;
    b.setAttribute('aria-busy',String(b.disabled));
    b.textContent=b.disabled?'正在识别语音…':'一键生成字幕';
  }
  async function generateCaptions(){
    if(captionJob)return;
    const audio=speechTrack(),ticket=epoch,pid=S.pid;
    if(!audio.length){notify('请添加带有原声的视频或对白，并取消静音');return;}
    const request=JSON.stringify(audio);
    const job=captionJob=new AbortController();
    pause();captionStatus();notify('正在通过豆包识别语音…',0);
    try{
      const {entries,warning}=await api('/api/projects/'+encodeURIComponent(pid)+'/cut-subtitles',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:job.signal,
        body:JSON.stringify({clips:audio,terms:captionTerms,proofread:captionProof?window.creationAgent.captionSettings():undefined})
      });
      if(!dialog.open||pid!==S.pid)return;
      if(ticket!==epoch||S.conflict||dragging||trimPreview||request!==JSON.stringify(speechTrack()))
        throw Error('时间线已改变，请重新生成字幕');
      if(!entries.length)throw Error('未识别到对白，请检查音频和识别语言');
      const lane=nextLane('caption');
      const rows=entries.map(({at,until,title})=>({uid:crypto.randomUUID(),lane,at,title,start:0,end:until-at,
        volume:1,baseline:.88,font:.052,fontFamily:captionFont,autoCaption:true}));
      change(()=>{clips().push(...rows);selected=rows[0].uid;time=rows[0].at;});
      reveal(lane);notify('已生成 '+rows.length+' 条字幕，'+(warning||'可在右侧编辑或撤销'));
    }catch(e){
      if(!job.signal.aborted&&dialog.open&&pid===S.pid)notify(e.status===404?'请重启创作台以启用字幕识别':e.message,6500);
    }finally{
      if(captionJob===job){captionJob=null;captionStatus();}
    }
  }
  function captionPanel(){
    const row=document.createElement('label'),terms=document.createElement('input');
    terms.placeholder='人名、品牌名等';terms.maxLength=500;terms.value=captionTerms;
    terms.oninput=()=>captionTerms=terms.value;
    row.append('识别热词',terms);library.append(row);
    captionSelect(library,'剧本校对',{off:['关闭'],on:['使用当前 Agent']},captionProof?'on':'off',v=>captionProof=v==='on');
    captionSelect(library,'字幕字体',captionFonts,captionFont,v=>captionFont=v);
    button(library,'一键生成字幕',generateCaptions).id='cutTranscribe';
    captionStatus();
    const note=document.createElement('p');note.className='cut-caption-note';
    note.textContent='豆包云端识别 · 自动检测语言。仅发送未静音的混合音频和热词，跳过音乐轨。开启校对后，当前 Agent 将收到字幕和剧本片段。';
    library.append(note);heading('手动添加',library);
  }
  function renderTools(){
    trial=sample=null;
    tools.replaceChildren();
    const c=current();
    const transition=tool==='转场'&&!inspectClip;
    $('#cutInspect').hidden=tool!=='转场';
    $('#cutInspect').textContent=transition?'片段属性':'转场参数';
    $('#cutPropertyTitle').textContent=transition?'转场参数':c?labels[type(c.lane)]+'属性':'片段属性';
    if(!transition)inspector();
    if(!tool)return;
    const scroll=library.querySelector('.cut-catalog')?.scrollTop||0;
    if(library.dataset.page===tool&&['文本','字幕'].includes(tool))return;
    library.dataset.page=tool;
    library.replaceChildren();
    if(tool==='文本'||tool==='字幕'){
      heading(tool,library);
      if(tool==='字幕')captionPanel();
      const input=document.createElement('textarea');input.maxLength=500;input.placeholder='输入'+tool;library.append(input);
      button(library,'添加到播放头',()=>addGenerated(tool==='字幕'?'caption':'text',input.value.trim()||tool,{fontFamily:tool==='字幕'?captionFont:'system',font:tool==='字幕'?.052:.09,baseline:tool==='字幕'?.88:.5}));
      if(tool==='字幕'){
        const file=document.createElement('input');file.type='file';file.accept='.srt';
        file.onchange=async()=>{
          const ticket=epoch,data=await file.files[0].text();if(ticket!==epoch)return;
          const seconds=t=>t.split(':').reduce((a,b)=>a*60+Number(b.replace(',','.')),0);
          const lane=nextLane('caption'),entries=[];
          for(const chunk of data.trim().split(/\r?\n\s*\r?\n/)){
            const match=chunk.match(/(\d+:\d+:\d+[,\.]\d+)\s*-->\s*(\d+:\d+:\d+[,\.]\d+).*\r?\n([\s\S]+)/);
            if(!match)continue;
            const at=seconds(match[1]),duration=seconds(match[2])-at;
            if(duration<=0||at<(entries.length?end(entries.at(-1))-.001:0)){notify('字幕时间无效或重叠');return;}
            entries.push({uid:crypto.randomUUID(),lane,at,start:0,end:duration,volume:1,title:match[3].trim(),baseline:.88,font:.052,fontFamily:captionFont});
          }
          if(!entries.length){notify('未识别到 SRT 字幕');return;}
          change(()=>{clips().push(...entries);selected=entries[0].uid;time=entries[0].at;});reveal(lane);
        };
        heading('导入 SRT 字幕',library);library.append(file);
      }
    }
    if(tool==='调色'){looksPanel(c);requestAnimationFrame(refreshSample);}
    if(tool==='转场')transitionPanel(c);
    if(tool==='转场'||tool==='调色')filterLibrary();
    const pane=library.querySelector('.cut-catalog');if(pane)pane.scrollTop=scroll;
  }
  let junctions=[],previewStop=Infinity;
  // All transition cards share two cropped frames. Cancel obsolete decoders
  // when the user switches cuts or closes the library.
  let cardFrames=null;
  function clearCardFrames(){
    cardFrames?.sources.forEach(release);cardFrames=null;
  }
  // Share a single WebGL context across the gallery and all visible lanes.
  let renderGPU;
  function gpuPaint(canvas,p,t,a,b){
    renderGPU??=CutGPU.create(document.createElement('canvas'));
    const ctx=canvas.getContext('2d');
    ctx.globalCompositeOperation='copy';
    ctx.drawImage(renderGPU(p,t,a,b,canvas.width,canvas.height),0,0);
  }
  function gpuCard(demo,frames){
    const canvas=frames[0].cloneNode(),card=demo.parentElement;
    let request,start;
    const paint=t=>gpuPaint(canvas,demo.preset,t,...frames);
    try{paint(.44);}catch(e){card.title=e.message;return;}
    demo.replaceChildren(canvas);
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    function animate(now){
      if(!card.isConnected||card.closest('[hidden]'))return;
      start??=now;
      const ms=demo.preset.seconds*1000;
      paint(Math.max(0,Math.min(1,((now-start)%(ms+440)-220)/ms)));
      request=requestAnimationFrame(animate);
    }
    card.onpointerenter=()=>{cancelAnimationFrame(request);start=null;request=requestAnimationFrame(animate);};
    card.onpointerleave=()=>{cancelAnimationFrame(request);paint(.44);};
  }
  function transitionFrames(j,grid){
    if(!j){clearCardFrames();return;}
    const pair=[j.a,j.b],times=[Math.max(j.a.start,j.a.end-1/fps()),j.b.start];
    const key=JSON.stringify(pair.map((c,i)=>[fileUrl(c.file),times[i],c.still]));
    if(cardFrames?.key!==key){
      clearCardFrames();
      const entry=cardFrames={key,sources:[]};
      entry.frames=Promise.all(pair.map((c,i)=>new Promise(resolve=>{
        const source=document.createElement(c.still?'img':'video');
        entry.sources.push(source);
        const capture=()=>{
          if(entry!==cardFrames)return;
          const w=source.videoWidth||source.naturalWidth,h=source.videoHeight||source.naturalHeight;
          if(!w||!h)return;
          const canvas=document.createElement('canvas');canvas.width=216;canvas.height=180;
          const scale=Math.max(216/w,180/h);
          canvas.getContext('2d').drawImage(source,(216-w*scale)/2,(180-h*scale)/2,w*scale,h*scale);
          resolve(canvas);
        };
        if(c.still)source.onload=capture;
        else{
          source.muted=true;source.preload='auto';
          if(times[i]>0){
            source.onloadedmetadata=()=>{source.currentTime=times[i];};
            source.onseeked=capture;
          }else source.onloadeddata=capture;
        }
        source.onerror=()=>resolve(null);
        source.src=fileUrl(c.file);
      }))).then(frames=>{
        if(entry===cardFrames)entry.sources.splice(0).forEach(release);
        return frames;
      });
    }
    cardFrames.frames.then(frames=>{
      if(!grid.isConnected||frames.includes(null))return;
      for(const demo of grid.querySelectorAll('.cut-demo')){
        if(demo.preset){gpuCard(demo,frames);continue;}
        demo.replaceChildren(...frames.map((img,i)=>{
          const canvas=img.cloneNode();canvas.getContext('2d').drawImage(img,0,0);
          canvas.style.filter=filter(pair[i]);return canvas;
        }));
      }
    });
  }
  function transitionPanel(c){
    const available=junctions.filter(j=>!locked(j.a.lane)&&!model.hidden?.[j.a.lane]);
    const related=available.filter(j=>j.a===c||j.b===c);
    const j=(related.length?related:available).slice().sort((x,y)=>Math.abs(x.at-time)-Math.abs(y.at-time))[0];
    const hint=document.createElement('p');hint.className='cut-look-hint';
    hint.textContent=!globalThis.CutPacks?'重启创作台并刷新，即可加载新版转场包':j?'选择接缝后点击转场，原声和字幕位置不变':'将两段视频或图片首尾相接，解锁并显示该轨道';
    if(!inspectClip)tools.append(hint);
    if(j&&!inspectClip){
      heading(j.preset?.name||'直接切换');
      const select=document.createElement('select');select.className='cut-version';select.ariaLabel='选择转场接缝';
      for(const entry of available){
        const text=clock(entry.at)+' · '+entry.a.title+' → '+entry.b.title;
        select.add(new Option(text,entry.a.uid,false,entry===j));
      }
      select.title=select.selectedOptions[0].text;
      select.onchange=()=>focusJoin(available[select.selectedIndex]);
      tools.append(select);
    }
    const grid=document.createElement('div');grid.className='cut-transitions';library.append(grid);
    function apply(p,duration){
      change(()=>{
        inspectClip=false;selected=j.a.uid;time=j.at;
        if(p){
          j.a.transition={id:p.id,to:j.b.uid,duration:Math.min(j.max,duration)};
          j.a.disappear=j.b.appear=0;
        }else delete j.a.transition;
      });
      reveal(j.a.lane);
    }
    for(const p of CutModel.transitions){
      const card=button(grid,p.name,()=>apply(p,p.seconds),!j);
      card.dataset.group=p.group||({mix:'叠化',black:'光效',white:'光效',left:'运镜',up:'运镜'})[p.id];card.dataset.key='join-'+p.id;
      card.setAttribute('aria-pressed',j?.preset===p);card.ariaLabel=p.name;
      const demo=document.createElement('span');demo.className='cut-demo '+p.id;
      if(p.op){demo.preset=p;demo.classList.add('gpu');}
      demo.innerHTML='<i>A</i><i>B</i>';demo.setAttribute('aria-hidden','true');
      const caption=document.createElement('small');caption.textContent=p.hint;
      card.prepend(demo);card.append(caption);
    }
    transitionFrames(j,grid);
    if(inspectClip)return;
    const preview=button(tools,'预览接缝',()=>{
      seek(Math.max(j.a.at,j.at-j.half-.65));
      previewStop=Math.min(end(j.b),j.at+j.half+.65);
      play();
    },!j);
    preview.className='cut-preview-join';
    if(j?.preset){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='range';input.min=1;input.max=Math.round(j.max*fps()/2);input.value=Math.round(j.half*fps());
      const title=document.createElement('span');input.ariaLabel='转场时长';
      input.oninput=()=>{title.textContent='时长 '+(+input.value*2/fps()).toFixed(2)+' 秒';};
      input.oninput();input.onchange=()=>apply(j.preset,+input.value*2/fps());
      label.append(title,input);tools.append(label);
      button(tools,'移除转场',()=>apply(null));
    }
    if(c&&videoLane(c.lane)&&!locked(c.lane)){
      heading('单片段淡化 · '+c.title);
      field(c,'淡入（秒）','appear',0,0,Math.min(60,length(c)));
      field(c,'淡出（秒）','disappear',0,0,Math.min(60,length(c)));
      button(tools,'清除本片段淡化',()=>patch(c,{appear:0,disappear:0}));
    }
  }
  function focusJoin(j){
    selected=j.a.uid;activeLane=j.a.lane;seek(j.at);
    panel(dialog.querySelector('[data-tool="转场"]'));draw();reveal(activeLane);
  }
  function joinButtons(row,lane){
    for(const j of junctions){
      if(j.a.lane!==lane||(!j.preset&&tool!=='转场')||locked(lane)||model.hidden?.[lane])continue;
      const b=button(row,'',()=>focusJoin(j));
      b.className='cut-join';b.style.left=j.at*px()+'px';
      b.title=(j.preset?j.preset.name+' · '+(j.half*2).toFixed(2)+' 秒':'添加转场')+' · '+j.a.title+' → '+j.b.title;
      b.setAttribute('aria-label',b.title);
      b.setAttribute('aria-pressed',!!j.preset);
      b.innerHTML='<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zM3 5l18 14V5L3 19z"/></svg>';
    }
  }
  function openInspector(){
    inspectClip=true;renderTools();sync();
  }
  function paste(lane=activeLane,at=time){
    if(!clipboard||locked(lane)||type(lane)!==type(clipboard.lane)){notify('请选择未锁定的同类轨道');return;}
    const c={...clipboard,lane,uid:crypto.randomUUID(),at:round(at)};
    if(!fits(c)){notify('粘贴位置已被占用');return;}
    change(()=>{clips().push(c);selected=c.uid;time=c.at;activeLane=lane;});openInspector();
  }
  function copy(c,cut=false){
    if(cut&&pickedClips(c).length>1){notify('剪切前请先单选片段或关闭联动');return;}
    clipboard=structuredClone(c);delete clipboard.linkId;activeLane=c.lane;
    if(cut)edit('remove');else notify('已复制，选择空位粘贴');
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
        delete duplicate.linkId;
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
    const before=JSON.stringify(model),ticket=epoch;pause();notify('正在分析所选片段…',0);
    try{
      const result=await api('/api/projects/'+encodeURIComponent(S.pid)+'/analyze-cut',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clip:c,mode})});
      if(ticket!==epoch||before!==JSON.stringify(model)||current()!==c){if(dialog.open)notify('时间线或选择已变化，分析结果未应用');return;}
      if(mode==='audio'){
        if(!result.audio||c.detached){notify('没有可分离的原声');return;}
        const a={...c,uid:crypto.randomUUID(),lane:nextLane('audio'),title:'原声 · '+c.title,linkId:c.linkId||crypto.randomUUID()};
        delete a.transition;
        change(()=>{c.detached=true;c.linkId=a.linkId;clips().push(a);selected=a.uid;activeLane=a.lane;});openInspector();reveal(a.lane);return;
      }
      const points=[c.start,...result.cuts.filter(t=>t>=c.start&&t<=c.end),c.end],parts=[];
      let at=c.at;
      for(let i=1;i<points.length;i+=mode==='scenes'?1:2){
        const start=points[i-1],stop=points[i];
        if((stop-start)/(c.speed||1)<1/fps())continue;
        const part={...c,uid:crypto.randomUUID(),at:round(at),start,end:stop};parts.push(part);at=end(part);
      }
      if(!parts.length||!result.cuts.length){notify('未找到可用的切点');return;}
      change(()=>{model.clips=clips().filter(x=>x!==c).concat(parts);selected=parts[0].uid;time=c.at;});
      notify('已保留 '+parts.length+' 个片段，可撤销');
    }catch(e){if(ticket===epoch)notify(e.message,6500);}
  }
  const peaks=new Map(),levels=new WeakMap(),waveQueue=[];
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
      const pending=peaks.get(key),data=await pending;
      if(data)levels.set(pending,data);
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
  const guide=document.createElement('i');
  guide.style.cssText='position:absolute;top:0;bottom:0;width:2px;background:#49e4d6;z-index:8;pointer-events:none';
  function showGuide(edge){
    if(edge==null){guide.remove();return;}
    guide.style.left='calc(var(--gutter) + '+edge*px()+'px)';
    if(guide.parentNode!==track)track.append(guide);
  }
  let trimPreview=null,dragging=null;
  function trimHandle(b,c,left){
    const handle=document.createElement('i');handle.className=left?'cut-left':'cut-right';handle.title=left?'裁剪开头':'裁剪结尾';b.append(handle);
    handle.onclick=e=>e.stopPropagation();
    handle.onpointerdown=e=>{
      if(e.button||locked(c.lane))return;
      pause();e.preventDefault();e.stopPropagation();handle.setPointerCapture(e.pointerId);
      const limit=c.still||!c.file?86400:clipInfo(c)?.duration??c.end;
      const before=time,view=$('#cutScroll'),scroll=view.scrollLeft,scale=px();
      const media=b.querySelectorAll('canvas,img');
      const wave=b.querySelector('.cut-wave');
      if(wave)wave.style.width=length(c)*scale+'px';
      let next;
      handle.onpointermove=ev=>{
        const delta=(ev.clientX-e.clientX+view.scrollLeft-scroll)/scale;
        const ripple=prefs.Magnet&&c.lane==='main';
        let candidate=CutModel.trimRange(c,left,delta,fps(),limit,ripple);
        const raw=candidate;
        if(prefs.Snap&&!ev.shiftKey)candidate=CutModel.snapTrim(clips(),c,candidate,left,scale,fps(),limit,ripple,model.markers);
        if(!ripple&&!fits(candidate)){next=null;guide.remove();return;}
        showGuide(candidate===raw?null:left?candidate.at:end(candidate));
        next=candidate;
        b.style.left=next.at*scale+'px';b.style.width=length(next)*scale+'px';
        for(const el of media)el.style.transform='translateX('+((c.at-next.at)*scale)+'px)';
        time=Math.max(0,left?next.at:end(next)-Math.min(1/fps(),length(next)));
        trimPreview={clip:c,source:left?next.start:next.end-Math.min(next.end-next.start,(c.speed||1)/fps())};
        notify((left?'入点 ':'出点 ')+clock(type(c.lane)==='caption'?(left?next.at:end(next)):(left?next.start:next.end))+' · 保留 '+clock(length(next)),0);
        sync();
      };
      const finish=commit=>{
        handle.onpointermove=handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=null;
        guide.remove();trimPreview=null;notify('');
        if(!commit||!next||!clips().includes(c)||next.start===c.start&&next.end===c.end){time=before;draw();return;}
        change(()=>{
          CutModel.applyTrim(clips(),c,next,prefs.Magnet);selected=c.uid;
          time=left?c.at:Math.max(c.at,end(c)-1/fps());
        });
      };
      handle.onpointerup=()=>finish(true);
      handle.onpointercancel=handle.onlostpointercapture=()=>finish(false);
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
  const metadata=new Map(),mediaInfo=new Map(),players=new Map();
  const clipInfo=c=>mediaInfo.get(fileUrl(c.file))||assets.find(n=>n.file===c.file);
  let assets=[],model,selected='',time=0,playing=false,startClock=0,frame,undo=[],redo=[],epoch=0,signature='',exporting=false;
  const clips=()=>model.clips;
  const total=()=>Math.max(0,...clips().map(end));
  const current=()=>clips().find(c=>c.uid===selected);
  const px=()=>Number($('#cutZoom').value);
  const assetDuration=t=>[Math.floor(t/60),Math.floor(t%60)].map(v=>String(v).padStart(2,'0')).join(':');
  const clock=t=>Math.floor(t/60)+':'+(t%60).toFixed(2).padStart(5,'0');
  let kind='', muted=false;
  const settings=()=>model.output||{ratio:'原始',size:0,fps:30};
  const fps=()=>settings().fps;
  function timecode(seconds){
    const rate=fps(),frames=Math.round(seconds*rate),whole=Math.floor(frames/rate);
    return [Math.floor(whole/3600),Math.floor(whole/60)%60,whole%60,frames%rate]
      .map(v=>String(v).padStart(2,'0')).join(':');
  }
  function configure(patch){
    if(assets.length||clips().length)change(()=>model.output={...settings(),...patch});
  }
  for(const ratio of ['21:9','16:9','4:3','1:1','3:4','9:16','原始']){
    const b=document.createElement('button'),box=document.createElement('i');
    const [w,h]=ratio.split(':').map(Number);
    box.style.aspectRatio=w/h||1.5;
    box.style[w<h?'height':'width']='17px';
    $('#cutViewRatio').add(new Option(ratio,ratio));
    b.append(box,ratio);b.onclick=()=>configure({ratio});$('#cutRatios').append(b);
  }
  $('#cutSize').onchange=e=>configure({size:+e.target.value});
  $('#cutRate').onchange=e=>configure({fps:+e.target.value});
  let inspectClip=false;
  $('#cutInspect').onclick=()=>{inspectClip=!inspectClip;renderTools();sync();};
  function panel(button){
    inspectClip=false;
    library.scrollTop=0;
    const pane=library.querySelector('.cut-catalog');if(pane)pane.scrollTop=0;
    const wasTransition=tool==='转场';
    if(wasTransition)clearCardFrames();
    const config=button.id==='cutSettings';
    tool=button.dataset.tool||'';
    $('#cutConfig').hidden=!config;library.hidden=!tool;dialog.querySelector('.cut-bin').hidden=config||!!tool;
    dialog.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-pressed',b===button));
    if(!config&&!tool){
      kind=button.dataset.bin;$('#cutSearch').value='';
      $('#cutKind').hidden=!!kind;$('#cutKind').value=kind;
      $('#cutSources').hidden=$('#cutImport').hidden=!!kind;
      dialog.querySelector('.cut-bin h3').hidden=!kind;
      drawAssets();
    }
    if(model&&(wasTransition||tool==='转场')){
      track.querySelectorAll('.cut-join').forEach(b=>b.remove());
      for(const row of track.querySelectorAll('.cut-row[data-lane]'))joinButtons(row,row.dataset.lane);
    }
    renderTools();if(model)sync();
  }
  dialog.querySelectorAll('nav button').forEach(b=>b.onclick=()=>panel(b));
  const paths={
    Export:'M12 15V3m-5 5 5-5 5 5M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6',
    Full:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6M4 4l6 6m4 4 6 6M20 4l-6 6m-4 4-6 6',Mute:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14',
    Silent:'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',Play:'M6 3v18l14-9z',Pause:'M7 4h3v16H7zM15 4h3v16h-3z'
  };
  function icon(id,type=id,label){
    const b=$('#cut'+id),title=label||b.title||b.textContent;
    b.title=title;b.setAttribute('aria-label',title);
    b.innerHTML='<svg viewBox="0 0 24 24"><path d="'+paths[type]+'"/></svg>';
    if(id==='Export'){
      const caption=document.createElement('span');
      caption.textContent=title;
      b.append(caption);
    }
  }
  for(const id of Object.keys(paths))if(id!=='Mute'&&$('#cut'+id))icon(id);
  let multi=new Set(),skimTime=null,recording=null;
  const skimLine=document.createElement('i');skimLine.className='cut-skim-line';
  function pickedClips(c=current(),linked=true){
    if(!c||locked(c.lane))return [];
    const picked=multi.has(c.uid)?clips().filter(x=>multi.has(x.uid)&&!locked(x.lane)):[c];
    if(!linked||!toolbar.flags.Link)return picked;
    const links=new Set(picked.map(x=>x.linkId).filter(Boolean));
    return links.size?clips().filter(x=>picked.includes(x)||(links.has(x.linkId)&&!locked(x.lane))):picked;
  }
  function endSkim(){
    if(skimTime===null)return;
    skimTime=null;skimLine.remove();
    if(dialog.open)sync();
  }
  function marker(at){
    const frame=Math.round(at*fps()),value=frame/fps();
    const markers=model.markers||[],found=markers.findIndex(x=>Math.round(x*fps())===frame);
    change(()=>{model.markers=found<0?[...markers,value].sort((a,b)=>a-b):markers.filter((_,i)=>i!==found);});
    notify((found<0?'已添加标记 · ':'已移除标记 · ')+timecode(value));
  }
  function jump(dir){
    const list=(model.markers||[]).filter(x=>x<=total()+.001&&(x-time)*dir>.001);
    const at=dir>0?list[0]:list.at(-1);
    if(at==null){notify('该方向没有标记');return;}
    seek(at);$('#cutScroll').scrollLeft=Math.max(0,at*px()-120);
  }
  const toolbar=CutToolbar.init(dialog,{
    endSkim,jump,refresh:()=>draw(),count:()=>pickedClips(current(),false).length,
    hasLink:()=>pickedClips().some(c=>c.linkId),
    link(on){
      const group=pickedClips(current(),!on),id=crypto.randomUUID();
      change(()=>{for(const c of group)if(on)c.linkId=id;else delete c.linkId;});
    }
  });
  const prefs=toolbar.flags;
  $('#cutMarker').onclick=()=>marker(time);
  track.addEventListener('pointermove',e=>{
    if(!prefs.Skim||playing||dragging||e.buttons||e.target.closest('strong,.cut-ruler'))return endSkim();
    const left=track.getBoundingClientRect().left+80;
    const value=(e.clientX-left)/px();
    if(value<0||value>=total())return endSkim();
    skimTime=value;skimLine.style.left=80+value*px()+'px';
    if(!skimLine.isConnected)track.append(skimLine);
    sync();
  });
  track.addEventListener('pointerleave',endSkim);
  track.addEventListener('pointerdown',endSkim,true);
  $('#cutRecord').onclick=async()=>{
    const b=$('#cutRecord');
    if(recording){recording.stop?.();return;}
    pause();
    const start=time,pid=S.pid,session={controller:new AbortController()};
    recording=session;b.disabled=true;
    const valid=()=>dialog.open&&pid===S.pid&&recording===session;
    try{
      const audio=await CutRecord(session.controller.signal,stop=>{
        session.stop=()=>{b.disabled=true;stop();};
        b.disabled=false;toolbar.recording(true);notify('正在录音 · 再次点击麦克风停止并加入音轨',0);
      });
      if(!audio||!valid())return;
      const {file}=audio;
      toolbar.recording(false);notify('正在保存录音…',0);
      const result=await upload(file,pid);
      if(!valid())return;
      const node={kind:'audio',file:result.file,title:file.name.slice(0,-4)};
      const data=await info(node);
      if(!valid())return;
      peaks.set(fileUrl(node.file),Promise.resolve(audio.peaks));
      const n={...addNode(node),...data};
      assets.push(n);insert(n,nextLane('audio'),start);drawAssets();
      notify('录音已加入音轨 · '+clock(n.duration));
    }catch(e){
      if(valid())notify(e.name==='NotAllowedError'?'未获麦克风权限，请在系统或浏览器中允许录音':'录音失败 · '+e.message,6500);
    }finally{
      if(recording===session){recording=null;b.disabled=false;toolbar.recording(false);}
    }
  };
  let lastCaptionClick;
  function pickPiece(e,c,row,position){
    const at=e.detail?Math.max(c.at,Math.min(end(c)-.001,position(e,row))):c.at;
    const mode=toolbar.mode;
    if(locked(c.lane)){notify('轨道已锁定');return;}
    activeLane=c.lane;
    if(mode==='left'||mode==='right'){
      multi=new Set(CutModel.selectSide(clips(),c,mode,model.locks).map(x=>x.uid));
    }else if(mode==='select'&&(e.metaKey||e.ctrlKey||e.shiftKey)){
      if(!multi.size&&current()&&!locked(current().lane))multi.add(selected);
      if(multi.has(c.uid))multi.delete(c.uid);else multi.add(c.uid);
      selected=multi.has(c.uid)?c.uid:[...multi].at(-1)||'';draw();return;
    }else multi.clear();
    selected=c.uid;seek(at);inspectClip=tool!=='转场'||!videoLane(c.lane);
    if(mode==='blade'){edit('split');draw();return;}
    draw();
    if(mode==='select'&&type(c.lane)==='caption'){
      tools.scrollTop=0;
      if(lastCaptionClick?.uid===c.uid&&e.timeStamp-lastCaptionClick.stamp<500)focusCaption();
      lastCaptionClick={uid:c.uid,stamp:e.timeStamp};
    }else lastCaptionClick=null;
  }
  const meter=$('#cutMute'),monitor=dialog.querySelector('.cut-monitor');
  // Timeline analysis supplies one mixed peak every 20 ms.
  function showLevel(t){
    let peak=0;
    if(playing&&!muted)for(const c of clips()){
      if(c.still||c.detached||model.mutes?.[c.lane]||t<c.at||t>=end(c)||!c.file)continue;
      const samples=levels.get(peaks.get(fileUrl(c.file)));
      if(samples)peak+=(samples[Math.floor(local(c,t)*50)]||0)*(c.volume??1)*fade(c,t,c.fadeIn,c.fadeOut);
    }
    const value=Math.min(5,Math.ceil(5*Math.sqrt(peak/255)))*20+'%';
    if(meter.style.getPropertyValue('--level')!==value)meter.style.setProperty('--level',value);
  }
  meter.onclick=()=>{
    muted=!muted;
    meter.setAttribute('aria-pressed',String(muted));
    meter.title=muted?'取消静音':'预览静音';
    meter.setAttribute('aria-label',meter.title);
    sync();
  };
  const viewZoom=$('#cutViewZoom'),viewRatio=$('#cutViewRatio');
  viewZoom.onchange=()=>{
    stage.style.setProperty('--view-scale',viewZoom.value);
    viewZoom.parentElement.classList.toggle('active',viewZoom.value!=='1');
  };
  viewRatio.onchange=()=>configure({ratio:viewRatio.value});
  $('#cutQuality').onclick=()=>smooth.click();
  $('#cutFull').onclick=()=>document.fullscreenElement?document.exitFullscreen():monitor.requestFullscreen();
  monitor.addEventListener('fullscreenchange',()=>{
    const full=document.fullscreenElement===monitor;
    icon('Full','Full',full?'退出全屏':'全屏预览');
    if(full)$('#cutFull path').setAttribute('d','M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3M3 3l6 6m6 6 6 6M21 3l-6 6m-6 6-6 6');
  });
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
    while(!playing&&workers<2&&queue.length){
      const canvas=queue.shift();if(!canvas.isConnected)continue;
      workers++;paint(canvas).finally(()=>{workers--;pump();});
    }
  }
  async function paint(canvas){
    const {url,start,step}=canvas.dataset,ctx=canvas.getContext('2d');
    const video=document.createElement('video');video.muted=true;
    try{
      for(let x=0;x<canvas.width&&canvas.isConnected&&dialog.open;x+=160){
        if(playing){queue.push(canvas);break;}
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
  const work=dialog.querySelector('.cut-work');
  for(const side of ['left','right','bottom']){
    const vertical=side!=='bottom',right=side==='right';
    const grip=document.createElement('div');
    grip.dataset.side=side;
    grip.className=vertical?'cut-side-grip':'cut-track-grip';
    grip.title=vertical?'拖动调整'+(right?'属性':'素材')+'面板宽度，双击恢复默认':'拖动调整时间线高度';
    grip.setAttribute('role','separator');grip.setAttribute('aria-label',grip.title);
    grip.setAttribute('aria-orientation',vertical?'vertical':'horizontal');
    const panel=vertical?work.querySelector(right?'.cut-details':'.cut-library'):$('#cutScroll');
    const property=right?'--details':'--bin';
    (vertical?work:$('#cutToolbar')).append(grip);
    let start;
    grip.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary)return;
      e.preventDefault();grip.setPointerCapture(e.pointerId);
      const box=panel.getBoundingClientRect();
      start={x:e.clientX,y:e.clientY,width:box.width,height:box.height};
      if(vertical){
        const player=monitor.getBoundingClientRect().width;
        const min=parseFloat(getComputedStyle(work).getPropertyValue('--player-min'));
        start.max=work.querySelector('.cut-side-grip[data-side=right]').offsetWidth?box.width+player-min:work.clientWidth;
        work.classList.add('is-resizing');
      }
    };
    grip.onpointermove=e=>{
      if(!start||!grip.hasPointerCapture(e.pointerId))return;
      if(vertical){
        const width=start.width+(e.clientX-start.x)*(right?-1:1);
        work.style.setProperty(property,Math.max(0,Math.min(start.max,width))+'px');
      }else panel.style.height=Math.max(180,Math.min(innerHeight-250,start.height+start.y-e.clientY))+'px';
    };
    grip.onlostpointercapture=()=>{start=null;work.classList.remove('is-resizing');};
    if(vertical)grip.ondblclick=()=>work.style.removeProperty(property);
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
          if(ok && Number.isFinite(data.duration) && data.duration>0){mediaInfo.set(url,data);resolve(data);}else reject(Error(n.title));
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
  const signatureOf=(list,saved)=>JSON.stringify([S.pid,list.map(n=>[n.id,n.file,n.title,CutModel.assetSource(n),n.kind==='video'?n.versions?.map(v=>[v.v,v.file]):null]),saved]);
  const smooth=$('#cutSmooth');
  let cached=null,proxy=null,useCache=true,building=false;
  function previewKey(spec){
    return JSON.stringify([spec,spec.clips.map(c=>S.bust[c.file]||null),
      spec.clips.map(c=>c.transition&&CutModel.transitions.find(p=>p.id===c.transition.id)?.version)]);
  }
  function matchPreview(){
    const spec=CutModel.previewSpec(model);
    const valid=cached&&cached.key===previewKey(spec);
    proxy=valid&&useCache?{uid:'preview:'+cached.file,file:cached.file,lane:'main',
      at:0,start:0,end:Math.max(...spec.clips.map(end)),volume:1,title:'流畅预览'}:null;
    updatePreviewButton(spec,valid);
  }
  function updatePreviewButton(spec,valid){
    smooth.disabled=building||!spec.clips.length;
    smooth.setAttribute('aria-busy',String(building));
    smooth.querySelector('span').textContent=building?'生成预览中':proxy?'流畅预览中':valid?'启用流畅预览':'生成流畅预览';
    smooth.setAttribute('aria-label',smooth.querySelector('span').textContent);
    smooth.title=!spec.clips.length?'添加片段后可生成流畅预览':proxy?'切换为实时多轨预览':'预合成画面和声音，字幕仍可编辑';
    smooth.setAttribute('aria-pressed',String(!!proxy));
    const quality=$('#cutQuality');
    quality.disabled=smooth.disabled;
    quality.textContent=building?'生成':proxy?'流畅':'原画';
    quality.title=proxy?'切换到原画':smooth.querySelector('span').textContent;
    quality.setAttribute('aria-label',quality.title);
  }
  async function loadPreview(ticket){
    const pid=S.pid;
    try{
      const local=JSON.parse(localStorage.getItem('cutPreview:'+pid)||'null');
      if(local?.key===previewKey(CutModel.previewSpec(model))&&local.file?.startsWith('exports/')){
        cached=local;if(!playing){matchPreview();sync();}return;
      }
    }catch{}
    try{
      const r=await fetch(fileUrl('exports/preview/current.json'),{cache:'no-store'});
      if(!r.ok)return;
      const {clips,output,file}=await r.json();
      if(ticket!==epoch||pid!==S.pid||cached||!file?.startsWith('exports/preview/'))return;
      if(clips.some(c=>S.bust[c.file]))return;
      cached={key:previewKey({clips,output}),file};
      if(!playing){matchPreview();sync();}
    }catch{/* Preview cache is optional. */}
  }
  smooth.onclick=async()=>{
    pause();
    if(proxy||cached?.key===previewKey(CutModel.previewSpec(model))){
      useCache=!proxy;matchPreview();sync();return;
    }
    const pid=S.pid,spec=CutModel.previewSpec(model),key=previewKey(spec);
    building=true;matchPreview();
    try{
      const result=await api('/api/projects/'+encodeURIComponent(pid)+'/export-cut',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...spec,preview:true})});
      if(pid!==S.pid||!dialog.open)return;
      cached={key,file:result.file};useCache=true;
      // Older running services return a normal export path until restarted.
      if(!result.file.startsWith('exports/preview/')){
        try{localStorage.setItem('cutPreview:'+pid,JSON.stringify(cached));}catch{}
      }
      notify(key!==previewKey(CutModel.previewSpec(model))?'剪辑已变更，请重新生成预览':
        playing?'预览已生成，下次播放时启用':'预览已生成');
    }catch(e){if(pid===S.pid)notify('预览生成失败：'+e.message,6500);}
    finally{
      building=false;
      if(dialog.open && playing){
        const currentSpec=CutModel.previewSpec(model);
        updatePreviewButton(currentSpec,cached?.key===previewKey(currentSpec));
      }else if(dialog.open){matchPreview();sync();}
    }
  };
  function save(){
    S.project.cutTimeline=structuredClone(model);
    signature=signatureOf(sequence(),model);markDirty();
  }
  function change(fn){
    menu.hidden=true;notify('');pause();redo=[];
    undo.push(structuredClone(model));if(undo.length>80)undo.shift();
    CutModel.compact(model);
    fn();CutModel.compact(model);activeLane=current()?.lane||activeLane;
    save();draw();
  }
  function fits(c){
    return !clips().some(other=>other.uid!==c.uid && other.lane===c.lane && c.at<end(other)-.001 && other.at<end(c)-.001);
  }
  function insert(n,lane,at){
    if(locked(lane)||type(lane)!==(n.kind==='audio'?'audio':'video')){notify('请选择同类型轨道。');return;}
    const c={...piece(n,lane,at),at};
    if(!fits(c)){notify('该位置已有片段，请放到轨道空白处。');return;}
    change(()=>{clips().push(c);selected=c.uid;activeLane=lane;time=c.at;});reveal(lane);notify('');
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
    // Restore metadata for historical takes without adding them to the media bin.
    const historical=clips().filter(c=>videoLane(c.lane)&&!c.still&&c.file&&!clipInfo(c));
    if(historical.length){
      await Promise.allSettled(historical.map(c=>info({...c,kind:'video'})));
      if(ticket!==epoch||!dialog.open)return;
    }
    if(!assetGroup&&assets.length)assetGroup=assets.some(n=>CutModel.assetSource(n)==='imported')?'imported':'generated';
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
    CutModel.migrateCaptions(model);
    if(!current())selected=clips().find(c=>c.lane==='main')?.uid||clips()[0]?.uid||'';
    activeLane=current()?.lane||'main';
    drawAssets();draw();reveal(activeLane);loadPreview(ticket);
    const failed=list.filter((_,i)=>results[i].status==='rejected');
    notify(failed.length?'无法读取：'+failed.map(n=>n.title).join('、'):'',6500);
  }
  let assetGroup='',savedAssets=new Set();
  const mediaKey=()=> 'cutAssetFavorites:'+S.pid;
  const assetKey=n=>JSON.stringify([n.id,n.file]);
  for(const choice of $('#cutSources').children)choice.onclick=()=>{
    assetGroup=choice.dataset.source;
    dialog.querySelector('.cut-media').scrollTop=0;
    drawAssets();
  };
  async function importMedia(files){
    const media=files.filter(f=>kindOfFile(f.name,f.type)!=='text');
    if(!media.length)return;
    const pid=S.pid,center=viewCenter();
    panel($('#cutRail [data-bin=""]'));
    assetGroup='imported';drawAssets();
    await importFiles(media,center.x,center.y);
    if(dialog.open&&S.pid===pid)await refresh();
  }
  $('#cutImport').onclick=()=>$('#cutFiles').click();
  $('#cutFiles').onchange=e=>{
    const files=Array.from(e.target.files);e.target.value='';
    importMedia(files);
  };
  dialog.addEventListener('paste',e=>{
    if(e.target.closest('input,textarea,select,[contenteditable=true],#agentPanel')||!e.clipboardData?.files.length)return;
    e.preventDefault();importMedia(Array.from(e.clipboardData.files));
  });
  function drawAssets(){
    const list=$('#cutAssets');list.replaceChildren();
    const music=$('#cutSources').hidden,group=assetGroup||'imported';
    for(const choice of $('#cutSources').children)choice.setAttribute('aria-pressed',choice.dataset.source===group);
    const query=$('#cutSearch').value.trim().toLowerCase();
    const matches=assets.filter(n=>(music||(group==='saved'?savedAssets.has(assetKey(n)):CutModel.assetSource(n)===group))&&
      (!kind||n.kind===kind)&&[n.title,n.file.split('/').pop()].some(s=>s?.toLowerCase().includes(query)));
    if(!matches.length){
      const empty=document.createElement('p');
      empty.textContent=query||kind?'没有匹配的素材':group==='saved'?'点击素材左上角的星标收藏':
        group==='generated'?'暂无 AI 生成的素材':'点击 ＋ 导入，或粘贴图片和视频';
      list.append(empty);
    }
    matches.forEach(n=>{
      const b=document.createElement('button');b.draggable=true;b.title='拖到轨道，或点击追加到轨尾';
      const thumb=document.createElement(n.kind==='video'?'video':n.kind==='image'?'img':'i');
      if(n.kind==='video'){thumb.preload='metadata';thumb.muted=true;setVideoPreview(thumb,n);}else if(n.kind==='image'){thumb.loading='lazy';thumb.src=fileUrl(n.file);}else thumb.textContent='♫';
      const label=document.createElement('span'),duration=document.createElement('small');label.textContent=n.title;duration.textContent=assetDuration(n.duration);b.title=n.title+' · 点击追加，或拖到轨道';b.append(thumb,label,duration);
      const card=document.createElement('div');card.className='cut-media-card';card.append(b);list.append(card);
      if(!music){
        const key=assetKey(n),star=document.createElement('button');
        star.className='cut-media-star';
        function updateStar(){
          const saved=savedAssets.has(key);
          star.textContent=saved?'★':'☆';star.setAttribute('aria-pressed',saved);
          star.ariaLabel=star.title=(saved?'取消收藏':'收藏')+' · '+n.title;
        }
        star.onclick=()=>{
          if(savedAssets.has(key))savedAssets.delete(key);else savedAssets.add(key);
          try{localStorage.setItem(mediaKey(),JSON.stringify([...savedAssets]));}catch{notify('本次收藏仅在当前窗口有效');}
          if(group==='saved')drawAssets();else updateStar();
        };
        updateStar();card.append(star);
      }
      thumb.draggable=false;
      b.ondragstart=e=>{
        dragging={asset:n,c:piece(n,n.kind==='audio'?'voice':'main',0),offset:0};
        e.dataTransfer.setData('application/x-film-asset',n.id);
      };
      b.ondragend=finishDrag;
      b.onclick=()=>{const preferred=n.kind==='audio'?($('#cutKind').hidden?'music':'voice'):n.kind==='image'?'overlay':'main';
        const lane=names()[preferred]?preferred:Object.keys(names()).find(l=>type(l)===type(preferred)&&!locked(l))||preferred;
        insert(n,lane,Math.max(0,...clips().filter(c=>c.lane===lane).map(end)));};
    });
  }
  let master=null,upcoming=null,manualScroll=false;
  function pause(){
    previewStop=Infinity;
    playing=false;master=null;cancelAnimationFrame(frame);
    players.forEach(el=>el.pause?.());
    if(upcoming){release(upcoming.el);upcoming=null;}
    icon('Play','Play','播放');showLevel(time);pump();
    if(sample)requestAnimationFrame(refreshSample);
  }
  function preloadNext(t){
    if(upcoming&&upcoming.clip.at>t)return;
    if(upcoming){release(upcoming.el);upcoming=null;}
    let next;
    for(const c of clips())if(c.lane==='main'&&!c.still&&c.at>t&&c.at-t<2&&(!next||c.at<next.at))next=c;
    if(!next)return;
    const el=document.createElement('video');
    el.preload='auto';el.muted=true;el.playsInline=true;
    upcoming={el,clip:next};
    el.onloadedmetadata=()=>{if(upcoming?.el===el&&next.start)el.currentTime=next.start;};
    el.src=fileUrl(next.file);
  }
  function textCanvas(c,canvas=document.createElement('canvas')){
    canvas.width=W;canvas.height=H;
    const ctx=canvas.getContext('2d'),size=Math.round((c.font||.06)*H);
    ctx.font='600 '+size+'px '+(captionFonts[c.fontFamily]||captionFonts.system)[1];ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.strokeStyle='#000b';ctx.lineWidth=Math.max(2,size*.075);ctx.fillStyle=c.color||'white';
    const lines=c.title.split('\n');
    if(type(c.lane)==='caption'&&lines.length===1&&ctx.measureText(c.title).width>W*.95){
      const chars=Array.from(c.title),mid=Math.ceil(chars.length/2);
      lines.splice(0,1,chars.slice(0,mid).join(''),chars.slice(mid).join(''));
    }
    lines.forEach((line,i)=>{
      const y=H*c.baseline+size*1.2*(i-(lines.length-1)/2);
      ctx.strokeText(line,W/2,y,W*.95);ctx.fillText(line,W/2,y,W*.95);
    });
    return canvas;
  }
  function filter(c){
    const look=c.look?lookFilter(c):'';
    if((c.brightness??1)===1&&(c.contrast??1)===1&&(c.saturation??1)===1)return look;
    return look+' brightness('+(c.brightness??1)+') contrast('+(c.contrast??1)+') saturate('+(c.saturation??1)+')';
  }
  function place(el,c,t){
    const r=rect(c,W,H);
    el.frameOpacity=(c.opacity??1)*fade(c,t,c.appear,c.disappear);
    Object.assign(el.style,{left:r.x/W*100+'%',top:r.y/H*100+'%',width:r.w/W*100+'%',height:r.h/H*100+'%',
      opacity:el.paintFrame?0:el.frameOpacity,filter:filter(c),zIndex:2*z(c.lane)+1});
    if(el.paintFrame)layoutFrame(el);
  }
  function release(el){
    if(el.frameRequest!=null)el.cancelVideoFrameCallback?.(el.frameRequest);
    el.onloadeddata=el.onseeked=el.oncanplay=el.paintFrame=el.frameClip=null;
    el.onload=el.onloadedmetadata=el.onerror=null;el.pause?.();el.removeAttribute('src');el.load?.();el.remove();
  }
  const surface=CutModel.frameSurface(picture);
  function layoutFrame(el){
    const canvas=surface.current(el);
    if(!canvas)return;
    const css=el.style.cssText;
    if(canvas.frameStyle!==css||canvas.frameOpacity!==el.frameOpacity){
      canvas.frameStyle=css;canvas.frameOpacity=el.frameOpacity;
      canvas.style.cssText=css;
      canvas.style.opacity=el.frameOpacity;
      canvas.style.pointerEvents='none';
    }
    canvas.classList.toggle('chosen',el.classList.contains('chosen'));
  }
  function bindMain(el){
    const paint=stamp=>{
      if(players.get('main')!==el||el.hidden||!el.frameClip)return;
      surface.paint(el,el.frameClip,stamp);
      layoutFrame(el);
    };
    // load/seek events also cover paused scrubbing and preloaded first frames.
    el.paintFrame=()=>paint(el.currentTime);
    el.onloadeddata=el.onseeked=el.oncanplay=el.paintFrame;
    if(el.requestVideoFrameCallback){
      const present=(_,meta)=>{
        if(players.get('main')!==el)return;
        el.lastPresentation=performance.now();
        paint(meta.mediaTime);
        el.frameRequest=el.requestVideoFrameCallback(present);
      };
      el.frameRequest=el.requestVideoFrameCallback(present);
    }
  }
  // Preload the opposite edge on each side so scrubbing does not play
  // either clip's sound twice. Keep these players out of the audio clock.
  const edges=new Map();
  function edgePlayer(c,source){
    const key=JSON.stringify([c.uid,c.file,source]);
    let el=edges.get(key);
    if(!el){
      el=document.createElement(c.still?'img':'video');
      el.muted=true;el.playsInline=true;el.preload='auto';el.draggable=false;
      if(!c.still)el.onloadedmetadata=()=>{el.currentTime=source;};
      el.src=fileUrl(c.file);edges.set(key,el);
    }
    el.used=true;
    return el;
  }
  const gpuLayers=new Map(),gpuSources=[0,1].map(()=>document.createElement('canvas'));
  function gpuJoin(j,el,edge,before,progress,t){
    const sources=before?[el,edge]:[edge,el];
    for(const source of sources){
      if(!(source.videoWidth||source.naturalWidth)||source.readyState<2||source.seeking){
        if(!playing&&!source.pendingJoin){
          source.pendingJoin=true;
          const event=source.seeking?'seeked':source.tagName==='IMG'?'load':'loadeddata';
          source.addEventListener(event,()=>{
            source.pendingJoin=false;
            if(dialog.open&&!playing)requestAnimationFrame(()=>{if(dialog.open&&!playing)sync();});
          },{once:true});
        }
        return false;
      }
    }
    const lane=j.a.lane,scale=Math.min(1,1280/Math.max(W,H));
    const w=Math.round(W*scale),h=Math.round(H*scale);
    for(const [i,src] of sources.entries()){
      const c=i?j.b:j.a,r=rect(c,w,h),input=gpuSources[i];
      if(input.width!==w||input.height!==h){input.width=w;input.height=h;}
      const ctx=input.getContext('2d'),sw=src.videoWidth||src.naturalWidth,sh=src.videoHeight||src.naturalHeight;
      const fit=Math.min(r.w/sw,r.h/sh);
      ctx.clearRect(0,0,w,h);ctx.save();
      ctx.filter=filter(c).trim()||'none';
      ctx.globalAlpha=(c.opacity??1)*(src===el?fade(c,t,c.appear,c.disappear):1);
      ctx.drawImage(src,r.x+(r.w-sw*fit)/2,r.y+(r.h-sh*fit)/2,sw*fit,sh*fit);
      ctx.restore();
    }
    let out=gpuLayers.get(lane);
    if(!out){
      out=document.createElement('canvas');gpuLayers.set(lane,out);picture.append(out);
      out.className='cut-gpu-frame';out.style.cssText='inset:0;width:100%;height:100%;pointer-events:none';
    }
    if(out.width!==w||out.height!==h){out.width=w;out.height=h;}
    gpuPaint(out,j.preset,progress,...gpuSources);
    out.hidden=false;out.style.zIndex=2*z(lane)+2;
    el.frameOpacity=0;el.style.opacity=0;
    if(el.paintFrame)layoutFrame(el);
    return true;
  }
  function previewJoins(t,enabled){
    for(const canvas of gpuLayers.values())canvas.hidden=true;
    for(const el of edges.values()){el.used=false;el.hidden=true;}
    if(enabled)for(const j of junctions){
      if(!j.preset||model.hidden?.[j.a.lane]||Math.abs(t-j.at)>j.half+.65)continue;
      const before=t<j.at,primary=before?j.a:j.b;
      const el=players.get(primary.lane);
      if(!el||el.dataset.uid!==primary.uid)continue;
      const {other,source,axis}=CutModel.joinFrame(j,before,fps());
      const id=j.preset.id,dip=id==='black'||id==='white';
      const edge=dip?null:edgePlayer(other,source);
      if(!dip&&before)edgePlayer(j.a,CutModel.joinFrame(j,false,fps()).source);
      if(Math.abs(t-j.at)>j.half)continue;
      const progress=.5+(t-j.at)/(2*j.half);
      if(j.preset.op){
        try{if(gpuJoin(j,el,edge,before,progress,t))continue;}
        catch(e){notify('实时转场暂用叠化，请生成流畅预览 · '+e.message,6500);}
      }
      if(dip){
        const factor=Math.abs(2*progress-1);
        el.style.filter+=' '+(id==='black'?'brightness('+factor+')':'invert(1) brightness('+factor+') invert(1)');
      }else{
        if(!edge.isConnected)picture.append(edge);
        edge.hidden=false;edge.style.pointerEvents='none';
        place(edge,other,before?other.at:end(other));
        edge.style.zIndex=2*z(other.lane)+2;edge.style.opacity=other.opacity??1;
        if(axis){
          const move=(node,amount)=>{
            const prop=axis==='x'?'left':'top';
            node.style[prop]=(parseFloat(node.style[prop])+amount*100)+'%';
          };
          move(el,(before?0:1)-progress);move(edge,(before?1:0)-progress);
        }else edge.style.opacity=(other.opacity??1)*(before?progress:1-progress);
      }
      if(el.paintFrame)layoutFrame(el);
    }
    for(const [key,el] of edges)if(!el.used){release(el);edges.delete(key);}
  }
  function sync(){
    const t=skimTime??(time===total()&&time>0?Math.max(0,time-.001):time);
    const single=!trimPreview&&proxy&&t<proxy.end&&(tool!=='调色'&&playing);
    const active=clips().filter(c=>(!single||isText(c.lane))&&c.at<=t+1e-7&&t+1e-7<end(c)).sort((a,b)=>z(a.lane)-z(b.lane));
    if(trimPreview){
      const c=trimPreview.clip;
      for(let i=active.length-1;i>=0;i--)if(active[i].lane===c.lane)active.splice(i,1);
      active.push(c);
    }
    if(single)active.unshift(proxy);
    if(!active.some(c=>c.lane==='main'&&!c.still&&(single||!model.hidden?.main)))surface.clear();
    visibleGrades=active.filter(c=>type(c.lane)==='grade'&&!model.hidden?.[c.lane]);
    paintGrades();
    if(sample&&!playing)requestAnimationFrame(refreshSample);
    for(const [lane,el] of players)if(!active.some(c=>c.lane===lane&&c.uid===el.dataset.uid&&(!c.file||c.file===el.dataset.file))){
      const next=active.find(c=>c.lane===lane);
      // Adjacent trims of one continuous take can keep their decoder.
      if(playing&&next&&!next.still&&videoLane(lane)&&el.dataset.file===next.file&&
         Math.abs(el.currentTime-local(next,t))<.08){
        el.dataset.uid=next.uid;el.onpointerdown=e=>startTransform(e,next,el);
        if(upcoming?.clip===next){release(upcoming.el);upcoming=null;}
        continue;
      }
      release(el);players.delete(lane);
    }
    for(const c of active){
      const lane=c.lane,k=isText(lane)?'text':type(lane);
      if(k==='grade')continue;
      let el=players.get(lane);
      if(!el){
        if(upcoming?.clip===c){el=upcoming.el;upcoming=null;el.onloadedmetadata=null;}
        else el=k==='text'?textCanvas(c):document.createElement(c.still?'img':k);
        el.dataset.uid=c.uid;el.playsInline=true;el.draggable=false;players.set(lane,el);
        (k==='text'?stage:picture).append(el);
        if(c.file){
          el.dataset.file=c.file;
          el.onerror=()=>{
            if(players.get(lane)!==el)return;
            if(c.uid===proxy?.uid){
              cached=null;matchPreview();sync();
              notify('缓存无法播放，已恢复实时预览');return;
            }
            notify('无法预览：'+c.title+' '+(el.error?.message||'请检查素材格式'));
          };
          if(!c.still)el.preload='auto';
          if(!el.src)el.src=fileUrl(c.file);
        }
        if(lane==='main'&&!c.still)bindMain(el);
        if(c===proxy){
          el.style.cssText='inset:0;width:100%;height:100%;z-index:1;opacity:0';el.frameOpacity=1;
          el.onpointerdown=e=>{
            if(e.button)return;
            pause();openInspector();sync();
            const target=document.elementFromPoint(e.clientX,e.clientY);
            const original=clips().find(item=>item.uid===target?.dataset.uid);
            if(original&&videoLane(original.lane))startTransform(e,original,target);
          };
        }
        else if(k!=='audio')el.onpointerdown=e=>startTransform(e,c,el);
      }
      if(k!=='audio'&&c!==proxy){
        place(el,c,t);el.hidden=!!model.hidden?.[lane];
        el.classList.toggle('chosen',(inspectClip||!tool)&&selected===c.uid&&!locked(lane));
      }
      if(c.still||k==='text')continue;
      const volume=(c.volume??1)*fade(c,t,c.fadeIn,c.fadeOut);
      const silent=muted||(c!==proxy&&(!!model.mutes?.[lane]||!!c.detached));
      if(el.volume!==volume)el.volume=volume;
      if(el.muted!==silent)el.muted=silent;
      if(el.error){notify('无法预览：'+c.title);continue;}
      if(el.readyState<1){el.onloadedmetadata=()=>{el.onloadedmetadata=null;if(dialog.open)sync();};continue;}
      const target=trimPreview?.clip===c?trimPreview.source:local(c,t),rate=c.speed||1,now=performance.now();
      if(el.playbackRate!==rate)el.playbackRate=rate;
      const delta=Math.abs(el.currentTime-target)/rate;
      // Never keep seeking a buffering decoder, or correct the clock against itself.
      const correct=master?.el!==el&&!el.seeking&&el.readyState>=3&&delta>.12&&now>=el.correctAfter;
      if(!playing?delta>.001:el.paused&&!el.ended?delta>.035:correct){
        el.currentTime=target;el.correctAfter=now+750;
      }
      if(el.paintFrame){
        el.frameClip=c;
        // WebKit can throttle presentation callbacks on transparent media.
        if(!surface.current(el)||!playing||!el.lastPresentation||now-el.lastPresentation>100)el.paintFrame();
      }
      if(playing&&el.paused&&!el.ended){
        el.correctAfter=now+500;
        el.play().catch(e=>{if(e.name!=='AbortError'&&playing&&players.get(lane)===el){pause();notify('播放失败：'+e.message,6500);}});
      }
    }
    previewJoins(t,!single&&!trimPreview);
    if(playing){
      // Preview mute must not switch clocks and introduce a jump on unmute.
      const usable=c=>!model.mutes?.[c.lane]&&!players.get(c.lane)?.error;
      const lead=active.find(c=>c.lane==='voice'&&usable(c))
        ||active.find(c=>type(c.lane)==='audio'&&usable(c))
        ||active.find(c=>c.lane==='main'&&!c.still);
      master=lead?{clip:lead,el:players.get(lead.lane)}:null;
      if(!single)preloadNext(t);
    }
    positionSelection((inspectClip||!tool)&&!playing&&active.find(c=>c.uid===selected&&videoLane(c.lane)&&!locked(c.lane)&&!model.hidden?.[c.lane]));
    $('#cutClock').textContent=timecode(skimTime??time);showLevel(t);updateAgentContext();
    const mark=$('#cutMarker'),marked=model.markers?.some(x=>Math.round(x*fps())===Math.round(time*fps()));
    const markLabel=marked?'移除标记':'添加标记';
    if(mark.ariaLabel!==markLabel){
      mark.ariaLabel=markLabel;mark.dataset.tip=markLabel+' (M)';mark.setAttribute('aria-pressed',!!marked);
    }
    const head=track.querySelector('.cut-head');if(head){
      const x=80+time*px(),view=$('#cutScroll');
      head.style.transform='translate3d('+x+'px,0,0)';head.dataset.time=clock(time);
      if(playing&&!manualScroll&&(x>view.scrollLeft+view.clientWidth-24||x<view.scrollLeft+80))view.scrollLeft=x-120;
    }
  }
  function tick(){
    if(!playing)return;
    const now=performance.now();
    let next=(now-startClock)/1000;
    if(master&&!master.el.error&&!master.el.ended){
      const {clip,el}=master;
      next=el.readyState<2||el.seeking?time:Math.max(time,clip.at+(el.currentTime-clip.start)/(clip.speed||1));
      startClock=now-next*1000;
    }
    time=Math.min(total(),next,previewStop);
    if(time>=total()||time>=previewStop)pause();
    sync();if(playing)frame=requestAnimationFrame(tick);
  }
  function play(){
    endSkim();
    if(playing){pause();matchPreview();sync();return;}
    if(!total())return;
    if(time>=total())seek(0);
    matchPreview();manualScroll=false;playing=true;icon('Play','Pause','暂停');startClock=performance.now()-time*1000;sync();if(playing)frame=requestAnimationFrame(tick);
  }
  function seek(t){pause();time=Math.max(0,Math.min(t,total()));sync();}
  track.tabIndex=-1;
  const laneGuide=document.createElement('div');
  laneGuide.className='cut-lane-guide';
  function clearDrop(){
    guide.remove();laneGuide.remove();
  }
  function finishDrag(){
    dragging?.cancel?.();dragging=null;clearDrop();
  }
  // Pointer capture gives us every movement, including sub-frame adjustments.
  // Move the actual buttons so their decoded canvases stay intact.
  function bindMove(b,c,row){
    let suppressClick=false;
    b.addEventListener('click',e=>{
      if(suppressClick&&e.detail){e.preventDefault();e.stopImmediatePropagation();}
      suppressClick=false;
    },true);
    b.onpointerdown=e=>{
      if(e.button||!e.isPrimary||locked(c.lane)||dragging||toolbar.mode!=='select')return;
      suppressClick=false;
      const offset=(e.clientX-row.getBoundingClientRect().left)/px()-c.at;
      const title=b.title;
      let active=false,last=e,frameId,buttons;
      const moved=new Set();
      const badge=document.createElement('output');badge.className='cut-move-time';
      const restore=()=>{
        for(const node of moved)node.style.transform='';
        moved.clear();
      };
      const render=()=>{
        const point=timelineDrop(last);
        restore();
        showDrop(point);
        const invalid=!point||point.blocked;
        b.classList.toggle('cut-blocked',invalid);
        badge.classList.toggle('cut-blocked',invalid);
        if(point){
          const y=point.center-row.getBoundingClientRect().top-row.offsetHeight/2;
          for(const [clip,at] of point.moves){
            const node=buttons.get(clip.uid);
            if(!node)continue;
            node.style.transform='translate3d('+((at-clip.at)*px())+'px,'+(clip===c?y:0)+'px,0)';
            moved.add(node);
          }
        }
        const dest=point?.dest??c.at;
        const delta=Math.round((dest-c.at)*fps());
        badge.textContent=!point?'松开取消':point.blocked?'同轨片段重叠':clock(dest)+' · '+(delta>0?'+':'')+delta+' 帧';
        badge.style.left=Math.min(innerWidth-152,Math.max(0,last.clientX-62))+'px';
        badge.style.top=Math.max(0,last.clientY-54)+'px';
      };
      const tickMove=()=>{
        frameId=0;
        const view=$('#cutScroll'),bounds=view.getBoundingClientRect();
        const x=last.clientX,old=view.scrollLeft;
        if(last.clientY>bounds.top&&last.clientY<bounds.bottom&&x>=bounds.left+80&&x<=bounds.right){
          const speed=Math.max(0,x-bounds.right+28)-Math.max(0,bounds.left+108-x);
          if(speed)view.scrollLeft+=speed*.45;
        }
        render();
        if(view.scrollLeft!==old)frameId=requestAnimationFrame(tickMove);
      };
      const finish=commit=>{
        b.onpointermove=b.onpointerup=b.onpointercancel=b.onlostpointercapture=null;
        if(!active)return;
        cancelAnimationFrame(frameId);
        const point=commit?timelineDrop(last):null;
        restore();badge.remove();b.title=title;
        b.classList.remove('cut-moving','cut-blocked');
        track.classList.remove('cut-moving-track');
        dragging=null;clearDrop();
        if(point&&!point.blocked)commitDrop(point,{c});
      };
      b.setPointerCapture(e.pointerId);
      b.onpointermove=ev=>{
        last=ev;
        if(!active){
          if(Math.hypot(ev.clientX-e.clientX,ev.clientY-e.clientY)<3)return;
          pause();active=suppressClick=true;
          dragging={c,offset,cancel:()=>finish(false),startY:e.clientY,
            shift:shiftKey=>{
              last={clientX:last.clientX,clientY:last.clientY,shiftKey};
              if(!frameId)frameId=requestAnimationFrame(tickMove);
            }};
          buttons=new Map(Array.from(track.querySelectorAll('.cut-piece'),node=>[node.dataset.uid,node]));
          b.removeAttribute('title');b.classList.add('cut-moving');
          track.classList.add('cut-moving-track');dialog.append(badge);
        }
        if(!frameId)frameId=requestAnimationFrame(tickMove);
      };
      b.onpointerup=ev=>{last=ev;finish(true);};
      b.onpointercancel=b.onlostpointercapture=()=>finish(false);
    };
  }
  function timelineDrop(e){
    if(!dragging)return;
    const {c,offset,asset}=dragging;
    if(!asset&&(!clips().includes(c)||locked(c.lane)))return;
    const ruler=track.querySelector('.cut-ruler').getBoundingClientRect();
    const view=$('#cutScroll').getBoundingClientRect();
    if(e.clientY<ruler.bottom||e.clientY>view.bottom||e.clientX<view.left+80||e.clientX>view.right)return;
    const rows=Array.from(track.querySelectorAll('[data-lane]'),row=>{
      const {top,bottom}=row.getBoundingClientRect();
      return {lane:row.dataset.lane,top,bottom};
    });
    const kind=type(c.lane);
    const horizontal=!asset&&Math.abs(e.clientY-dragging.startY)<6;
    const {lane,index}=horizontal?{lane:c.lane}:CutModel.dropZone(rows,kind,e.clientY);
    if(lane&&locked(lane))return;
    const at=Math.max(0,(e.clientX-ruler.left)/px()-offset);
    const vertical=prefs.Snap&&!e.shiftKey&&!asset&&lane!==c.lane&&Math.abs(at-c.at)*px()<=4;
    const group=asset?[]:pickedClips(c);
    const candidates=group.length>1?clips().filter(x=>!group.includes(x)||x===c):clips();
    const snap=vertical?{at:c.at,edge:c.at}:!prefs.Snap||e.shiftKey?{at}:CutModel.snapDrop(candidates,c,lane,at,px(),fps(),model.markers);
    const bounds=track.getBoundingClientRect();
    const y=rows[index]?.top??rows.at(-1)?.bottom??(ruler.bottom+bounds.bottom)/2;
    const target=rows.find(r=>r.lane===lane);
    const center=target?(target.top+target.bottom)/2:y;
    let plan;
    if(group.length>1){
      const origin=rows.find(r=>r.lane===c.lane);
      plan=CutModel.groupPlan(clips(),group,c,snap.at);
      return {lane:c.lane,kind,center:(origin.top+origin.bottom)/2,edge:snap.edge,...plan};
    }
    if(prefs.Magnet&&lane==='main'){
      plan=CutModel.magneticPlan(clips(),c,(e.clientX-ruler.left)/px());
      snap.edge=plan.dest;
    }else if(asset)plan={dest:snap.at};
    else if(lane==='main')plan={dest:snap.at,moves:new Map([[c,snap.at]]),blocked:!fits({...c,lane,at:snap.at})};
    else plan=CutModel.movePlan(clips(),c,lane,snap.at,(e.clientX-ruler.left)/px(),snap.following);
    return {lane,index,top:y-bounds.top,center,kind,edge:snap.edge,...plan};
  }
  function showDrop(point){
    if(!point){clearDrop();return;}
    showGuide(point.edge);
    if(point.lane){laneGuide.remove();return;}
    laneGuide.style.top=point.top+'px';
    if(!laneGuide.isConnected)track.append(laneGuide);
  }
  track.ondragover=e=>{
    const point=timelineDrop(e);
    if(point)e.preventDefault();
    showDrop(point);
  };
  track.ondragleave=e=>{if(!track.contains(e.relatedTarget))clearDrop();};
  track.ondrop=e=>{
    e.preventDefault();
    const point=timelineDrop(e),source=dragging;
    finishDrag();
    if(point)commitDrop(point,source);
  };
  function commitDrop(point,{c,asset}){
    const {lane,index,kind,dest,moves}=point;
    if(!lane){
      const id=nextLane(kind);
      change(()=>{
        CutModel.placeInGap(model,c,index,id,dest);
        selected=c.uid;time=c.at;
      });
      reveal(c.lane);return;
    }
    if(asset&&!moves){insert(asset,lane,dest);return;}
    change(()=>{
      if(asset)clips().push(c);
      for(const [clip,at] of moves)clip.at=at;
      c.lane=lane;selected=c.uid;time=dest;
    });
  }
  function draw(){
    skimTime=null;
    if(!multi.has(selected))multi.clear();
    const picked=new Set(pickedClips().map(c=>c.uid));
    const zoom=$('#cutZoom');
    zoom.style.setProperty('--fill',(px()-Number(zoom.min))/(Number(zoom.max)-Number(zoom.min))*100+'%');
    $('#cutMinus').disabled=px()<=Number(zoom.min);$('#cutPlus').disabled=px()>=Number(zoom.max);
    $('#cutMarker').disabled=!clips().length;
    if(dragging?.cancel)finishDrag();
    const view=$('#cutScroll'),scrollTop=view.scrollTop,scrollLeft=view.scrollLeft;
    time=Math.min(time,total());observer.disconnect();waveObserver.disconnect();queue.length=0;track.replaceChildren();
    const first=clips().filter(c=>videoLane(c.lane)).sort((a,b)=>Number(b.lane==='main')-Number(a.lane==='main')||a.at-b.at)[0];
    const format=first && !first.still && clipInfo(first);
    const {ratio,size}=settings(),[x,y]=ratio.split(':').map(Number);
    const aspect=x/y||format?.width/format?.height||16/9;
    screen.style.setProperty('--aspect',aspect);
    viewRatio.value=ratio;viewRatio.disabled=!first;
    const short=size||Math.min(format?.width||1280,format?.height||720);
    W=2*Math.round(short*Math.max(1,aspect)/2);H=2*Math.round(short*Math.max(1,1/aspect)/2);
    for(const [lane,el] of players)if(isText(lane)){release(el);players.delete(lane);}
    $('#cutSpec').textContent=W+' × '+H+'  ·  '+fps()+' fps';
    $('#cutRate').value=fps();$('#cutSize').value=size;
    for(const b of $('#cutRatios').children)b.setAttribute('aria-pressed',b.textContent===ratio);
    const span=Math.max(total()+Math.min(5,12/px()),($('#cutScroll').clientWidth-80)/px());
    track.style.width=(80+span*px())+'px';track.style.setProperty('--grid',px()+'px');
    const ruler=document.createElement('div');ruler.className='cut-row cut-ruler';track.append(ruler);
    const step=[1,2,5,10,15,30,60].find(n=>n*px()>=60);
    const divisions=px()>=320?Math.ceil(fps()/5):1;
    ruler.style.setProperty('--tick',step*px()/divisions/5+'px');
    for(let i=0;i*step/divisions<span;i++){
      const t=Math.floor(i/divisions)*step+(i%divisions)*5/fps();
      const label=document.createElement('span');label.style.left=t*px()+'px';
      label.textContent=i%divisions?(i%divisions)*5+'f':clock(t).split('.')[0].padStart(5,'0');ruler.append(label);
    }
    for(const at of model.markers||[]){
      if(at>total()+.001)continue;
      const pin=button(ruler,'',()=>seek(at));
      pin.className='cut-marker';pin.style.left=at*px()+'px';
      pin.ariaLabel=pin.title='标记 '+timecode(at)+' · 点击跳转，右键移除';
      pin.onpointerdown=e=>e.stopPropagation();
      pin.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();marker(at);};
    }
    const position=(e,row)=>Math.max(0,round((e.clientX-row.getBoundingClientRect().left)/px()));
    ruler.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary)return;
      e.preventDefault();
      track.focus({preventScroll:true});
      ruler.setPointerCapture(e.pointerId);
      seek(position(e,ruler));
    };
    ruler.onpointermove=e=>{if(ruler.hasPointerCapture(e.pointerId))seek(position(e,ruler));};
    junctions=CutModel.joins(clips(),fps());
    const rows=Object.entries(names());
    const space=document.createElement('div');space.className='cut-track-space';track.append(space);
    if(!rows.length){
      const hint=document.createElement('div');hint.className='cut-empty';
      hint.textContent='拖入视频、图片或音频开始剪辑';track.append(hint);
    }
    zOrder=new Map(rows.map(([lane],i)=>[lane,rows.length-i]));
    for(const [lane,name] of rows){
      const row=document.createElement('div');row.className='cut-row';row.dataset.lane=lane;track.append(row);
      trackControls(row,lane,name);
      row.onclick=e=>{if(e.target===row){activeLane=lane;selected='';seek(position(e,row));draw();}};
      for(const c of clips().filter(c=>c.lane===lane)){
        const b=document.createElement('button');b.className='cut-piece'+(picked.has(c.uid)||selected===c.uid?' selected':'');b.style.left=c.at*px()+'px';b.style.width=Math.max(2,length(c)*px())+'px';
        b.dataset.uid=c.uid;
        if(c.still){const img=document.createElement('img');img.src=fileUrl(c.file);b.append(img);}
        else if(videoLane(lane))strip(b,c);
        if(type(lane)==='audio'||(videoLane(lane)&&!c.still&&!c.detached))waveform(b,c);
        if(!locked(lane)){trimHandle(b,c,true);trimHandle(b,c,false);}
        b.oncontextmenu=e=>context(e,c,lane,position(e,row));
        const caption=document.createElement('span');caption.textContent=c.title;b.append(caption);
        b.title=pieceTitle(c);row.append(b);
        if(type(lane)==='caption'&&length(c)*px()<26)b.classList.add('cut-short-caption');
        bindMove(b,c,row);
        b.onclick=e=>pickPiece(e,c,row,position);
      }
      joinButtons(row,lane);
    }
    track.append(space.cloneNode());
    const head=document.createElement('i');head.className='cut-head';track.append(head);
    view.scrollTop=scrollTop;view.scrollLeft=scrollLeft;
    matchPreview();$('#cutTotal').textContent=timecode(total());$('#cutVolume').value=Math.round((current()?.volume??1)*100);
    for(const id of ['cutSplit','cutIn','cutOut','cutRemove','cutVolume'])$('#'+id).disabled=!current()||locked(current().lane);
    for(const id of ['cutDetach','cutScenes','cutRough'])$('#'+id).disabled=!current()||locked(current().lane)||!videoLane(current().lane)||current().still||(id==='cutDetach'&&current().detached);
    $('#cutAnalyze').disabled=$('#cutScenes').disabled;
    $('#cutVolume').disabled||=!!current()?.detached||['grade','text','caption'].includes(type(current()?.lane||'main'));
    renderTools();
    $('#cutReset').disabled=locked('main');
    $('#cutRedo').disabled=!redo.length;$('#cutUndo').disabled=!undo.length;$('#cutExport').disabled=!clips().length||exporting;sync();
  }
  function edit(action){
    const c=current();if(!c||locked(c.lane))return;
    const targets=pickedClips(c);
    const within=x=>time-x.at>=1/fps()-1e-7&&end(x)-time>=1/fps()-1e-7;
    const cutting=targets.filter(within);
    if(action!=='remove'&&!(action==='split'?cutting.length:within(c))){
      notify('请把播放头移到选中片段内部。');return;
    }
    change(()=>{
      if(action==='remove'){
        model.clips=CutModel.removeSelection(clips(),targets,prefs.Magnet);
        selected='';multi.clear();return;
      }
      if(action==='split'){
        const links=new Map();multi.clear();
        for(const x of cutting){
          const pos=local(x,time),tail={...x,uid:crypto.randomUUID(),at:time,start:pos};
          if(x.linkId){
            if(!links.has(x.linkId))links.set(x.linkId,crypto.randomUUID());
            tail.linkId=links.get(x.linkId);
          }
          delete x.transition;x.end=pos;clips().push(tail);multi.add(tail.uid);
          if(x===c||multi.size===1)selected=tail.uid;
        }
        return;
      }
      const left=action==='in';
      for(const x of cutting){
        const cutAt=local(x,time);
        const range=left?{...x,start:cutAt,at:time}:{...x,end:cutAt};
        if(left&&prefs.Magnet&&x.lane!=='main'&&cutting.some(y=>y.lane==='main'&&y.linkId&&y.linkId===x.linkId)&&fits({...range,at:x.at}))range.at=x.at;
        CutModel.applyTrim(clips(),x,range,prefs.Magnet);
      }
      time=left?c.at:Math.max(c.at,time-1/fps());
    });notify('');
  }
  menu.oncontextmenu=e=>e.preventDefault();
  $('#cutDetach').onclick=()=>analyze('audio');
  $('#cutScenes').onclick=()=>analyze('scenes');
  $('#cutRough').onclick=()=>analyze('silence');
  const agentContext=$('#cutAgentContext'),extras=$('#cutAgentExtras');
  const cutBridge={
    kind:'cut',
    updateContext:updateAgentContext,
    request(){
      const original=JSON.stringify(model),ticket=epoch;
      return {
        data:CutAssistant.context(model,assets,selected,time),audio:speechTrack(),terms:captionTerms,
        apply(ops){
          if(!dialog.open||epoch!==ticket||JSON.stringify(model)!==original||S.conflict||dragging||trimPreview)
            throw Error('时间线已改变或剪辑台已关闭，请重新发送剪辑要求');
          const result=CutAssistant.apply(model,assets,ops);
          change(()=>{
            model=result.next;selected=result.selected||'';
            time=current()?.at??Math.min(time,total());
          });
          if(current())reveal(current().lane);
          notify('助手已应用 '+ops.length+' 项剪辑，可撤销');
        }
      };
    }
  };
  function updateAgentContext(){
    if(!dialog.open||$('#agentPanel').hidden)return;
    const stamp=agentContext.firstElementChild,label=agentContext.lastElementChild;
    const value=clock(time),title=current()?.title||'未选中片段';
    if(stamp.textContent!==value)stamp.textContent=value;
    if(label.textContent!==title)label.title=label.textContent=title;
  }
  for(const [name,question,path] of [
    ['剪辑建议','根据当前时间线，建议怎样调整剪辑节奏？先不修改。','M4 5h16v12H9l-5 4zM8 9h8m-8 4h5'],
    ['分割片段','在播放头处分割当前选中的片段。',CutToolbar.splitPath],
    ['添加叠化','给选中视频和下一段之间加 0.6 秒叠化。','M3 5h18v14H3zM3 5l18 14V5L3 19z'],
    ['添加字幕','从播放头开始加一条 3 秒字幕，内容是','M3 5h18v14H3zM6 12h5m3 0h4M6 15h12']
  ]){
    const shortcut=button($('#cutAgentShortcuts'),name,()=>{
      const input=$('#agentPrompt');
      input.focus();
      const range=document.createRange();range.selectNodeContents(input);range.collapse(false);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      document.execCommand('insertText',false,(input.textContent?'\n':'')+question);
    });
    shortcut.insertAdjacentHTML('afterbegin','<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>');
  }
  function releaseAgent(){
    extras.prepend(agentContext);
    extras.hidden=true;
    dialog.prepend(extras);
    window.creationAgent.release(cutBridge);
    $('#cutAgentNotice').textContent='';
  }
  $('#cutOpen').onclick=()=>{
    if(!S.project)return;
    cached=proxy=null;useCache=true;activeLane='main';clipboard=null;menu.hidden=true;model={clips:[],seen:[]};selected='';time=0;signature='';undo=[];redo=[];assets=[];
    captionTerms='';captionProof=false;
    toolbar.reset();multi.clear();skimTime=null;
    assetGroup='';savedAssets=new Set();
    try{savedAssets=new Set(JSON.parse(localStorage.getItem(mediaKey())||'[]'));}catch{}
    $('#cutSearch').value='';library.replaceChildren();delete library.dataset.page;panel($('#cutRail [data-bin=""]'));$('#cutAssets').replaceChildren();
    notify('正在读取素材…',0);$('#cutProject').textContent=S.project.name;
    window.creationAgent.dock(dialog,cutBridge);
    const form=$('#agentForm');
    form.before(extras);extras.hidden=false;
    form.prepend(agentContext);
    viewZoom.value='1';viewZoom.onchange();
    dialog.showModal();draw();refresh();
  };
  $('#cutClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    notify('');
    captionJob?.abort();captionJob=null;
    recording?.controller.abort();recording=null;toolbar.recording(false);$('#cutRecord').disabled=false;
    toolbar.reset();releaseAgent();finishDrag();clearCardFrames();previewJoins(0,false);for(const canvas of gpuLayers.values())canvas.remove();gpuLayers.clear();junctions=[];definitions.replaceChildren();sample=trial=null;visibleGrades=[];trimPreview=null;++epoch;observer.disconnect();waveObserver.disconnect();queue.length=0;pause();surface.clear();players.forEach(release);players.clear();};
  dialog.addEventListener('keyup',e=>{if(e.key==='Shift')dragging?.shift?.(false);});
  // Replacing a focused clip during draw() can move focus to document.body.
  // Keep timeline shortcuts active there without intercepting text inputs.
  document.addEventListener('keydown',e=>{
    if(dialog.open&&e.target===document.body)timelineKey(e);
  },true);
  dialog.addEventListener('keydown',timelineKey);
  function timelineKey(e){e.stopPropagation();
    if(e.key==='Escape'&&!$('#agentPanel').hidden){e.preventDefault();window.creationAgent.collapse();return;}
    if(e.target.closest('#agentLaunch')&&e.key!=='Escape')return;
    if(dragging?.cancel){
      if(e.key==='Escape'){e.preventDefault();finishDrag();}
      if(e.key==='Shift')dragging.shift(true);
      return;
    }
    if(!menu.hidden||e.target.closest('input:not([type=range]),select,textarea'))return;
    if(e.target.isContentEditable)return;
    if(toolbar.key(e)){e.preventDefault();return;}
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='b'){e.preventDefault();if(!e.repeat)edit('split');return;}
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(e.shiftKey)restore(redo,undo);else restore(undo,redo);return;}
    if((e.metaKey||e.ctrlKey)&&['c','x','v'].includes(e.key.toLowerCase())){
      const key=e.key.toLowerCase();
      if(key==='v'&&!clipboard)return;
      e.preventDefault();
      if(key==='v')paste();else if(current()&&(key==='c'||!locked(current().lane)))copy(current(),key==='x');
      return;
    }
    if(e.metaKey||e.ctrlKey||e.altKey||e.target.matches('input[type=range]'))return;
    if(e.key===' '){e.preventDefault();play();}
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();seek(time+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:1/fps()));}
    if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();edit('remove');}
    if(e.key.toLowerCase()==='s')edit('split');
  }
  document.addEventListener('film-project-render',refresh);
  $('#cutPlay').onclick=play;
  $('#cutZoom').oninput=()=>{
    const view=$('#cutScroll'),oldScale=parseFloat(track.style.getPropertyValue('--grid'))||px();
    const x=80+time*oldScale-view.scrollLeft;
    draw();view.scrollLeft=80+time*px()-Math.min(view.clientWidth-30,Math.max(80,x));
  };
  const timelineViewport=$('#cutScroll');
  timelineViewport.onscroll=()=>track.style.setProperty('--scroll',timelineViewport.scrollLeft+'px');
  timelineViewport.addEventListener('wheel', e=>{
    const scale=px(), zoom=$('#cutZoom');
    const unit=e.deltaMode===1?16:e.deltaMode===2?timelineViewport.clientWidth:1;
    const delta=e.deltaY*unit;
    if(e.ctrlKey||e.metaKey){
      e.preventDefault();
      const offset=e.clientX-timelineViewport.getBoundingClientRect().left;
      const anchor=Math.max(0,(timelineViewport.scrollLeft+offset-80)/scale);
      zoom.value=Math.max(Number(zoom.min),Math.min(Number(zoom.max),Math.round(scale*Math.exp(-delta*.012))));
      if(px()!==scale){draw();timelineViewport.scrollLeft=80+anchor*px()-offset;}
    }else if(e.shiftKey){
      // Browsers may translate Shift + wheel to deltaX before dispatch.
      e.preventDefault();
      const dx=(Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY)*unit;
      if(dx&&timelineViewport.scrollWidth>timelineViewport.clientWidth){
        manualScroll=true;
        timelineViewport.scrollLeft+=dx;
      }
    }else if(!e.deltaX&&timelineViewport.scrollWidth>timelineViewport.clientWidth&&timelineViewport.scrollHeight<=timelineViewport.clientHeight+1){
      e.preventDefault();timelineViewport.scrollLeft+=delta;
    }
  },{passive:false});
  $('#cutVolume').onchange=e=>{const c=current();if(c&&!locked(c.lane))change(()=>{c.volume=Number(e.target.value)/100;});};
  for(const [id,action] of [['cutSplit','split'],['cutIn','in'],['cutOut','out'],['cutRemove','remove']])$('#'+id).onclick=()=>edit(action);
  function restore(from,to){
    if(!from.length)return;
    menu.hidden=true;notify('');pause();multi.clear();to.push(structuredClone(model));model=from.pop();if(!current())selected=clips()[0]?.uid||'';activeLane=current()?.lane||'main';save();draw();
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
  const progressBox=$('#cutProgress'),exportButton=$('#cutExport');
  function showExportProgress({stage,frames,total,name}){
    const meter=progressBox.querySelector('progress');
    const title=stage==='transition'?'正在渲染转场 · '+name:stage==='mux'?'正在封装 MP4':stage==='prepare'?'正在准备素材':'正在生成 MP4';
    const label=progressBox.querySelector('strong');
    if(label.textContent!==title)label.textContent=title;
    const measured=(stage==='render'||stage==='transition')&&total>0;
    if(measured)meter.value=Math.min(99,Math.floor(100*frames/total));
    else meter.removeAttribute('value');
    progressBox.querySelector('output').textContent=measured?meter.value+'%':'';
  }
  async function requestExport(url,body){
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},body});
    // Older local services return a single JSON result.
    if(!response.headers.get('content-type')?.includes('application/x-ndjson')){
      const result=await response.json();
      if(!response.ok||!result.file)throw Error(result.error||'未收到导出文件');
      return result;
    }
    const reader=response.body.getReader(),decoder=new TextDecoder();
    let buffer='';
    try{
      while(true){
        const {done,value}=await reader.read();
        buffer+=decoder.decode(value,{stream:!done});
        const lines=buffer.split('\n');buffer=lines.pop();
        if(done)lines.push(buffer);
        for(const line of lines){
          if(!line.trim())continue;
          const item=JSON.parse(line);
          if(item.error)throw Error(item.error);
          if(item.file)return item;
          showExportProgress(item);
        }
        if(done)throw Error('导出连接已中断');
      }
    }finally{reader.releaseLock();}
  }
  exportButton.onclick=async()=>{
    if(exporting||!clips().length)return;
    const renderIds=CutModel.renderLanes(CutModel.lanes(model));
    const pid=S.pid;exporting=true;exportButton.disabled=true;notify('');
    exportButton.querySelector('span').textContent='导出中';exportButton.title='正在导出成片';exportButton.setAttribute('aria-label',exportButton.title);exportButton.setAttribute('aria-busy','true');
    showExportProgress({stage:'start'});progressBox.hidden=false;
    try{
      const body=JSON.stringify({clips:clips().map(c=>({...CutModel.renderClip(model,renderIds,c),png:isText(c.lane)?textCanvas(c).toDataURL():undefined})),output:settings()});
      const result=await requestExport('/api/projects/'+encodeURIComponent(pid)+'/export-cut',body);
      if(pid!==S.pid)return;
      const a=document.createElement('a');a.href=fileUrl(result.file);a.download=result.file.split('/').pop();a.textContent='下载 MP4';notify('导出完成，已保存到工程 exports 文件夹。',0,a);
    }catch(e){if(pid===S.pid)notify('导出失败：'+e.message,6500);}
    finally{
      exporting=false;progressBox.hidden=true;exportButton.removeAttribute('aria-busy');
      exportButton.querySelector('span').textContent='导出成片';exportButton.title='导出成片';exportButton.setAttribute('aria-label',exportButton.title);exportButton.disabled=!clips().length;
    }
  };
})();
