(() => {
  let cutDock=null,cutProtocol=0;
  const panel = $('#agentPanel'), launch = $('#agentLaunch'), mode = {value:''};
  const threads = new Map(), pending = new Set();
  const prompt = $('#agentPrompt'), history = $('#agentHistory');
  function resourceChip(n){
    const source=byId(n.sourceId)||n, chip=document.createElement('span');
    chip.className='agResource';chip.contentEditable='false';chip.dataset.nodeId=n.id;
    chip.dataset.label=n.title||n.id;chip.title=chip.dataset.label;
    chip.setAttribute('aria-label',chip.title);
    if(source.kind==='image' && source.file){
      const img=new Image();img.src=fileUrl(source.file);img.alt=chip.title;img.draggable=false;chip.append(img);
    }else{
      chip.innerHTML=kindBadge(source.kind);
      const label=document.createElement('span');label.textContent=chip.title;chip.append(label);
    }
    return chip;
  }
  function paragraphChip(part){
    const chip=document.createElement('span');
    chip.className='ag-paragraph';chip.contentEditable='false';
    chip.dataset.paragraph=JSON.stringify(part);
    chip.textContent=part.title;
    return chip;
  }
  for(const root of [history,prompt]){
    root.addEventListener('mouseover',e=>{
      const chip=e.target.closest('.ag-paragraph');
      if(chip)editor?.highlight(JSON.parse(chip.dataset.paragraph));
    });
    root.addEventListener('mouseout',e=>{if(e.target.closest('.ag-paragraph'))editor?.clear();});
  }
  function referenceText(part){
    if(part.paragraph)return '〔'+part.document+' · '+part.title+'〕';
    const title=(part.title||part.id).replace(/[{}]/g,c=>c==='{'?'｛':'｝');
    return '{{'+title+'|'+part.id+'}}';
  }
  function referenceMatches(value){
    const split=value.lastIndexOf('|');
    if(split>=0){
      const node=byId(value.slice(split+1).trim());
      return node?[node]:[];
    }
    const name=value.trim();
    return name?nodes().filter(n=>n.title===name):nodes();
  }
  function messageParts(){
    let index=0;
    return Array.from(prompt.childNodes,node=>{
      if(node.classList?.contains("agInlineImage"))return {imageIndex:index++};
      if(node.dataset?.paragraph)return JSON.parse(node.dataset.paragraph);
      if(node.dataset?.nodeId)return {id:node.dataset.nodeId,title:node.dataset.label};
      return node.nodeName==='BR'?'\n':node.textContent;
    });
  }
  const messageText=parts=>parts.map(p=>typeof p==='string'?p:Number.isInteger(p.imageIndex)?'〔图片'+(p.imageIndex+1)+'〕':referenceText(p)).join('');
  for(const root of [history,prompt])root.addEventListener('click',e=>{
    const chip=e.target.closest('.agResource');if(!chip)return;
    const n=byId(chip.dataset.nodeId);
    if(!n)return toast('当前项目中找不到这个节点');
    closeMentions();select(n.id);centerOn(n);
    side.querySelector('#sClose')?.focus({preventScroll:true});
  });
  const sessions=new Map(), sending=new Set(), reads=new Map();
  const labels={file_read:'读取文件',file_edit:'修改文件',file_search:'搜索文件',terminal:'运行命令',web_search:'搜索网页',web_read:'读取网页',browser:'操作浏览器',screenshot:'截取画面',image_view:'查看图片',external_tool:'调用工具',canvas_focus_node:'定位画布节点',canvas_list_groups:'查看画布分组',canvas_get_project:'读取画布',canvas_read_feedback:'读取反馈',canvas_upsert_node:'更新节点',canvas_write_doc:'写入文档',canvas_link:'连接节点',canvas_generate:'生成素材',canvas_log:'记录操作',canvas_events:'读取过程记录'};
  labels.cut_asr='豆包云端识别字幕';
  labels.cut_edit='调整剪辑时间线';
  labels.scene_context='查看前后场剧情';
  labels.scene_node='查阅节点';
  labels.document_patch='修改正文';
  labels.canvas_episode_context='读取本集内容';
  labels.canvas_search_shared='查询本剧共享素材';
  const toolGlyphs={
    canvas_episode_context:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
    canvas_search_shared:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
    file_read:'<path d="M12 6C9 3 5 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-3-1-7-1-10 2v15"/>',
    file_edit:'<path d="M12 3H5v18h14v-7M10 15l1-4 8-8 3 3-8 8zM17 5l3 3"/>',
    file_search:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
    terminal:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
    web_search:'<circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c-4 4-4 10 0 14 4-4 4-10 0-14zm5 13 6 5"/>',
    web_read:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
    browser:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M2 9h20M6 6.5h.1M9 6.5h.1"/>',
    screenshot:'<path d="M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4"/><circle cx="12" cy="12" r="4"/>',
    image_view:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/>',
    external_tool:'<path d="M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v3"/>',
    canvas_get_project:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
    canvas_read_feedback:'<path d="M20 13a3 3 0 0 1-3 3H9l-5 4V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3zM8 8h8M8 12h5"/>',
    canvas_list_groups:'<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
    canvas_upsert_node:'<path d="M11 5H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-5M10 15l1-4 8-8 3 3-8 8zM17 5l3 3"/>',
    canvas_write_doc:'<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 12h6M9 16h5"/>',
    canvas_link:'<path d="m10 13 4-4M8 15l-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 9a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1" transform="rotate(-12 12 12)"/>',
    canvas_generate:'<rect x="3" y="7" width="16" height="14" rx="2"/><path d="m4 17 4-4 4 4 2-2 4 4M18 2l1.1 3 2.9 1-2.9 1.1L18 10l-1.1-2.9L14 6l2.9-1z"/>',
    canvas_log:'<path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="8" y="3" width="8" height="4" rx="1.5"/><path d="m8 14 3 3 5-6"/>',
    canvas_events:'<path d="M3 5v5h5M3.5 10a8.5 8.5 0 1 1 .8 7M12 7v5l3 2"/>'
  };
  function toolIcon(name){
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');
    icon.classList.add('agToolGlyph');
    icon.innerHTML=Object.hasOwn(toolGlyphs,name)?toolGlyphs[name]:'<path d="m5 7 5 5-5 5M13 17h6"/>';
    return icon;
  }
  const runs=new Map(), cancelledRuns=new Set(), stopping=new Set(), starting=new Map();
  const creating = new Set();
  const taskLists=new Map(), opening=new Set(), taskPicker=$('#agentTasks');
  function selectTask(pid,id){
    sessions.set(pid,id);
    if(S.pid===pid){closeMentions();switchDraft();editor?.reset();paint(true);}
  }
  const taskBar=$('#agTaskBar'),taskList=$('#agTaskList'),runningLabel=$('#agRunning');
  function taskMenu(open){
    taskList.hidden=!open;
    taskPicker.setAttribute('aria-expanded',String(open));
    if(open)taskList.querySelector('[aria-current=true]')?.focus({preventScroll:true});
  }
  taskBar.onmousedown=e=>{if(e.target.closest('button'))e.preventDefault();};
  taskPicker.onclick=()=>taskMenu(taskList.hidden);
  document.addEventListener('pointerdown',e=>{if(!taskList.hidden&&!taskBar.contains(e.target))taskMenu(false);},true);
  taskBar.onfocusout=e=>{if(!taskBar.contains(e.relatedTarget))taskMenu(false);};
  taskBar.onkeydown=e=>{
    if(e.key==='Escape'&&!taskList.hidden){
      e.preventDefault();e.stopPropagation();taskMenu(false);taskPicker.focus();return;
    }
    if(!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    if(taskList.hidden)return taskMenu(true);
    const items=[...taskList.querySelectorAll('button')];
    items[(items.indexOf(document.activeElement)+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
  };
  taskList.onclick=e=>{
    const item=e.target.closest('button');
    if(!item||taskPicker.disabled)return;
    taskMenu(false);taskPicker.focus();
    if(item.dataset.id===sessions.get(S.pid))return;
    selectTask(S.pid,item.dataset.id);
    restore(S.pid);
  };
  function taskTitleParts(raw){
    const text=raw.replace(/^〔([^·〕]+) · 第[^〕]+〕\s*/, '$1 · ').replace(/\s+/g,' ').trim();
    const parts=[];
    let offset=0,remaining=48;
    function plain(value){
      const chars=Array.from(value.slice(0,remaining*2)).slice(0,remaining);
      if(chars.length)parts.push(chars.join(''));
      remaining-=chars.length;
    }
    // Older task summaries may end inside a reference.
    for(const match of text.matchAll(/\{\{([^{}]+)(?:\}\}|\}?$)|〔(图片\d+)〕/g)){
      plain(text.slice(offset,match.index));
      if(!remaining)break;
      const [,value,image]=match;
      const split=value?.lastIndexOf('|')??-1;
      const node=split<0?null:byId(value.slice(split+1).trim());
      const label=image||node?.title||(split<0?value:value.slice(0,split)).trim()||'引用';
      parts.push({label,kind:image?'image':(byId(node?.sourceId)||node)?.kind||'text'});
      remaining-=label.length;
      offset=match.index+match[0].length;
      if(remaining<=0)break;
    }
    if(remaining>0)plain(text.slice(offset));
    return parts;
  }
  function renderTaskTitle(root,parts){
    root.replaceChildren();
    for(const part of parts){
      if(typeof part==='string'){root.append(part);continue;}
      const chip=document.createElement('span'),label=document.createElement('span');
      chip.className='agTaskRef';
      chip.innerHTML=kindBadge(part.kind);
      label.textContent=part.label;
      chip.append(label);
      root.append(chip);
    }
  }
  function showTasks(pid,session){
    const list=taskLists.get(pid)||[];
    const tasks=list.map(t=>{
      const raw=threads.get(t.id)?.find(l=>l.role==='user')?.content||t.title||'新任务';
      const parts=taskTitleParts(raw);
      const title=parts.map(p=>typeof p==='string'?p:'〔'+p.label+'〕').join('');
      return {id:t.id,title,parts,running:creating.has(t.id)};
    });
    const signature=JSON.stringify([session,tasks]);
    if(taskBar.dataset.signature===signature)return;
    taskBar.dataset.signature=signature;
    taskMenu(false);
    taskBar.hidden=tasks.length<2;
    const count=tasks.filter(t=>t.running).length;
    launch.classList.toggle('creating',count>0);
    runningLabel.hidden=!count;
    runningLabel.textContent=count+' 个运行中';
    const current=tasks.find(t=>t.id===session);
    const title=current?.title||'新任务';
    renderTaskTitle(taskPicker.querySelector('span'),current?.parts||[title]);
    taskPicker.setAttribute('aria-label','切换任务，当前为'+title);
    const heading=document.createElement('div');
    heading.textContent='切换任务 · '+tasks.length;
    taskList.replaceChildren(heading);
    for(const task of tasks){
      const item=document.createElement('button');
      item.type='button';item.dataset.id=task.id;item.title=task.title;
      item.setAttribute('aria-current',String(task.id===session));
      item.innerHTML='<i></i><span></span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg>';
      renderTaskTitle(item.querySelector('span'),task.parts);
      if(task.running){item.className='running';item.setAttribute('aria-label',task.title+'，运行中');}
      taskList.append(item);
    }
  }
  async function restore(pid,sid=sessions.get(pid)){
    if(!pid || sending.has(sid))return;
    const key=sid||pid, token=Symbol(); reads.set(key,token);
    try{
      const response=await fetch('/api/agent?conversation='+encodeURIComponent(pid)+(sid?'&session='+encodeURIComponent(sid):''),{cache:'no-store'});
      if(!response.ok)throw new Error('读取聊天记录失败');
      const chat=await response.json(), id=chat.id;
      if(reads.get(key)!==token || sending.has(id) || (!sid && sessions.has(pid)))return;
      if(sid && sid!==id)throw new Error('请在任务结束后重启创作台服务以启用多任务');
      if(!sid){sessions.set(pid,id);if(S.pid===pid)switchDraft();}
      if(sessions.get(pid)===id && chat.tasks){
        taskLists.set(pid,chat.tasks);
        for(const t of chat.tasks){
          if(sending.has(t.id))continue;
          if(t.running)creating.add(t.id);else creating.delete(t.id);
        }
      }
      const previous=threads.get(id);
      threads.set(id,chat.lines.map((line,i)=>{
        const old=previous?.[i];
        return old && old.role===line.role && old.content===line.content && old.tool===line.tool && old.tokens===line.tokens ? old : line;
      }));
      if(chat.runId)runs.set(id,chat.runId);else runs.delete(id);
      if(chat.running){creating.add(id);pending.add(id);}
      else {creating.delete(id);pending.delete(id);}
      if(chat.running || chat.tasks?.some(t=>t.running && !sending.has(t.id))){
        setTimeout(()=>{if(reads.get(key)===token && sessions.get(pid)===id)restore(pid,id);},1000);
      }
      if(S.pid===pid)paint();
    }catch(error){if(S.pid===pid)toast(error.message);}
  }
  $('#agentNew').onclick=async()=>{
    const pid=S.pid,sid=sessions.get(pid);
    if(!sid||opening.has(pid)||starting.has(sid))return;
    if(creating.has(sid)&&!taskLists.has(pid))return toast('请在任务结束后重启创作台服务以启用多任务');
    opening.add(pid);paint();
    try{
      const response=await fetch('/api/agent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project:pid,newConversation:true,sessionId:sid})});
      if(!response.ok)throw new Error((await response.json()).error);
      const chat=await response.json();
      taskLists.set(pid,chat.tasks||[]);
      threads.set(chat.id,chat.lines);
      selectTask(pid,chat.id);
      if(S.pid===pid)prompt.focus({preventScroll:true});
    }catch(error){toast(error.message);}
    finally{opening.delete(pid);paint();await restore(pid);}
  };
  const artifactMedia=new Map();
  function mediaKind(path){
    if(/\.(?:mp4|webm|mov|m4v)$/i.test(path))return 'video';
    if(/\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(path))return 'image';
  }
  function mediaTarget(path){
    const root=S.project?.root;
    if(root && path.startsWith(root+'/'))path=path.slice(root.length+1);
    if(/^(assets|docs|mcp)\//.test(path))path=fileUrl(path);
    if(!/^(https?:\/\/|\/files\/)/i.test(path))return;
    let url;try{url=new URL(path,location.href);}catch{return;}
    const kind=mediaKind(url.pathname);
    if(kind)return {kind,url:url.href};
    if(['127.0.0.1','localhost'].includes(url.hostname) && url.port==='3425' && /^\/a\/[\w-]+\/?$/.test(url.pathname))return {artifact:url.href};
    return {link:url.href};
  }
  function resolveArtifact(url){
    if(!artifactMedia.has(url))artifactMedia.set(url,fetch(url,{credentials:'omit'}).then(async response=>{
      if(!response.ok)return;
      const template=document.createElement('template');
      template.innerHTML=await response.text();
      const element=template.content.querySelector('video[src],video source[src],img[src]');
      if(!element)return;
      const asset=new URL(element.getAttribute('src'),response.url);
      if(asset.origin!==new URL(url).origin)return;
      return {kind:element.tagName==='IMG'?'image':'video',url:asset.href};
    }).catch(()=>null));
    return artifactMedia.get(url);
  }
  function mediaCard(target,label){
    const button=document.createElement('button');button.type='button';button.className='agMediaCard';
    button.title=label;button.setAttribute('aria-label','预览 '+label);
    const media=document.createElement(target.kind==='image'?'img':'video');
    if(target.kind==='image'){media.alt=label;media.loading='lazy';}
    else{media.preload='metadata';media.muted=true;media.playsInline=true;}
    media.src=target.url;
    const caption=document.createElement('span');caption.textContent=(target.kind==='video'?'▶  ':'')+label;
    button.append(media,caption);
    button.onclick=()=>previewMediaUrl(target.kind,label,target.url);
    return button;
  }
  function assistantContent(p,text){
    const browser=text.trim().match(/^::browser-complete\{title=("(?:[^"\\]|\\.)*")\}$/);
    if(browser){
      let title;
      try{title=JSON.parse(browser[1]);}catch{}
      if(title!==undefined){
        p.className='status';
        p.title=labels.browser;
        p.append(toolIcon('browser'),title||'浏览器操作完成');
        return;
      }
    }
    if(/^\s*【改稿】\s*\{/.test(text)){
      const edits=[];
      try{patchStream(patch=>edits.push(patch))(text,true);}catch{}
      p.textContent=edits.length?'改稿记录 · '+edits.length+' 处':'改稿未完成';
      return;
    }
    if(/^\s*【改稿】\s*\[/.test(text)){
      try{
        const edits=JSON.parse(text.replace(/^\s*【改稿】/,''));
        if(Array.isArray(edits) && edits.every(edit=>typeof edit?.原文==='string' && typeof edit.改为==='string')){
          p.textContent=edits.map(edit=>edit.改为||'删除「'+edit.原文+'」').join('\n\n');
          return;
        }
      }catch{
        if(sending.has(sessions.get(S.pid))){p.textContent='正在整理改动…';return;}
      }
    }
    // Share document block parsing while keeping media links as interactive DOM nodes.
    const fragments=[];
    p.innerHTML=renderMd(text,raw=>{
      fragments.push(raw);
      return '<span data-ag-inline></span>';
    });
    p.querySelectorAll('[data-ag-inline]').forEach((slot,i)=>{
      const fragment=document.createDocumentFragment();
      assistantInline(fragment,fragments[i]);
      slot.replaceWith(fragment);
    });
  }
  function assistantInline(p,text){
    const pattern=/!?\[([^\]\n]+)\]\(<?((?:[^()\n]|\([^()\n]*\))+)>?\)|\*\*([^*]+)\*\*|\x60([^\x60]+)\x60|~~([^~]+)~~|\*([^*]+)\*/g;
    let end=0;
    for(const match of text.matchAll(pattern)){
      p.append(text.slice(end,match.index));end=match.index+match[0].length;
      if(match[1]){
        const path=match[2].replace(/>$/,'').trim(),target=mediaTarget(path);
        if(target?.kind)p.append(mediaCard(target,match[1]));
        else if(target?.artifact){
          const link=document.createElement('a');link.href=target.artifact;link.textContent=match[1];
          link.target='_blank';link.rel='noopener';p.append(link);
          resolveArtifact(target.artifact).then(media=>{if(media && link.isConnected)link.replaceWith(mediaCard(media,match[1]));});
        }else if(target?.link){
          const link=document.createElement('a');link.href=target.link;link.textContent=match[1];
          link.target='_blank';link.rel='noopener';p.append(link);
        }else p.append(match[0]);
      }else{
        const bit=document.createElement(match[3]?'strong':match[4]?'code':match[5]?'del':'em');
        bit.textContent=match[3]||match[4]||match[5]||match[6];
        const target=match[4] && mediaTarget(match[4]);
        p.append(target?.kind?mediaCard(target,match[4].split('/').pop()):bit);
      }
    }
    p.append(text.slice(end));
  }
  let historySession, following=true, pinnedTop=0;
  function followLatest(force=false){
    if(force)following=true;
    if(panel.hidden)return;
    const bottom=Math.max(0,history.scrollHeight-history.clientHeight);
    history.scrollTop=following?bottom:Math.min(pinnedTop,bottom);
  }
  history.addEventListener('scroll',()=>{
    if(panel.hidden)return;
    pinnedTop=history.scrollTop;
    following=history.scrollHeight-history.clientHeight-pinnedTop<16;
  });
  history.addEventListener('wheel',e=>{
    e.stopPropagation();
    if(e.deltaY<0){following=false;pinnedTop=history.scrollTop;}
  },{passive:true});
  history.addEventListener('load',()=>followLatest(),true);
  history.addEventListener('loadedmetadata',()=>followLatest(),true);
  function paint(force=false) {
    const session=sessions.get(S.pid),busy=creating.has(session);
    showTasks(S.pid,session);
    taskPicker.disabled=starting.has(session)||opening.has(S.pid);
    const changed=session!==historySession;
    historySession=session;
    const thread = threads.get(session) || [];
    if(changed)history.replaceChildren();
    // Keep raw history intact for the server's lineCount and combine consecutive edits for display.
    const visible=[];
    for(const line of thread){
      const last=visible.at(-1);
      if(line.nodeEdit && last?.nodeEdit?.nodeId===line.nodeEdit.nodeId && last.nodeEdit.field===line.nodeEdit.field){
        const count=(last.count||1)+1;
        visible[visible.length-1]={...line,count,content:line.content+' · '+count+' 处'};
      }else visible.push(line);
    }
    const lines = pending.has(session) && thread.at(-1)?.role==='user' ? [...visible, {role:'status',content:'正在处理…'}] : visible;
    while(history.children.length>lines.length)history.lastChild.remove();
    for (const [index,line] of lines.entries()) {
      const existing=history.children[index];
      const revision=line.role==='assistant' && /^\s*【改稿】/.test(line.content);
      const notice=revision && (line.editStatus || (sending.has(session) && index===visible.length-1?'正在修改左侧正文…':''));
      if(existing && existing.chatLine===line && existing.chatContent===line.content && existing.editStatus===notice)continue;
      const p = document.createElement(line.role==='assistant'?'div':'p');
      p.className = line.role;
      if (line.role==='assistant') {
        if(notice)p.textContent=notice;
        else if(revision && visible[index+1]?.content==='已停止')p.textContent='改稿已停止';
        else assistantContent(p,line.content);
       } else if(line.parts){
        for(const part of line.parts){
          if(Number.isInteger(part?.imageIndex)){
            const picture=line.pictures?.[part.imageIndex];
            if(picture)p.append(imageChip(picture));
            continue;
          }
          if(part.paragraph){p.append(paragraphChip(part));continue;}
          const n=typeof part==='object' && byId(part.id);
          p.append(n?resourceChip(n):typeof part==='string'?part:part.title);
        }
      } else if(line.nodeEdit){
        const {nodeId,field}=line.nodeEdit,pid=S.pid;
        const jump=document.createElement('button');
        jump.className='agNodeEdit';jump.type='button';
        jump.textContent=line.content+' ↗';
        jump.onclick=async()=>{
          if(creating.has(session))return toast('本轮修改完成后可跳转');
          if(!byId(nodeId))return toast('节点已移除');
          if(R.id===nodeId && R.field===field)return toast('已在当前节点');
          if(R.id)await closeReader();
          if(R.id || S.pid!==pid || !byId(nodeId))return;
          select(nodeId);centerOn(byId(nodeId));openReader(nodeId,field,'edit');
          document.querySelector('#reader [data-tool="ai"][aria-expanded="false"]')?.click();
        };
        p.append(jump);
      } else if(line.usage){
        p.classList.add('agUsage');p.innerHTML=icon('usage');
        p.title=line.tokens.toLocaleString()+' tokens';
        const count=line.tokens>=10000 ? (line.tokens/10000).toFixed(2)+'w' : line.tokens.toLocaleString();
        p.append('本次消耗 '+count+' tokens');
      } else if(line.tool){
        p.append(toolIcon(line.tool),labels[line.tool] || line.tool);
      } else p.textContent=line.content;
      if (line.pictures?.length && !line.parts?.some(part=>Number.isInteger(part?.imageIndex))) {
        const row=document.createElement('span');row.className='agThumbs';
        for(const i of line.pictures){const img=document.createElement('img');img.src=i.url;img.alt=i.name;row.append(img);}p.append(row);
      }
      p.chatLine=line;p.chatContent=line.content;p.editStatus=notice;
      if(existing)existing.replaceWith(p);else history.append(p);
    }
    followLatest(force===true || changed);
    $('#agentTitle').textContent=cutDock?'剪辑助手':S.project?.name || '画布智能体';
    $('#agentNew').disabled=!session||opening.has(S.pid)||starting.has(session);
    const sendButton=$('#agentSend');
    const action=busy?'stop':'send';
    if(sendButton.dataset.action!==action){
      sendButton.dataset.action=action;
      sendButton.innerHTML=icon(action);
      sendButton.title=busy?'停止生成':'发送消息';
      sendButton.setAttribute('aria-label',sendButton.title);
    }
    sendButton.disabled=busy ? starting.get(session)?.cancelled || stopping.has(runs.get(session)) : !threads.has(session) || opening.has(S.pid) || pending.has(session) || loading || !mode.value || (!messageText(messageParts()).trim() && !imagesFor(S.pid).length);

  }
  let motion;
  const header=panel.querySelector('header');
  let panelDrag=null;
  header.onpointerdown=e=>{
    if(editor || !e.isPrimary || e.button!==0 || e.target.closest('button') || panel.inert)return;
    motion?.finish();
    const rect=panel.getBoundingClientRect();
    panelDrag={id:e.pointerId,dx:e.clientX-rect.left,dy:e.clientY-rect.top};
    header.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  header.onpointermove=e=>{
    if(panelDrag?.id!==e.pointerId)return;
    panel.style.setProperty('--chat-x',(e.clientX-panelDrag.dx)+'px');
    panel.style.setProperty('--chat-y',(e.clientY-panelDrag.dy)+'px');
    panel.classList.add('positioned');
  };
  header.onlostpointercapture=()=>{panelDrag=null;};
  function toggle(open) {
    if(editor){if(!open)editor.close();return;}
    if (open === (launch.getAttribute('aria-expanded')==='true')) return;
    const current = motion && {transform:getComputedStyle(panel).transform,opacity:getComputedStyle(panel).opacity};
    motion?.cancel();
    if(open) delete document.body.dataset.nodePanelFront;
    panel.hidden=false;
    panel.inert=!open;
    launch.inert=open;
    launch.setAttribute('aria-expanded',String(open));
    if (open) {cutDock?.updateContext();restore(S.pid);paint(true);prompt.focus({preventScroll:true});}
    const orb=launch.querySelector('.agOrb').getBoundingClientRect();
    const {left:x,top:y,width:w,height:h}=panel.getBoundingClientRect();
    panel.style.transformOrigin='0 0';
    const folded={transform:'translate('+(orb.x-x)+'px,'+(orb.y-y)+'px) scale('+orb.width/w+','+orb.height/h+')',opacity:0};
    const full={transform:'none',opacity:1};
    // Keep the panel visible until it has travelled most of the way to the orb.
    const start=current || full;
    const frames=open ? [current || folded,full] : [
      start,{offset:.68,opacity:Number(start.opacity)*.94},folded
    ];
    const animation=motion=panel.animate(frames,{
      duration:matchMedia('(prefers-reduced-motion: reduce)').matches?0:300,
      easing:open?'cubic-bezier(.2,.8,.25,1)':'cubic-bezier(.45,0,.55,1)',
      fill:'forwards'
    });
    animation.onfinish=()=>{
      if(motion!==animation)return;
      if(!open)panel.hidden=true;
      animation.cancel();
      motion=null;
      if(!open)launch.focus({preventScroll:true});
    };
  }
  // Keep the orb anchored as the tab collapses, springs back or changes sides.
  function movableLauncher(button,open,key='fs:agentLaunchPosition'){
    let drag=null,position=null,ignoreClick=false;
    function place(x,y,folded){
      const cx=Math.max(26,Math.min(innerWidth-26,x));
      const cy=Math.max(26,Math.min(innerHeight-26,y));
      const right=folded?button.classList.contains('tab-right'):cx<122;
      button.classList.toggle('tab-right',right);
      button.style.left=right?(cx-18)+'px':'auto';
      button.style.right=right?'auto':(innerWidth-cx-18)+'px';
      button.style.bottom=(innerHeight-cy-18)+'px';
      return {x:cx,y:cy};
    }
    function restorePosition(){
      if(!drag && position)place(position.x*innerWidth,position.y*innerHeight,false);
    }
    try{
      const saved=JSON.parse(localStorage.getItem(key));
      if(Number.isFinite(saved?.x)&&Number.isFinite(saved?.y))position=saved;
    }catch{}
    restorePosition();
    window.addEventListener('resize',restorePosition);
    button.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0||drag)return;
      ignoreClick=false;
      const orb=button.querySelector('.agOrb').getBoundingClientRect();
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,dx:orb.left+orb.width/2-e.clientX,dy:orb.top+orb.height/2-e.clientY};
      button.setPointerCapture(e.pointerId);
    };
    button.onpointermove=e=>{
      if(drag?.id!==e.pointerId)return;
      if(!drag.moved){
        if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)return;
        drag.moved=ignoreClick=true;
        button.classList.add('dragging');
        // When grabbed by the label, slide the orb under the pointer.
        if(Math.abs(drag.dx)>18){
          if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
            button.animate([{transform:'translateX('+drag.dx+'px)'},{transform:'none'}],{duration:145,easing:'ease-out'});
          }
          drag.dx=0;
        }
      }
      drag.point=place(e.clientX+drag.dx,e.clientY+drag.dy,true);
    };
    function finish(e){
      if(!drag || (e.pointerId!=null && drag.id!==e.pointerId))return;
      const point=drag.point;
      drag=null;
      if(!point)return;
      button.classList.remove('dragging');
      const {x,y}=place(point.x,point.y,false);
      position={x:x/innerWidth,y:y/innerHeight};
      try{localStorage.setItem(key,JSON.stringify(position));}catch{}
    }
    button.onpointerup=button.onpointercancel=button.onlostpointercapture=finish;
    window.addEventListener('blur',finish);
    button.onclick=e=>{
      if(ignoreClick && e.detail){e.preventDefault();return;}
      open();
    };
  }
  movableLauncher(launch,()=>toggle(true));
  $('#agentClose').onclick = () => { closeMentions(); toggle(false); };
  const icons={
    usage:'M3 20h18M5 16v-5h2v5zM11 16V4h2v12zM17 16V8h2v8z',
    bolt:'M13 2.5 4.8 13a1 1 0 0 0 .8 1.6h5.6l-.9 6.5 8.8-11a1 1 0 0 0-.8-1.6h-5.8L14 3a.6.6 0 0 0-1-.5Z',
    reset:'M3.5 5v5h5M4 9a8.3 8.3 0 1 1-.2 6',right:'m9 6 6 6-6 6',down:'m6 9 6 6 6-6',
    check:'m4.5 12.5 5 5 10-12',minus:'M5 12h14',close:'m6 6 12 12M18 6 6 18',
    attach:'M12 5v14M5 12h14',settings:'M3 7h7m4 0h7M3 17h11m4 0h3M10 4v6m6 4v6',
    newChat:'M20.5 15.5a8.8 8.8 0 1 0-5 5L21 21zM8.5 11.5h7m-3.5-3.5v7',
    stop:'M6 6h12v12H6z',
    send:'M12 19V5m-7 7 7-7 7 7',
    byok:'M14 10a4 4 0 1 0 0 .1M11 13l-7 7H2v-3l7-7'
  };
  function icon(name){return '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[name]+'"/></svg>';}
  // Brand artwork from LobeHub Icons (github.com/lobehub/lobe-icons).
  function agentIcon(id) {
    if (['claude','codex','opencode'].includes(id)) {
      return '<img class="agBrandIcon" src="/app/agent-'+id+'.svg" alt="">';
    }
    return icon('byok');
  }
  for (const [id,name] of [['agentAttach','attach'],['agentSettings','settings'],['agentSend','send'],['agReset','reset'],['agentNew','newChat'],['agentClose','minus']]) $('#'+id).innerHTML=icon(name);
  const choices=$('#agentChoices'), options=$('#agentOptions'), models=$('#agentModels'), effort=$('#agentEffort');
  $('.agTuningHead > span').innerHTML=icon('bolt');
  const picker=$('#agentPicker');
  picker.lastChild.remove();picker.insertAdjacentHTML('beforeend',icon('down'));
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  function switchPage(list){
    const next=list?$('#agList'):$('#agTuning'), old=list?$('#agTuning'):$('#agList');
    if(!next.hidden)return;
    const before=options.getBoundingClientRect().height;
    options.getAnimations().filter(a=>a.id==='menu-height').forEach(a=>a.cancel());
    old.hidden=true;next.hidden=false;
    if(!options.hidden && !reduced.matches){
      const after=options.getBoundingClientRect().height;
      options.animate([{height:before+'px'},{height:after+'px'}],{id:'menu-height',duration:210,easing:'cubic-bezier(.22,1,.36,1)'});
      next.animate([{opacity:0,transform:'translateX('+(list?6:-6)+'px)'},{opacity:1,transform:'none'}],{duration:170,easing:'ease-out'});
    }
    $('#agShowModels').setAttribute('aria-expanded',String(list));
  }
  let agents=[],generation=0,catalog={models:[]},loading=false;
  const drafts=new Map();
  let draftProject=sessions.get(S.pid)||S.pid;
  const imagesFor=()=>Array.from(prompt.querySelectorAll('.agInlineImage img'),img=>({name:img.alt,url:img.src,mime:img.dataset.mime}));
  function switchDraft(){
    const dest=sessions.get(S.pid)||S.pid;
    if(draftProject===dest)return;
    if(draftProject===S.pid){draftProject=dest;return;}
    drafts.set(draftProject,Array.from(prompt.childNodes));
    prompt.replaceChildren(...(drafts.get(dest)||[]));
    drafts.delete(dest);draftProject=dest;
  }
  function popup(which){
    if(which===options) switchPage(false);
    choices.hidden=which!==choices;options.hidden=which!==options;
    $('#agentPicker').setAttribute('aria-expanded',String(!choices.hidden));
    $('#agentSettings').setAttribute('aria-expanded',String(!options.hidden));
  }
  $('#agentPicker').onclick=()=>popup(choices.hidden?choices:null);
  $('#agentSettings').onclick=()=>popup(options.hidden?options:null);
  document.addEventListener('pointerdown',e=>{if (!e.target.closest('#agentChoices,#agentOptions,#agentPicker,#agentSettings')) popup(null);});
  const effortLabels={low:'Light',medium:'Medium',high:'High',xhigh:'Extra High',max:'Max',ultra:'Ultra',minimal:'最低'};
  function fillEfforts(values){
    effort.replaceChildren(new Option(values.length?'模型默认':'由模型自动控制',''),...values.map(v=>new Option(effortLabels[v] || v,v)));
    const stored=localStorage.getItem('fs:effort:'+mode.value+':'+models.value);
    if ([...effort.options].some(o=>o.value===stored)) effort.value=stored;
    effort.disabled=!values.length;
    updateSettings();

  }
  async function loadControls(refreshModel=false){
    const seq=++generation, id=mode.value;
    loading=true;$('#agentSettings').disabled=true;paint();
    try{
      const data=id==='byok'?{models:[],efforts:['low','medium','high']}:
        await api('/api/agent?catalog='+encodeURIComponent(id)+(refreshModel && models.value?'&model='+encodeURIComponent(models.value):''));
      if (seq!==generation) return;
      catalog=data;
      if (!refreshModel){
        models.replaceChildren(new Option(id==='byok'?'使用输入的模型名':'智能体默认',''),...data.models.map(m=>new Option(m.name,m.id)));
        const saved=localStorage.getItem('fs:model:'+id);
        if ([...models.options].some(o=>o.value===saved)) models.value=saved;
        if(id==='opencode' && models.value) return loadControls(true);
      }
      const chosen=data.models.find(m=>m.id===models.value);
      fillEfforts(chosen?.efforts || data.efforts || []);
      models.disabled=id==='byok';
    }catch(e){if(seq===generation){models.replaceChildren(new Option('智能体默认',''));fillEfforts([]);toast(e.message);}}
    finally{if(seq===generation){loading=false;$('#agentSettings').disabled=false;paint();}}
  }
  models.onchange=()=>{
    localStorage.setItem('fs:model:'+mode.value,models.value);
    if(mode.value==='opencode') loadControls(true);
    else fillEfforts(catalog.models.find(m=>m.id===models.value)?.efforts || catalog.efforts || []);
  };
  function updateSettings(){
    const name=mode.value==='byok'?($('#agentModel').value.trim() || '自定义模型'):
      (models.selectedOptions[0]?.text || '默认模型').replace(/^(GPT-[\d.]+)-/,'$1 ');
    const strength=effort.selectedOptions[0]?.text || '模型默认';
    const button=$('#agentSettings');button.replaceChildren();
    const tag=document.createElement('span');tag.textContent=name;
    const value=document.createElement('small');value.textContent=effort.value?strength:'自动';
    button.append(tag,value);button.title=name+' · '+strength;
    const title=$('#agStrength');
    if(title.textContent!==strength){
      title.textContent=strength;
      if(!reduced.matches && !options.hidden) title.animate([{opacity:.55,transform:'translateY(2px)'},{opacity:1,transform:'none'}],{duration:145});
    }
    $('#agShowModels').textContent=name;$('#agShowModels').insertAdjacentHTML('beforeend',icon('right'));
    $('#agReset').disabled=!effort.value;
    const count=effort.options.length-1, slider=$('#agSlider');
    $('#agRail').hidden=count===0;
    slider.max=String(Math.max(0,count-1));slider.value=String(Math.max(0,effort.selectedIndex-1));
    slider.setAttribute('aria-valuetext',strength);
    const dots=$('#agDots');dots.replaceChildren();
    for(let i=0;i<count;i++) dots.append(document.createElement('i'));
    dots.style.setProperty('--progress',count>1?slider.value/(count-1):0);
  }
  $('#agSlider').oninput=e=>{effort.selectedIndex=Number(e.target.value)+1;effort.onchange();};
  $('#agSlider').onpointerup=e=>{if(!effort.value)e.target.oninput(e);};
  $('#agReset').onclick=()=>{effort.value='';effort.onchange();};
  $('#agentModel').addEventListener('input',updateSettings);
  $('#agShowModels').onclick=()=>{
    if(mode.value==='byok'){popup(null);$('#agentModel').focus();return;}
    const rows=$('#agRows');rows.replaceChildren();
    for(const option of models.options){
      const row=document.createElement('button');row.type='button';row.dataset.model=option.value;
      row.setAttribute('aria-pressed',String(option.selected));
      row.textContent=option.value?option.text.replace(/^(GPT-[\d.]+)-/,'$1 '):'默认';
      if(!option.value){const hint=document.createElement('small');hint.textContent='使用智能体推荐的模型';row.append(hint);}
      row.insertAdjacentHTML('beforeend',icon('check'));
      row.onclick=()=>{models.value=option.value;models.onchange();popup(options);$('#agShowModels').focus();};
      rows.append(row);
    }
    switchPage(true);
    rows.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
  };
  effort.onchange=()=>{localStorage.setItem('fs:effort:'+mode.value+':'+models.value,effort.value);updateSettings();};
  function selectAgent(item){
    mode.value=item.id;localStorage.setItem('fs:agent',item.id);
    $('#agentName').textContent=item.name;$('#agentBrand').innerHTML=agentIcon(item.id);
    $('#agentCredentials').hidden=item.id!=='byok';
    for(const btn of choices.children)btn.setAttribute('aria-pressed',String(btn.value===item.id));
    popup(null);loadControls();
  }
  api('/api/agent').then(r=>{
    cutProtocol=r.cutProtocol;
    agents=[...r.agents,{id:'byok',name:'BYOK',available:true}];
    for(const item of agents){
      const btn=document.createElement('button');btn.type='button';btn.value=item.id;btn.disabled=!item.available;
      btn.innerHTML=agentIcon(item.id);btn.append(item.name+(item.available?'':'（未安装）'));btn.insertAdjacentHTML('beforeend',icon('check'));btn.onclick=()=>selectAgent(item);choices.append(btn);
    }
    selectAgent(agents.find(a=>a.available && a.id===localStorage.getItem('fs:agent')) || agents.find(a=>a.available));
  }).catch(e=>toast(e.message));
  function imageChip(image,editable=false){
    const wrap=document.createElement('span'),img=new Image();
    wrap.className='agInlineImage';wrap.contentEditable='false';
    img.alt=image.name;img.draggable=false;
    if(image.url)img.src=image.url;
    if(image.mime)img.dataset.mime=image.mime;
    wrap.append(img);
    if(editable){
      const remove=document.createElement('button');
      remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','移除 '+image.name);
      remove.tabIndex=-1;
      remove.onmousedown=e=>e.preventDefault();
      remove.onclick=()=>{wrap.remove();prompt.focus();paint();};
      wrap.append(remove);
    }
    return wrap;
  }
  function insertionRange(){
    const sel=getSelection();
    if(sel.rangeCount && prompt.contains(sel.getRangeAt(0).commonAncestorContainer))return sel.getRangeAt(0).cloneRange();
    const range=document.createRange();range.selectNodeContents(prompt);range.collapse(false);return range;
  }
  function attach(files,range=insertionRange()){
    if(!S.pid)return toast('请先打开工程');
    if(!prompt.contains(range.commonAncestorContainer))range=insertionRange();
    let lastChip;
    for(const file of files){
      if(!['image/png','image/jpeg','image/webp'].includes(file.type)){toast('支持 PNG、JPEG 和 WebP 图片');continue;}
      if(file.size>4*1024*1024){toast('每张图片最多 4 MB');continue;}
      if(imagesFor().length>=4){toast('每条消息最多 4 张图片');break;}
      const chip=imageChip({name:file.name,mime:file.type},true);
      range.deleteContents();range.insertNode(chip);range.setStartAfter(chip);range.collapse(true);
      lastChip=chip;
      const reader=new FileReader();
      reader.onload=()=>{chip.firstChild.src=reader.result;paint();};
      reader.onerror=()=>{chip.remove();toast('图片读取失败');paint();};
      reader.readAsDataURL(file);
    }
    if(!lastChip)return;
    // Keep the IME insertion point in editable text, including at the end of a line.
    let tail=lastChip.nextSibling;
    if(tail?.nodeType===Node.TEXT_NODE && tail.length){
      range.setStart(tail,0);
    }else{
      tail=document.createTextNode('\u00a0');
      lastChip.after(tail);
      range.setStart(tail,1);
    }
    range.collapse(true);
    prompt.focus({preventScroll:true});
    const sel=getSelection();sel.removeAllRanges();sel.addRange(range);paint();
  }
  const files=$('#agentFiles');
  let pickerRange,pickerProject;
  $('#agentAttach').onmousedown=e=>e.preventDefault();
  $('#agentAttach').onclick=()=>{pickerRange=insertionRange();pickerProject=S.pid;files.click();};
  files.onchange=()=>{if(pickerProject===S.pid)attach([...files.files],pickerRange);files.value='';};
  panel.addEventListener('paste',e=>{if(!e.defaultPrevented && e.clipboardData.files.length){e.preventDefault();attach([...e.clipboardData.files]);}});
  panel.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.stopPropagation();}});
  panel.addEventListener('drop',e=>{if(e.dataTransfer.files.length){
    e.preventDefault();e.stopPropagation();
    const range=document.caretRangeFromPoint?.(e.clientX,e.clientY);
    attach([...e.dataTransfer.files],range||insertionRange());
  }});
  const mentionMenu=$('#agentMentions'), mentionButton=$('#agentMention');
  let mention=null;
  function closeMentions(){
    editor?.clear();mention=null;mentionMenu.hidden=true;mentionButton.setAttribute('aria-expanded','false');
  }
  function insertMention(n){
    if(!mention || mention.pid!==S.pid || !n){closeMentions();return;}
    const range=mention.range;
    if(!prompt.contains(range.commonAncestorContainer)){closeMentions();return;}
    prompt.focus();
    const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    mention=null;
    document.execCommand('insertHTML',false,(n.paragraph?paragraphChip(n):resourceChip(n)).outerHTML+'&nbsp;');
    closeMentions();paint();openPendingReference();
  }
  function showMentions(){
    const sel=getSelection(),text=sel.anchorNode;
    const prefix=sel.isCollapsed && text?.nodeType===3 && prompt.contains(text) && text.data.slice(0,sel.anchorOffset);
    const match=prefix && prefix.match(/(?:[@＠]([^@＠\s〔〕{}]*)|\{\{([^{}]*)\}\})$/u);
    if(!match){closeMentions();return;}
    const range=sel.getRangeAt(0).cloneRange();range.setStart(text,sel.anchorOffset-match[0].length);
    if(match[2]!==undefined){
      const candidates=referenceMatches(match[2]);
      if(match[2].trim() && candidates.length===1){
        mention={pid:S.pid,range};insertMention(candidates[0]);return;
      }
      if(!candidates.length && match[2].trim()){closeMentions();return;}
      openMenu(range,candidates);return;
    }
    openMenu(range,nodes(),match[1].toLowerCase());
  }
  function openPendingReference(){
    for(const text of prompt.childNodes){
      if(text.nodeType!==Node.TEXT_NODE)continue;
      for(const match of text.data.matchAll(/\{\{([^{}]*)\}\}/g)){
        const candidates=referenceMatches(match[1]);
        if(match[1].trim() && candidates.length<=1)continue;
        const range=document.createRange();
        range.setStart(text,match.index);range.setEnd(text,match.index+match[0].length);
        openMenu(range,candidates);return;
      }
    }
  }
  function openMenu(range,candidates,query=''){
    mention={pid:S.pid,range};
    popup(null);mentionMenu.replaceChildren();mentionMenu.hidden=false;
    mentionButton.setAttribute('aria-expanded','true');
    mentionMenu.scrollTop=0;
    if(editor && !range.toString().startsWith('{{') && editor.menu(mentionMenu,query,insertMention))return;
    const hint=document.createElement('small');hint.textContent='点缩略图预览，点名称引用，或直接点画布元素';mentionMenu.append(hint);
    for(const n of candidates){
      const group=byId(n.parentGroup)?.title || '';
      if(!(n.title+' '+n.id+' '+group).toLowerCase().includes(query))continue;
      const source=(n.sourceId && byId(n.sourceId)) || n;
      const playable=source.file && ['image','video','audio'].includes(source.kind);
      const row=document.createElement('div');row.className='agMentionRow';
      const thumb=document.createElement(playable?'button':'span');thumb.className='agMentionThumb';
      thumb.innerHTML=kindBadge(source.kind);
      if(playable){
        thumb.type='button';thumb.title='预览 '+(n.title||n.id);thumb.setAttribute('aria-label',thumb.title);
        thumb.onclick=()=>previewReference(source,true);
        if(source.kind==='image'){
          const img=new Image();img.loading='lazy';img.alt='';img.src=fileUrl(source.file);
          img.onerror=()=>img.remove();thumb.append(img);
        }
      }
      const btn=document.createElement('button');btn.type='button';btn.className='agMentionSelect';
      const title=document.createElement('strong'),detail=document.createElement('small');
      title.textContent=n.title||n.id;
      const types={image:'图片',video:'视频',audio:'音频',text:'文本',group:'分组'};
      detail.textContent=[types[source.kind],group].filter(Boolean).join(' · ');
      btn.title='引用 '+(n.title||n.id)+' ('+n.id+')';btn.append(title,detail);
      btn.onclick=()=>insertMention(n);row.append(thumb,btn);mentionMenu.append(row);
    }
  }
  mentionButton.onmousedown=e=>e.preventDefault();
  mentionButton.onclick=()=>{
    if(mention){closeMentions();prompt.focus();return;}
    prompt.focus();document.execCommand('insertText',false,'@');showMentions();
  };
  prompt.oninput=e=>{if(!e.isComposing)showMentions();paint();};
  prompt.oncompositionend=()=>showMentions();
  prompt.onclick=showMentions;
  const chatClipboard='application/x-filmstudio-chat';
  function copyChat(e,root){
    const selection=getSelection();
    if(!selection.rangeCount || selection.isCollapsed)return;
    const range=selection.getRangeAt(0);
    if(!root.contains(range.commonAncestorContainer))return;
    const parts=[];
    function collect(node){
      if(node.nodeType===Node.TEXT_NODE){parts.push(node.data);return;}
      if(node.dataset?.paragraph){parts.push(JSON.parse(node.dataset.paragraph));return;}
      if(node.matches?.('.agResource')){
        parts.push({id:node.dataset.nodeId,title:node.dataset.label});return;
      }
      if(node.matches?.('.agInlineImage,.agThumbs img')){
        const img=node.matches('img')?node:node.querySelector('img');
        if(img?.src)parts.push({url:img.src,name:img.alt});
        return;
      }
      if(node.nodeName==='BR'){parts.push('\n');return;}
      if(node.nodeName==='P' && parts.length)parts.push('\n');
      node.childNodes.forEach(collect);
    }
    collect(range.cloneContents());
    if(!parts.some(part=>typeof part==='object'))return;
    e.clipboardData.setData(chatClipboard,JSON.stringify({project:S.pid,parts}));
    e.clipboardData.setData('text/plain',parts.map(part=>typeof part==='string'?part:part.id||part.paragraph?referenceText(part):'〔图片：'+part.name+'〕').join(''));
    e.preventDefault();e.stopPropagation();
    if(e.type==='cut'){range.deleteContents();paint();}
  }
  for(const root of [history,prompt])root.addEventListener('copy',e=>copyChat(e,root));
  prompt.addEventListener('cut',e=>copyChat(e,prompt));
  prompt.onpaste=e=>{
    e.preventDefault();e.stopPropagation();
    const data=e.clipboardData,raw=data.getData(chatClipboard);
    if(raw){
      let payload;
      try{payload=JSON.parse(raw);}catch{}
      if(payload?.documentSelection && (payload.project!==S.pid || !editor?.resolve(payload.parts?.[0]||{}))){
        document.execCommand('insertText',false,data.getData('text/plain'));return;
      }
      if(Array.isArray(payload?.parts)){
        const range=insertionRange(),fragment=document.createDocumentFragment();
        let count=prompt.querySelectorAll('.agInlineImage').length-range.cloneContents().querySelectorAll('.agInlineImage').length;
        for(const part of payload.parts){
          if(typeof part==='string'){fragment.append(part);continue;}
          if(part?.paragraph && typeof part.title==='string'){
            fragment.append(payload.project===S.pid?paragraphChip(part):part.title);continue;
          }
          if(typeof part?.id==='string'){
            const n=payload.project===S.pid && byId(part.id);
            fragment.append(n?resourceChip(n):referenceText(part));continue;
          }
          const mime=typeof part?.url==='string' && /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(part.url)?.[1];
          if(!mime || part.url.length>5600000)return toast('无法粘贴此图片');
          if(++count>4)return toast('每条消息最多 4 张图片');
          fragment.append(imageChip({name:String(part.name||'图片'),mime,url:part.url},true));
        }
        if(!fragment.lastChild)return;
        if(fragment.lastChild.nodeType!==Node.TEXT_NODE)fragment.append('\u00a0');
        const tail=fragment.lastChild;
        range.deleteContents();range.insertNode(fragment);range.setStart(tail,tail.length);range.collapse(true);
        const selection=getSelection();selection.removeAllRanges();selection.addRange(range);paint();return;
      }
    }
    if(data.files.length)attach([...data.files]);
    else{
      const text=data.getData('text/plain');
      if(!text.includes('{{')){document.execCommand('insertText',false,text);return;}
      const container=document.createElement('span');
      let offset=0;
      for(const match of text.matchAll(/\{\{([^{}]*)\}\}/g)){
        const matches=referenceMatches(match[1]);
        container.append(text.slice(offset,match.index));
        container.append(match[1].trim() && matches.length===1?resourceChip(matches[0]):match[0]);
        offset=match.index+match[0].length;
      }
      container.append(text.slice(offset) || (container.lastChild?.nodeType===Node.ELEMENT_NODE?'\u00a0':''));
      document.execCommand('insertHTML',false,container.innerHTML);
      openPendingReference();
    }
  };
  prompt.onbeforeinput=e=>{
    if(['insertLineBreak','insertParagraph'].includes(e.inputType)){e.preventDefault();document.execCommand('insertHTML',false,'&#10;');}
  };
  prompt.ondrop=e=>e.preventDefault();
  document.addEventListener('pointerdown',e=>{
    if(!mention || panel.hidden || e.button!==0 || e.target.closest('#refPreview'))return;
    if(panel.contains(e.target)){
      if(!e.target.closest('#agentMentions,#agentMention,#agentPrompt'))closeMentions();
      return;
    }
    if(editor?.article.contains(e.target))return;
    const card=e.target.closest('#world .node,#world .group');
    if(card){e.preventDefault();e.stopImmediatePropagation();return;}
    if(!e.target.closest('#stage'))closeMentions();
  },true);
  document.addEventListener('click',e=>{
    if(!mention || panel.hidden)return;
    const card=e.target.closest('#world .node,#world .group');
    if(card){e.preventDefault();e.stopImmediatePropagation();insertMention(byId(card.id.slice(2)));}
  },true);
  window.addEventListener('agent-context',()=>{if(mention && mention.pid!==S.pid)closeMentions();});
  window.addEventListener('agent-context',switchDraft);
  window.addEventListener('agent-context',()=>{paint();restore(S.pid);});
  panel.onkeydown = e => {
    e.stopPropagation();
    if(mention && !e.isComposing){
      if(e.key==='Escape'){e.preventDefault();closeMentions();prompt.focus();return;}
      const buttons=[...mentionMenu.querySelectorAll('.agMentionSelect')];
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault();const i=buttons.indexOf(document.activeElement);
        buttons[(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();return;
      }
      if(e.target===prompt && e.key==='Enter' && !e.shiftKey){e.preventDefault();buttons[0]?.click();return;}
    }
    if (e.key === 'Escape') {
      if(cutDock)e.preventDefault();
      if (!$('#agList').hidden) {popup(options);$('#agShowModels').focus();}
      else if (!options.hidden || !choices.hidden) {const trigger=!options.hidden?'#agentSettings':'#agentPicker';popup(null);$(trigger).focus();}
      else toggle(false);
      return;
    }
    if (e.target === prompt && e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
      e.preventDefault(); $('#agentForm').requestSubmit();
    }
  };
  $('#agentSend').onclick=async e=>{
    const sid=sessions.get(S.pid), pid=S.pid;
    if(!creating.has(sid))return;
    e.preventDefault();
    const start=starting.get(sid);
    if(start){start.cancelled=true;paint();return;}
    await stopRun(pid,sid,runs.get(sid));
  };
  async function stopRun(pid,sid,runId){
    if(!runId){toast('当前任务由旧版服务启动，无法在线停止');return;}
    if(stopping.has(runId))return;
    stopping.add(runId);cancelledRuns.add(runId);paint();
    try{
      const response=await fetch('/api/agent',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({project:pid,sessionId:sid,stop:true,runId})});
      if(!response.ok)throw new Error((await response.json()).error||'停止失败');
      await restore(pid,sid);
    }catch(error){toast(error.message);}
    finally{stopping.delete(runId);paint();}
  };
  // Move the existing panel, preserving its composer, stream, settings and project session.
  let editor=null,wasOpen=false;
  const home=document.createComment('agent panel');
  panel.before(home);
  window.creationAgent={
    captionSettings(){
      const byok=mode.value==='byok';
      const model=byok?$('#agentModel').value.trim():models.value;
      const key=byok?$('#agentKey').value.trim():undefined;
      if(!mode.value||(byok&&(!model||!key)))throw Error('请先配置剪辑助手模型，或关闭剧本校对');
      return {mode:mode.value,model,key};
    },
    collapse(){toggle(false);},
    dock(host,bridge){
      editor?.close();
      wasOpen=launch.getAttribute('aria-expanded')==='true';
      motion?.cancel();motion=null;
      if(bridge.kind==='cut')cutDock=bridge;else editor=bridge;
      // A modal dialog makes the rest of the page inert. Move the live controls together.
      if(cutDock)host.append(launch);
      host.append(panel);
      prompt.dataset.placeholder=cutDock?'告诉我想怎么剪，@ 引用素材…':'输入 @ 引用段落或画布元素…';
      panel.hidden=panel.inert=!!cutDock;
      launch.inert=!cutDock;
      launch.setAttribute('aria-expanded',String(!cutDock));
      if(!cutDock){restore(S.pid);paint(true);prompt.focus({preventScroll:true});}
    },
    release(bridge){
      if(editor!==bridge&&cutDock!==bridge)return;
      if(cutDock){
        motion?.cancel();motion=null;
        home.before(launch);
      }
      cutDock=null;
      closeMentions();popup(null);
      editor=null;prompt.dataset.placeholder='输入你的创作想法…';
      home.after(panel);
      panel.hidden=panel.inert=!wasOpen;launch.inert=wasOpen;
      launch.setAttribute('aria-expanded',String(wasOpen));
      paint(true);
    },
    picking(){return !!mention;},
    clipboardType:chatClipboard,
    quote(part){
      if(!editor?.resolve(part))return;
      const range=insertionRange();
      mention={pid:S.pid,range};insertMention(part);
    },
    insert:insertMention
  };
  function sendNotice(message){
    if(cutDock)$('#cutAgentNotice').textContent=message;
    else toast(message);
  }
  $('#agentForm').onsubmit = async e => {
    e.preventDefault();
    if(cutDock)$('#cutAgentNotice').textContent='';
    const parts=messageParts();
    const sid=sessions.get(S.pid), pid=S.pid, pictures=imagesFor(pid), content=messageText(parts).trim() || (pictures.length?'请查看参考图。':'');
    if (pictures.some(i=>!i.url)) return sendNotice("请等待图片读取完成");
    if (loading || !mode.value || !threads.has(sid) || opening.has(pid) || !content || pending.has(sid)) return;
    if (S.saving || S.conflict) return sendNotice('请等待画布保存或先处理版本冲突');
    const key = $('#agentKey').value.trim(), model = mode.value==='byok' ? $('#agentModel').value.trim() : models.value;
    if (mode.value === 'byok' && (!key || !model)) return sendNotice('请填写模型名称和 API Key');
    const refs=parts.filter(part=>part.paragraph);
    if(refs.length && !editor)return sendNotice('请回到引用的文档中发送，或删除段落引用');
    if(cutDock&&cutProtocol!==1){
      $('#cutAgentNotice').textContent='请重启创作台以启用剪辑工具';return;
    }
    const cut=cutDock?.request();
    const edit=editor?.request(refs);
    if(edit===false)return;
    const connection = mode.value, strength=effort.value;
    closeMentions();
    const start={cancelled:false};starting.set(sid,start);
    creating.add(sid);
    paint();
    pending.add(sid); sending.add(sid); reads.delete(sid);
    const thread = threads.get(sid) || [];
    threads.set(sid, thread);
    const lineCount=thread.length;
    let runId;
    try {
      if (S.dirty) await save();
      if(start.cancelled)return;
      if (pid !== S.pid || S.dirty || S.conflict) throw new Error('工程已切换或尚未保存');
      thread.push({role:'user',content,pictures,parts:parts.length?parts:undefined});drafts.delete(sid);popup(null); prompt.replaceChildren(); paint(true);
      const response=await fetch('/api/agent',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},
        body:JSON.stringify({project:pid,sessionId:sid,lineCount,parts,cutContext:cut?.data,cutAudio:cut?.audio,cutTerms:cut?.terms,documentContext:edit?.data,mode:connection,model,effort:strength,images:pictures.map(i=>({name:i.name,mime:i.mime,data:i.url.split(',')[1]})),key:connection==='byok'?key:undefined,
          messages:thread.filter(m=>m.role!=='status').slice(-40).map(({role,content})=>({role,content}))})});
      if (!response.ok) throw new Error((await response.json()).error || response.statusText);
      runId=response.headers.get("X-Agent-Run");
      starting.delete(sid);
      if(runId)runs.set(sid,runId);
      if(start.cancelled)await stopRun(pid,sid,runId);
      paint();
      const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();

      let buffer='',completed=false;
      const skipped=new Map();
      while (true) {
        const chunk=await reader.read();
        if (chunk.done) break;
        buffer+=chunk.value;
        const lines=buffer.split('\n');buffer=lines.pop();
        for (const line of lines.filter(Boolean)) {
          const event=JSON.parse(line);
          if (event.type==='error') throw new Error(event.text);
          if(event.type==='cutPatch'){
            let applied=false,reason='';
            try{
              if(!cut||start.cancelled||cancelledRuns.has(runId)||pid!==S.pid||sessions.get(pid)!==sid)
                throw Error('任务已停止或已切换');
              cut.apply(event.patch);applied=true;
            }catch(error){reason=error.message;}
            const ack=await fetch('/api/agent',{method:'POST',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({project:pid,sessionId:sid,runId,patchAck:event.id,applied,reason})});
            if(!ack.ok)throw Error('剪辑回执已过期，请核对时间线');
          }
          if(event.type==='documentPatch'){
            const active=edit && !start.cancelled && !cancelledRuns.has(runId) &&
              editor===edit.owner && pid===S.pid && sessions.get(pid)===sid;
            const applied=!!active && edit.patch(event.patch);
            const reason=applied?'':active?edit.reason:'任务已停止或已切换文稿';
            if(!applied){
              const title=event.patch.title||edit?.data.文档||'当前文稿';
              const key=title+' · '+reason;
              if(!skipped.has(key)){
                const line={role:'status',content:''};
                skipped.set(key,{line,count:0});thread.push(line);
              }
              const item=skipped.get(key);
              item.line.content='「'+title+'」跳过 '+(++item.count)+' 处：'+reason;
            }
            paint();
            const ack=await fetch('/api/agent',{method:'POST',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({project:pid,sessionId:sid,runId,patchAck:event.id,applied,reason})});
            if(!ack.ok)throw new Error('修改回执已过期，请核对左侧正文');
          }
          if(event.type==='nodeEdit')thread.push(event.line);
          if (event.type==='tool') thread.push({role:'status',tool:event.name,content:event.name});
          if (event.type==='delta') {
            if (thread.at(-1)?.role!=='assistant') thread.push({role:'assistant',content:''});
            const line=thread.at(-1);
            line.content+=event.text;
            if(edit && !start.cancelled && !cancelledRuns.has(runId) && editor===edit.owner && pid===S.pid && sessions.get(pid)===sid)
              line.editStatus=edit.progress(line.content);
          }
          if (event.type==='usage') thread.push({role:'status',usage:true,tokens:event.tokens});
          if (event.type==='done') completed=event.stopped?'stopped':true;
        }
        if (S.pid===pid && sessions.get(pid)===sid && !panel.hidden) paint();
      }
      if (!completed) throw new Error('连接中断，已保留收到的内容');
      if(edit){
        const answer=thread.findLast((m,i)=>i>lineCount && m.role==='assistant');
        if(answer && /^\s*【改稿】/.test(answer.content)){
          if(completed==='stopped'||start.cancelled||cancelledRuns.has(runId))answer.editStatus=edit.count?'已停止，保留已修改的 '+edit.count+' 处，可撤销':'改稿已停止，未应用';
          else if(pid!==S.pid || sessions.get(pid)!==sid || editor!==edit.owner)answer.editStatus='已切换任务或文档，未应用改稿';
          else answer.editStatus=edit.commit(answer.content);
        }
        followLatest();
      }
    } catch (error) { sendNotice(error.message); }
    finally { cancelledRuns.delete(runId); starting.delete(sid); runs.delete(sid); creating.delete(sid); sending.delete(sid); pending.delete(sid); paint(); await restore(pid,sid); }
  };
})();
