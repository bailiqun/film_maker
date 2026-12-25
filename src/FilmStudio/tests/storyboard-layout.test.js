const test = require('node:test');
const assert = require('node:assert/strict');
const layout = require('../app/storyboard-layout');

const measure = n => ({text:210,audio:190,image:n.w===160 ? 152 : 236,video:420})[n.kind];

function checkFrames(nodes) {
  const box = n => ({
    left:n.x, right:n.x+n.w, top:n.y-(n.kind==='group' ? 34 : 0),
    bottom:n.y+Math.max(n.h || 0,measure(n) || 0)
  });
  for (const n of nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && n.w>0, n.id);
    if (n.kind !== 'group') continue;
    assert.ok(Number.isFinite(n.h) && n.h>0,n.id);
    const placed = [];
    for (const child of nodes.filter(c=>c.parentGroup===n.id)) {
      const r = box(child);
      assert.ok(r.left>=n.x && r.right<=n.x+n.w && r.top>=n.y && r.bottom<=n.y+n.h, child.id);
      for (const s of placed) {
        assert.ok(r.right<=s.left || r.left>=s.right || r.bottom<=s.top || r.top>=s.bottom,child.id);
      }
      placed.push(r);
    }
  }
}

test('storyboard uses sequence, wraps media, and recovers from manual offsets', () => {
  const nodes = [];
  function add(id, kind, parent, layoutRow) {
    const node = {id, kind, parentGroup:parent?.id, layoutRow};
    if (kind === 'group') node.layout = 'storyboard';
    nodes.push(node);
    return node;
  }
  const board = Object.assign(add('board','group'),{x:300,y:50});
  const act = add('act','group',board);
  const last = add('last','group',act,3);
  const first = add('first','group',act,1);
  const second = add('second','group',act,2);
  const video = add('video','video',first);
  const text = add('text','text',first);
  const images = Array.from({length:7},(_,i)=>add('image'+i,'image',first));
  const run = () => layout(nodes,board.id,n=>n===images[0]?220:0);
  run();
  assert.ok(text.x < images[0].x && images[0].x < video.x);
  assert.equal(images[3].y-images[0].y,244);
  assert.equal(second.y,first.y);
  assert.equal(second.x-first.x-first.w,24);
  assert.ok(last.y>images[6].y+152);
  assert.ok(board.y+board.h>last.y+last.h);
  const expected = structuredClone(nodes);
  text.x = -1000;
  first.y = 0;
  run();
  assert.deepEqual(nodes,expected);
});

test('text-only boards fit two compact columns without relying on saved positions', () => {
  const board = {id:'board',kind:'group',layout:'storyboard',x:null,y:null,w:2720,h:null};
  const nodes = [board];
  for (const i of [2,1,3]) {
    nodes.push({id:'act'+i,kind:'group',layoutRow:i,parentGroup:'board'});
    for (const j of (i===3 ? [2,1] : [1])) {
      const id = 'shot'+i+j;
      nodes.push({id,kind:'group',parentGroup:'act'+i,layoutRow:j,w:1270},
        {id:id+'text',kind:'text',parentGroup:id,generatedLayout:{}});
    }
  }
  layout(nodes,'board',measure);
  checkFrames(nodes);
  const get = id => nodes.find(n=>n.id===id);
  assert.ok(board.w<1000);
  assert.equal(get('act1').y,get('act2').y);
  assert.ok(get('act1').x<get('act2').x);
  assert.ok(get('act3').y>get('act2').y);
  assert.ok(get('shot31').x<get('shot32').x);
  const expected = structuredClone(nodes);
  layout(nodes,'board',measure);
  assert.deepEqual(nodes,expected);
});

test('shots directly under a board still partition media and preserve tied order', () => {
  const board = {id:'board',kind:'group',layout:'storyboard',x:-80,y:10};
  const shot = {id:'shot',kind:'group',parentGroup:'board'};
  const nodes = [board,shot];
  for (const [id,kind] of Object.entries({notes:'text',voice:'audio',first:'image',second:'image',clip:'video'})) {
    nodes.push({id,kind,parentGroup:'shot',layoutRow:0});
  }
  layout(nodes,'board',measure);
  checkFrames(nodes);
  const [,,notes,voice,first,second,clip] = nodes;
  assert.equal(board.x,-80);
  assert.equal(voice.x,notes.x);
  assert.ok(voice.y>notes.y);
  assert.ok(notes.x<first.x && first.x<second.x && second.x<clip.x);
  assert.equal(first.w,160);
  assert.equal(clip.w,346);
});

test('extra nested sections and parent notes stay within their own frames', () => {
  const nodes = [{id:'board',kind:'group',layout:'storyboard'}];
  let parentGroup = 'board';
  for (const id of ['act','sequence','batch','take']) {
    nodes.push({id:id+'notes',kind:'text',parentGroup,h:294},
      {id,kind:'group',parentGroup}, {id:id+'sibling',kind:'group',parentGroup});
    parentGroup=id;
  }
  nodes.push({id:'clip',kind:'video',parentGroup});
  layout(nodes,'board',measure);
  checkFrames(nodes);
  assert.ok(nodes[0].w<3000);
});

test('each video keeps its own reference grid, ordered by source with shared cards used once',()=>{
  const root={id:'board',kind:'group',layout:'storyboard'};
  const ref=(id,kind='image')=>({id:'ref-'+id,sourceId:id,kind,parentGroup:'board'});
  const shot=(id,...ids)=>({id,kind:'video',parentGroup:'board',refs:ids.map(id=>({id}))});
  const a=ref('a'),b=ref('b'),c=ref('c'),d=ref('d'),voice=ref('voice','audio');
  const first=shot('first','c','a','b'),second=shot('second','d','voice','c');
  const nodes=[root,b,d,a,voice,first,c,second];
  layout(nodes,'board',measure);
  checkFrames(nodes);
  assert.equal(c.y,a.y);
  assert.ok(c.x<a.x && a.x<first.x);
  assert.equal(b.x,c.x);
  assert.ok(b.y>c.y && b.y<second.y);
  assert.equal(d.x,voice.x);
  assert.equal(d.y,second.y);
  assert.ok(voice.y>d.y && d.x<second.x);
  const expected=structuredClone(nodes);
  layout(nodes,'board',measure);
  assert.deepEqual(nodes,expected);
});
