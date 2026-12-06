import {beforeAll,afterAll,it,expect} from 'vitest';
import request from 'supertest';
import {randomUUID} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {createApp} from '../../src/app.js';
import {database} from '../../src/config/database.js';
import {env} from '../../src/config/env.js';
import {registerAccount,testTaxonomy,actorFor} from '../helpers.js';
import {processOneMatchingTask} from '../../src/workers/job-matching.worker.js';
import {runDiscoveryMatching} from '../../src/modules/job-matching/discovery-calculation.service.js';
import {processOneInvitationEmail} from '../../src/workers/invitation-email.worker.js';
import {enqueueAiTask,executeAiTask,completeAiTask,taskByOwner} from '../../src/modules/ai/ai.service.js';
import type {AiProvider} from '../../src/modules/ai/providers/ai-provider.interface.js';

const app=createApp();type Account=Awaited<ReturnType<typeof registerAccount>>;
let owner:Account,outsider:Account,unassigned:Account,a:Account,b:Account,c:Account,d:Account,e:Account;
let companyId:string,jobId:string,matchA:string,matchD:string,invitationA:string,invitationD:string,applicationA:string;
const headers=(token:string)=>({Authorization:`Bearer ${token}`});
const profile=(skills:string[],visibility='VERIFIED_RECRUITERS',extra:Record<string,unknown>={})=>({headline:'Fictional professional developer',summary:'Professional software delivery for a fictional QA team.',experienceYears:3,country:'IN',visibility,openToWork:true,workModes:['REMOTE'],employmentTypes:['FULL_TIME'],skills,...extra});
const get=(q:Record<string,string>={},token=owner.token)=>request(app).get('/api/v1/recruiters/candidate-matches').set(headers(token)).query({companyId,jobId,...q});
beforeAll(async()=>{
 owner=await registerAccount(app,'RECRUITER');outsider=await registerAccount(app,'RECRUITER');unassigned=await registerAccount(app,'RECRUITER');
 a=await registerAccount(app,'CANDIDATE');b=await registerAccount(app,'CANDIDATE');c=await registerAccount(app,'CANDIDATE');d=await registerAccount(app,'CANDIDATE');e=await registerAccount(app,'CANDIDATE');
 await database.user.update({where:{id:a.id},data:{name:'Fictional Discovery Node Candidate'}});
 const category=await testTaxonomy();
 for(const[name,slug,alias]of [['Express.js','express-js','expressjs'],['Docker','docker','docker']])await database.skill.upsert({where:{slug},update:{},create:{name,slug,normalizedName:name.toLowerCase(),aliases:{create:{normalizedName:alias}}}});
 const company=await database.company.create({data:{name:'Fictional Discovery QA',slug:randomUUID(),domain:`${randomUUID()}.example.test`,website:'https://example.test',industry:'Technology',description:'An isolated fictional discovery company.',country:'IN',verification:'VERIFIED',memberships:{create:[{userId:owner.id,role:'OWNER'},{userId:unassigned.id,role:'RECRUITER'}]}}});companyId=company.id;
 await database.recruiterProfile.update({where:{userId:owner.id},data:{approved:true,designation:'Recruiter',phone:'0000000000'}});
 await database.recruiterProfile.update({where:{userId:unassigned.id},data:{approved:true,designation:'Recruiter',phone:'0000000000'}});
 const plan=await database.plan.create({data:{name:randomUUID(),jobLimit:10,aiMonthlyLimit:10,invitationMonthlyLimit:10}});await database.subscription.create({data:{companyId,planId:plan.id,active:true}});
 for(const[account,input]of [[a,profile(['nodejs','expressjs','postgres'],undefined,{availability:'WITHIN_TWO_WEEKS',invitationEmailEnabled:true})],[b,profile(['React'])],[c,profile(['WordPress'],undefined,{experienceYears:5})],[d,profile(['nodejs','postgres','Docker'],undefined,{availability:'NOW',experienceYears:4,salaryVisible:true,salaryMin:1500,currency:'USD',salaryPeriod:'MONTHLY'})],[e,profile(['nodejs','expressjs','postgres'],'PRIVATE')]] as const){const response=await request(app).patch('/api/v1/candidates/me').set(headers(account.token)).send(input);expect(response.status,response.text).toBe(200);}
 const node=await database.skill.findUniqueOrThrow({where:{slug:'node-js'}}),express=await database.skill.findUniqueOrThrow({where:{slug:'express-js'}}),postgres=await database.skill.findUniqueOrThrow({where:{slug:'postgresql'}}),docker=await database.skill.findUniqueOrThrow({where:{slug:'docker'}});
 jobId=randomUUID();
 const saved=await request(app).put(`/api/v1/recruiters/jobs/drafts/${jobId}`).set(headers(owner.token)).send({companyId,categoryId:category.id,title:'Fictional Node.js discovery vacancy',description:'Build Node.js and Express.js APIs with PostgreSQL.',requiredSkills:[node.id,express.id,postgres.id],preferredSkills:[docker.id],minimumExperience:2,worldwide:true,resumeRequired:false,workMode:'REMOTE',employmentType:'FULL_TIME',deadline:new Date(Date.now()+86400000*10).toISOString()});expect(saved.status,saved.text).toBe(200);
 const published=await request(app).patch(`/api/v1/jobs/${jobId}/status`).set(headers(owner.token)).send({status:'PUBLISHED'});expect(published.status,published.text).toBe(200);
 for(let attempt=0;attempt<30;attempt++){await processOneMatchingTask();if((await database.jobMatchingTask.findUniqueOrThrow({where:{jobId}})).status==='COMPLETED')break;}
 expect((await database.jobMatchingTask.findUniqueOrThrow({where:{jobId}})).status).toBe('COMPLETED');
 matchA=(await database.match.findUniqueOrThrow({where:{candidateId_jobId:{candidateId:a.id,jobId}}})).id;matchD=(await database.match.findUniqueOrThrow({where:{candidateId_jobId:{candidateId:d.id,jobId}}})).id;
});
afterAll(async()=>{if(owner){await database.aiTask.updateMany({where:{userId:owner.id,status:{in:['PENDING','RUNNING']}},data:{status:'FAILED',error:'ISOLATED_TEST_COMPLETE',lockedUntil:null}});await database.jobMatchingTask.updateMany({where:{job:{companyId},status:{in:['PENDING','RUNNING']}},data:{status:'FAILED',error:'ISOLATED_TEST_COMPLETE',lockedUntil:null}});}await database.$disconnect();});

