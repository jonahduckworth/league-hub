const fs = require('node:fs');
const path = require('node:path');
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {initializeTestEnvironment, assertFails} = require('@firebase/rules-unit-testing');
const {getDoc, doc, setDoc} = require('firebase/firestore');
const projectId = 'demo-league-hub-info';
let env;
let handlers;
let adminDb;
before(async () => {
  const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
  env=await initializeTestEnvironment({projectId,firestore:{host,port:Number(port),rules:fs.readFileSync(path.join(__dirname,'../../firestore.rules'),'utf8')}});
  const admin=require('firebase-admin');
  if (!admin.apps.some((app) => app.name === '[DEFAULT]')) admin.initializeApp({projectId});
  const app=admin.initializeApp({projectId}, 'info-centre-tests');
  adminDb=app.firestore();
  const helpers=require('../lib/helpers');
  helpers.db=adminDb;
  handlers=require('../lib/infoCentre');
  await adminDb.doc('organizations/org').set({name:'Org'});
  await adminDb.doc('organizations/org/leagues/l').set({name:'League'});
  await adminDb.doc('organizations/org/leagues/l/hubs/h').set({name:'Hub'});
  await adminDb.doc('organizations/org/leagues/l/hubs/h/teams/t').set({name:'Team'});
  for (const role of ['platformOwner','superAdmin','managerAdmin','staff']) {
    await adminDb.doc(`users/${role}`).set({orgId:'org',role,isActive:true,hubIds:['h'],teamIds:['t']});
  }
});
after(async()=>{await env?.cleanup(); await adminDb?.terminate(); const admin=require('firebase-admin'); await Promise.all(admin.apps.map((app)=>app.delete()));});
const call=(name,uid,data)=>handlers[name].run({auth:{uid,token:{}},data:{orgId:'org',...data}});
let sectionId,entryId;
test('callables support scoped publishing, secrets, conflicts and manager isolation',async()=>{
  const base={leagueId:'l',hubId:'h',teamId:null,title:'Registration',status:'published',audience:'members',sortOrder:0};
  const section=await call('infoCentreUpsert','managerAdmin',{...base,type:'section',expectedRevision:0});
  sectionId=section.id;
  const entry=await call('infoCentreUpsert','managerAdmin',{...base,type:'entry',sectionId,teamId:'t',kind:'registration',url:'https://example.com/register',inviteCode:'example-code',password:'test-only-password',passwordAudience:'management',expectedRevision:0});
  entryId=entry.id;
  for (const role of ['platformOwner','superAdmin','managerAdmin','staff']) {
    const data=await call('infoCentreList',role,{});
    assert.equal(data.entries[0].id,entryId);
    assert.equal(data.entries[0].hasPassword,true);
    assert.equal(JSON.stringify(data).includes('test-only-password'),false);
    assert.equal(data.entries[0].canReveal,role!=='staff');
    if(role!=='staff') assert.equal((await call('infoCentreReveal',role,{id:entryId})).password,'test-only-password');
    const db=env.authenticatedContext(role).firestore();
    for (const collection of ['infoCentreSections','infoCentreEntries','infoCentreSecrets']) {
      await assertFails(getDoc(doc(db,`organizations/org/${collection}/${collection==='infoCentreSections'?sectionId:entryId}`)));
      await assertFails(setDoc(doc(db,`organizations/org/${collection}/injected`),{password:'injected'}));
    }
  }
  await assert.rejects(call('infoCentreReveal','staff',{id:entryId}),{code:'permission-denied'});
  await assert.rejects(call('infoCentreUpsert','staff',{...base,type:'section'}),{code:'permission-denied'});
  await assert.rejects(call('infoCentreUpsert','managerAdmin',{...base,hubId:null,type:'section'}),{code:'permission-denied'});
  await assert.rejects(call('infoCentreUpsert','managerAdmin',{...base,type:'section',id:sectionId,expectedRevision:0}),{code:'aborted'});
  await assert.rejects(call('infoCentreUpsert','managerAdmin',{...base,type:'entry',sectionId,kind:'link',url:'javascript:alert(1)'}),{code:'invalid-argument'});
  await adminDb.doc('users/foreign').set({orgId:'other',role:'superAdmin',isActive:true});
  await assert.rejects(call('infoCentreList','foreign',{}),{code:'permission-denied'});
  await adminDb.doc('users/staff').update({isActive:false});
  await assert.rejects(call('infoCentreList','staff',{}),{code:'permission-denied'});
  await adminDb.doc('users/managerAdmin').update({hubIds:[],teamIds:[]});
  await assert.rejects(call('infoCentreReveal','managerAdmin',{id:entryId}),{code:'permission-denied'});
  await adminDb.doc('users/managerAdmin').update({hubIds:['h'],teamIds:['t']});
  await adminDb.doc('organizations/org/leagues/l/hubs/h/teams/t').delete();
  for (const role of ['platformOwner','superAdmin','managerAdmin']) {
    assert.equal((await call('infoCentreList',role,{preview:true})).entries.length,0);
    const editing=await call('infoCentreList',role,{});
    assert.equal(editing.entries.length,role==='managerAdmin'?0:1);
    if(editing.entries.length) assert.equal(editing.entries[0].canReveal,false);
    await assert.rejects(call('infoCentreReveal',role,{id:entryId}),{code:'permission-denied'});
  }
  await adminDb.doc('organizations/org/leagues/l/hubs/h/teams/t').set({name:'Team'});
  await adminDb.doc('organizations/org/leagues/l/hubs/other').set({name:'Other hub'});
  await adminDb.doc(`organizations/org/infoCentreSections/${sectionId}`).update({hubId:'other'});
  await assert.rejects(call('infoCentreReveal','superAdmin',{id:entryId}),{code:'permission-denied'});
});

