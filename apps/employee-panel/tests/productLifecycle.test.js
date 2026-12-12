import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../src/pages/Products.jsx', import.meta.url), 'utf8');
function handler(name, ctx) {
  const start = source.indexOf(`  const ${name} = `) + `  const ${name} = `.length;
  return vm.runInNewContext(`(${source.slice(start, source.indexOf('\n  };', start) + 4)})`, ctx);
}
const deferred = () => { let resolve; const promise = new Promise(r => resolve=r); return {promise,resolve}; };
function fixture() {
 const deleted=[], drafts=[], previews=[], toasts=[];
 const ctx={creatingRef:{current:false},imageOperationRef:{current:0},uploadAbortControllerRef:{current:null},pendingMediaIdRef:{current:7},imagePreviewRef:{current:'blob:old'},galleryInputRef:{current:null},cameraInputRef:{current:null},isAcceptedImage:()=>true,isHeicFile:()=>false,RAW_IMAGE_MAX_INPUT_BYTES:1000,MAX_FILE_SIZE_BYTES:1000,compressImage:async f=>f,AbortController,URL:{createObjectURL:()=> 'blob:new',revokeObjectURL:()=>{}},setUploadingImage:()=>{},setUploadProgress:()=>{},showToast:(...a)=>toasts.push(a),setNewProduct:f=>drafts.push(f({media_id:7})),setImagePreview:p=>previews.push(p),deleteMedia:async id=>deleted.push(id),uploadProductImage:async()=>({success:true,id:8,url:'/new'})};
 return {ctx,deleted,drafts,previews,toasts};
}
test('close and image cleanup are blocked throughout product creation',()=>{
 const f=fixture();f.ctx.creatingRef.current=true;let closed=false;
 f.ctx.setShowAddModal=()=>closed=true;
 f.ctx.clearImagePreview=handler('clearImagePreview',f.ctx);
 handler('handleCloseAddModal',f.ctx)();f.ctx.clearImagePreview(true);
 assert.equal(closed,false);assert.deepEqual(f.deleted,[]);assert.equal(f.ctx.pendingMediaIdRef.current,7);
});
test('compression completed after close cannot upload or change the reopened draft',async()=>{
 const f=fixture(),wait=deferred();let uploads=0;
 f.ctx.compressImage=()=>wait.promise;f.ctx.uploadProductImage=async()=>{uploads++;};
 const running=handler('handleImageFileChange',f.ctx)({target:{files:[{size:10}]}});
 f.ctx.imageOperationRef.current++;wait.resolve({size:10});await running;
 assert.equal(uploads,0);assert.deepEqual(f.drafts,[]);assert.deepEqual(f.deleted,[]);
});
test('failed replacement retains the working attachment and preview',async()=>{
 const f=fixture();f.ctx.uploadProductImage=async()=>{throw Error('offline');};
 await handler('handleImageFileChange',f.ctx)({target:{files:[{size:10}]}});
 assert.equal(f.ctx.pendingMediaIdRef.current,7);assert.deepEqual(f.deleted,[]);assert.deepEqual(f.drafts,[]);assert.deepEqual(f.previews,[]);
});
test('old attachment is deleted only after replacement is acknowledged',async()=>{
 const f=fixture(),wait=deferred();f.ctx.uploadProductImage=()=>wait.promise;
 const running=handler('handleImageFileChange',f.ctx)({target:{files:[{size:10}]}});
 await Promise.resolve();assert.deepEqual(f.deleted,[]);
 wait.resolve({success:true,id:8,url:'/new'});await running;
 assert.equal(f.ctx.pendingMediaIdRef.current,8);assert.deepEqual(f.deleted,[7]);assert.equal(f.drafts[0].media_id,8);
});
test('deleting sole last-page product goes back instead of fetching invalid page',async()=>{
 let next,reads=0;const ctx={isDeletingRef:{current:false},deletingId:null,listViewKeyRef:{current:'page3'},products:[{id:1}],page:3,setPage:p=>next=p,setDeletingId:()=>{},deleteProduct:async()=>({success:true}),showToast:()=>{},setDeleteConfirmProduct:()=>{},fetchProductListRef:{current:async()=>reads++},getFriendlyErrorMessage:()=>''};
 await handler('handleDeleteProduct',ctx)({id:1,name:'test'});assert.equal(next,2);assert.equal(reads,0);
 ctx.page=1;next=undefined;await handler('handleDeleteProduct',ctx)({id:1,name:'test'});assert.equal(next,undefined);assert.equal(reads,1);
});
