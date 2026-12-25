'use strict';
const DocumentHistory=(()=>{
  // Trim common edges first and cap the LCS table for large screenplays.
  function compare(a,b,limit=1500000){
    let start=0,x=a.length,y=b.length;
    while(start<x && start<y && a[start]===b[start])start++;
    while(x>start && y>start && a[x-1]===b[y-1]){x--;y--;}
    const runs=[];
    function push(type,items){
      if(!items.length)return;
      if(runs.at(-1)?.type!==type)runs.push({type,items:[]});
      for(const item of items)runs.at(-1).items.push(item);
    }
    push('same',a.slice(0,start));
    const width=y-start+1,height=x-start+1;
    if(width*height>limit || width===1 || height===1){
      push('del',a.slice(start,x));push('ins',b.slice(start,y));
    }else{
      const table=new Uint32Array(width*height);
      for(let i=x-1;i>=start;i--)for(let j=y-1;j>=start;j--){
        const k=(i-start)*width+j-start;
        table[k]=a[i]===b[j]?1+table[k+width+1]:Math.max(table[k+width],table[k+1]);
      }
      let i=start,j=start;
      while(i<x && j<y){
        const k=(i-start)*width+j-start;
        if(a[i]===b[j]){push('same',[a[i++]]);j++;}
        else if(table[k+width]>=table[k+1])push('del',[a[i++]]);
        else push('ins',[b[j++]]);
      }
      push('del',a.slice(i,x));push('ins',b.slice(j,y));
    }
    push('same',a.slice(x));
    return runs;
  }
  function diff(before,after){
    const lines=s=>s?s.split(/\r?\n/):[];
    let left=1,right=1;
    const rows=[],runs=compare(lines(before),lines(after));
    for(let k=0;k<runs.length;k++){
      const {type,items}=runs[k];
      if(type==='same'){
        for(const text of items)rows.push({left:left++,right:right++,type,text});
        continue;
      }
      const removed=type==='del'?items:[];
      const added=type==='ins'?items:runs[k+1]?.type==='ins'?runs[++k].items:[];
      for(let i=0;i<Math.max(removed.length,added.length);i++){
        const spans=compare(Array.from(removed[i]||''),Array.from(added[i]||''),250000);
        if(i<removed.length)rows.push({left:left++,type:'del',spans:spans.filter(s=>s.type!=='ins')});
        if(i<added.length)rows.push({right:right++,type:'ins',spans:spans.filter(s=>s.type!=='del')});
      }
    }
    return rows;
  }
  function open(node,field,original){
    const dialog=document.createElement('dialog');
    dialog.className='doc-history';dialog.setAttribute('aria-label','编辑历史');
    dialog.innerHTML=`<header><strong>编辑历史</strong><span></span><button aria-label="关闭历史">✕</button></header>
      <div class="dh-body"><nav aria-label="历史版本"></nav><main>
      <div class="dh-bar"><select aria-label="旧版本"></select> → <select aria-label="新版本"></select>
      <button class="dh-mode">查看原文</button><button class="dh-copy">复制此版本</button></div>
      <div class="dh-summary" role="status">加载中…</div><div class="dh-lines"></div>
      </main></div>`;
    const get=s=>dialog.querySelector(s);
    get('header span').textContent=node.title+' · '+({text:'正文',prompt:'提示词',notes:'审片意见'})[field];
    const nav=get('nav'),area=get('.dh-lines'),summary=get('.dh-summary');
    const [from,to]=dialog.querySelectorAll('select');
    const mode=get('.dh-mode'),copy=get('.dh-copy');
    let full=false;
    get('header button').onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    dialog.onkeydown=e=>e.stopPropagation();
    dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    document.body.append(dialog);dialog.showModal();
    get('.dh-bar').hidden=true;
    function element(tag,cls,text){
      const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;
    }
    const params=new URLSearchParams({node:node.id,field});
    api('/api/projects/'+encodeURIComponent(S.pid)+'/document-history?'+params).then(rows=>{
      if(!dialog.open)return;
      // Only persisted edits get version numbers. Opening history never checkpoints a draft.
      if(!rows.length)rows.push({actor:'baseline',text:original});
      const label={user:'编辑保存',agent:'创作Agent / MCP',external:'外部版本',baseline:'原稿'};
      const hasOriginal=rows[0].actor==='baseline';
      const version=i=>hasOriginal && i===0?'原稿':'V'+(hasOriginal?i:i+1);
      const date=t=>t?new Date(t).toLocaleString('zh-CN',{hour12:false}):'';
      const versions=rows.map((r,i)=>version(i)+(r.time?' · '+date(r.time):''));
      function show(){
        const a=Number(from.value),b=Number(to.value);
        const text=rows[b].text;
        for(const item of nav.children)item.setAttribute('aria-current',String(+item.value===b));
        area.replaceChildren();area.scrollTop=0;
        mode.textContent=full?'查看变化':'查看原文';
        if(full || a===b){
          summary.textContent=rows.length===1 && hasOriginal?'暂无历史版本。修改内容后关闭编辑器，即可在这里对比。':versions[b]+' · '+Array.from(text).length+' 字';
          area.append(element('div','dh-raw',text||'（空白）'));return;
        }
        const result=diff(rows[a].text,text);
        const ins=result.filter(r=>r.type==='ins').length,del=result.filter(r=>r.type==='del').length;
        summary.textContent=version(a)+' → '+version(b);
        summary.append(element('span','dh-plus','＋ '+ins+' 行'),element('span','dh-minus','− '+del+' 行'));
        if(!ins && !del){area.append(element('div','dh-raw','两个版本的文字相同'));return;}
        const fragment=document.createDocumentFragment();
        let skipped=0;
        const gap=()=>{if(skipped)fragment.append(element('div','dh-gap','··· 省略 '+skipped+' 行相同内容'));skipped=0;};
        result.forEach((r,i)=>{
          if(result.length>12 && r.type==='same' && (!i||result[i-1].type==='same') && (!result[i+1]||result[i+1].type==='same')){skipped++;return;}
          gap();
          const row=element('div','dh-row '+r.type,'');
          row.append(element('small','',r.left||''),element('small','',r.right||''),element('b','',r.type==='ins'?'+':r.type==='del'?'−':''));
          const body=element('span','',r.text||'');
          for(const part of r.spans||[])body.append(element(part.type==='same'?'span':'mark','',part.items.join('')));
          row.append(body);fragment.append(row);
        });
        gap();area.append(fragment);
      }
      for(let i=rows.length-1;i>=0;i--){
        const r=rows[i];
        from.add(new Option(versions[i],i));to.add(new Option(versions[i],i));
        const btn=element('button','','');btn.value=i;
        btn.append(element('strong','',r.actor==='baseline'?'原稿':version(i)+' · '+label[r.actor]),element('small','',date(r.time)||Array.from(r.text).length+' 字'));
        if(i===rows.length-1)btn.append(element('em','','最新'));
        btn.onclick=()=>{to.value=i;from.value=Math.max(0,i-1);full=i===0;show();};
        nav.append(btn);
      }
      to.value=rows.length-1;from.value=Math.max(0,rows.length-2);
      from.onchange=to.onchange=()=>{full=false;show();};
      mode.onclick=()=>{full=!full;show();};
      copy.onclick=async()=>{
        try{await navigator.clipboard.writeText(rows[+to.value].text);copy.textContent='已复制';setTimeout(()=>copy.textContent='复制此版本',1200);}
        catch{summary.textContent='复制失败，请切换到原文后手动复制';}
      };
      mode.hidden=rows.length===1;
      get('.dh-bar').hidden=false;show();
    }).catch(e=>{summary.textContent='读取历史失败，'+e.message;});
  }
  return {open,diff};
})();
if(typeof module!=='undefined')module.exports=DocumentHistory;
