'use strict';

function namedTool(name='', server=''){
  const key=String(name).toLowerCase();
  if(/canvas_|filmstudio/i.test(server+' '+key))return;
  if(/screenshot/.test(key))return 'screenshot';
  if(/web.?search|search_engine/.test(key))return 'web_search';
  if(/web.?fetch|fetch_url/.test(key))return 'web_read';
  if(/browser|playwright|puppeteer/i.test(server+' '+key))return 'browser';
  if(/^(read|read_file|readfile)$/.test(key))return 'file_read';
  if(/^(edit|multiedit|write|write_file|apply_patch)$/.test(key))return 'file_edit';
  if(/^(grep|glob|search|list_files)$/.test(key))return 'file_search';
  if(/^(bash|terminal|shell|exec_command)$/.test(key))return 'terminal';
  return 'external_tool';
}

function activity(message){
  const p=message.params;
  if(message.type==='stream_event' && message.event?.type==='content_block_start'){
    const block=message.event.content_block;
    if(['tool_use','server_tool_use'].includes(block?.type))return namedTool(block.name);
  }
  if(message.method==='item/started'){
    const item=p?.item;
    switch(item?.type){
      case 'webSearch': return item.action?.type==='openPage'?'web_read':'web_search';
      case 'commandExecution': {
        const types=item.commandActions?.map(a=>a.type) || [];
        if(types.length && types.every(t=>t==='read'))return 'file_read';
        if(types.length && types.every(t=>['search','listFiles'].includes(t)))return 'file_search';
        return 'terminal';
      }
      case 'fileChange': return 'file_edit';
      case 'imageView': return 'image_view';
      case 'mcpToolCall': return namedTool(item.tool,item.server);
      case 'dynamicToolCall': return namedTool(item.tool);
    }
  }
  if(message.method==='session/update' && p?.update?.sessionUpdate==='tool_call'){
    const call=p.update;
    if(/filmstudio|canvas_/i.test(call.title||''))return;
    const rawName=call._meta?.toolName;
    if(rawName)return namedTool(rawName);
    if(/browser|playwright|web.?search|web.?fetch|screenshot/i.test(call.title||''))return namedTool(call.title);
    return ({read:'file_read',edit:'file_edit',delete:'file_edit',move:'file_edit',search:'file_search',execute:'terminal',fetch:'web_read'})[call.kind] || 'external_tool';
  }
}

module.exports={activity};
