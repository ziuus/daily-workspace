import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readUpdateReceipt, requireDeletedUpdate } from '../web/src/feedReceipt.js';

const row={id:8,title:'Fictional',category:'custom',markdown_content:'Offline',read_status:1,tags:['fixture']};
const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
test('create and mark-read accept a usable receipt for the intended entry and state', async()=>{
  assert.deepEqual(await readUpdateReceipt(response(row,201)),row);
  assert.deepEqual(await readUpdateReceipt(response(row),{id:8,readStatus:1}),row);
  await assert.rejects(readUpdateReceipt(response(row),{id:9}));
  await assert.rejects(readUpdateReceipt(response(row),{readStatus:0}));
});
test('accepts neither non-success responses nor ok responses with error or malformed shapes', async()=>{
  for(const [body,status] of [[row,503],[{error:'fixture'},200],[null,200],[{...row,tags:'x'},200],[{...row,id:0},200],[{...row,tags:[0]},200]]) {
    await assert.rejects(readUpdateReceipt(response(body,status)));
  }
});
test('deletion needs an explicit true receipt, not a status code alone', async()=>{
  await requireDeletedUpdate(response({success:true}));
  for(const [body,status] of [[{success:true},503],[{success:false},200],[{success:'true'},200],[null,200]]) {
    await assert.rejects(requireDeletedUpdate(response(body,status)));
  }
});
