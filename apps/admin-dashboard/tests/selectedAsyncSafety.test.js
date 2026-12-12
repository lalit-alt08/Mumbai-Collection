import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const hours=readFileSync(new URL('../src/pages/StoreHours.jsx',import.meta.url),'utf8');
const staff=readFileSync(new URL('../src/pages/Employees.jsx',import.meta.url),'utf8');
function handler(source,name,ctx){const mark=`  const ${name} = `;const start=source.indexOf(mark)+mark.length;return vm.runInNewContext(`(${source.slice(start,source.indexOf('\n  };',start) + 4)})`,ctx);}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(){const toast=[],dirty=[],closed=[];const ctx={writeInFlightRef:{current:false},editRevisionRef:{current:0},hoursVersion:1,isPeakHours:true,peakDeliveryText:'old',normalDeliveryText:'normal',peakNoticeMessage:'old notice',manualOverride:'closed',closedMessage:'old closed',schedule:{},setSaving:()=>{},setTogglingPeak:()=>{},setTogglingOverride:()=>{},setError:()=>{},setHoursVersion:()=>{},setIsPeakHours:()=>{},setPeakDeliveryText:()=>{},setPeakNoticeMessage:()=>{},setClosedMessage:v=>closed.push(v),setHasUnsavedText:v=>dirty.push(v),setSavedSchedule:()=>{},showToast:v=>toast.push(v)};return {ctx,toast,dirty,closed};}
test('failed rush preset produces no applied-success toast or text change',async()=>{
 for(const status of [409,503]){const f=fixture();let changes=0;f.ctx.togglePeakHours=async()=>{throw {response:{status}};};f.ctx.setPeakDeliveryText=()=>changes++;f.ctx.handleTogglePeakHours=handler(hours,'handleTogglePeakHours',f.ctx);await handler(hours,'handleSelectRushPreset',f.ctx)({deliveryText:'new',notice:'new notice'});assert.deepEqual(f.toast,[]);assert.equal(changes,0);assert.equal(f.ctx.writeInFlightRef.current,false);}
});
test('closed preset excludes overlapping writes and resume reads while awaiting acknowledgement',async()=>{
 const f=fixture(),wait=deferred();let writes=0,reads=0;f.ctx.updateStoreHours=()=>{writes++;return wait.promise;};f.ctx.getStoreHours=async()=>{reads++;};
 const select=handler(hours,'handleSelectClosedPreset',f.ctx);const running=select({text:'new',label:'test'});
 assert.equal(f.ctx.writeInFlightRef.current,true);await select({text:'second'});await handler(hours,'loadData',f.ctx)(false,true);
 assert.equal(writes,1);assert.equal(reads,0);assert.deepEqual(f.closed,[]);
 wait.resolve({version:2});await running;assert.deepEqual(f.closed,['new']);assert.equal(f.ctx.writeInFlightRef.current,false);
});
test('saving earlier text preserves dirty state of edits made while awaiting response',async()=>{
 const f=fixture(),wait=deferred();f.ctx.updateStoreHours=()=>wait.promise;
 const running=handler(hours,'handleSave',f.ctx)();f.ctx.editRevisionRef.current++;wait.resolve({version:2});await running;
 assert.deepEqual(f.dirty,[]);assert.equal(f.ctx.writeInFlightRef.current,false);
 f.ctx.updateStoreHours=async()=>({version:3});await handler(hours,'handleSave',f.ctx)();assert.deepEqual(f.dirty,[false]);
});
test('staff dialogs cannot close or submit another action during an active mutation',async()=>{
 const wait=deferred();let closed=0,calls=0;const ctx={staffMutationRef:{current:false},actionTarget:{id:1},actionType:'approve',setActionLoading:()=>{},setError:()=>{},approveEmployee:()=>{calls++;return wait.promise;},showSuccess:()=>{},setActionTarget:()=>closed++,setActionType:()=>{},fetchEmployeeList:()=>{}};
 const submit=handler(staff,'handleConfirmAction',ctx);const running=submit();handler(staff,'closeActionModal',ctx)();await submit();assert.equal(closed,0);assert.equal(calls,1);
 wait.resolve({success:true});await running;assert.equal(closed,1);assert.equal(ctx.staffMutationRef.current,false);
});
