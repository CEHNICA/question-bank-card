const test = require('node:test');
const assert = require('node:assert/strict');
const {build} = require('./whiteboard/whiteboard-replay.js');

const at = n => new Date(1700000000000 + n*1000).toISOString();
const obj = (id,x=1) => ({id,component:{id,x}});
const event = (n,kind,added=[],removed=[],changed=[]) => ({
  at:at(n),kind,seq:n,payload:{added:added.length,removed:removed.length,changed:changed.length,
    added_elements:added,removed_elements:removed,changed_elements:changed}
});

test('replay reverses transforms, erases, undo and redo without changing the live scene',()=>{
  const a=obj('a'),b=obj('a',99);
  const events=[event(1,'stroke_add',[a]),event(2,'board_change',[],[],[{before:a,after:b}]),
    event(3,'stroke_erase',[],[b]),event(4,'undo',[b]),event(5,'redo',[],[b])];
  const scene={elements:[]};
  const model=build({events:events.reverse(),messages:[{role:'user',text:'原话',at:at(2.5)}]},scene,at(6));
  assert.deepEqual(model.seek(1).elements,[a.component]);
  assert.deepEqual(model.seek(2).elements,[b.component]);
  assert.equal(model.frames.find(f=>f.text==='原话').step,2);
  assert.deepEqual(model.seek(5).elements,[]);
  assert.deepEqual(model.seek(4).elements,[b.component]);
  assert.deepEqual(model.seek(0).elements,[]);
  assert.deepEqual(scene,{elements:[]});
});

test('incomplete groups and unsupported historical records form a gap',()=>{
  const a=obj('a');
  const events=[event(1,'stroke_add',[obj('z')]),{kind:'board_change',at:at(2),payload:{group:'xx',index:1,count:2,chunk:'{}'}},
    event(3,'stroke_add',[a])];
  const model=build({events}, {elements:[a.component]},at(7));
  assert.equal(model.count,1);
  assert.equal(model.seek(1),null);
  assert.deepEqual(model.seek(2).elements,[]);
  const historic=build({events:[{kind:'stroke_add',payload:{added:1}}],messages:[{at:at(0),role:'user'}]}, {elements:[]},at(7));
  assert.equal(historic.count,0);
  assert.equal(historic.frames[0].step,null);
});

test('chunked operations preserve all 48 components, including in reverse order',()=>{
  const objects=Array.from({length:48},(_,i)=>obj('id'+i));
  const raw=JSON.stringify(event(0,'stroke_erase',[],objects).payload);
  const parts=[raw.slice(0,100),raw.slice(100)];
  const model=build({events:parts.map((chunk,index)=>({kind:index?'board_change':'stroke_erase',
    at:at(1),payload:{group:'erase',index,count:2,chunk}})).reverse()}, {elements:[]},at(3));
  assert.equal(model.count,1);
  assert.equal(model.seek(0).elements.length,48);
  assert.equal(model.seek(1).elements.length,0);
});
