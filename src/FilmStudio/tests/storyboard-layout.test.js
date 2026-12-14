const test = require('node:test');
const assert = require('node:assert/strict');
const layout = require('../app/storyboard-layout');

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