it('reads stored skill-relevant profiles and real statistics without running AI',async()=>{
 const response=await get();expect(response.status,response.text).toBe(200);const data=response.body.data;
 expect(data.items.map((m:{candidate:{id:string}})=>m.candidate.id).sort()).toEqual([a.id,d.id].sort());expect(data.statistics.matchedCandidates).toBe(2);expect(data.context.scope).toBe('VACANCY');expect(data.matchingStatus.status).toBe('COMPLETED');
 const first=data.items.find((m:{id:string})=>m.id===matchA);expect(first.matching.matchScore).toBeGreaterThan(0);expect(first.candidate.salary).toBeNull();expect(first.availableActions.message).toBe(false);expect(JSON.stringify(data)).not.toMatch(/passwordHash|storageKey|emailVerifiedAt|private@example/);
 expect(await database.aiTask.count({where:{userId:owner.id}})).toBe(0);
});
it('applies availability, exact skill, score, experience, search and stable pagination filters',async()=>{
 expect((await get({availability:'NOW'})).body.data.items.map((m:{id:string})=>m.id)).toEqual([matchD]);
 const express=await database.skill.findUniqueOrThrow({where:{slug:'express-js'}});
 expect((await get({requiredSkills:express.id})).body.data.items.map((m:{id:string})=>m.id)).toEqual([matchA]);
 expect((await get({minimumExperience:'4',maximumExperience:'5'})).body.data.pagination.total).toBe(1);
 expect((await get({search:'Fictional Discovery Node'})).body.data.pagination.total).toBe(1);
 expect((await get({minimumScore:'99',includeUnscored:'false'})).body.data.pagination.total).toBe(0);
 expect((await get({sort:'name',page:'999'})).body.data.pagination.page).toBe(1);
 expect((await get({minimumScore:'90',maximumScore:'10'})).status).toBe(422);
 expect((await get({gender:'male'})).status).toBe(422);
 const revision=(await database.jobMatchingTask.findUniqueOrThrow({where:{jobId}})).revision;await get({search:'node'});expect((await database.jobMatchingTask.findUniqueOrThrow({where:{jobId}})).revision).toBe(revision);
});
it('denies guessed, cross-company, unassigned and private-profile access',async()=>{
 expect((await get({},outsider.token)).status).toBe(404);expect((await get({},unassigned.token)).status).toBe(404);
 expect((await request(app).get(`/api/v1/recruiters/candidate-matches/${matchA}`).set(headers(unassigned.token))).status).toBe(404);
 const hidden=await database.match.findUnique({where:{candidateId_jobId:{candidateId:e.id,jobId}}});expect(hidden).toBeNull();
 const resume=await database.resume.create({data:{userId:a.id,name:'Private resume.pdf',size:1,sha256:'fictional',text:'Node.js resume evidence',storageKey:`${randomUUID()}.pdf`}});
 expect((await request(app).get(`/api/v1/resumes/${resume.id}/download`).set(headers(owner.token))).status).toBe(404);
 expect((await request(app).post('/api/v1/conversations').set(headers(owner.token)).send({candidateId:a.id})).status).toBe(404);
});
it('atomically creates one invitation, enforces resend cooldown and delivers opted-in mock email',async()=>{
 const input={jobId,candidateId:a.id,message:'Please review this fictional Node.js vacancy and apply if interested.'};
 const first=await request(app).post('/api/v1/invitations').set(headers(owner.token)).send(input);expect(first.status,first.text).toBe(201);invitationA=first.body.data.id;
 const duplicate=await request(app).post('/api/v1/invitations').set(headers(owner.token)).send(input);expect(duplicate.body.data.id).toBe(invitationA);
 expect((await database.companyUsageCounter.findFirstOrThrow({where:{companyId,metric:'INVITATION'}})).count).toBe(1);
 expect((await request(app).post(`/api/v1/recruiters/invitations/${invitationA}/resend`).set(headers(owner.token))).status).toBe(429);
 expect(await processOneInvitationEmail()).toBe(true);expect((await database.invitation.findUniqueOrThrow({where:{id:invitationA}})).emailStatus).toBe('SENT');
 const files=await readdir(path.resolve(env.STORAGE_PATH,'mail'));let delivered=false;for(const file of files){const mail=JSON.parse(await readFile(path.resolve(env.STORAGE_PATH,'mail',file),'utf8'));if(mail.purpose==='CANDIDATE_INVITATION'&&mail.to===a.email&&mail.text.includes(invitationA))delivered=true;}expect(delivered).toBe(true);
 const accepted=await request(app).patch(`/api/v1/invitations/${invitationA}`).set(headers(a.token)).send({status:'ACCEPTED'});expect(accepted.status).toBe(200);expect(await database.application.count({where:{jobId}})).toBe(0);
});
it('tracks decline separately and never immediately reinvites a declined candidate',async()=>{
 const response=await request(app).post('/api/v1/invitations').set(headers(owner.token)).send({jobId,candidateId:d.id,message:'Please review this fictional vacancy and apply if interested.'});expect(response.status,response.text).toBe(201);invitationD=response.body.data.id;
 expect((await request(app).patch(`/api/v1/invitations/${invitationD}`).set(headers(d.token)).send({status:'DECLINED'})).status).toBe(200);
 expect((await request(app).post(`/api/v1/recruiters/invitations/${invitationD}/resend`).set(headers(owner.token))).status).toBe(409);
});
it('attributes only an explicit invitation-linked application and then enables application messaging',async()=>{
 const response=await request(app).post('/api/v1/applications').set(headers(a.token)).send({jobId,invitationId:invitationA,consent:true});expect(response.status,response.text).toBe(201);applicationA=response.body.data.id;expect(response.body.data.invitationId).toBe(invitationA);
 const organic=await request(app).post('/api/v1/applications').set(headers(b.token)).send({jobId,consent:true});expect(organic.status,organic.text).toBe(201);
 const listing=await get();expect(listing.body.data.statistics.applicationsReceived).toBe(1);expect(listing.body.data.items.find((m:{id:string})=>m.id===matchA).availableActions.message).toBe(true);
 expect((await request(app).post('/api/v1/invitations').set(headers(owner.token)).send({jobId,candidateId:a.id,message:'Please review the vacancy again.'})).status).toBe(409);
 const tracking=await request(app).get('/api/v1/recruiters/invitations').set(headers(owner.token)).query({companyId});expect(tracking.status,tracking.text).toBe(200);expect(tracking.body.data.statistics.applicationsReceived).toBe(1);
});
it('immediately enforces visibility and company blocks while preserving submitted application access',async()=>{
 expect((await request(app).patch('/api/v1/candidates/me').set(headers(a.token)).send(profile(['nodejs','expressjs','postgres'],'PRIVATE'))).status).toBe(200);
 expect((await get()).body.data.items.map((m:{id:string})=>m.id)).not.toContain(matchA);
 expect((await request(app).get(`/api/v1/recruiters/candidate-matches/${matchA}`).set(headers(owner.token))).status).toBe(404);
 expect((await request(app).get(`/api/v1/applications/${applicationA}`).set(headers(owner.token))).status).toBe(200);
 expect((await request(app).put(`/api/v1/candidates/me/blocked-companies/${companyId}`).set(headers(d.token))).status).toBe(200);
 expect((await get()).body.data.pagination.total).toBe(0);
 expect((await request(app).get(`/api/v1/recruiters/candidate-matches/${matchD}`).set(headers(owner.token))).status).toBe(404);
 await request(app).delete(`/api/v1/candidates/me/blocked-companies/${companyId}`).set(headers(d.token));
 expect((await get()).body.data.items.map((m:{id:string})=>m.id)).toContain(matchD);
});
it('deduplicates queued explanations, validates evidence indices and rechecks privacy on stored task reads',async()=>{
 const current=await actorFor(owner.token);const first=await enqueueAiTask(current,{kind:'MATCH_EXPLANATION',matchId:matchD});const again=await enqueueAiTask(current,{kind:'MATCH_EXPLANATION',matchId:matchD});expect(again.id).toBe(first.id);
 const task=await database.aiTask.findUniqueOrThrow({where:{id:first.id}});const source=String((task.input as {source:string}).source);expect(source).not.toContain(d.email);expect(source).not.toContain('Fictional Test Account');
 const provider=(indices:number[]):AiProvider=>({health:async()=>({available:true,modelInstalled:true}),generate:async<T>(_i:string,_s:string,schema:z.ZodType<T>)=>schema.parse({factIndices:indices,clarificationQuestions:['Describe your Node.js API project.']})});
 await expect(executeAiTask(task,provider([9999]))).rejects.toThrow();const output=await executeAiTask(task,provider([0]));
 const claimed=await database.aiTask.update({where:{id:task.id},data:{status:'RUNNING',lockToken:randomUUID(),lockedUntil:new Date(Date.now()+60000)}});await completeAiTask(claimed,output);expect((await taskByOwner(owner.id,task.id)).status).toBe('COMPLETED');
 await request(app).put(`/api/v1/candidates/me/blocked-companies/${companyId}`).set(headers(d.token));await expect(taskByOwner(owner.id,task.id)).rejects.toThrow();await request(app).delete(`/api/v1/candidates/me/blocked-companies/${companyId}`).set(headers(d.token));
});
it('marks updated profiles stale and retains neutral unscored results until an explicit recalculation',async()=>{
 await request(app).patch('/api/v1/candidates/me').set(headers(d.token)).send(profile(['nodejs','postgres','Docker'],undefined,{experienceYears:5,availability:'NOW'}));
 const old=await get();const row=old.body.data.items.find((m:{id:string})=>m.id===matchD);expect(row.analysisStatus).toBe('OUTDATED');expect(row.matching.matchScore).toBeNull();
 expect((await get({includeUnscored:'false'})).body.data.pagination.total).toBe(0);
 await expect(enqueueAiTask(await actorFor(owner.token),{kind:'MATCH_EXPLANATION',matchId:matchD})).rejects.toMatchObject({code:'MATCH_OUTDATED'});
 const before=(await database.jobMatchingTask.findUniqueOrThrow({where:{jobId}})).revision;
 await request(app).post(`/api/v1/recruiters/jobs/${jobId}/recalculate-matches`).set(headers(owner.token));await request(app).post(`/api/v1/recruiters/jobs/${jobId}/recalculate-matches`).set(headers(owner.token));expect((await database.jobMatchingTask.findUniqueOrThrow({where:{jobId}})).revision).toBe(before);
 await runDiscoveryMatching(await actorFor(owner.token),jobId);expect((await get()).body.data.items[0].analysisStatus).toBe('COMPLETED');
});
