'use strict';
function mountDocumentAI({panel,article,bar,blocks,pid,title,nodeId,kind,field,apply,applyLinked,context,valid,validateImage}){
  const agent=window.creationAgent;
  bar.insertAdjacentHTML('beforeend','<button type="button" data-tool="ai" aria-expanded="false" aria-controls="agentPanel" title="创作Agent（⌘ / Ctrl + J）"><img src="/app/agent-orb.gif" alt="">创作Agent</button>');
  const button=bar.lastElementChild;
  let opened=false;
  // Prompts are a single editable section. Count non-empty lines, never visual wraps.
  function paragraphs(){
    const rows=[];
    blocks.forEach((source,i)=>{
      const lines=field==='text' && blocks.length>1 ? [{index:0,0:source.trimEnd()}] : source.matchAll(/[^\r\n]+/g);
      for(const m of lines){
        if(!m[0].trim())continue;
        rows.push({i,start:m.index,end:m.index+m[0].length,text:m[0]});
      }
    });
    return rows;
  }
  function signature(text){
    let hash=2166136261;
    for(let j=0;j<text.length;j++)hash=Math.imul(hash^text.charCodeAt(j),16777619);
    return hash>>>0;
  }
  function extent(rows,a,b){
    const first=rows[a-1],last=rows[b-1];
    if(!Number.isInteger(a) || !Number.isInteger(b) || !first || !last || a>b)return;
    const source=blocks.slice(first.i,last.i+1).join('');
    const end=source.length-blocks[last.i].length+last.end;
    return {first,last,source,end,text:source.slice(first.start,end)};
  }
  function reference(rows,x,y){
    const a=Math.min(x,y),b=Math.max(x,y);
    return {paragraph:true,nodeId,field,document:title,from:a,to:b,
      title:a===b?'第 '+a+' 段':'第 '+a+'–'+b+' 段',hash:signature(extent(rows,a,b).text)};
  }
  // Keep source offsets for editing, visible character numbers for the label.
  function selectedArea(rows,a,b,start,stop){
    const area=extent(rows,a,b);
    if(!area || !Number.isInteger(start)||!Number.isInteger(stop) ||
       start<area.first.start || start>=area.first.end || stop<=area.last.start || stop>area.last.end)return;
    const end=area.end-area.last.end+stop;
    if(start>=end)return;
    return {...area,first:{...area.first,start},last:{...area.last,end:stop},
      end,text:area.source.slice(start,end)};
  }
  function resolve(part,rows=paragraphs()){
    if(part.nodeId!==nodeId || part.field!==field)return;
    const area=part.start===undefined?extent(rows,part.from,part.to):
      selectedArea(rows,part.from,part.to,part.start,part.stop);
    if(area && signature(area.text)===part.hash)return area;
  }
  // Match rendered text to source in order. Media chips are indivisible.
  function segments(i){
    const section=article.children[i],source=blocks[i],out=[];
    let pos=section.isContentEditable?Number(section.dataset.sourceOffset||0):0;
    function walk(node){
      const token=node.dataset?.imageToken;
      if(!token && node.nodeType!==3){
        for(const child of node.childNodes)walk(child);
        return;
      }
      const text=token||node.data;
      if(!text)return;
      const start=source.indexOf(text,pos);
      if(start<0)return;
      pos=start+text.length;
      out.push({node,start,end:pos,token});
    }
    walk(section);
    return out;
  }
  function exactPoint(i,offset,end){
    for(const seg of segments(i)){
      if(end ? offset<=seg.start||offset>seg.end : offset<seg.start||offset>=seg.end)continue;
      if(!seg.token)return [seg.node,offset-seg.start];
      const parent=seg.node.parentNode;
      return [parent,Array.prototype.indexOf.call(parent.childNodes,seg.node)+Number(end)];
    }
  }
  function selectionPart(range){
    if(!range || range.collapsed || !article.contains(range.commonAncestorContainer))return;
    let first,last;
    for(const [i,section] of Array.from(article.children).entries()){
      if(!range.intersectsNode(section))continue;
      for(const {node,start,end,token} of segments(i)){
        if(!range.intersectsNode(node))continue;
        const left=!token && range.startContainer===node?start+range.startOffset:start;
        const right=!token && range.endContainer===node?start+range.endOffset:end;
        if(left>=right)continue;
        first??={i,offset:left};last={i,offset:right};
      }
    }
    if(!first)return;
    const rows=paragraphs();
    const from=rows.findIndex(r=>r.i>first.i || r.i===first.i && r.end>first.offset)+1;
    const to=rows.findLastIndex(r=>r.i<last.i || r.i===last.i && r.start<last.offset)+1;
    if(!from || from>to)return;
    const head=rows[from-1],tail=rows[to-1];
    const start=head.i===first.i?Math.max(head.start,first.offset):head.start;
    const stop=tail.i===last.i?Math.min(tail.end,last.offset):tail.end;
    const area=selectedArea(rows,from,to,start,stop);
    if(!area?.text.trim())return;
    const x=promptLength(blocks[head.i].slice(head.start,start))+1;
    const y=promptLength(blocks[tail.i].slice(tail.start,stop));
    const label=from===to?'第'+from+'段 · 第'+x+(x===y?'':'–'+y)+'字':'第'+from+'段第'+x+'字至第'+to+'段第'+y+'字';
    return {paragraph:true,nodeId,field,document:title,from,to,start,stop,title:label,hash:signature(area.text)};
  }
  function clear(){
    CSS.highlights?.delete('agent-paragraph');
    article.querySelectorAll('.ag-lit').forEach(el=>el.classList.remove('ag-lit'));
  }
  // Measure against the stored token, not the thumbnail or audio label.
  function point(row,atEnd){
    const el=article.children[row.i];
    const offset=atEnd?row.end:row.start;
    if(!el.isContentEditable && field!=='prompt'){
      const children=el.querySelectorAll('.md>p,.md>h2,.md>h3,.md>h4,.md>h5,.md li,.md>blockquote,.fountain>*');
      if(blocks.length===1 && children.length){
        const lines=[];
        for(const child of children){
          let pos=0;
          for(const br of child.querySelectorAll(':scope > br')){
            const index=Array.prototype.indexOf.call(child.childNodes,br);
            lines.push([child,pos,index]);pos=index+1;
          }
          lines.push([child,pos,child.childNodes.length]);
        }
        const line=lines[paragraphs().findIndex(r=>r.start===row.start)];
        if(line)return [line[0],line[atEnd?2:1]];
      }
      return [el,atEnd?el.childNodes.length:0];
    }
    let pos=Number(el.dataset.sourceOffset||0);
    for(const [index,node] of el.childNodes.entries()){
      const len=node.dataset?.imageToken?.length??(node.nodeName==='BR'?1:node.textContent.length);
      if(offset<=pos+len){
        if(node.nodeType===3)return [node,Math.max(0,offset-pos)];
        return [el,index+Number(offset>pos)];
      }
      pos+=len;
    }
    return [el,el.childNodes.length];
  }
  function highlight(part,scroll=true){
    clear();
    const area=resolve(part);if(!area)return;
    const range=document.createRange();
    const exact=part.start!==undefined;
    const left=exact?exactPoint(area.first.i,area.first.start,false):point(area.first,false);
    const right=exact?exactPoint(area.last.i,area.last.end,true):point(area.last,true);
    if(!left||!right)return;
    range.setStart(...left);range.setEnd(...right);
    if(CSS.highlights)CSS.highlights.set('agent-paragraph',new Highlight(range));
    for(const el of article.querySelectorAll('[data-image-token]'))if(range.intersectsNode(el))el.classList.add('ag-lit');
    if(scroll){
      const main=article.parentElement,box=main.getBoundingClientRect(),rect=range.getBoundingClientRect();
      if(rect.top<box.top || rect.bottom>box.bottom)main.scrollTop+=rect.top-box.top-42;
    }
  }
  function menu(root,query,insert){
    const rows=paragraphs();
    if(!rows.length)return;
    const entry=document.createElement('button');
    entry.type='button';entry.className='agMentionSelect ag-pick';
    entry.textContent='¶  引用段落';
    const hint=document.createElement('small');hint.textContent='也可直接在正文中拖选';
    entry.append(hint);root.append(entry);
    function list(){
      root.replaceChildren();root.scrollTop=0;
      hint.textContent='单击引用一段，按住拖动可选多段';
      root.append(hint);
      let anchor=0;
      rows.forEach((row,i)=>{
        const n=i+1;
        const btn=document.createElement('button');btn.type='button';btn.className='agMentionSelect ag-pick';
        const label=document.createElement('span');label.textContent='第 '+n+' 段';
        btn.append(label,row.text.replace(/\{\{(?:image|audio):([^{}]+)\}\}/g,(_,id)=>byId(id)?.title||'素材'));
        const show=()=>{
          const part=reference(rows,anchor||n,n);
          highlight(part);
          for(const [index,item] of root.querySelectorAll('button').entries())
            item.classList.toggle('in-range',index+1>=part.from && index+1<=part.to);
        };
        btn.onmouseenter=btn.onfocus=show;
        btn.onmousedown=e=>{if(e.button===0){e.preventDefault();anchor=n;show();}};
        btn.onmouseup=e=>{if(anchor && e.button===0){insert(reference(rows,anchor,n));anchor=0;}};
        btn.onclick=e=>{if(!e.detail)insert(reference(rows,n,n));};
        root.append(btn);
      });
      root.onmouseleave=clear;
    }
    entry.onclick=list;
    if(/^段落?$/.test(query)){list();return true;}
  }
  function rowAt(node,offset,rows){
    const i=Array.from(article.children).findIndex(el=>el.contains(node));
    if(i<0)return;
    const range=document.createRange();range.setStart(node,offset);range.collapse(true);
    const found=rows.findIndex(row=>row.i===i && range.comparePoint(...point(row,true))>=0);
    return found<0?rows.findLastIndex(row=>row.i===i)+1:found+1;
  }
  function selected(){
    const sel=getSelection();
    return sel?.rangeCount && !sel.isCollapsed && article.contains(sel.getRangeAt(0).commonAncestorContainer)
      ?sel.getRangeAt(0):null;
  }
  function menuRange(x,y){
    const current=selected();
    const hit=(range,pad)=>Array.from(range.getClientRects()).some(r=>
      x>=r.left-pad && x<=r.right+pad && y>=r.top-pad && y<=r.bottom+pad);
    if((!x&&!y) || (current && hit(current,4)))return current;
    // WebKit can dispatch contextmenu before it selects the word under the pointer.
    const caret=document.caretPositionFromPoint?.(x,y) || document.caretRangeFromPoint?.(x,y);
    const node=caret?.offsetNode??caret?.startContainer,offset=caret?.offset??caret?.startOffset;
    if(node?.nodeType!==3 || !article.contains(node) || node.parentElement.closest('[data-image-token],.hint') || !Intl.Segmenter)return;
    const words=new Intl.Segmenter('zh',{granularity:'word'}).segment(node.data);
    for(const at of [offset,offset-1]){
      const word=words.containing(at);
      if(!word?.segment.trim())continue;
      const range=document.createRange();
      range.setStart(node,word.index);range.setEnd(node,word.index+word.segment.length);
      if(!hit(range,1))continue;
      const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
      return range;
    }
  }
  // Preview sections are not contenteditable. Only delete a verified span of
  // source text, never inferred offsets from a generated label or formatted view.
  function previewCut(range,part){
    const area=part && resolve(part);
    if(!area || area.text.replace(/[\r\n]/g,'')!==range.toString().replace(/[\r\n]/g,''))return;
    const start=blocks.slice(0,area.first.i).join('').length+area.first.start;
    const source=blocks.slice();
    return async()=>{
      try{await navigator.clipboard.writeText(area.text);}
      catch{toast('无法写入剪贴板，原文已保留');return;}
      if(!article.isConnected || article.inert || blocks.length!==source.length || source.some((s,i)=>s!==blocks[i])){
        toast('正文已变化，仅复制了选中文字');return;
      }
      apply(start,area.text.length,'',{});
      article.children[Math.min(area.first.i,article.children.length-1)]?.focus({preventScroll:true});
    };
  }
  let dismissQuote=null;
  article.parentElement.addEventListener('contextmenu',e=>{
    e.preventDefault();e.stopPropagation();
    dismissQuote?.();
    const range=menuRange(e.clientX,e.clientY);
    const part=selectionPart(range);
    const editor=e.target.closest('[contenteditable="true"]');
    const menu=document.createElement('div');
    menu.className='da-quote-menu';
    menu.oncontextmenu=event=>event.preventDefault();
    menu.onmousedown=event=>event.preventDefault();
    function item(label,action){
      const btn=document.createElement('button');
      btn.type='button';btn.textContent=label;
      btn.onclick=()=>{hide();return action();};
      menu.append(btn);
    }
    if(part)item('添加引用',()=>{
      if(!opened)toggle();
      agent.quote(part);
    });
    if(range){
      item('复制',()=>document.execCommand('copy'));
      if(editor?.contains(range.commonAncestorContainer)){
        item('剪切',()=>{
          if(!document.execCommand('cut'))toast('剪切失败，请使用 ⌘X 或 Ctrl+X');
        });
      }else{
        const cut=previewCut(range,part);
        if(cut)item('剪切',cut);
      }
    }
    if(editor && (!range || editor.contains(range.commonAncestorContainer))){
      if(!range && (e.clientX || e.clientY)){
        const caret=document.caretRangeFromPoint?.(e.clientX,e.clientY);
        if(caret && editor.contains(caret.startContainer))getSelection().collapse(caret.startContainer,caret.startOffset);
      }
      item('粘贴',async()=>{
        try{
          const text=await navigator.clipboard.readText();
          if(text && document.activeElement===editor && editor.contains(getSelection().anchorNode))
            document.execCommand('insertText',false,text);
        }catch{toast('无法读取剪贴板，请使用 ⌘V 或 Ctrl+V');}
      });
    }
    if(!range)item('全选',()=>getSelection().selectAllChildren(editor||article));
    panel.append(menu);
    const box=panel.getBoundingClientRect();
    const rect=range?.getClientRects()[0];
    const x=e.clientX||rect?.left||box.left,y=e.clientY||rect?.bottom||box.top;
    menu.style.left=Math.max(6,Math.min(x-box.left,box.width-menu.offsetWidth-6))+'px';
    menu.style.top=Math.max(6,Math.min(y-box.top,box.height-menu.offsetHeight-6))+'px';
    const listeners=new AbortController();
    const opts={capture:true,signal:listeners.signal};
    const hide=dismissQuote=()=>{listeners.abort();menu.remove();dismissQuote=null;};
    document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target))hide();},opts);
    window.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();}
      hide();
    },opts);
    window.addEventListener('blur',hide,{signal:listeners.signal});
    window.addEventListener('resize',hide,opts);
    article.parentElement.addEventListener('scroll',hide,opts);
  });
  function copyReference(e){
    if(!opened || !e.clipboardData)return;
    const range=selected(),part=selectionPart(range);
    if(!part)return;
    e.clipboardData.setData('text/plain',getSelection().toString());
    e.clipboardData.setData(agent.clipboardType,JSON.stringify({project:pid,parts:[part],documentSelection:true}));
    e.preventDefault();e.stopPropagation();
  }
  article.addEventListener('mouseup',e=>{
    if(!opened || !agent.picking() || e.button!==0)return;
    const sel=getSelection(),rows=paragraphs();
    if(!sel.rangeCount || !rows.length)return;
    const r=sel.isCollapsed?document.caretRangeFromPoint?.(e.clientX,e.clientY):sel.getRangeAt(0);
    if(!r)return;
    const a=rowAt(r.startContainer,r.startOffset,rows),b=rowAt(r.endContainer,r.endOffset,rows);
    if(a && b)agent.insert(reference(rows,a,b));
  });
  article.addEventListener('click',e=>{
    if(opened && document.activeElement?.id==='agentPrompt' && e.detail && e.target.closest('section') && suppressClick){
      e.preventDefault();e.stopPropagation();
    }
  },true);
  let suppressClick=false;
  article.addEventListener('mousedown',()=>{suppressClick=opened && agent.picking();},true);

  let flashes=[];
  function discard(){for(const el of flashes)el.remove();flashes=[];}
  function reveal(changes){
    flashes=flashes.filter(el=>el.isConnected);
    const main=article.parentElement,box=main.getBoundingClientRect();
    let base=0;
    const pieces=blocks.flatMap((block,i)=>{
      const offset=base;base+=block.length;
      return segments(i).map(seg=>({...seg,start:offset+seg.start,end:offset+seg.end}));
    });
    let first;
    for(const change of changes){
      const start=Math.min(change.start,base-1),end=Math.max(start+1,change.end);
      const hits=pieces.filter(p=>p.start<end && p.end>start);
      if(!hits.length)continue;
      const a=hits[0],b=hits.at(-1),range=document.createRange();
      if(a.token)range.setStartBefore(a.node);else range.setStart(a.node,Math.max(0,start-a.start));
      if(b.token)range.setEndAfter(b.node);else range.setEnd(b.node,Math.min(b.end,end)-b.start);
      for(const rect of range.getClientRects()){
        if(!rect.width)continue;
        const mark=document.createElement('span');
        mark.className='da-flash';
        const top=rect.top-box.top+main.scrollTop;
        first??=top;
        Object.assign(mark.style,{top:top+'px',left:rect.left-box.left+main.scrollLeft+'px',width:rect.width+'px',height:rect.height+'px'});
        main.append(mark);flashes.push(mark);
        mark.onanimationend=()=>{mark.remove();};
      }
    }
    if(first!=null && (first<main.scrollTop+20 || first>main.scrollTop+main.clientHeight-64))
      main.scrollTo({top:Math.max(0,first-main.clientHeight*.32),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  function request(parts){
    const rows=paragraphs(),areas=parts.map(part=>resolve(part,rows));
    if(areas.some(a=>!a)){toast('引用的段落已变化，请删除标签后重新 @ 引用');return false;}
    const snapshot=blocks.join('');
    const {first,last,source,end,text}=areas[0]||{first:{i:0,start:0},last:{i:blocks.length-1},source:snapshot,end:snapshot.length,text:snapshot};
    const prefix=blocks.slice(0,first.i).join('')+source.slice(0,first.start);
    let expected=snapshot,failed='',lastError='',count=0;
    const group={}, patches=[];
    const allowImage=field==='prompt' && validateImage ? id=>validateImage(nodeId,id) : null;
    function applyOne(patch){
      if(failed)return;
      if(!opened || S.pid!==pid || !panel.isConnected || (valid && !valid())){
        failed='正文或版本已变化，未覆盖当前内容';toast(failed);return;
      }
      if(patch.nodeId && patch.nodeId!==nodeId){
        applyLinked(patch,group);count++;return;
      }
      const next=documentChanges(text,[...patches,patch],allowImage);
      const start=text.indexOf(patch.原文);
      const shift=patches.reduce((sum,p)=>sum+(text.indexOf(p.原文)<start?p.改为.length-p.原文.length:0),0);
      if(patch.原文===patch.改为)return;
      let at=prefix.length+start+shift;
      const local=patch.改为.trim()?documentChanges(patch.原文,[patch],allowImage):{changes:[{start:0,end:0}]};
      const value=prefix+next.value+snapshot.slice(prefix.length+text.length);
      if(expected.slice(at,at+patch.原文.length)!==patch.原文)throw Error('位置已变化');
      // Keep offsets in the original coordinate space. Rebase only when the
      // entire prefix through the match or suffix from it is still identical.
      const live=blocks.join('');
      let result=value;
      if(live!==expected){
        const before=patch.原文;
        const left=live.startsWith(expected.slice(0,at+before.length));
        const right=live.endsWith(expected.slice(at));
        if((!left && !right) || live.indexOf(before)!==live.lastIndexOf(before))
          throw Error('目标文字已改动或重复，未覆盖手动编辑');
        if(!left)at+=live.length-expected.length;
        result=documentChanges(live,[patch],allowImage).value;
      }
      apply(at,patch.原文.length,patch.改为,group,patch.duration);
      patches.push(patch);
      if(blocks.join('')!==result)throw Error('正文已变化');
      expected=value;count++;clear();
      reveal(local.changes.map(c=>({start:at+c.start,end:at+c.end})));
    }
    const stream=patchStream(applyOne);
    function progress(reply,done=false){
      if(!/^\s*【改稿】/.test(reply))return;
      if(!failed){
        try{stream(reply,done);}
        catch(error){failed='改稿已暂停：'+error.message;toast(failed);}
      }
      const label=count?'已修改「'+title+'」'+count+' 处，可撤销':'';
      return [label,failed || (done?(count?'':'正文没有变化'):'正在逐处修改…')].filter(Boolean).join(' · ');
    }
    return {owner:bridge,data:{patchProtocol:1,...context?.(),工程ID:pid,节点ID:nodeId,文档:title,类型:field,节点类型:kind,
      范围:parts.length?'选区':'全文',段落:parts[0]?.title||'全文',
      上文:prefix,选区:text,下文:source.slice(end)+blocks.slice(last.i+1).join(''),参考段落:areas.slice(1).map(a=>a.text)},
      patch(change){
        const previous=count;
        lastError='';
        try{applyOne(change);}catch(error){lastError=error.message;}
        return count>previous;
      },
      get reason(){return failed || lastError || '新旧文字相同';},
      progress,commit:reply=>progress(reply,true),get count(){return count;}};
  }
  const bridge={article,menu,highlight,clear,request,close,reset:discard,resolve};
  const observer=new MutationObserver(()=>{if(!panel.isConnected)close();});
  function close(){
    dismissQuote?.();
    if(!opened)return;
    document.removeEventListener('copy',copyReference,true);
    opened=false;observer.disconnect();clear();discard();agent.release(bridge);
    button.setAttribute('aria-expanded','false');panel.classList.remove('with-ai');
  }
  function toggle(){
    if(opened)return close();
    opened=true;
    document.addEventListener('copy',copyReference,true);
    button.setAttribute('aria-expanded','true');panel.classList.add('with-ai');
    agent.dock(panel.querySelector('.rbody'),bridge);
    observer.observe(panel.parentElement,{childList:true});
  }
  panel.addEventListener('keydown',e=>{
    if(!e.isComposing && (e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='j'){
      e.preventDefault();e.stopPropagation();if(!opened)toggle();else agent.focus();
    }
  });
  return {toggle,close};
}

// Match every patch against the same snapshot before changing the editor.
function documentChanges(text,patches,allowImage){
  if(!Array.isArray(patches)||!patches.length)throw Error('无改动');
  const edits=patches.map(({原文:before,改为:after})=>{
    if(typeof before!=='string'||!before||typeof after!=='string')throw Error('无效改稿');
    const index=text.indexOf(before);
    if(index<0 || text.lastIndexOf(before)!==index)throw Error('定位不唯一');
    return {index,before,after};
  }).sort((a,b)=>a.index-b.index);
  let value='',offset=0;
  const changes=[];
  for(const {index,before,after} of edits){
    if(index<offset)throw Error('范围重叠');
    value+=text.slice(offset,index);
    if(before!==after){
      let l=0,r=0,limit=Math.min(before.length,after.length);
      while(l<limit && before[l]===after[l])l++;
      while(r<limit-l && before.at(-1-r)===after.at(-1-r))r++;
      changes.push({start:value.length+l,end:value.length+after.length-r});
    }
    value+=after;offset=index+before.length;
  }
  value+=text.slice(offset);
  if(!value.trim())throw Error('正文不能为空');
  const refs=s=>s.match(/\{\{(?:image|audio):[^{}]+\}\}/g)||[];
  const old=refs(text);
  let cursor=0;
  for(const token of refs(value)){
    if(token===old[cursor]){cursor++;continue;}
    if(!allowImage||!token.startsWith('{{image:'))throw Error('只允许在生成提示词中新增图片引用，请保留原有素材及顺序');
    allowImage(token.slice(8,-2));
  }
  if(cursor!==old.length)throw Error('请保留原有素材引用及顺序');
  if(value.replace(/\{\{(?:image|audio):[^{}]+\}\}/g,'').match(/\{\{(?:image|audio):/))throw Error('素材引用格式不完整');
  return {value,changes};
}

// Consume each closed object once, even when a string or escape spans network chunks.
function patchStream(accept){
  let cursor=0,start=-1,quoted=false,escape=false,seen=false;
  return (reply,done)=>{
    if(!cursor)cursor=reply.indexOf('【改稿】')+4;
    for(;cursor<reply.length;cursor++){
      const c=reply[cursor];
      if(start<0){
        if(/[\s,\[\]]/.test(c))continue;
        if(c!=='{')throw Error('需要逐处修改');
        start=cursor;
      }else if(escape)escape=false;
      else if(quoted && c==='\\')escape=true;
      else if(c==='"')quoted=!quoted;
      else if(!quoted && c==='}'){
        accept(JSON.parse(reply.slice(start,cursor+1)));
        start=-1;seen=true;
      }
    }
    if(done && (start>=0||!seen))throw Error('改稿未完成');
  };
}
