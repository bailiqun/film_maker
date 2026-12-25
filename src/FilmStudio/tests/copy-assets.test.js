'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Readable} = require('node:stream');
const {createRequire} = require('node:module');
const {compileFunction} = require('node:vm');

// Exercise the HTTP handler and real file copies without opening a port or touching live projects.
async function fixture(t, nodes) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-copy-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const source = path.join(root, 'projects/src'), target = path.join(root, 'projects/dst');
  const uploads = path.join(target, 'assets/uploads');
  const write = async (file, data) => {
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, data);
  };
  await write(path.join(root,'config.json'), JSON.stringify({port:5179, mcpWorkspace:'workspace'}));
  await write(path.join(source,'project.json'), JSON.stringify({id:'src', nodes}));
  await write(path.join(target,'project.json'), JSON.stringify({id:'dst', nodes:[]}));
  const filename = require.resolve('../server'), localRequire = createRequire(filename);
  let handle;
  const http = {createServer(fn){ handle = fn; return {on(){},listen(){}}; }};
  const init = compileFunction(await fs.readFile(filename,'utf8'), ['require','__dirname','console'], {filename});
  init(name => name === 'http' ? http : localRequire(name), root, {log(){}});
  const host = '127.0.0.1:5179';
  function post(files, sourceProject='src', origin='http://' + host) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({sourceProject,files}))]), {
      method:'POST', url:'/api/projects/dst/copy-assets', headers:{host,origin}
    });
    return new Promise(resolve => handle(req, {
      writeHead(status){this.status=status;},
      end(data){resolve({status:this.status, ...JSON.parse(data)});}
    }));
  }
  return {root, source, target, uploads, write, post};
}

test('copy-assets imports current files, versions, voice references and MCP files once without overwriting', async t => {
  const current = 'assets/样片.mp4', older = 'old/样片.mp4', voice = '声音.wav', mcp = 'mcp:refs/封面.jpg';
  const {root,source,target,uploads,write,post} = await fixture(t, [
    {id:'a',kind:'video',file:current,versions:[{file:older,reference_file:voice},{file:current}]},
    {id:'b',kind:'image',file:mcp}
  ]);
  const contents = {[current]:'v2', [older]:'v1', [voice]:'voice', [mcp]:'cover'};
  for (const [rel,data] of Object.entries(contents)) {
    await write(rel===mcp ? path.join(root,'workspace/refs/封面.jpg') : path.join(source,rel),data);
  }
  await write(path.join(uploads,'样片.mp4'),'existing');
  const {status, files} = await post([current,current,older,mcp,voice]);
  assert.equal(status,200);
  assert.equal(new Set(Object.values(files)).size,4);
  assert.equal((await fs.readdir(uploads)).length,5);
  for (const [rel,data] of Object.entries(contents)) {
    assert.equal(path.dirname(files[rel]),'assets/uploads');
    assert.equal(await fs.readFile(path.join(target,files[rel]),'utf8'),data);
  }
  assert.equal(await fs.readFile(path.join(uploads,'样片.mp4'),'utf8'),'existing');
  await fs.writeFile(path.join(target,files[current]),'edit');
  assert.equal(await fs.readFile(path.join(source,current),'utf8'),'v2');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(target,'project.json'),'utf8')), {id:'dst',nodes:[]});
});

test('copy-assets checks origin, project, node membership, traversal and symlinks', async t => {
  const {source,target,uploads,write,post} = await fixture(t, [
    {id:'a',kind:'text',file:'ok.md',versions:[{file:'../dst/project.json'},{file:'mcp:../config.json'},
      {file:'link.md'},{file:'linked/ok.md'},{file:'/absolute'}]}
  ]);
  await write(path.join(source,'ok.md'),'test');
  await fs.symlink('ok.md',path.join(source,'link.md'));
  await fs.symlink('.',path.join(source,'linked'));
  assert.equal((await post(['ok.md'],'src','https://other.example')).status,403);
  assert.equal((await post(['ok.md'],'../src')).status,400);
  assert.equal((await post(['project.json'])).status,409);
  for (const rel of ['../dst/project.json','mcp:../config.json','/absolute','link.md','linked/ok.md']) {
    assert.equal((await post([rel])).status,400,rel);
  }
  await fs.rm(uploads,{recursive:true,force:true});
  await fs.mkdir(path.dirname(uploads),{recursive:true});
  await fs.symlink(source,uploads);
  assert.equal((await post(['ok.md'])).status,400);
  assert.equal((await fs.readdir(source)).length,4);
  assert.deepEqual((await fs.readdir(target)).sort(), ['assets','project.json']);
});

test('a missing version rolls back only the files created in this request', async t => {
  const {source,uploads,write,post} = await fixture(t, [
    {id:'a',kind:'image',file:'art.png',versions:[{file:'missing.png'}]}
  ]);
  await write(path.join(source,'art.png'),'a');
  await write(path.join(uploads,'art.png'),'prior');
  const result = await post(['art.png','missing.png']);
  assert.equal(result.status,404);
  assert.match(result.error,/missing\.png/);
  assert.deepEqual(await fs.readdir(uploads),['art.png']);
  assert.equal(await fs.readFile(path.join(uploads,'art.png'),'utf8'),'prior');
});