test('active capacity excludes archived resources and keeps archival available',async()=>{
  await adminDb.doc(`organizations/org/infoCentreSections/${sectionId}`).update({hubId:'h'});
  const base={orgId:'org',leagueId:'l',hubId:'h',teamId:null,title:'Resource',status:'published',audience:'members',sortOrder:0,revision:1,sectionId,kind:'note',notes:'Example'};
  const rows=[];
  for(let index=0;index<999;index++) rows.push([`organizations/org/infoCentreEntries/cap${index}`,base]);
  rows.push(['organizations/org/infoCentreEntries/archived',{...base,status:'archived'}]);
  for(let index=0;index<1001;index++) rows.push([`organizations/org/policies/p${index}`,{name:`Policy ${index}`}]);
  for(let start=0;start<rows.length;start+=400){
    const batch=adminDb.batch();
    for(const [name,value] of rows.slice(start,start+400)) batch.set(adminDb.doc(name),value);
    await batch.commit();
  }
  const listing=await call('infoCentreList','superAdmin',{});
  assert.equal(listing.entries.length,1000);
  assert.equal(listing.policyOptionsLimited,true);
  assert.equal(listing.policies.length,1000);
  await assert.rejects(call('infoCentreUpsert','superAdmin',{...base,type:'entry',expectedRevision:0}),{code:'resource-exhausted'});
  const sectionUpdate={...base,type:'section',id:sectionId,expectedRevision:1};
  await assert.rejects(call('infoCentreUpsert','superAdmin',{...sectionUpdate,status:'archived'}),{code:'failed-precondition'});
  await assert.rejects(call('infoCentreUpsert','superAdmin',{...sectionUpdate,hubId:'other'}),{code:'failed-precondition'});
  await call('infoCentreUpsert','superAdmin',{...sectionUpdate,hubId:null});
  const emptySection=await call('infoCentreUpsert','superAdmin',{...base,type:'section',expectedRevision:0});
  await call('infoCentreUpsert','superAdmin',{...base,type:'section',id:emptySection.id,expectedRevision:1,status:'archived'});

  await call('infoCentreUpsert','superAdmin',{...base,type:'entry',id:'cap0',expectedRevision:1,status:'archived'});
  await call('infoCentreUpsert','superAdmin',{...base,type:'entry',expectedRevision:0});
  assert.equal((await call('infoCentreList','superAdmin',{})).entries.length,1000);
});

test('elevated cleanup can archive unchanged orphan scopes without member exposure',async()=>{
  const base={leagueId:'l',hubId:'h',teamId:'t',title:'Old team info',status:'published',audience:'members',sortOrder:0};
  const section=await call('infoCentreUpsert','superAdmin',{...base,type:'section',expectedRevision:0});
  // Free one active slot before creating the child.
  await call('infoCentreUpsert','superAdmin',{...base,teamId:null,type:'entry',id:'cap1',sectionId,kind:'note',expectedRevision:1,status:'archived'});
  const entry=await call('infoCentreUpsert','superAdmin',{...base,type:'entry',sectionId:section.id,kind:'policy',policyId:'p0',expectedRevision:0});
  await adminDb.doc('organizations/org/policies/p0').delete();
  await adminDb.doc('organizations/org/leagues/l/hubs/h/teams/t').delete();
  assert.equal((await call('infoCentreList','superAdmin',{preview:true})).entries.some((item)=>item.id===entry.id),false);
  assert.equal((await call('infoCentreList','superAdmin',{})).entries.some((item)=>item.id===entry.id),true);
  await assert.rejects(call('infoCentreReveal','superAdmin',{id:entry.id}),{code:'permission-denied'});
  await assert.rejects(call('infoCentreUpsert','managerAdmin',{...base,type:'entry',id:entry.id,sectionId:section.id,kind:'policy',policyId:'p0',expectedRevision:1,status:'archived'}),{code:'invalid-argument'});
  await call('infoCentreUpsert','superAdmin',{...base,type:'entry',id:entry.id,sectionId:section.id,kind:'policy',policyId:'p0',expectedRevision:1,status:'archived'});
  await call('infoCentreUpsert','superAdmin',{...base,type:'section',id:section.id,expectedRevision:1,status:'archived'});
  assert.equal((await call('infoCentreList','superAdmin',{})).sections.some((item)=>item.id===section.id),false);
});

