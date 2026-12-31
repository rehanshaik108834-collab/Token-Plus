// Run with the separate Nutrivo checkout beside this repository.
import {execFileSync} from 'node:child_process'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
const org=randomUUID(), project=randomUUID()
const key='tp_'+org+'.'+randomBytes(32).toString('base64url')
const digest=createHash('sha256').update(key).digest('hex')
const sql=query=>docker('compose','exec','-T','db','psql','-U','demo','-d','tokenplus','-At','-v','ON_ERROR_STOP=1','-c',query)
const port=process.env.TEST_MONGO_PORT
assert.ok(port&&/^\d+$/.test(port),'Set TEST_MONGO_PORT for disposable MongoDB')
const cwd=resolve('../nutrivo')
const env={...process.env,VITE_API_URL:'/api',TEST_CHROME:'1',NODE_PATH:resolve('node_modules')}
execFileSync(process.platform==='win32'?'npm.cmd':'npm',['run','build','--prefix','frontend'],
  {cwd,env,stdio:'inherit',shell:process.platform==='win32'})
try{
  sql(`BEGIN;
    INSERT INTO organizations VALUES ('${org}','Nutrivo local test');
    INSERT INTO projects VALUES ('${org}','${project}','Text');
    INSERT INTO budgets(org_id,project,cap) VALUES ('${org}','${project}',500000);
    INSERT INTO virtual_keys(org_id,project_id,id,digest,expires_at,purpose)
      VALUES ('${org}','${project}',gen_random_uuid(),'${digest}',now()+interval '10 minutes','meals');
    COMMIT;`)
  execFileSync(process.execPath,['--test','backend/tests/textMeals.test.js'],
    {cwd,env:{...env,TOKEN_PLUS_KEY:key},stdio:'inherit'})
  assert.equal(sql(`SELECT count(*) FROM attempts WHERE org_id='${org}' AND actual=30000`),'3')
  console.log('Three metered previews, no extra gateway calls for confirmation or photos')
}finally{sql(`DELETE FROM organizations WHERE org_id='${org}'`)}