test('callables authorize the effective profile on each scoped request', async () => {
  const {portalProfileId} = require('../lib/portalActor');
  const {adminGetOverview} = require('../lib/admin');
  const {adminCreateParticipantGroupRoom} = require('../lib/participantGroupRooms');
  const uid = 'shared-identity';
  const hsl = 'silent-ice-hsl';
  const fsl = 'silent-ice-fsl';
  const hslId = portalProfileId(uid, hsl);
  const fslId = portalProfileId(uid, fsl);
  const hslToken = {portalOrgId:hsl,portalProfileId:hslId};
  const fslToken = {portalOrgId:fsl,portalProfileId:fslId};
  const request = (token, orgId, details={}) => ({auth:{uid,token},data:{orgId,...details}});
  const batch = adminDb.batch();
  batch.set(adminDb.doc('users/'+uid), {orgId:'org',role:'superAdmin',isActive:true});
  batch.set(adminDb.doc('users/'+hslId), {id:hslId,orgId:hsl,portalIdentityUid:uid,role:'staff',isActive:true});
  batch.set(adminDb.doc('users/'+fslId), {id:fslId,orgId:fsl,portalIdentityUid:uid,role:'superAdmin',isActive:true});
  batch.set(adminDb.doc('users/fsl-guest'), {id:'fsl-guest',orgId:fsl,role:'staff',isActive:true});
  batch.set(adminDb.doc('organizations/'+hsl), {name:'HSL'});
  batch.set(adminDb.doc('organizations/'+fsl), {name:'FSL'});
  await batch.commit();

  assert.ok(Array.isArray((await handlers.infoCentreList.run(request({}, 'org'))).sections));
  assert.deepEqual((await handlers.infoCentreList.run(request(hslToken,hsl))).sections,[]);
  await assert.rejects(handlers.infoCentreList.run(request(hslToken,'org')), {code:'permission-denied'});
  await assert.rejects(handlers.infoCentreList.run(request(hslToken,fsl)), {code:'permission-denied'});
  await assert.rejects(adminGetOverview.run(request(hslToken,hsl)), {code:'permission-denied'});
  await assert.rejects(adminGetOverview.run(request({portalOrgId:hsl}, 'org')), {code:'permission-denied'});
  await adminGetOverview.run(request(fslToken,fsl));

  const room = await adminCreateParticipantGroupRoom.run(request(fslToken,fsl, {
    name:'Shared account fixture',participantIds:[fslId,'fsl-guest'],
  }));
  const saved = await adminDb.doc('organizations/'+fsl+'/chatRooms/'+room.roomId).get();
  assert.equal(saved.data().createdBy, fslId);
  assert.ok(saved.data().participants.includes(fslId));
  assert.ok(!saved.data().participants.includes(uid));

  const {Timestamp} = require('firebase-admin/firestore');
  const fslProfile = adminDb.doc('users/'+fslId);
  await fslProfile.update({accountDeletionLockedUntil:Timestamp.fromMillis(Date.now() + 3600000)});
  await assert.rejects(adminGetOverview.run(request(fslToken,fsl)), {code:'permission-denied'});
  await fslProfile.update({accountDeletionLockedUntil:'malformed'});
  await assert.rejects(adminGetOverview.run(request(fslToken,fsl)), {code:'permission-denied'});
  await fslProfile.update({accountDeletionLockedUntil:Timestamp.fromMillis(Date.now() - 3600000)});
  await adminGetOverview.run(request(fslToken,fsl));
  await fslProfile.update({isActive:false});
  await assert.rejects(adminGetOverview.run(request(fslToken,fsl)), {code:'permission-denied'});
});
